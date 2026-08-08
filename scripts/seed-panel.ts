/**
 * Popula um zelo.db de demonstração com triagem, fila e histórico de uso.
 *
 * Existe para conferir o painel inteiro — inclusive os gráficos de custo e a
 * tabela de calibração — sem gastar chamadas de API nem esperar dias de uso
 * real acumularem.
 *
 * Uso: ZELO_DB=data/demo-zelo.db pnpm demo:panel
 */
import { config } from "@zelo/core/config";
import {
  enqueueDraft,
  markSent,
  cancelDraft,
  openZeloDb,
  setChatRule,
  setSetting,
  setStyleProfile,
  today,
  upsertTriage,
} from "@zelo/core/store";
import { recordUsage } from "@zelo/core/usage";
import { insertEvalResult } from "@zelo/core/eval";
import type { TriageCategory } from "@zelo/core/types";

if (!config.zeloDbPath.includes("demo")) {
  console.error(
    `Recusando escrever em ${config.zeloDbPath}.\n` +
      "Este script inventa dados; aponte ZELO_DB para um banco de demonstração:\n" +
      "  ZELO_DB=data/demo-zelo.db pnpm demo:panel",
  );
  process.exit(1);
}

const db = openZeloDb();

const CHATS: { jid: string; nome: string; cat: TriageCategory; resumo: string; needsYou: boolean }[] = [
  { jid: "5511988887777@s.whatsapp.net", nome: "Marina Costa", cat: "compromisso", resumo: "Quer atendimento quinta de manhã; orçamento precisa fechar até sexta.", needsYou: true },
  { jid: "5511944443333@s.whatsapp.net", nome: "João Locação", cat: "urgente", resumo: "Aluguel venceu ontem, cobrando regularização hoje.", needsYou: true },
  { jid: "5511966665555@s.whatsapp.net", nome: "Dr. Almeida", cat: "compromisso", resumo: "Remarcou para dia 14 às 16h e aguarda confirmação.", needsYou: true },
  { jid: "5511977776666@s.whatsapp.net", nome: "Pedro (irmão)", cat: "aguardando_voce", resumo: "Perguntou se você leva a sobremesa domingo.", needsYou: false },
  { jid: "120363111222333444@g.us", nome: "Churrasco do Sábado", cat: "aguardando_voce", resumo: "Perguntaram se você leva o carvão.", needsYou: false },
  { jid: "5511955554444@s.whatsapp.net", nome: "Camila", cat: "social", resumo: "Papo descontraído, mandou um áudio.", needsYou: false },
  { jid: "5511933332222@s.whatsapp.net", nome: "Ana RH", cat: "social", resumo: "Confirmou o recebimento da documentação.", needsYou: false },
  { jid: "5511922221111@s.whatsapp.net", nome: "Promoções Loja X", cat: "ignoravel", resumo: "Spam promocional.", needsYou: false },
];

for (const chat of CHATS) {
  upsertTriage(db, {
    chatJid: chat.jid,
    day: today(),
    category: chat.cat,
    summary: chat.resumo,
    needsYou: chat.needsYou,
  });
}

setChatRule(db, "5511977776666@s.whatsapp.net", "auto", "meu irmão, pode ser bem informal");
setChatRule(db, "5511944443333@s.whatsapp.net", "off");

setStyleProfile(
  db,
  `Escreve em minúsculas quase sempre, mensagens curtas de uma ou duas linhas.
Abre com "opa" ou "eita"; encerra com "qualquer coisa me chama".
Usa "kkkk" para descontrair e raramente emoji.
Quando não pode responder na hora, promete retorno com prazo ("te falo ainda hoje").
Nunca usa linguagem corporativa nem ponto final em mensagem curta.`,
  312,
);

// --- fila: um enviado, um cancelado, dois aguardando
const enviado = enqueueDraft(db, {
  chatJid: "5511933332222@s.whatsapp.net",
  triggerMessageId: "demo-1",
  draft: "imagina Ana, qualquer coisa me chama",
  confidence: 0.93,
  reasoning: "Encerramento cordial, sem compromisso assumido.",
  delaySeconds: 0,
});
markSent(db, enviado);

const cancelado = enqueueDraft(db, {
  chatJid: "5511944443333@s.whatsapp.net",
  triggerMessageId: "demo-2",
  draft: "opa João, pago ainda hoje sem falta",
  confidence: 0.81,
  reasoning: "Confirmação de pagamento.",
  delaySeconds: 0,
});
cancelDraft(db, cancelado);

enqueueDraft(db, {
  chatJid: "5511977776666@s.whatsapp.net",
  triggerMessageId: "demo-3",
  draft: "levo sim, pode deixar. meio dia então",
  confidence: 0.88,
  reasoning: "Compromisso informal já combinado na conversa.",
  delaySeconds: 45,
});

enqueueDraft(db, {
  chatJid: "120363111222333444@g.us",
  triggerMessageId: "demo-4",
  draft: "levo o carvão sim",
  confidence: 0.54,
  reasoning: "Grupo, contexto parcial — não sei se já combinaram outra coisa.",
  delaySeconds: 90,
});

// --- histórico de uso, 14 dias com volume variável
let day = new Date();
day.setDate(day.getDate() - 13);

for (let d = 0; d < 14; d++) {
  const dayStr = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  const calls = 8 + ((d * 7) % 22);

  for (let i = 0; i < calls; i++) {
    const inputTokens = 1600 + ((i * 137) % 1200);
    const outputTokens = 90 + ((i * 31) % 130);
    const isScheduler = i % 9 === 0;
    const failed = d === 9 && i % 11 === 0;

    db.prepare(
      `INSERT INTO llm_usage
         (stage, model, chat_jid, input_tokens, output_tokens,
          cache_read_tokens, cache_write_tokens, cost_usd, latency_ms, ok, error, day, created_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)`,
    ).run(
      isScheduler ? "scheduler" : "classifier",
      config.model,
      CHATS[i % CHATS.length]!.jid,
      failed ? 0 : inputTokens,
      failed ? 0 : outputTokens,
      failed ? 0 : (inputTokens * 1.0 + outputTokens * 5.0) / 1_000_000,
      isScheduler ? 4200 + ((i * 91) % 3000) : 900 + ((i * 53) % 1400),
      failed ? 0 : 1,
      failed ? "429 rate_limit_error" : null,
      dayStr,
      new Date(day.getTime() + i * 900_000).toISOString(),
    );
  }
  day.setDate(day.getDate() + 1);
}

// --- rascunhos já julgados, para a página de avaliação ter histórico
const runId = "run-demo";
const EVALS = [
  { chat: "Marina Costa", reply: "opa Marina! quinta de manhã dá sim, umas 10h te serve?", cat: "compromisso", conf: 0.86, verdict: "enviaria" },
  { chat: "Pedro (irmão)", reply: "levo sim, pode deixar. meio dia então", cat: "aguardando_voce", conf: 0.9, verdict: "enviaria" },
  { chat: "Dr. Almeida", reply: "boa tarde doutor, dia 14 às 16h está ótimo. confirmado!", cat: "compromisso", conf: 0.88, verdict: "enviaria" },
  { chat: "João Locação", reply: "opa João, pago ainda hoje sem falta", cat: "urgente", conf: 0.79, verdict: "nao_enviaria" },
  { chat: "Camila", reply: "kkkk depois escuto, tô na correria agora", cat: "social", conf: 0.72, verdict: "enviaria" },
  { chat: "Churrasco do Sábado", reply: "levo o carvão sim", cat: "aguardando_voce", conf: 0.54, verdict: "nao_enviaria" },
];

for (const [i, e] of EVALS.entries()) {
  const id = insertEvalResult(db, {
    runId,
    chatJid: CHATS[i % CHATS.length]!.jid,
    chatName: e.chat,
    conversation: `[10:${20 + i}] ${e.chat}: (conversa de exemplo)\n[10:${21 + i}] Você: (mensagem anterior sua)`,
    reply: e.reply,
    category: e.cat,
    confidence: e.conf,
    reasoning: "Exemplo de demonstração.",
  });
  db.prepare("UPDATE eval_results SET verdict = ? WHERE id = ?").run(e.verdict, id);
}

setSetting(db, "sending_enabled", "1");
setSetting(db, "default_mode", "auto");

console.log(`
Painel de demonstração populado em ${config.zeloDbPath}

  ${CHATS.length} conversas triadas · 4 rascunhos · 14 dias de uso · 6 avaliações

Suba o painel apontando para os bancos de demonstração:

  ZELO_BRIDGE_DB=data/demo-messages.db ZELO_DB=data/demo-zelo.db pnpm web
`);

db.close();
