import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "./store.ts";

export type EvalVerdict = "pendente" | "enviaria" | "nao_enviaria";

export type EvalResult = {
  id: number;
  runId: string;
  chatJid: string;
  chatName: string;
  conversation: string;
  reply: string;
  category: string | null;
  confidence: number | null;
  reasoning: string | null;
  verdict: EvalVerdict;
  note: string | null;
  createdAt: string;
};

function num(raw: unknown): number {
  if (typeof raw === "bigint") return Number(raw);
  if (typeof raw === "number") return raw;
  const n = Number(raw ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function str(raw: unknown): string {
  return typeof raw === "string" ? raw : raw == null ? "" : String(raw);
}

function nullableStr(raw: unknown): string | null {
  return raw == null ? null : String(raw);
}

function rowToEval(row: Record<string, unknown>): EvalResult {
  const verdict = str(row["verdict"]);
  return {
    id: num(row["id"]),
    runId: str(row["run_id"]),
    chatJid: str(row["chat_jid"]),
    chatName: str(row["chat_name"]),
    conversation: str(row["conversation"]),
    reply: str(row["reply"]),
    category: nullableStr(row["category"]),
    confidence: row["confidence"] == null ? null : num(row["confidence"]),
    reasoning: nullableStr(row["reasoning"]),
    verdict:
      verdict === "enviaria" || verdict === "nao_enviaria" ? verdict : "pendente",
    note: nullableStr(row["note"]),
    createdAt: str(row["created_at"]),
  };
}

export function insertEvalResult(
  db: DatabaseSync,
  entry: {
    runId: string;
    chatJid: string;
    chatName: string;
    conversation: string;
    reply: string;
    category: string | null;
    confidence: number | null;
    reasoning: string | null;
  },
): number {
  const result = db
    .prepare(
      `INSERT INTO eval_results
         (run_id, chat_jid, chat_name, conversation, reply,
          category, confidence, reasoning, verdict, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pendente', ?)`,
    )
    .run(
      entry.runId,
      entry.chatJid,
      entry.chatName,
      entry.conversation,
      entry.reply,
      entry.category,
      entry.confidence,
      entry.reasoning,
      nowIso(),
    );
  return Number(result.lastInsertRowid);
}

export function setEvalVerdict(
  db: DatabaseSync,
  id: number,
  verdict: EvalVerdict,
  note: string | null = null,
): void {
  db.prepare("UPDATE eval_results SET verdict = ?, note = ? WHERE id = ?").run(
    verdict,
    note,
    id,
  );
}

export function listEvalResults(db: DatabaseSync, runId: string): EvalResult[] {
  const rows = db
    .prepare("SELECT * FROM eval_results WHERE run_id = ? ORDER BY id ASC")
    .all(runId) as Record<string, unknown>[];
  return rows.map(rowToEval);
}

export type EvalRun = {
  runId: string;
  total: number;
  judged: number;
  wouldSend: number;
  createdAt: string;
};

export function listEvalRuns(db: DatabaseSync, limit = 20): EvalRun[] {
  const rows = db
    .prepare(
      `SELECT run_id,
              COUNT(*) AS total,
              SUM(CASE WHEN verdict != 'pendente' THEN 1 ELSE 0 END) AS judged,
              SUM(CASE WHEN verdict = 'enviaria' THEN 1 ELSE 0 END) AS would_send,
              MIN(created_at) AS created_at
       FROM eval_results
       GROUP BY run_id ORDER BY created_at DESC LIMIT ?`,
    )
    .all(limit) as Record<string, unknown>[];
  return rows.map((r) => ({
    runId: str(r["run_id"]),
    total: num(r["total"]),
    judged: num(r["judged"]),
    wouldSend: num(r["would_send"]),
    createdAt: str(r["created_at"]),
  }));
}

export function latestEvalRunId(db: DatabaseSync): string | null {
  const row = db
    .prepare("SELECT run_id FROM eval_results ORDER BY created_at DESC LIMIT 1")
    .get() as Record<string, unknown> | undefined;
  return row ? str(row["run_id"]) : null;
}

/**
 * A taxa de aprovação de uma rodada.
 *
 * O plano define 80% como o piso para habilitar o envio automático. O número
 * só significa alguma coisa sobre a fração já julgada — por isso `judged` vem
 * junto, e não uma taxa calculada sobre o total.
 */
export function approvalRate(run: EvalRun): number {
  return run.judged === 0 ? 0 : run.wouldSend / run.judged;
}
