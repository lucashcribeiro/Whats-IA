import type { DatabaseSync } from "node:sqlite";
import { nowIso, today } from "./store.ts";

export type UsageStage = "classifier" | "style" | "scheduler" | "eval";

/**
 * Preço por milhão de tokens, em USD.
 *
 * Números da tabela pública da Anthropic. Ficam aqui, versionados, em vez de
 * serem buscados em runtime: o custo precisa ser calculável offline, e um preço
 * que muda sozinho sob os pés faria o histórico deixar de fechar.
 * Ao atualizar, lembre que linhas antigas de `llm_usage` guardam o custo já
 * calculado e não são recalculadas.
 */
const PRICING: Record<string, { input: number; output: number }> = {
  "claude-haiku-4-5": { input: 1.0, output: 5.0 },
  "claude-sonnet-5": { input: 3.0, output: 15.0 },
  "claude-sonnet-4-6": { input: 3.0, output: 15.0 },
  "claude-opus-5": { input: 5.0, output: 25.0 },
  "claude-opus-4-8": { input: 5.0, output: 25.0 },
  "claude-opus-4-7": { input: 5.0, output: 25.0 },
  "claude-opus-4-6": { input: 5.0, output: 25.0 },
  "claude-fable-5": { input: 10.0, output: 50.0 },
  // Gemini, nível pago, conferidos na página oficial em agosto de 2026.
  // Diferente do Claude, aqui o custo é real e não nominal: sai da conta do
  // Google do Lucas, não da assinatura.
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-3.6-flash": { input: 1.5, output: 7.5 },
  // OpenAI, conferidos na página oficial em agosto de 2026. Cobrança real.
  "gpt-5-nano": { input: 0.05, output: 0.4 },
  "gpt-4.1-nano": { input: 0.1, output: 0.4 },
  "gpt-5.6-luna": { input: 0.2, output: 1.2 },
  "gpt-5.6-terra": { input: 2.0, output: 12.0 },
};

/** Multiplicadores de cache: leitura sai ~10x mais barata, escrita custa 25% a mais. */
const CACHE_READ_MULTIPLIER = 0.1;
const CACHE_WRITE_MULTIPLIER = 1.25;

const FALLBACK_PRICE = { input: 1.0, output: 5.0 };

export function priceFor(model: string): { input: number; output: number } {
  return PRICING[model] ?? FALLBACK_PRICE;
}

export function knownModels(): string[] {
  return Object.keys(PRICING);
}

export type TokenCounts = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
};

export function computeCost(model: string, tokens: TokenCounts): number {
  const price = priceFor(model);
  const perToken = (rate: number) => rate / 1_000_000;

  return (
    tokens.inputTokens * perToken(price.input) +
    tokens.outputTokens * perToken(price.output) +
    (tokens.cacheReadTokens ?? 0) * perToken(price.input) * CACHE_READ_MULTIPLIER +
    (tokens.cacheWriteTokens ?? 0) * perToken(price.input) * CACHE_WRITE_MULTIPLIER
  );
}

export type UsageRecord = {
  stage: UsageStage;
  model: string;
  chatJid?: string | null;
  tokens: TokenCounts;
  latencyMs: number;
  ok: boolean;
  error?: string | null;
  /** Custo já apurado (o Agent SDK devolve o dele); senão é calculado. */
  costUsd?: number;
};

export function recordUsage(db: DatabaseSync, rec: UsageRecord): void {
  const cost = rec.costUsd ?? computeCost(rec.model, rec.tokens);
  db.prepare(
    `INSERT INTO llm_usage
       (stage, model, chat_jid, input_tokens, output_tokens,
        cache_read_tokens, cache_write_tokens, cost_usd, latency_ms,
        ok, error, day, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    rec.stage,
    rec.model,
    rec.chatJid ?? null,
    rec.tokens.inputTokens,
    rec.tokens.outputTokens,
    rec.tokens.cacheReadTokens ?? 0,
    rec.tokens.cacheWriteTokens ?? 0,
    cost,
    Math.round(rec.latencyMs),
    rec.ok ? 1 : 0,
    rec.error?.slice(0, 500) ?? null,
    today(),
    nowIso(),
  );
}

function num(raw: unknown): number {
  if (typeof raw === "bigint") return Number(raw);
  if (typeof raw === "number") return raw;
  const n = Number(raw ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function str(raw: unknown): string {
  return typeof raw === "string" ? raw : raw == null ? "" : String(raw);
}

// ------------------------------------------------------------ agregações

export type UsageTotals = {
  calls: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  avgLatencyMs: number;
};

const TOTALS_SELECT = `
  COUNT(*)                      AS calls,
  SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors,
  COALESCE(SUM(input_tokens), 0)       AS input_tokens,
  COALESCE(SUM(output_tokens), 0)      AS output_tokens,
  COALESCE(SUM(cache_read_tokens), 0)  AS cache_read_tokens,
  COALESCE(SUM(cost_usd), 0)           AS cost_usd,
  COALESCE(AVG(latency_ms), 0)         AS avg_latency`;

function rowToTotals(row: Record<string, unknown> | undefined): UsageTotals {
  return {
    calls: num(row?.["calls"]),
    errors: num(row?.["errors"]),
    inputTokens: num(row?.["input_tokens"]),
    outputTokens: num(row?.["output_tokens"]),
    cacheReadTokens: num(row?.["cache_read_tokens"]),
    costUsd: num(row?.["cost_usd"]),
    avgLatencyMs: num(row?.["avg_latency"]),
  };
}

/** Totais desde `sinceDay` (YYYY-MM-DD), inclusive. */
export function usageTotals(db: DatabaseSync, sinceDay: string): UsageTotals {
  const row = db
    .prepare(`SELECT ${TOTALS_SELECT} FROM llm_usage WHERE day >= ?`)
    .get(sinceDay) as Record<string, unknown> | undefined;
  return rowToTotals(row);
}

export type DayUsage = UsageTotals & { day: string };

export function usageByDay(db: DatabaseSync, days = 30): DayUsage[] {
  const rows = db
    .prepare(
      `SELECT day, ${TOTALS_SELECT} FROM llm_usage
       GROUP BY day ORDER BY day DESC LIMIT ?`,
    )
    .all(days) as Record<string, unknown>[];
  return rows.map((r) => ({ day: str(r["day"]), ...rowToTotals(r) }));
}

export type ModelUsage = UsageTotals & { model: string };

/**
 * Consumo por modelo.
 *
 * Existe desde que o Zelo passou a ter mais de um provedor: "custou $12 no mês"
 * deixou de ser resposta quando parte disso é nominal (Claude, na assinatura) e
 * parte é cobrança de verdade (Gemini e OpenAI). Sem quebrar por modelo, os dois
 * viram um número só que não quer dizer nada.
 */
export function usageByModel(db: DatabaseSync, sinceDay: string): ModelUsage[] {
  const rows = db
    .prepare(
      `SELECT model, ${TOTALS_SELECT} FROM llm_usage
       WHERE day >= ? GROUP BY model ORDER BY cost_usd DESC`,
    )
    .all(sinceDay) as Record<string, unknown>[];
  return rows.map((r) => ({ model: str(r["model"]), ...rowToTotals(r) }));
}

export type StageUsage = UsageTotals & { stage: string };

export function usageByStage(db: DatabaseSync, sinceDay: string): StageUsage[] {
  const rows = db
    .prepare(
      `SELECT stage, ${TOTALS_SELECT} FROM llm_usage
       WHERE day >= ? GROUP BY stage ORDER BY cost_usd DESC`,
    )
    .all(sinceDay) as Record<string, unknown>[];
  return rows.map((r) => ({ stage: str(r["stage"]), ...rowToTotals(r) }));
}

export type ChatUsage = UsageTotals & { chatJid: string };

export function usageByChat(
  db: DatabaseSync,
  sinceDay: string,
  limit = 15,
): ChatUsage[] {
  const rows = db
    .prepare(
      `SELECT chat_jid, ${TOTALS_SELECT} FROM llm_usage
       WHERE day >= ? AND chat_jid IS NOT NULL
       GROUP BY chat_jid ORDER BY cost_usd DESC LIMIT ?`,
    )
    .all(sinceDay, limit) as Record<string, unknown>[];
  return rows.map((r) => ({ chatJid: str(r["chat_jid"]), ...rowToTotals(r) }));
}

/**
 * Percentis de latência.
 *
 * A média esconde a cauda: o que decide se o agente parece responsivo é o p95,
 * não o p50.
 */
export function latencyPercentiles(
  db: DatabaseSync,
  sinceDay: string,
): { p50: number; p95: number; p99: number; max: number } {
  const rows = db
    .prepare(
      `SELECT latency_ms FROM llm_usage
       WHERE day >= ? AND ok = 1 ORDER BY latency_ms ASC`,
    )
    .all(sinceDay) as Record<string, unknown>[];

  const values = rows.map((r) => num(r["latency_ms"]));
  if (values.length === 0) return { p50: 0, p95: 0, p99: 0, max: 0 };

  const at = (q: number) =>
    values[Math.min(values.length - 1, Math.floor(values.length * q))] ?? 0;

  return {
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: values[values.length - 1] ?? 0,
  };
}

/** Últimas chamadas, para inspecionar erros individualmente. */
export type UsageRow = {
  id: number;
  stage: string;
  model: string;
  chatJid: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs: number;
  ok: boolean;
  error: string | null;
  createdAt: string;
};

export function recentUsage(db: DatabaseSync, limit = 50): UsageRow[] {
  const rows = db
    .prepare("SELECT * FROM llm_usage ORDER BY created_at DESC LIMIT ?")
    .all(limit) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: num(r["id"]),
    stage: str(r["stage"]),
    model: str(r["model"]),
    chatJid: r["chat_jid"] == null ? null : str(r["chat_jid"]),
    inputTokens: num(r["input_tokens"]),
    outputTokens: num(r["output_tokens"]),
    costUsd: num(r["cost_usd"]),
    latencyMs: num(r["latency_ms"]),
    ok: num(r["ok"]) === 1,
    error: r["error"] == null ? null : str(r["error"]),
    createdAt: str(r["created_at"]),
  }));
}

/**
 * Sinais de qualidade que não vêm da API: o que o Lucas fez com os rascunhos.
 *
 * A taxa de cancelamento é a métrica mais honesta do sistema — cada cancelamento
 * é uma mensagem que ele viu e decidiu que não deveria sair.
 */
export type QualityStats = {
  drafts: number;
  sent: number;
  cancelled: number;
  failed: number;
  pending: number;
  cancelRate: number;
  avgConfidence: number;
  /** Confiança média só dos cancelados: se for alta, o modelo se engana confiante. */
  avgConfidenceCancelled: number;
};

export function qualityStats(db: DatabaseSync, sinceIso: string): QualityStats {
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS drafts,
         SUM(CASE WHEN status = 'sent'      THEN 1 ELSE 0 END) AS sent,
         SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
         SUM(CASE WHEN status = 'failed'    THEN 1 ELSE 0 END) AS failed,
         SUM(CASE WHEN status = 'pending'   THEN 1 ELSE 0 END) AS pending,
         COALESCE(AVG(confidence), 0) AS avg_conf,
         COALESCE(AVG(CASE WHEN status = 'cancelled' THEN confidence END), 0) AS avg_conf_cancelled
       FROM outbox WHERE created_at >= ?`,
    )
    .get(sinceIso) as Record<string, unknown> | undefined;

  const drafts = num(row?.["drafts"]);
  const cancelled = num(row?.["cancelled"]);
  const sent = num(row?.["sent"]);
  const decided = sent + cancelled;

  return {
    drafts,
    sent,
    cancelled,
    failed: num(row?.["failed"]),
    pending: num(row?.["pending"]),
    cancelRate: decided === 0 ? 0 : cancelled / decided,
    avgConfidence: num(row?.["avg_conf"]),
    avgConfidenceCancelled: num(row?.["avg_conf_cancelled"]),
  };
}

/** Distribuição de confiança em faixas, para ver se o modelo é calibrado. */
export function confidenceHistogram(
  db: DatabaseSync,
  sinceIso: string,
): { bucket: string; count: number; cancelled: number }[] {
  const rows = db
    .prepare(
      `SELECT
         CAST(MIN(confidence, 0.99) * 5 AS INTEGER) AS b,
         COUNT(*) AS count,
         SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled
       FROM outbox
       WHERE created_at >= ? AND confidence IS NOT NULL
       GROUP BY b ORDER BY b ASC`,
    )
    .all(sinceIso) as Record<string, unknown>[];

  const labels = ["0–20%", "20–40%", "40–60%", "60–80%", "80–100%"];
  return rows.map((r) => ({
    bucket: labels[num(r["b"])] ?? "?",
    count: num(r["count"]),
    cancelled: num(r["cancelled"]),
  }));
}

/** Dia de N dias atrás em YYYY-MM-DD, para as janelas do painel. */
export function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return today(d);
}
