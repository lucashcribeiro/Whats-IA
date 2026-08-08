import type { DatabaseSync } from "node:sqlite";
import type { BlocoCustom } from "./redact.ts";
import { nowIso } from "./store.ts";

/**
 * Bloqueios que o Lucas cria além dos dez embutidos.
 *
 * Os embutidos cobrem formato — CPF, e-mail, telefone. Estes cobrem conteúdo:
 * o nome de um cliente que não pode ser citado, a empresa onde ele trabalha, a
 * cidade onde mora. Nada disso tem formato reconhecível; só ele sabe o que é.
 */

export type Block = {
  id: number;
  label: string;
  terms: string[];
  active: boolean;
};

function rowTo(r: Record<string, unknown>): Block {
  return {
    id: Number(r["id"]),
    label: String(r["label"]),
    terms: String(r["terms"])
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    active: Number(r["active"]) === 1,
  };
}

export function listBlocks(db: DatabaseSync): Block[] {
  return (
    db
      .prepare("SELECT * FROM blocks ORDER BY active DESC, label ASC")
      .all() as Record<string, unknown>[]
  ).map(rowTo);
}

/** Só os ativos, no formato que a barreira consome. */
export function activeBlocks(db: DatabaseSync): BlocoCustom[] {
  return listBlocks(db)
    .filter((b) => b.active)
    .map((b) => ({ label: b.label, terms: b.terms }));
}

export function createBlock(db: DatabaseSync, label: string, terms: string): number {
  const r = db
    .prepare(
      "INSERT INTO blocks (label, terms, active, created_at) VALUES (?, ?, 1, ?)",
    )
    .run(label.trim(), terms.trim(), nowIso());
  return Number(r.lastInsertRowid);
}

export function updateBlock(
  db: DatabaseSync,
  id: number,
  fields: { label?: string; terms?: string; active?: boolean },
): void {
  const atual = db.prepare("SELECT * FROM blocks WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
  if (!atual) return;
  db.prepare("UPDATE blocks SET label = ?, terms = ?, active = ? WHERE id = ?").run(
    fields.label?.trim() ?? String(atual["label"]),
    fields.terms?.trim() ?? String(atual["terms"]),
    fields.active === undefined ? Number(atual["active"]) : fields.active ? 1 : 0,
    id,
  );
}

export function deleteBlock(db: DatabaseSync, id: number): void {
  db.prepare("DELETE FROM blocks WHERE id = ?").run(id);
}
