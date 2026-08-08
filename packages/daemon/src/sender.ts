import type { DatabaseSync } from "node:sqlite";
import { sendMessage } from "@zelo/core/bridge";
import {
  cancelAllPending,
  claimForSending,
  confirmSent,
  getSettings,
  listDueDrafts,
  markFailed,
} from "@zelo/core/store";
import { log, shortJid } from "./log.ts";

/**
 * Drena a fila de envio.
 *
 * Os dois interruptores são checados AQUI, imediatamente antes de cada envio, e
 * não apenas quando o rascunho foi enfileirado. Um rascunho pode ter ficado 30
 * segundos na fila — tempo de sobra para o Lucas apertar o kill switch — e a
 * garantia que interessa é que nada saia depois disso.
 */
export async function drainOutbox(db: DatabaseSync): Promise<void> {
  const settings = getSettings(db);

  if (settings.killSwitch) {
    const cancelled = cancelAllPending(db);
    if (cancelled > 0) {
      log.warn("kill switch ativo: fila esvaziada", { cancelados: cancelled });
    }
    return;
  }

  if (!settings.sendingEnabled) return;

  for (const draft of listDueDrafts(db)) {
    // Re-checa a cada iteração: o kill switch pode ter sido acionado no meio
    // do laço, e a próxima mensagem não deve sair.
    if (getSettings(db).killSwitch) {
      const cancelled = cancelAllPending(db);
      log.warn("kill switch acionado durante o envio", { cancelados: cancelled });
      return;
    }

    // Tira a linha da fila antes de mandar, e não depois.
    //
    // O painel enfileira e envia pelas mesmas tabelas, noutro processo. Sem
    // reivindicar, uma mensagem escrita à mão ficava pendente durante o POST do
    // painel e este laço a mandava de novo — a mesma frase chegando duas vezes
    // no WhatsApp. Se outro processo já pegou, não há o que fazer aqui.
    if (!claimForSending(db, draft.id)) continue;

    try {
      await sendMessage(draft.chatJid, draft.draft);
      confirmSent(db, draft.id);
      log.info("enviado", {
        chat: shortJid(draft.chatJid),
        conf: draft.confidence?.toFixed(2) ?? "—",
        texto: draft.draft.slice(0, 60),
      });
    } catch (err) {
      const message = String(err);
      markFailed(db, draft.id, message);
      log.error("falha ao enviar", {
        chat: shortJid(draft.chatJid),
        erro: message.slice(0, 160),
      });
    }
  }
}
