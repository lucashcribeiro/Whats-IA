import type { DatabaseSync } from "node:sqlite";
import { canonicalJid } from "./contacts.ts";
import { nowIso } from "./store.ts";

/**
 * O que o agente pode contar quando perguntam.
 *
 * Existe porque o agente, sem fonte nenhuma, inventava: perguntado o que o
 * Lucas faz, respondeu "trabalho com tecnologia — dev, infraestrutura, IA" sem
 * ter de onde tirar aquilo. O problema não era o agente saber demais, era saber
 * nada e preencher o vazio.
 *
 * A separação que importa: aqui entra o que o Lucas VENDE, ATENDE ou CONSTRÓI —
 * um projeto, um serviço, como funciona um atendimento. Não entra quem ele é.
 * A barreira de `redact.ts` roda por cima de qualquer resposta e barra dado
 * pessoal mesmo que ele tenha vindo daqui.
 */

export type Scope = "todas" | "selecionadas";

export type Knowledge = {
  id: number;
  title: string;
  body: string;
  active: boolean;
  scope: Scope;
  /** Conversas vinculadas, quando o escopo é 'selecionadas'. */
  chats: string[];
  updatedAt: string;
};

function rowTo(db: DatabaseSync, r: Record<string, unknown>): Knowledge {
  const id = Number(r["id"]);
  const scope = (String(r["scope"] ?? "todas") === "selecionadas"
    ? "selecionadas"
    : "todas") as Scope;
  return {
    id,
    title: String(r["title"]),
    body: String(r["body"]),
    active: Number(r["active"]) === 1,
    scope,
    chats:
      scope === "selecionadas"
        ? (
            db
              .prepare("SELECT chat_jid FROM knowledge_chats WHERE knowledge_id = ?")
              .all(id) as Record<string, unknown>[]
          ).map((c) => String(c["chat_jid"]))
        : [],
    updatedAt: String(r["updated_at"]),
  };
}

export function listKnowledge(db: DatabaseSync): Knowledge[] {
  return (
    db
      .prepare("SELECT * FROM knowledge ORDER BY active DESC, title ASC")
      .all() as Record<string, unknown>[]
  ).map((r) => rowTo(db, r));
}

export function createKnowledge(db: DatabaseSync, title: string, body: string): number {
  const now = nowIso();
  const r = db
    .prepare(
      "INSERT INTO knowledge (title, body, active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)",
    )
    .run(title.trim(), body.trim(), now, now);
  return Number(r.lastInsertRowid);
}

export function updateKnowledge(
  db: DatabaseSync,
  id: number,
  fields: { title?: string; body?: string; active?: boolean; scope?: Scope },
): void {
  const atual = db.prepare("SELECT * FROM knowledge WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
  if (!atual) return;
  db.prepare(
    "UPDATE knowledge SET title = ?, body = ?, active = ?, scope = ?, updated_at = ? WHERE id = ?",
  ).run(
    fields.title?.trim() ?? String(atual["title"]),
    fields.body?.trim() ?? String(atual["body"]),
    fields.active === undefined ? Number(atual["active"]) : fields.active ? 1 : 0,
    fields.scope ?? String(atual["scope"] ?? "todas"),
    nowIso(),
    id,
  );
}

/** Define quais conversas recebem este assunto. */
export function setKnowledgeChats(
  db: DatabaseSync,
  id: number,
  chatJids: string[],
): void {
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM knowledge_chats WHERE knowledge_id = ?").run(id);
    const ins = db.prepare(
      "INSERT OR IGNORE INTO knowledge_chats (knowledge_id, chat_jid) VALUES (?, ?)",
    );
    // Chave canônica: a mesma pessoa aparece ora por telefone, ora por LID, e
    // vincular por uma delas deixaria o assunto invisível quando a conversa
    // chegasse pela outra.
    for (const jid of chatJids) ins.run(id, canonicalJid(jid));
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function deleteKnowledge(db: DatabaseSync, id: number): void {
  db.prepare("DELETE FROM knowledge WHERE id = ?").run(id);
}

/**
 * O contexto ativo, pronto para o prompt.
 *
 * Devolve vazio quando não há nada — e nesse caso o agente segue como hoje,
 * respondendo sem afirmar o que não sabe.
 */
export function contextForPrompt(db: DatabaseSync, chatJid?: string): string {
  const ativos = listKnowledge(db).filter((k) => {
    if (!k.active) return false;
    if (k.scope === "todas") return true;
    // Sem conversa informada, o de escopo restrito fica de fora: é mais seguro
    // omitir do que vazar um catálogo numa conversa que não deveria vê-lo.
    return chatJid != null && k.chats.includes(canonicalJid(chatJid));
  });
  if (ativos.length === 0) return "";
  return ativos.map((k) => `### ${k.title}\n${k.body}`).join("\n\n");
}
