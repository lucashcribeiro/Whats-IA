import { query } from "@anthropic-ai/claude-agent-sdk";
import { config } from "@zelo/core/config";
import { openZeloDb, nowIso } from "@zelo/core/store";
import { recordUsage } from "@zelo/core/usage";
import { log } from "./log.ts";

/**
 * Extrai as promessas das mensagens que o agente já enviou.
 *
 * Sem isto a lista de pendências nasce vazia e só começa a valer daqui para
 * frente — enquanto o Thiago já está esperando documentos desde hoje de manhã.
 * As promessas antigas são as que mais importam, justamente por serem as mais
 * velhas.
 *
 * Roda uma vez, com todas as mensagens numa chamada só: são poucas dezenas de
 * frases curtas, e uma chamada por mensagem custaria vinte vezes mais pelo
 * mesmo resultado.
 */

const SCHEMA = {
  type: "object",
  properties: {
    promises: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer", description: "O id da mensagem que prometeu." },
          what: {
            type: "string",
            description:
              "O compromisso em uma frase, na primeira pessoa e específico o bastante para agir sem reler a conversa.",
          },
          when: {
            type: "string",
            description: "O prazo com as palavras usadas: 'hoje', 'amanhã'. Vazio se não disse.",
          },
        },
        required: ["id", "what", "when"],
        additionalProperties: false,
      },
    },
  },
  required: ["promises"],
  additionalProperties: false,
} as const;

const SYSTEM = `Você recebe mensagens que já foram enviadas no WhatsApp do Lucas e identifica quais assumiram um compromisso que a outra pessoa vai cobrar.

É promessa: enviar algo, verificar algo e retornar, escutar um áudio e responder, tomar uma providência concreta.

NÃO é promessa: "vou ver", "depois a gente fala", concordar sem assumir tarefa, confirmar presença em algo já combinado, responder uma pergunta.

Devolva apenas as mensagens que são promessa. Na dúvida, deixe de fora — uma lista com ruído deixa de ser lida, e isso é pior do que não existir.`;

export async function backfillPromises(): Promise<number> {
  const db = openZeloDb();
  const started = performance.now();

  // Só o que saiu de verdade, e que ainda não tem pendência registrada.
  const enviadas = db
    .prepare(
      `SELECT o.id, o.chat_jid, o.draft, o.sent_at
         FROM outbox o
         LEFT JOIN promises p ON p.outbox_id = o.id
        WHERE o.status = 'sent' AND p.id IS NULL
        ORDER BY o.id ASC`,
    )
    .all() as Record<string, unknown>[];

  if (enviadas.length === 0) {
    log.info("nenhuma mensagem enviada para analisar");
    db.close();
    return 0;
  }

  const lista = enviadas
    .map((m) => `[${m["id"]}] ${String(m["draft"]).replace(/\n/g, " ")}`)
    .join("\n");

  const response = query({
    prompt: `Mensagens enviadas:\n\n${lista}`,
    options: {
      model: config.model,
      systemPrompt: SYSTEM,
      settingSources: [],
      allowedTools: [],
      thinking: { type: "disabled" },
      outputFormat: { type: "json_schema", schema: SCHEMA },
      maxTurns: 1,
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
      stage: "classifier",
      model: config.model,
      tokens: { inputTokens, outputTokens },
      latencyMs: performance.now() - started,
      ok,
      error: ok ? null : message.subtype,
      costUsd: message.total_cost_usd,
    });

    if (!ok) {
      log.warn("retroação falhou", { subtype: message.subtype });
      db.close();
      return 0;
    }

    const raw = message.structured_output as
      | { promises?: Record<string, unknown>[] }
      | undefined;
    const achadas = Array.isArray(raw?.promises) ? raw.promises : [];

    const porId = new Map(enviadas.map((m) => [Number(m["id"]), m]));
    const insert = db.prepare(
      `INSERT INTO promises (chat_jid, outbox_id, what, due_at, status, created_at)
       VALUES (?, ?, ?, NULL, 'aberta', ?)`,
    );

    let n = 0;
    for (const p of achadas) {
      const id = Number(p["id"]);
      const origem = porId.get(id);
      const what = String(p["what"] ?? "").trim();
      // Ignora id inventado ou texto vazio: o modelo é quem escolhe os ids, e
      // uma pendência sem origem não teria como ser conferida.
      if (!origem || what === "") continue;

      // O prazo dito lá atrás já passou de qualquer forma — estas nascem sem
      // data, e a idade da mensagem é o que indica o atraso.
      insert.run(
        String(origem["chat_jid"]),
        id,
        what,
        String(origem["sent_at"] ?? nowIso()),
      );
      n++;
    }

    log.info("promessas recuperadas", {
      analisadas: enviadas.length,
      encontradas: n,
      ms: Math.round(performance.now() - started),
    });
    db.close();
    return n;
  }

  db.close();
  return 0;
}

if (import.meta.filename === process.argv[1]) {
  const n = await backfillPromises();
  console.log(`${n} promessa(s) recuperada(s).`);
}
