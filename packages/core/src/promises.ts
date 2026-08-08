import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "./store.ts";

/**
 * Compromissos que o agente assumiu escrevendo como o Lucas.
 *
 * Seis das vinte primeiras mensagens enviadas continham um — "vou providenciar
 * os documentos e mando pra você jaja". Quem recebe passa a esperar; o Lucas
 * não fica sabendo que prometeu. O resto do Zelo cobre o que chega: isto cobre
 * o que saiu e ficou pendurado.
 *
 * Só o que o agente prometeu entra aqui. O que o Lucas escreve à mão exigiria
 * classificar toda mensagem sua — uma chamada a mais por mensagem — e não é
 * onde está o risco: quando ele mesmo promete, ele sabe.
 */

export type PromiseStatus = "aberta" | "cumprida" | "dispensada";

export type Promise_ = {
  id: number;
  chatJid: string;
  outboxId: number | null;
  what: string;
  dueAt: string | null;
  status: PromiseStatus;
  createdAt: string;
  resolvedAt: string | null;
  /** A frase exata que assumiu o compromisso. */
  draft: string | null;
};

function rowTo(row: Record<string, unknown>): Promise_ {
  const num = (v: unknown) => (v == null ? null : Number(v));
  const str = (v: unknown) => (v == null ? null : String(v));
  return {
    id: Number(row["id"]),
    chatJid: String(row["chat_jid"]),
    outboxId: num(row["outbox_id"]),
    what: String(row["what"]),
    dueAt: str(row["due_at"]),
    status: String(row["status"]) as PromiseStatus,
    createdAt: String(row["created_at"]),
    resolvedAt: str(row["resolved_at"]),
    draft: str(row["draft"]),
  };
}

/**
 * As pendências em aberto, vencidas primeiro.
 *
 * A ordenação é o que faz a lista funcionar: uma promessa de ontem que já
 * venceu importa mais que uma de agora sem prazo, e sem isso a mais recente
 * fica sempre no topo empurrando a atrasada para o fim.
 */
export function listOpenPromises(db: DatabaseSync): Promise_[] {
  const rows = db
    .prepare(
      `SELECT p.*, o.draft AS draft
         FROM promises p
         LEFT JOIN outbox o ON o.id = p.outbox_id
        WHERE p.status = 'aberta'
        ORDER BY
          -- vencidas no topo; sem prazo por último dentro de cada grupo
          CASE WHEN p.due_at IS NOT NULL AND p.due_at < ? THEN 0 ELSE 1 END,
          p.due_at IS NULL,
          p.due_at ASC,
          p.created_at ASC`,
    )
    .all(nowIso()) as Record<string, unknown>[];
  return rows.map(rowTo);
}

/** Pendências em aberto de uma conversa, para o agente saber o que deve. */
export function openPromisesFor(db: DatabaseSync, chatJid: string): Promise_[] {
  const rows = db
    .prepare(
      `SELECT p.*, NULL AS draft FROM promises p
        WHERE p.chat_jid = ? AND p.status = 'aberta'
        ORDER BY p.created_at ASC`,
    )
    .all(chatJid) as Record<string, unknown>[];
  return rows.map(rowTo);
}

export function countOpenPromises(db: DatabaseSync): { total: number; vencidas: number } {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN due_at IS NOT NULL AND due_at < ? THEN 1 ELSE 0 END) AS vencidas
         FROM promises WHERE status = 'aberta'`,
    )
    .get(nowIso()) as Record<string, unknown>;
  return {
    total: Number(row["total"] ?? 0),
    vencidas: Number(row["vencidas"] ?? 0),
  };
}

/** Fecha uma pendência. Nada é apagado — vira histórico, como na outbox. */
export function resolvePromise(
  db: DatabaseSync,
  id: number,
  status: Exclude<PromiseStatus, "aberta">,
): void {
  db.prepare(
    "UPDATE promises SET status = ?, resolved_at = ? WHERE id = ? AND status = 'aberta'",
  ).run(status, nowIso(), id);
}

/**
 * O que já foi resolvido, mais recente primeiro.
 *
 * Responde duas perguntas: "o que eu já fechei" e "onde está aquilo que fechei
 * sem querer". Nada aqui é apagado — fechar só muda o status —, então reabrir é
 * sempre possível.
 */
export function resolvedPromises(db: DatabaseSync, limite = 40): Promise_[] {
  const rows = db
    .prepare(
      `SELECT p.*, o.draft AS draft
         FROM promises p
         LEFT JOIN outbox o ON o.id = p.outbox_id
        WHERE p.status <> 'aberta'
        ORDER BY p.resolved_at DESC
        LIMIT ?`,
    )
    .all(limite) as Record<string, unknown>[];
  return rows.map(rowTo);
}

/** Devolve uma pendência fechada por engano para a lista. */
export function reopenPromise(db: DatabaseSync, id: number): void {
  db.prepare(
    "UPDATE promises SET status = 'aberta', resolved_at = NULL WHERE id = ? AND status <> 'aberta'",
  ).run(id);
}

/** Já venceu? Sem prazo nunca vence — só espera. */
export function isOverdue(p: Promise_, now = new Date()): boolean {
  return p.dueAt != null && new Date(p.dueAt).getTime() < now.getTime();
}
