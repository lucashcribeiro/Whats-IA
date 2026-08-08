import type { DatabaseSync } from "node:sqlite";
import {
  readChat,
  readMessagesAfter,
  readRecentMessagesMulti,
} from "@zelo/core/bridge";
import { aliasesFor, canonicalJid, resolveName } from "@zelo/core/contacts";
import { resolveAgent } from "@zelo/core/agents";
import {
  activeStyleCard,
  addContactMemory,
  enqueueDraft,
  getChatRule,
  getCursor,
  getSettings,
  listContactMemory,
  resolveMode,
  setCursor,
  today,
  upsertTriage,
  blockedTypes,
} from "@zelo/core/store";
import type { BridgeMessage } from "@zelo/core/types";
import { classify } from "./classifier.ts";
import { replyWithCalendar } from "./scheduler.ts";
import { transcribeAudio } from "./transcribe.ts";
import { formatConversation } from "./prompts.ts";
import { openPromisesFor, resolvePromise } from "@zelo/core/promises";
import { TIPOS, verificar } from "@zelo/core/redact";
import { activeBlocks } from "@zelo/core/blocks";
import { log, shortJid } from "./log.ts";
import { isSystemChat } from "@zelo/core/types";

/** Chats com mensagem nova aguardando o silêncio do debounce. */
type Pending = {
  lastSeenMs: number;
  triggerMessageId: string;
  hasAudio: boolean;
};

export type WatcherState = {
  pending: Map<string, Pending>;
  /** Chats sendo processados agora, para não disparar duas vezes em paralelo. */
  inFlight: Set<string>;
  styleCard: string | null;
};

export function createWatcherState(styleCard: string | null): WatcherState {
  return { pending: new Map(), inFlight: new Set(), styleCard };
}

/**
 * Consome mensagens novas e marca os chats afetados como pendentes.
 *
 * O cursor avança por TODAS as mensagens lidas, inclusive as próprias e as de
 * chats desligados — o cursor rastreia o que já foi visto, não o que foi
 * respondido. Confundir os dois faria o daemon reprocessar o mesmo bloco para
 * sempre.
 */
export function collectNewMessages(
  zeloDb: DatabaseSync,
  bridgeDb: DatabaseSync,
  state: WatcherState,
): number {
  const cursor = getCursor(zeloDb);
  const messages = readMessagesAfter(bridgeDb, cursor);
  if (messages.length === 0) return 0;

  let maxRowid = cursor;
  for (const msg of messages) {
    maxRowid = Math.max(maxRowid, msg.rowid);

    // Status, canais e avisos do sistema: o cursor avança para não reprocessar,
    // mas nada mais acontece. Um story de contato não é conversa, e responder
    // ali vira mensagem privada para quem publicou.
    if (isSystemChat(msg.chatJid)) continue;

    // Mensagem própria não pede resposta, mas cancela um debounce em curso:
    // se o Lucas já respondeu do celular, o agente não deve responder também.
    if (msg.isFromMe) {
      state.pending.delete(msg.chatJid);
      continue;
    }

    const existing = state.pending.get(msg.chatJid);
    state.pending.set(msg.chatJid, {
      lastSeenMs: Date.now(),
      triggerMessageId: msg.id,
      hasAudio: (existing?.hasAudio ?? false) || msg.mediaType === "audio",
    });
  }

  setCursor(zeloDb, maxRowid);
  return messages.length;
}

/** Chats cujo debounce já venceu. */
function readyChats(state: WatcherState, debounceMs: number): string[] {
  const now = Date.now();
  const ready: string[] = [];
  for (const [jid, pending] of state.pending) {
    if (state.inFlight.has(jid)) continue;
    if (now - pending.lastSeenMs >= debounceMs) ready.push(jid);
  }
  return ready;
}

/**
 * Enriquece a conversa com a transcrição do último áudio, quando há whisper.
 *
 * Sem isso o agente responde a um áudio sem saber o que foi dito — e, como o
 * sistema está configurado para sempre responder, responderia com confiança a
 * algo que não leu.
 */
async function withTranscription(
  messages: BridgeMessage[],
): Promise<BridgeMessage[]> {
  const last = messages[messages.length - 1];
  if (!last || last.mediaType !== "audio" || last.isFromMe) return messages;

  const text = await transcribeAudio(last.id, last.chatJid);
  if (!text) return messages;

  return messages.map((m) =>
    m === last ? { ...m, content: `[áudio transcrito] ${text}` } : m,
  );
}

async function processChat(
  zeloDb: DatabaseSync,
  bridgeDb: DatabaseSync,
  state: WatcherState,
  chatJid: string,
): Promise<void> {
  const pending = state.pending.get(chatJid);
  if (!pending) return;

  state.pending.delete(chatJid);
  state.inFlight.add(chatJid);

  try {
    const settings = getSettings(zeloDb);
    if (settings.killSwitch) return;

    const rule = getChatRule(zeloDb, chatJid);
    const mode = resolveMode(settings, chatJid, rule);

    // Conversa ignorada sai ANTES de qualquer coisa custar.
    //
    // A diferença entre isto e o `mode === "off"` lá embaixo é a conta: aquele
    // desvia depois de o modelo já ter lido a conversa e cobrado por isso.
    // Medido em 30 dias, 47 conversas eram lidas e nunca respondidas, e isso
    // era 56% do gasto. O cursor já avançou, então elas também não voltam.
    if (mode === "ignorar") return;

    const chat = readChat(bridgeDb, chatJid);
    const chatName = resolveName(chatJid, chat?.name);

    // A conversa pode estar partida entre o telefone e o LID da mesma pessoa.
    const raw = readRecentMessagesMulti(bridgeDb, aliasesFor(chatJid), 30);
    if (raw.length === 0) return;

    const messages = pending.hasAudio ? await withTranscription(raw) : raw;
    const conversation = formatConversation(messages, chatName);

    // O agente da conversa, ou o padrão quando ela não escolheu nenhum.
    const agent = resolveAgent(zeloDb, rule?.agentId ?? null);
    // A memória é lida pela chave canônica para não se dividir entre o telefone
    // e o LID da mesma pessoa.
    const memory = listContactMemory(zeloDb, canonicalJid(chatJid));

    // O que o agente já deve nesta conversa, pela chave canônica — telefone e
    // LID da mesma pessoa compartilham as pendências.
    const pendencias = openPromisesFor(zeloDb, canonicalJid(chatJid)).map((p) => ({
      id: p.id,
      what: p.what,
    }));

    const result = await classify(zeloDb, {
      chatName,
      chatJid,
      conversation,
      // Relido a cada mensagem: trocar entre perfil completo e condensado na
      // interface passa a valer na resposta seguinte, sem reiniciar o daemon.
      styleCard: activeStyleCard(zeloDb) ?? state.styleCard,
      contactMemory: memory,
      personaNote: rule?.personaNote ?? null,
      agent,
      openPromises: pendencias,
      somenteLeitura: mode === "off",
    });

    // Pendências que a conversa mostrou terem sido cumpridas. Fecha antes de
    // enfileirar a resposta: se o Thiago avisou que recebeu, a cobrança some da
    // tela na mesma rodada em que a mensagem dele foi lida.
    for (const id of result.promisesKept) {
      if (!pendencias.some((p) => p.id === id)) continue;
      resolvePromise(zeloDb, id, "cumprida");
      log.info("promessa cumprida", { chat: shortJid(chatJid), id });
    }

    // Memória da conversa, escrita na chave canônica para que telefone e LID
    // da mesma pessoa compartilhem o que foi aprendido. A comparação em minúsculas
    // evita acumular o mesmo fato com grafias diferentes a cada mensagem.
    if (result.newFacts.length > 0) {
      const conhecidos = new Set(memory.map((f) => f.toLowerCase()));
      for (const fato of result.newFacts) {
        if (conhecidos.has(fato.toLowerCase())) continue;
        addContactMemory(zeloDb, canonicalJid(chatJid), fato);
        conhecidos.add(fato.toLowerCase());
        log.info("aprendeu", { chat: shortJid(chatJid), fato: fato.slice(0, 60) });
      }
    }

    upsertTriage(zeloDb, {
      chatJid,
      day: today(),
      category: result.category,
      summary: result.summary,
      needsYou: result.needsYou,
    });

    // Chat desligado: a triagem acima já foi gravada, mas nenhum rascunho é
    // produzido. Ler é sempre permitido; responder é que exige autorização.
    if (mode === "off") {
      log.info("triado (chat desligado)", {
        chat: shortJid(chatJid),
        cat: result.category,
      });
      return;
    }

    if (result.reply === "") {
      log.info("sem resposta a dar", {
        chat: shortJid(chatJid),
        cat: result.category,
      });
      return;
    }

    // A segunda chamada só se justifica quando o classificador não tinha a
    // disponibilidade em mãos — espelho velho ou agendamento desligado. Com ele
    // fresco, a resposta acima já saiu com os horários reais e chamar de novo
    // custaria ~11s para chegar à mesma coisa.
    let reply = result.reply;
    if (result.needsCalendar && !result.calendarInline) {
      const scheduled = await replyWithCalendar(zeloDb, {
        chatJid,
        chatName,
        conversation,
        // Persona de voz própria não recebe o perfil de tom, aqui igual na
        // etapa 1 — senão a Alice escreveria como a Alice ao classificar e
        // como o Lucas ao confirmar um horário.
        styleCard:
          agent?.usesStyleCard === false
            ? null
            : (activeStyleCard(zeloDb) ?? state.styleCard),
        personaNote: rule?.personaNote ?? null,
        identity: {
          speaksAs: agent?.speaksAs ?? "lucas",
          personaName: agent?.personaName ?? "",
          personaBrief: agent?.personaBrief ?? "",
        },
      });
      if (scheduled) {
        reply = scheduled.reply;
        log.info("resposta com agenda", {
          chat: shortJid(chatJid),
          consultou: scheduled.checkedCalendar,
          criouEvento: scheduled.eventCreated,
          turnos: scheduled.turns,
          nota: scheduled.notes.slice(0, 70),
        });
      }
    }

    // Última barreira antes de a mensagem virar rascunho.
    //
    // A regra no prompt é instrução, e instrução um modelo pode não seguir. Esta
    // verificação roda no texto pronto: se ele contém dado pessoal do Lucas, ou
    // afirma algo sobre a vida dele, a mensagem não é enfileirada — a conversa
    // fica marcada para ele responder pessoalmente.
    const check = verificar(reply, blockedTypes(zeloDb, TIPOS), activeBlocks(zeloDb));
    if (!check.seguro) {
      upsertTriage(zeloDb, {
        chatJid,
        day: today(),
        category: result.category,
        summary: `${result.summary} — resposta barrada: ${check.motivo}`,
        needsYou: true,
      });
      log.warn("resposta barrada por dado pessoal", {
        chat: shortJid(chatJid),
        motivo: check.motivo,
        achados: check.achados.map((a) => a.tipo).join(", "),
      });
      return;
    }

    // Limiar de confiança do agente.
    //
    // Fica aqui, e não no prompt, pelo mesmo motivo do redact logo acima: uma
    // instrução de "não responda se estiver inseguro" o modelo pode não seguir,
    // e é justamente quando ele está inseguro que ele segue pior. Um `if` sobre
    // o número que ele mesmo devolveu não tem essa fraqueza.
    //
    // A conversa não some: fica marcada para o Lucas ver, com a confiança na
    // linha do resumo para ele julgar se o limiar está no lugar certo.
    const limiar = agent?.minConfidence ?? 0;
    if (limiar > 0 && result.confidence < limiar) {
      upsertTriage(zeloDb, {
        chatJid,
        day: today(),
        category: result.category,
        summary: `${result.summary} — resposta retida: confiança ${result.confidence.toFixed(2)} abaixo de ${limiar.toFixed(2)}`,
        needsYou: true,
      });
      log.info("resposta retida por confiança baixa", {
        chat: shortJid(chatJid),
        confianca: result.confidence,
        limiar,
        agente: agent?.name ?? "-",
      });
      return;
    }

    // A pessoa continuou escrevendo enquanto o agente pensava.
    //
    // Gerar leva ~10s, e nesse intervalo chega uma mensagem em cerca de um caso
    // em cinco. Enfileirar agora seria responder a meio pensamento; refazer
    // custa uma geração jogada fora, mas nenhum segundo a mais — a espera já
    // estava acontecendo de qualquer forma. É o que permite manter o silêncio
    // curto sem responder no meio da frase.
    if (state.pending.has(chatJid)) {
      log.info("chegou mensagem nova enquanto pensava, refazendo", {
        chat: shortJid(chatJid),
      });
      return;
    }

    const id = enqueueDraft(zeloDb, {
      chatJid,
      triggerMessageId: pending.triggerMessageId,
      draft: reply,
      confidence: result.confidence,
      reasoning: result.reasoning,
      delaySeconds: settings.sendDelaySeconds,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      // Fica guardada no rascunho e só vira pendência quando o envio confirma.
      promiseWhat: result.promise?.what ?? null,
      promiseWhen: result.promise?.when ?? null,
    });

    log.info(settings.sendingEnabled ? "rascunho na fila" : "rascunho (envio desligado)", {
      id,
      chat: shortJid(chatJid),
      cat: result.category,
      agente: agent?.name ?? "—",
      conf: result.confidence.toFixed(2),
      texto: reply.slice(0, 60),
    });
  } catch (err) {
    log.error("falha ao processar chat", {
      chat: shortJid(chatJid),
      erro: String(err).slice(0, 200),
    });
  } finally {
    state.inFlight.delete(chatJid);
  }
}

/** Processa todos os chats cujo debounce venceu, em paralelo. */
export async function processPending(
  zeloDb: DatabaseSync,
  bridgeDb: DatabaseSync,
  state: WatcherState,
): Promise<void> {
  // Lido a cada rodada: mudar o ritmo na interface passa a valer na hora,
  // sem reiniciar o daemon.
  const ready = readyChats(state, getSettings(zeloDb).debounceMs);
  if (ready.length === 0) return;
  await Promise.all(
    ready.map((jid) => processChat(zeloDb, bridgeDb, state, jid)),
  );
}
