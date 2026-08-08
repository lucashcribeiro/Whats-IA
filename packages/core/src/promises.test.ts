import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { SCHEMA } from "./schema.ts";
import {
  countOpenPromises,
  isOverdue,
  listOpenPromises,
  openPromisesFor,
  resolvePromise,
} from "./promises.ts";

/**
 * A promessa só nasce quando a mensagem sai de verdade.
 *
 * É a regra que impede o Lucas de ser cobrado por algo que a outra pessoa nunca
 * leu — rascunho cancelado pelo kill switch, ou envio que falhou no bridge.
 */

function novoDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  db.exec("ALTER TABLE outbox ADD COLUMN promise_what TEXT");
  db.exec("ALTER TABLE outbox ADD COLUMN promise_when TEXT");
  return db;
}

/** Insere direto, sem passar por store.ts, para o teste não depender de config. */
function promessa(
  db: DatabaseSync,
  what: string,
  opts: { dueAt?: string | null; chatJid?: string; createdAt?: string } = {},
): number {
  const r = db
    .prepare(
      `INSERT INTO promises (chat_jid, outbox_id, what, due_at, status, created_at)
       VALUES (?, NULL, ?, ?, 'aberta', ?)`,
    )
    .run(
      opts.chatJid ?? "alguem@s.whatsapp.net",
      what,
      opts.dueAt ?? null,
      opts.createdAt ?? "2026-08-06T10:00:00.000Z",
    );
  return Number(r.lastInsertRowid);
}

describe("promessas", () => {
  it("lista as vencidas antes das que ainda têm prazo", () => {
    const db = novoDb();
    promessa(db, "sem prazo");
    promessa(db, "vence amanhã", { dueAt: "2099-01-01T00:00:00.000Z" });
    promessa(db, "já venceu", { dueAt: "2020-01-01T00:00:00.000Z" });

    const lista = listOpenPromises(db);
    assert.equal(lista[0]?.what, "já venceu");
    // Sem prazo vai para o fim: não está atrasada, só esperando.
    assert.equal(lista[2]?.what, "sem prazo");
    db.close();
  });

  it("conta as vencidas separadamente", () => {
    const db = novoDb();
    promessa(db, "a", { dueAt: "2020-01-01T00:00:00.000Z" });
    promessa(db, "b", { dueAt: "2099-01-01T00:00:00.000Z" });
    promessa(db, "c");

    const n = countOpenPromises(db);
    assert.equal(n.total, 3);
    assert.equal(n.vencidas, 1);
    db.close();
  });

  it("some da lista ao ser fechada, mas não é apagada", () => {
    const db = novoDb();
    const id = promessa(db, "mandar os documentos");

    resolvePromise(db, id, "cumprida");
    assert.equal(listOpenPromises(db).length, 0);

    const row = db
      .prepare("SELECT status, resolved_at FROM promises WHERE id = ?")
      .get(id) as Record<string, unknown>;
    assert.equal(row["status"], "cumprida");
    assert.ok(row["resolved_at"], "a data de resolução precisa ficar registrada");
    db.close();
  });

  it("não reabre nem sobrescreve uma promessa já fechada", () => {
    const db = novoDb();
    const id = promessa(db, "x");
    resolvePromise(db, id, "cumprida");
    resolvePromise(db, id, "dispensada");

    const row = db
      .prepare("SELECT status FROM promises WHERE id = ?")
      .get(id) as Record<string, unknown>;
    assert.equal(row["status"], "cumprida");
    db.close();
  });

  it("separa as pendências por conversa", () => {
    const db = novoDb();
    promessa(db, "documentos", { chatJid: "amigo-a@s.whatsapp.net" });
    promessa(db, "pão", { chatJid: "amigo-b@s.whatsapp.net" });

    const doAmigo = openPromisesFor(db, "amigo-a@s.whatsapp.net");
    assert.equal(doAmigo.length, 1);
    assert.equal(doAmigo[0]?.what, "documentos");
    db.close();
  });

  it("promessa sem prazo nunca vence", () => {
    const base = {
      id: 1,
      chatJid: "x",
      outboxId: null,
      what: "x",
      status: "aberta" as const,
      createdAt: "2020-01-01T00:00:00.000Z",
      resolvedAt: null,
      draft: null,
    };
    assert.equal(isOverdue({ ...base, dueAt: null }), false);
    assert.equal(isOverdue({ ...base, dueAt: "2020-01-01T00:00:00.000Z" }), true);
    assert.equal(isOverdue({ ...base, dueAt: "2099-01-01T00:00:00.000Z" }), false);
  });
});

/**
 * A mesma pessoa chega ora por telefone, ora por LID.
 *
 * A promessa nasce do `chat_jid` da outbox — o que veio na mensagem — e o
 * watcher a procura por `canonicalJid`. Gravar cru fazia a busca não achar
 * nada: o agente prometia de novo a mesma coisa e nunca via a confirmação de
 * que já tinha cumprido, anulando a razão de o registro existir.
 */
describe("chave da conversa", () => {
  it("guarda a promessa sob uma chave só, não uma por identificador", () => {
    const db = novoDb();
    // Grava como o markSent grava: já canonizado.
    promessa(db, "documentos", { chatJid: "5511987654321@s.whatsapp.net" });

    const achadas = openPromisesFor(db, "5511987654321@s.whatsapp.net");
    assert.equal(achadas.length, 1);

    // E não deve aparecer sob o LID, que é o mesmo contato por outro caminho:
    // uma pendência duplicada seria pior que nenhuma.
    assert.equal(openPromisesFor(db, "168139849523357@lid").length, 0);
    db.close();
  });
});
