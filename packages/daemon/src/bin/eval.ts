/**
 * Harness de avaliação.
 *
 * Roda o classificador contra conversas reais do histórico e grava os rascunhos
 * para julgamento na UI (/avaliacao). Nada é enviado — o WhatsApp não é tocado.
 *
 * É o instrumento da Fase 2: em vez de "li uns rascunhos e achei bom", produz
 * uma taxa de aprovação medida, comparável entre versões do prompt.
 *
 * Uso: pnpm eval [quantidade]
 */
import {
  openBridgeDb,
  listChats,
  readRecentMessages,
  readRecentMessagesMulti,
} from "@zelo/core/bridge";
import { aliasesFor, canonicalJid, resolveName } from "@zelo/core/contacts";
import { resolveAgent } from "@zelo/core/agents";
import { insertEvalResult, listEvalResults } from "@zelo/core/eval";
import { getStyleProfile, listContactMemory, getChatRule, openZeloDb } from "@zelo/core/store";
import { isGroup } from "@zelo/core/types";
import { classify } from "../classifier.ts";
import { formatConversation } from "../prompts.ts";
import { log, shortJid } from "../log.ts";

const sampleSize = Number.parseInt(process.argv[2] ?? "20", 10) || 20;

const zeloDb = openZeloDb();
const bridgeDb = openBridgeDb();

const runId = `run-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const styleCard = getStyleProfile(zeloDb)?.card ?? null;

if (!styleCard) {
  log.warn(
    "sem perfil de tom — os rascunhos vão soar genéricos. Rode `pnpm style` antes para uma avaliação representativa.",
  );
}

/**
 * Escolhe conversas cuja última mensagem NÃO é do Lucas: só nessas existe algo
 * a responder. Avaliar conversas que ele já respondeu mediria o agente contra
 * uma situação que nunca aconteceria em produção.
 */
const candidates = listChats(bridgeDb, 200).filter((chat) => {
  const recent = readRecentMessages(bridgeDb, chat.jid, 1);
  const last = recent[0];
  return last !== undefined && !last.isFromMe && last.content.trim() !== "";
});

if (candidates.length === 0) {
  log.error(
    "nenhuma conversa elegível encontrada — o histórico ainda não sincronizou?",
  );
  process.exit(1);
}

const selected = candidates.slice(0, sampleSize);
log.info(`avaliando ${selected.length} conversas`, { run: runId });

let done = 0;
for (const chat of selected) {
  const chatName = resolveName(chat.jid, chat.name);
  try {
    const messages = readRecentMessagesMulti(bridgeDb, aliasesFor(chat.jid), 30);
    if (messages.length === 0) continue;

    const conversation = formatConversation(messages, chatName);
    const rule = getChatRule(zeloDb, chat.jid);

    const result = await classify(zeloDb, {
      chatName,
      chatJid: chat.jid,
      conversation,
      styleCard,
      contactMemory: listContactMemory(zeloDb, canonicalJid(chat.jid)),
      personaNote: rule?.personaNote ?? null,
      // O agente inteiro, e não só as instruções: a avaliação precisa medir a
      // resposta que sairia de verdade, com a identidade e a voz da conversa.
      agent: resolveAgent(zeloDb, rule?.agentId ?? null),
    });

    insertEvalResult(zeloDb, {
      runId,
      chatJid: chat.jid,
      chatName,
      conversation,
      reply: result.reply,
      category: result.category,
      confidence: result.confidence,
      reasoning: result.reasoning,
    });

    done++;
    log.info(`${done}/${selected.length}`, {
      chat: chatName.slice(0, 24),
      tipo: isGroup(chat.jid) ? "grupo" : "1:1",
      cat: result.category,
      conf: result.confidence.toFixed(2),
    });
  } catch (err) {
    log.error("falha ao avaliar", {
      chat: chatName.slice(0, 24),
      erro: String(err).slice(0, 160),
    });
  }
}

const results = listEvalResults(zeloDb, runId);
const withReply = results.filter((r) => r.reply !== "").length;
const avgConfidence =
  results.length === 0
    ? 0
    : results.reduce((sum, r) => sum + (r.confidence ?? 0), 0) / results.length;

console.log(`
Rodada concluída: ${runId}

  conversas avaliadas ... ${results.length}
  com resposta .......... ${withReply}
  confiança média ....... ${(avgConfidence * 100).toFixed(0)}%

Julgue os rascunhos em http://localhost:3000/avaliacao
A taxa de aprovação aparece lá conforme você decide.
`);

zeloDb.close();
bridgeDb.close();
