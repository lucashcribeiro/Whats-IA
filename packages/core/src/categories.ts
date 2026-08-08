import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "./store.ts";

/**
 * Etiquetas da triagem — o rótulo que cada conversa recebe na tela Hoje.
 *
 * Eram uma constante no código e um CHECK no banco. Viraram dados para o Lucas
 * poder renomear e criar as suas.
 *
 * `slug` é imutável e `label` é editável, de propósito: a `triage` guarda o
 * slug, então renomear "aguardando você" para "me responde" não reescreve
 * histórico nenhum. O que o Lucas vê muda; o que está gravado, não.
 *
 * São globais e não por agente. A tela Hoje é uma visão única sobre todas as
 * conversas: com vocabulário por agente, ela listaria conversas rotuladas
 * "urgente" ao lado de outras com etiquetas que só um agente usa, e deixaria de
 * ser uma lista que se lê de cima a baixo.
 */
export type Category = {
  slug: string;
  label: string;
  description: string;
  position: number;
  /** A etiqueta do silêncio: recebendo-a, o agente não responde. */
  silent: boolean;
  updatedAt: string;
};

/** As cinco de sempre. Semeadas numa instalação nova. */
export const DEFAULT_CATEGORIES: {
  slug: string;
  label: string;
  description: string;
  silent: boolean;
}[] = [
  {
    slug: "urgente",
    label: "urgente",
    description:
      "alguém precisa de resposta agora — problema, emergência, prazo apertado, pessoa esperando há muito tempo.",
    silent: false,
  },
  {
    slug: "aguardando_voce",
    label: "aguardando você",
    description:
      "fizeram uma pergunta direta ou pedido que continua sem resposta.",
    silent: false,
  },
  {
    slug: "compromisso",
    label: "compromisso",
    description:
      "envolve marcar, remarcar, confirmar ou cancelar algo com data e hora.",
    silent: false,
  },
  {
    slug: "social",
    label: "social",
    description: "papo, piada, notícia, conversa que não pede ação.",
    silent: false,
  },
  {
    slug: "ignoravel",
    label: "ignorável",
    description:
      "corrente, spam, mensagem automática, ou conversa que já terminou naturalmente.",
    silent: true,
  },
];

function num(raw: unknown): number {
  if (typeof raw === "bigint") return Number(raw);
  if (typeof raw === "number") return raw;
  const n = Number(raw ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function rowTo(row: Record<string, unknown>): Category {
  return {
    slug: String(row["slug"]),
    label: String(row["label"]),
    description: String(row["description"] ?? ""),
    position: num(row["position"]),
    silent: num(row["silent"]) === 1,
    updatedAt: String(row["updated_at"] ?? ""),
  };
}

export function seedCategories(db: DatabaseSync): void {
  const existing = db.prepare("SELECT COUNT(*) AS c FROM categories").get() as
    | Record<string, unknown>
    | undefined;
  if (num(existing?.["c"]) > 0) return;

  const insert = db.prepare(
    `INSERT INTO categories (slug, label, description, position, silent, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const now = nowIso();
  DEFAULT_CATEGORIES.forEach((c, i) => {
    insert.run(c.slug, c.label, c.description, i, c.silent ? 1 : 0, now);
  });
}

export function listCategories(db: DatabaseSync): Category[] {
  const rows = db
    .prepare("SELECT * FROM categories ORDER BY position ASC, slug ASC")
    .all() as Record<string, unknown>[];
  return rows.map(rowTo);
}

/** Os slugs que fazem o agente ficar calado. */
export function silentSlugs(db: DatabaseSync): Set<string> {
  return new Set(
    listCategories(db)
      .filter((c) => c.silent)
      .map((c) => c.slug),
  );
}

/**
 * Um slug estável a partir do rótulo.
 *
 * Sem acento e sem espaço porque o slug viaja para o JSON schema mandado à API,
 * onde valor de enum com acento vira fonte de divergência boba entre o que o
 * modelo devolve e o que o banco espera.
 */
export function slugify(label: string): string {
  const base = label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return base === "" ? "etiqueta" : base;
}

export function createCategory(
  db: DatabaseSync,
  input: { label: string; description: string; silent?: boolean },
): string {
  const usados = new Set(listCategories(db).map((c) => c.slug));
  let slug = slugify(input.label);
  // Dois rótulos diferentes podem normalizar para o mesmo slug ("rolê" e
  // "role"). Sufixo numérico em vez de erro: o Lucas está digitando um nome,
  // não escolhendo uma chave primária.
  if (usados.has(slug)) {
    let i = 2;
    while (usados.has(`${slug}_${i}`)) i++;
    slug = `${slug}_${i}`;
  }

  const proxima =
    Math.max(-1, ...listCategories(db).map((c) => c.position)) + 1;
  db.prepare(
    `INSERT INTO categories (slug, label, description, position, silent, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    slug,
    input.label.trim(),
    input.description.trim(),
    proxima,
    input.silent ? 1 : 0,
    nowIso(),
  );
  return slug;
}

/**
 * Edita rótulo, descrição e a flag de silêncio. O slug nunca muda.
 *
 * Tirar a flag da última etiqueta silenciosa é recusado pelo mesmo motivo que
 * apagá-la: sem nenhuma, o agente perde o único jeito de decidir não responder
 * e passa a responder toda mensagem que chega.
 */
export function updateCategory(
  db: DatabaseSync,
  slug: string,
  fields: { label?: string; description?: string; silent?: boolean },
): boolean {
  const atual = listCategories(db).find((c) => c.slug === slug);
  if (!atual) return false;

  const silent = fields.silent ?? atual.silent;
  if (atual.silent && !silent && contaSilenciosas(db) <= 1) return false;

  db.prepare(
    `UPDATE categories SET label = ?, description = ?, silent = ?, updated_at = ?
     WHERE slug = ?`,
  ).run(
    (fields.label ?? atual.label).trim(),
    (fields.description ?? atual.description).trim(),
    silent ? 1 : 0,
    nowIso(),
    slug,
  );
  return true;
}

function contaSilenciosas(db: DatabaseSync): number {
  return listCategories(db).filter((c) => c.silent).length;
}

/**
 * Remove uma etiqueta.
 *
 * Recusa a última silenciosa, e recusa deixar a lista vazia. As linhas antigas
 * da `triage` que apontavam para ela continuam lá com o slug órfão — a
 * interface mostra o slug cru nesse caso, que é melhor do que reescrever
 * histórico para caber num rótulo que passou a existir depois.
 */
export function deleteCategory(db: DatabaseSync, slug: string): boolean {
  const todas = listCategories(db);
  const alvo = todas.find((c) => c.slug === slug);
  if (!alvo) return false;
  if (todas.length <= 1) return false;
  if (alvo.silent && contaSilenciosas(db) <= 1) return false;

  db.prepare("DELETE FROM categories WHERE slug = ?").run(slug);
  return true;
}

/** Reordena pela lista de slugs recebida. Slugs desconhecidos são ignorados. */
export function reorderCategories(db: DatabaseSync, slugs: string[]): void {
  const existentes = new Set(listCategories(db).map((c) => c.slug));
  const update = db.prepare(
    "UPDATE categories SET position = ?, updated_at = ? WHERE slug = ?",
  );
  const now = nowIso();
  let i = 0;
  db.exec("BEGIN");
  try {
    for (const slug of slugs) {
      if (!existentes.has(slug)) continue;
      update.run(i, now, slug);
      i++;
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
