import { query } from "@anthropic-ai/claude-agent-sdk";
import type { DatabaseSync } from "node:sqlite";
import { config, hasCalendar } from "@zelo/core/config";
import { recordUsage } from "@zelo/core/usage";
import {
  agentEventsFor,
  canRescheduleFrom,
  describeAvailability,
  describeRules,
  getSchedulingRules,
  lastSync,
  MIRROR_MAX_AGE_MS,
  recordAgentEvent,
  updateAgentEvent,
} from "@zelo/core/calendar";
import { buildSchedulerFastSystem, buildSchedulerSystem } from "./prompts.ts";
import type { Identity } from "./prompts.ts";
import type { AgentEvent } from "@zelo/core/calendar";
import { log } from "./log.ts";

/**
 * Ferramentas embutidas do Claude Agent SDK que este agente jamais deve tocar.
 *
 * O SDK habilita Bash, Write, Edit e afins por padrão. Um agente autônomo
 * dirigido por mensagens de terceiros com acesso a shell é exatamente a
 * "lethal trifecta" (dados não confiáveis + capacidade de ação + exfiltração)
 * que o README do whatsapp-mcp adverte.
 *
 * A allowlist abaixo já deveria bastar; esta blocklist é a segunda camada,
 * porque o custo de errar aqui é alto demais para depender de um mecanismo só.
 */
const FORBIDDEN_TOOLS = [
  "Bash",
  "BashOutput",
  "KillShell",
  "Write",
  "Edit",
  "NotebookEdit",
  "Read",
  "Glob",
  "Grep",
  "WebFetch",
  "WebSearch",
  "Task",
  "Agent",
];

/**
 * Ferramentas de agenda liberadas, nomeadas uma a uma.
 *
 * Duas origens possíveis, com os nomes que cada uma expõe:
 * - o connector do claude.ai, que o Lucas já tem conectado (prefixo
 *   `mcp__claude_ai_Google_Calendar__`);
 * - um servidor MCP local declarado no .env (prefixo `mcp__calendar__`).
 *
 * Apagar e recusar convite ficam de fora de propósito: são ações destrutivas e
 * irreversíveis, e nada que chegue por mensagem de WhatsApp deveria conseguir
 * provocá-las sem o Lucas.
 *
 * Alterar evento ficou de fora pelo mesmo motivo, e o caso é menos óbvio: a
 * ferramenta de alterar não distingue o que o agente criou do que já estava na
 * agenda. Com ela na mão, um pedido de horário podia empurrar o compromisso do
 * dentista para abrir espaço para uma call — sem apagar nada, e sem que
 * ninguém percebesse. Remarcar existe, mas passa pelo daemon, que só mexe em
 * evento cuja criação está registrada aqui.
 */
const ALLOWED_TOOLS = [
  // connector do claude.ai
  "mcp__claude_ai_Google_Calendar__list_calendars",
  "mcp__claude_ai_Google_Calendar__list_events",
  "mcp__claude_ai_Google_Calendar__search_events",
  "mcp__claude_ai_Google_Calendar__get_event",
  "mcp__claude_ai_Google_Calendar__suggest_time",
  "mcp__claude_ai_Google_Calendar__create_event",
  // servidor MCP local, quando configurado no .env
  "mcp__calendar__list-calendars",
  "mcp__calendar__list-events",
  "mcp__calendar__search-events",
  "mcp__calendar__get-event",
  "mcp__calendar__get-freebusy",
  "mcp__calendar__create-event",
];

/**
 * Saída estruturada.
 *
 * Sem ela o agente narrava o que fez antes de escrever a mensagem — "A agenda
 * não retornou eventos... Vou responder como Lucas:" — e essa narração ia
 * inteira para o WhatsApp. Separar os campos torna impossível confundir o
 * raciocínio com o que a pessoa vai receber.
 */
const REPLY_SCHEMA = {
  type: "object",
  properties: {
    reply: {
      type: "string",
      description:
        "APENAS a mensagem a enviar no WhatsApp, no tom do Lucas. Sem aspas, sem preâmbulo, sem explicar o que você fez.",
    },
    checked_calendar: {
      type: "boolean",
      description: "Se você chegou a consultar a agenda antes de responder.",
    },
    event_created: {
      type: "boolean",
      description: "Se você criou um evento.",
    },
    settled: {
      type: "boolean",
      description:
        "true somente se data, hora e assunto ficaram acertados nesta conversa.",
    },
    event_title: { type: "string", description: "Título do evento, se settled." },
    event_start: {
      type: "string",
      description: "Início em ISO 8601 com fuso, se settled. Vazio caso contrário.",
    },
    event_end: { type: "string", description: "Fim em ISO 8601 com fuso, se settled." },
    reschedule_ref: {
      type: "integer",
      description:
        "Para remarcar um compromisso da lista 'Compromissos que você marcou nesta conversa', o número dele. 0 quando não é remarque. Só o que está naquela lista pode ser remarcado — qualquer outro compromisso da agenda é intocável.",
    },
    notes: {
      type: "string",
      description: "O que você encontrou na agenda. Fica no log, não é enviado.",
    },
  },
  required: [
    "reply", "checked_calendar", "event_created", "settled",
    "event_title", "event_start", "event_end", "reschedule_ref", "notes",
  ],
  additionalProperties: false,
} as const;

export type SchedulerResult = {
  reply: string;
  checkedCalendar: boolean;
  eventCreated: boolean;
  notes: string;
  turns: number;
  costUsd: number;
  /** Respondeu pelo espelho local, sem consultar a agenda ao vivo. */
  viaMirror: boolean;
};

/** Só a criação de evento, para a chamada ao vivo que roda depois da resposta. */
const CREATE_TOOLS = [
  "mcp__claude_ai_Google_Calendar__create_event",
  "mcp__calendar__create-event",
];

/**
 * Alterar evento, liberado só nesta chamada isolada.
 *
 * A agente que conversa não recebe isto em hipótese alguma: a ferramenta não
 * distingue o que ela criou do compromisso do dentista. Aqui ela chega depois
 * de o daemon já ter confirmado a procedência do id, e com um id só.
 */
const UPDATE_TOOLS = [
  "mcp__claude_ai_Google_Calendar__update_event",
  "mcp__calendar__update-event",
];

/**
 * Saída da criação, só para capturar o id do evento que nasceu.
 *
 * Sem isto o evento era criado e esquecido, e depois ficava indistinguível de
 * qualquer outro da agenda do Lucas — o que tornava impossível deixar o agente
 * remarcar o que ele mesmo marcou sem deixá-lo mexer no resto.
 */
const CREATE_SCHEMA = {
  type: "object",
  properties: {
    created: {
      type: "boolean",
      description: "true se o evento foi de fato criado na agenda.",
    },
    event_id: {
      type: "string",
      description:
        "O id que a ferramenta devolveu para o evento criado, copiado literalmente. Vazio se a criação falhou ou se a ferramenta não devolveu id.",
    },
  },
  required: ["created", "event_id"],
  additionalProperties: false,
} as const;

/**
 * Resposta de agendamento pelo espelho local.
 *
 * Sem `settingSources`, sem MCP e sem ferramenta nenhuma: a disponibilidade
 * entra pronta no prompt. É a diferença entre ~14s e ~3s — e quem está do outro
 * lado esperando horário é justamente quem menos tolera demora.
 */
const FAST_SCHEMA = {
  type: "object",
  properties: {
    reply: {
      type: "string",
      description:
        "APENAS a mensagem a enviar no WhatsApp, no tom do Lucas. Sem preâmbulo, sem explicar o que você fez.",
    },
    settled: {
      type: "boolean",
      description:
        "true somente se data, hora e assunto já estão acertados nesta conversa e só falta registrar. Uma proposta ainda sem resposta não conta.",
    },
    event_title: { type: "string", description: "Título do evento, se settled." },
    event_start: {
      type: "string",
      description: "Início em ISO 8601 com fuso, se settled. Vazio caso contrário.",
    },
    event_end: { type: "string", description: "Fim em ISO 8601 com fuso, se settled." },
    reschedule_ref: {
      type: "integer",
      description:
        "Para remarcar um compromisso da lista 'Compromissos que você marcou nesta conversa', o número dele. 0 quando não é remarque. Só o que está naquela lista pode ser remarcado — qualquer outro compromisso da agenda é intocável.",
    },
    notes: {
      type: "string",
      description: "O que você considerou. Fica no log, não é enviado.",
    },
  },
  required: [
    "reply", "settled", "event_title", "event_start", "event_end",
    "reschedule_ref", "notes",
  ],
  additionalProperties: false,
} as const;

export type SchedulerInput = {
  chatJid: string;
  chatName: string;
  conversation: string;
  styleCard: string | null;
  personaNote: string | null;
  /**
   * Quem escreve, herdado do agente da conversa.
   *
   * Precisa chegar até aqui: sem isto a etapa 1 se apresentava como IA e esta,
   * que roda logo depois com outro system prompt, respondia como se fosse o
   * Lucas — a persona trocava de identidade no meio do fio.
   */
  identity: Identity;
};


/**
 * A lista de compromissos que o agente pode remarcar, pronta para o prompt.
 *
 * Só entram os que ele mesmo marcou nesta conversa e que ainda não
 * aconteceram. Esta lista é a primeira das duas barreiras: o que não está aqui
 * o agente não tem como nomear, porque nunca viu o identificador. A segunda é
 * `canRescheduleFrom`, conferida logo antes da escrita.
 */
function describeAgentEvents(events: AgentEvent[]): string | null {
  if (events.length === 0) return null;
  const linhas = events.map((e, i) => {
    const d = new Date(e.startsAt);
    const quando = d.toLocaleString("pt-BR", {
      weekday: "long",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    return `[${i + 1}] ${e.title} — ${quando}`;
  });
  return (
    `## Compromissos que você marcou nesta conversa\n\n` +
    linhas.join("\n") +
    `\n\nSó estes você pode remarcar, e só devolvendo o número deles em ` +
    `reschedule_ref junto com o horário novo.\n\n` +
    `Qualquer outro compromisso da agenda do Lucas é intocável — você não marcou, ` +
    `não remarca e não cancela. Se pedirem para mexer num deles, diga com todas as ` +
    `letras que esse você não consegue mexer e que o Lucas remarca, e marque que ` +
    `ele precisa ver. Não invente que vai tentar.`
  );
}

/**
 * Efetiva um remarque pedido pelo agente, se ele tiver direito.
 *
 * A checagem é aqui, e não no prompt: `canRescheduleFrom` confirma no banco que
 * aquele evento nasceu deste agente e desta conversa, e que ainda não passou.
 * Devolve o id alterado, ou null quando o pedido foi recusado.
 */
async function aplicarRemarque(
  db: DatabaseSync,
  input: {
    chatJid: string;
    events: AgentEvent[];
    ref: number;
    startsAt: string;
    endsAt: string;
  },
): Promise<string | null> {
  const alvo = input.events[input.ref - 1];
  if (!alvo) {
    log.warn("remarque recusado: número fora da lista", {
      chat: input.chatJid.slice(0, 14),
      ref: input.ref,
    });
    return null;
  }
  if (input.startsAt === "" || input.endsAt === "") return null;

  if (!canRescheduleFrom(db, input.chatJid, alvo.eventId)) {
    log.warn("remarque recusado: evento não pertence a esta conversa", {
      evento: alvo.eventId.slice(0, 12),
    });
    return null;
  }

  const ok = await updateEventLive(db, {
    chatJid: input.chatJid,
    eventId: alvo.eventId,
    title: alvo.title,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
  });
  if (!ok) return null;

  updateAgentEvent(db, alvo.eventId, input.startsAt, input.endsAt);
  log.info("compromisso remarcado", {
    titulo: alvo.title,
    de: alvo.startsAt,
    para: input.startsAt,
  });
  return alvo.eventId;
}

/** Hoje é tal dia, tanto da hora — o agente não tem relógio próprio. */
function dateContext(now = new Date()): string {
  return (
    `Hoje é ${now.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}, ` +
    `${now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.`
  );
}

/**
 * Etapa 2 do pipeline: responde levando a agenda em conta.
 *
 * Dois caminhos. O rápido lê o espelho local e responde em ~3s sem ferramenta
 * nenhuma — é o que roda quando alguém pergunta de horário, que é justamente a
 * hora em que a demora incomoda mais. O ao vivo consulta o connector e custa
 * ~14s; fica reservado para quando o espelho está velho demais para confiar.
 *
 * Se qualquer coisa falhar, quem chama continua com a resposta da etapa 1 — a
 * agenda melhora a resposta, não é pré-requisito dela.
 */
export async function replyWithCalendar(
  db: DatabaseSync,
  input: SchedulerInput,
): Promise<SchedulerResult | null> {
  const rules = getSchedulingRules(db);
  if (!rules.enabled) return null;

  const sincronizado = lastSync(db);
  const idade = sincronizado
    ? Date.now() - new Date(sincronizado).getTime()
    : Number.POSITIVE_INFINITY;

  if (idade > MIRROR_MAX_AGE_MS) {
    log.info("espelho da agenda velho, consultando ao vivo", {
      minutos: Number.isFinite(idade) ? Math.round(idade / 60_000) : null,
    });
    return replyLive(db, input);
  }

  const rapido = await replyFromMirror(db, input);
  // Espelho falhou por algum motivo: a consulta ao vivo ainda responde.
  if (!rapido) return replyLive(db, input);
  return rapido;
}

/** Responde pelo espelho local; agenda a criação do evento quando cabível. */
async function replyFromMirror(
  db: DatabaseSync,
  input: SchedulerInput,
): Promise<SchedulerResult | null> {
  const started = performance.now();
  const rules = getSchedulingRules(db);

  const meus = agentEventsFor(db, input.chatJid);

  const parts: string[] = [];
  if (input.styleCard) parts.push(`## Como o Lucas escreve\n\n${input.styleCard}`);
  if (input.personaNote)
    parts.push(`## Instrução para esta conversa\n\n${input.personaNote}`);
  const lista = describeAgentEvents(meus);
  if (lista) parts.push(lista);
  parts.push(`## Horários livres do Lucas\n\n${describeAvailability(db, rules)}`);
  parts.push(`## Conversa com ${input.chatName}\n\n${input.conversation}`);
  parts.push("Escreva a resposta do Lucas à última mensagem.");

  const response = query({
    prompt: parts.join("\n\n"),
    options: {
      model: config.model,
      systemPrompt: `${buildSchedulerFastSystem(input.identity)}\n\n${dateContext()}\n\n## Regras de agendamento do Lucas\n\n${describeRules(rules)}`,
      // Nada de settingSources nem MCP: o custo dos ~10k tokens de contexto do
      // connector é exatamente o que este caminho existe para evitar.
      settingSources: [],
      allowedTools: [],
      disallowedTools: FORBIDDEN_TOOLS,
      thinking: { type: "disabled" },
      outputFormat: { type: "json_schema", schema: FAST_SCHEMA },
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
      stage: "scheduler",
      model: config.model,
      chatJid: input.chatJid,
      tokens: { inputTokens, outputTokens },
      latencyMs: performance.now() - started,
      ok,
      error: ok ? null : message.subtype,
      costUsd: message.total_cost_usd,
    });

    if (!ok) return null;

    const raw = message.structured_output as Record<string, unknown> | undefined;
    const reply = String(raw?.["reply"] ?? "").trim();
    if (reply === "") return null;

    const settled = raw?.["settled"] === true;
    const inicio = String(raw?.["event_start"] ?? "").trim();
    const fim = String(raw?.["event_end"] ?? "").trim();

    // Remarque vem antes de criar: quando a pessoa está mudando o horário de
    // algo que já foi marcado, criar um evento novo deixaria os dois na agenda.
    const ref = Number(raw?.["reschedule_ref"] ?? 0);
    let remarcado: string | null = null;
    if (rules.autoCreate && ref > 0) {
      remarcado = await aplicarRemarque(db, {
        chatJid: input.chatJid,
        events: meus,
        ref,
        startsAt: inicio,
        endsAt: fim,
      });
    }

    // A resposta já pode sair; registrar na agenda leva os ~14s do connector e
    // não precisa segurar a mensagem. Erro aqui vira log, não deixa a pessoa
    // sem resposta.
    let eventCreated = false;
    if (rules.autoCreate && !remarcado && settled && inicio !== "" && fim !== "") {
      eventCreated = true;
      void createEventLive(db, {
        chatJid: input.chatJid,
        title: String(raw?.["event_title"] ?? "").trim() || "Compromisso",
        startsAt: inicio,
        endsAt: fim,
      }).catch((err: unknown) => {
        log.error("falha ao criar evento na agenda", { err: String(err) });
      });
    }

    log.info("agenda respondida pelo espelho", {
      ms: Math.round(performance.now() - started),
      settled,
    });

    return {
      reply,
      checkedCalendar: true,
      eventCreated,
      notes: String(raw?.["notes"] ?? "").trim(),
      turns: message.num_turns,
      costUsd: message.total_cost_usd ?? 0,
      viaMirror: true,
    };
  }

  return null;
}

/**
 * Cria o evento na agenda de verdade, depois que a resposta já saiu.
 *
 * Roda solto porque ninguém está esperando: a pessoa já recebeu a confirmação,
 * e o que falta é o registro. Só a ferramenta de criar entra na lista.
 */
async function createEventLive(
  db: DatabaseSync,
  event: { chatJid: string; title: string; startsAt: string; endsAt: string },
): Promise<void> {
  const started = performance.now();
  const local = hasCalendar();

  const response = query({
    prompt:
      `Crie na minha agenda principal o evento "${event.title}", ` +
      `de ${event.startsAt} até ${event.endsAt}. Não crie mais nada além disso.\n\n` +
      `Depois de criar, devolva em event_id o identificador que a ferramenta ` +
      `retornou, copiado exatamente. Se ela não retornar id, deixe vazio.`,
    options: {
      model: config.model,
      systemPrompt:
        "Você registra um único evento na agenda, exatamente como descrito. Não invente participantes, local nem descrição.",
      settingSources: ["user"],
      ...(local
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
      allowedTools: CREATE_TOOLS,
      disallowedTools: FORBIDDEN_TOOLS,
      thinking: { type: "disabled" },
      outputFormat: { type: "json_schema", schema: CREATE_SCHEMA },
      maxTurns: 4,
    },
  });

  for await (const message of response) {
    if (message.type !== "result") continue;
    const ok = message.subtype === "success";
    recordUsage(db, {
      stage: "scheduler",
      model: config.model,
      chatJid: event.chatJid,
      tokens: { inputTokens: 0, outputTokens: 0 },
      latencyMs: performance.now() - started,
      ok,
      error: ok ? null : message.subtype,
      costUsd: message.total_cost_usd,
    });
    // A procedência só é gravada com id em mãos. Sem id o evento existe na
    // agenda mas fica fora daqui — e portanto não é remarcável pelo agente.
    // Falha fechada: o pior caso é o Lucas remarcar à mão.
    const raw = ok
      ? (message.structured_output as Record<string, unknown> | undefined)
      : undefined;
    const eventId = String(raw?.["event_id"] ?? "").trim();
    if (raw?.["created"] === true && eventId !== "") {
      recordAgentEvent(db, {
        eventId,
        chatJid: event.chatJid,
        title: event.title,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
      });
    }

    log[ok ? "info" : "warn"]("evento registrado na agenda", {
      titulo: event.title,
      inicio: event.startsAt,
      ok,
      remarcavel: eventId !== "",
      ms: Math.round(performance.now() - started),
    });
    return;
  }
}

/**
 * Altera o horário de UM evento, identificado pelo id.
 *
 * Espelha `createEventLive`: chamada isolada, prompt de uma frase, uma
 * ferramenta só e nenhuma conversa por perto. O agente que fala com as pessoas
 * nunca tem acesso a isto — ele só pede, e quem decide se pode é o daemon.
 */
async function updateEventLive(
  db: DatabaseSync,
  event: {
    chatJid: string;
    eventId: string;
    title: string;
    startsAt: string;
    endsAt: string;
  },
): Promise<boolean> {
  const started = performance.now();
  const local = hasCalendar();

  const response = query({
    prompt:
      `Altere o evento de id "${event.eventId}" na minha agenda principal ` +
      `para começar em ${event.startsAt} e terminar em ${event.endsAt}. ` +
      `Não altere o título, os participantes nem qualquer outro campo. ` +
      `Não crie evento novo, não apague nada, e não toque em nenhum outro evento.`,
    options: {
      model: config.model,
      systemPrompt:
        "Você altera o horário de um único evento já existente, identificado pelo id que recebeu. Não crie, não apague, não mexa em mais nada.",
      settingSources: ["user"],
      ...(local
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
      allowedTools: UPDATE_TOOLS,
      disallowedTools: FORBIDDEN_TOOLS,
      thinking: { type: "disabled" },
      maxTurns: 4,
    },
  });

  for await (const message of response) {
    if (message.type !== "result") continue;
    const ok = message.subtype === "success";
    recordUsage(db, {
      stage: "scheduler",
      model: config.model,
      chatJid: event.chatJid,
      tokens: { inputTokens: 0, outputTokens: 0 },
      latencyMs: performance.now() - started,
      ok,
      error: ok ? null : message.subtype,
      costUsd: message.total_cost_usd,
    });
    log[ok ? "info" : "warn"]("evento alterado na agenda", {
      evento: event.eventId.slice(0, 12),
      novoInicio: event.startsAt,
      ok,
    });
    return ok;
  }
  return false;
}

/** Caminho ao vivo: consulta o connector. Mais lento, mais fresco. */
async function replyLive(
  db: DatabaseSync,
  input: SchedulerInput,
): Promise<SchedulerResult | null> {
  // Sem MCP local configurado, ainda vale tentar: o connector do claude.ai
  // pode estar conectado, e é o caminho mais provável.
  const local = hasCalendar();

  const rules = getSchedulingRules(db);
  const started = performance.now();

  const meus = agentEventsFor(db, input.chatJid);

  const parts: string[] = [];
  if (input.styleCard) parts.push(`## Como o Lucas escreve\n\n${input.styleCard}`);
  if (input.personaNote)
    parts.push(`## Instrução para esta conversa\n\n${input.personaNote}`);
  const lista = describeAgentEvents(meus);
  if (lista) parts.push(lista);
  parts.push(`## Conversa com ${input.chatName}\n\n${input.conversation}`);
  parts.push(
    "Consulte a agenda e escreva a resposta do Lucas à última mensagem.",
  );

  const response = query({
    prompt: parts.join("\n\n"),
    options: {
      model: config.model,
      // String pura substitui o system prompt do Claude Code por inteiro —
      // este agente não é um assistente de código.
      systemPrompt: `${buildSchedulerSystem(input.identity)}\n\n${dateContext()}\n\n## Regras de agendamento do Lucas\n\n${describeRules(rules)}`,
      // Carregar as configurações do usuário é o que traz os connectors do
      // claude.ai — inclusive o Google Calendar que o Lucas já autorizou.
      // Custa ~10k tokens de contexto contra ~500 do classificador, e por isso
      // só esta etapa paga o preço: ela roda apenas quando há agendamento.
      settingSources: ["user"],
      ...(local
        ? {
            mcpServers: {
              calendar: {
                type: "stdio",
                command: config.calendarMcpCommand,
                args: config.calendarMcpArgs,
                env: config.calendarMcpEnv,
              },
            },
          }
        : {}),
      // Criar evento não é só instrução de prompt: quando o Lucas não
      // autorizou, a ferramenta nem entra na lista. Regra que depende só do
      // texto do prompt é sugestão; ausência da ferramenta é garantia.
      allowedTools: rules.autoCreate
        ? ALLOWED_TOOLS
        : ALLOWED_TOOLS.filter((t) => !/create|update/.test(t)),
      disallowedTools: FORBIDDEN_TOOLS,
      // Mesma razão do classificador: o raciocínio estendido do harness
      // multiplicava a latência sem melhorar a resposta.
      thinking: { type: "disabled" },
      outputFormat: { type: "json_schema", schema: REPLY_SCHEMA },
      maxTurns: 8,
    },
  });

  for await (const message of response) {
    if (message.type !== "result") continue;

    // `modelUsage` cobre o loop principal e qualquer chamada interna; é o campo
    // que o SDK indica para contabilidade, e `usage` sozinho subestimaria.
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    for (const usage of Object.values(message.modelUsage ?? {})) {
      const u = usage as Record<string, unknown>;
      inputTokens += Number(u["inputTokens"] ?? 0);
      outputTokens += Number(u["outputTokens"] ?? 0);
      cacheReadTokens += Number(u["cacheReadInputTokens"] ?? 0);
      cacheWriteTokens += Number(u["cacheCreationInputTokens"] ?? 0);
    }

    const ok = message.subtype === "success";
    recordUsage(db, {
      stage: "scheduler",
      model: config.model,
      chatJid: input.chatJid,
      tokens: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
      latencyMs: performance.now() - started,
      ok,
      error: ok ? null : message.subtype,
      // O SDK já apura o custo, incluindo chamadas internas — mais fiel que
      // recalcular a partir dos tokens agregados.
      costUsd: message.total_cost_usd,
    });

    if (!ok) {
      log.warn("agente de agenda terminou sem sucesso", {
        subtype: message.subtype,
      });
      return null;
    }

    const raw = message.structured_output as Record<string, unknown> | undefined;
    const reply = String(raw?.["reply"] ?? "").trim();

    if (reply === "") {
      log.warn("agente de agenda devolveu resposta vazia");
      return null;
    }

    // Mesmo aqui, onde o agente tem a ferramenta de criar, alterar continua
    // passando pelo daemon: ele pede pelo número da lista e a procedência é
    // conferida no banco antes de qualquer escrita.
    const ref = Number(raw?.["reschedule_ref"] ?? 0);
    let remarcado: string | null = null;
    if (rules.autoCreate && ref > 0) {
      remarcado = await aplicarRemarque(db, {
        chatJid: input.chatJid,
        events: meus,
        ref,
        startsAt: String(raw?.["event_start"] ?? "").trim(),
        endsAt: String(raw?.["event_end"] ?? "").trim(),
      });
    }

    return {
      reply,
      checkedCalendar: raw?.["checked_calendar"] === true,
      eventCreated: raw?.["event_created"] === true || remarcado !== null,
      notes: String(raw?.["notes"] ?? "").trim(),
      turns: message.num_turns,
      costUsd: message.total_cost_usd ?? 0,
      viaMirror: false,
    };
  }

  log.warn("agente de agenda encerrou sem mensagem de resultado");
  return null;
}
