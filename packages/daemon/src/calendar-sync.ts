import { query } from "@anthropic-ai/claude-agent-sdk";
import type { DatabaseSync } from "node:sqlite";
import { config, hasCalendar } from "@zelo/core/config";
import { mirrorSuspect, recordSync, replaceEvents } from "@zelo/core/calendar";
import { recordUsage } from "@zelo/core/usage";
import { log } from "./log.ts";

/**
 * Traz a agenda para o espelho local.
 *
 * A leitura passa pelo agente porque o connector do claude.ai só é acessível
 * assim — não há endpoint HTTP para consultar direto. Como cada sincronização
 * custa ~14s e ~10k tokens de contexto, ela roda a cada 10 minutos, e não a
 * cada carregamento de página.
 */

const EVENTS_SCHEMA = {
  type: "object",
  properties: {
    events: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          calendar_id: { type: "string" },
          title: { type: "string" },
          starts_at: {
            type: "string",
            description: "Início em ISO 8601 com fuso, ex: 2026-08-07T09:00:00-03:00",
          },
          ends_at: { type: "string", description: "Fim em ISO 8601 com fuso." },
          all_day: { type: "boolean" },
          location: { type: "string" },
        },
        required: ["id", "calendar_id", "title", "starts_at", "ends_at", "all_day", "location"],
        additionalProperties: false,
      },
    },
  },
  required: ["events"],
  additionalProperties: false,
} as const;

const READ_TOOLS = [
  "mcp__claude_ai_Google_Calendar__list_calendars",
  "mcp__claude_ai_Google_Calendar__list_events",
  "mcp__claude_ai_Google_Calendar__search_events",
  "mcp__calendar__list-calendars",
  "mcp__calendar__list-events",
];

/** Intervalo entre sincronizações. */
export const SYNC_INTERVAL_MS = 10 * 60_000;

export async function syncCalendar(
  db: DatabaseSync,
  // Quatro semanas: a vista semanal navega para frente, e uma janela curta
  // deixaria as próximas semanas vazias sem explicação.
  days = 28,
): Promise<number | null> {
  const started = performance.now();
  const hoje = new Date();
  const fim = new Date(hoje.getTime() + days * 86_400_000);
  const iso = (d: Date) => d.toISOString().slice(0, 10);

  const response = query({
    prompt:
      `Liste todos os eventos de TODAS as minhas agendas entre ${iso(hoje)} e ${iso(fim)}.\n` +
      `Para cada um: identificador, calendário de origem, título, início e fim em ` +
      `ISO 8601 com fuso, se é dia inteiro, e o local.\n\n` +
      `Alguns calendários são compartilhados apenas como disponibilidade e não ` +
      `retornam título nem local — nesses casos devolva string vazia nos dois ` +
      `campos. Não invente título nenhum, e não devolva evento que a agenda não retornou.`,
    options: {
      model: config.model,
      systemPrompt:
        "Você consulta a agenda e devolve os eventos encontrados. Não invente dados.",
      // Traz o connector do claude.ai, que é o caminho de acesso à agenda.
      settingSources: ["user"],
      ...(hasCalendar()
        ? {
            mcpServers: {
              calendar: {
                type: "stdio" as const,
                command: config.calendarMcpCommand,
                args: config.calendarMcpArgs,
                env: config.calendarMcpEnv,
              },
            },
          }
        : {}),
      allowedTools: READ_TOOLS,
      thinking: { type: "disabled" },
      outputFormat: { type: "json_schema", schema: EVENTS_SCHEMA },
      maxTurns: 10,
    },
  });

  for await (const message of response) {
    if (message.type !== "result") continue;

    let inputTokens = 0;
    let outputTokens = 0;
    for (const usage of Object.values(message.modelUsage ?? {})) {
      const u = usage as Record<string, unknown>;
      inputTokens += Number(u["inputTokens"] ?? 0);
      outputTokens += Number(u["outputTokens"] ?? 0);
    }

    const ok = message.subtype === "success";
    recordUsage(db, {
      stage: "scheduler",
      model: config.model,
      tokens: { inputTokens, outputTokens },
      latencyMs: performance.now() - started,
      ok,
      error: ok ? null : message.subtype,
      costUsd: message.total_cost_usd,
    });

    if (!ok) {
      // Registrar a falha é o que impede o espelho velho de continuar passando
      // por fresco. Foi assim que ele ficou vazio sem nada avisar: seis falhas
      // seguidas de error_max_turns, e a disponibilidade seguindo em frente.
      recordSync(db, { count: 0, ok: false, error: String(message.subtype) });
      log.warn("sincronização da agenda falhou", { subtype: message.subtype });
      return null;
    }

    const raw = message.structured_output as
      | { events?: Record<string, unknown>[] }
      | undefined;
    const lista = Array.isArray(raw?.events) ? raw.events : [];

    const events = lista
      .map((e) => ({
        id: String(e["id"] ?? "").trim(),
        calendarId: String(e["calendar_id"] ?? "").trim(),
        // Calendários compartilhados apenas como "ver disponibilidade"
        // (accessRole freeBusyReader) devolvem o horário sem o título. Chamar
        // isso de "sem título" sugeriria um evento mal preenchido; "ocupado" é
        // o que a informação realmente diz.
        title: String(e["title"] ?? "").trim() || "ocupado",
        startsAt: String(e["starts_at"] ?? "").trim(),
        endsAt: String(e["ends_at"] ?? "").trim(),
        allDay: e["all_day"] === true,
        location: String(e["location"] ?? "").trim() || null,
      }))
      // Sem id ou sem início, a linha não serve para nada e ainda quebraria a
      // ordenação da interface.
      .filter((e) => e.id !== "" && e.startsAt !== "");

    replaceEvents(db, events);
    recordSync(db, { count: events.length, ok: true });
    log.info("agenda sincronizada", {
      eventos: events.length,
      suspeito: mirrorSuspect(db),
      dias: days,
      ms: Math.round(performance.now() - started),
    });
    return events.length;
  }

  // A falha também é registrada: sem isso, o espelho velho continuava passando
  // por fresco enquanto as consultas falhavam uma atrás da outra.
  recordSync(db, { count: 0, ok: false, error: "encerrou sem resultado" });
  log.warn("sincronização da agenda encerrou sem resultado");
  return null;
}
