import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { after, describe, it } from "node:test";
import { config } from "@zelo/core/config";
import { getCursor, openZeloDb, setCursor } from "@zelo/core/store";
import { collectNewMessages, createWatcherState } from "./watcher.ts";

/**
 * Banco de bridge sintético com o mesmo schema do Go, para exercitar o watcher
 * sem depender do WhatsApp nem da API.
 */
const FAKE_BRIDGE = "data/test-bridge.db";

for (const suffix of ["", "-wal", "-shm"]) {
  rmSync(FAKE_BRIDGE + suffix, { force: true });
}
mkdirSync("data", { recursive: true });

const bridgeDb = new DatabaseSync(FAKE_BRIDGE);
bridgeDb.exec(`
  CREATE TABLE chats (jid TEXT PRIMARY KEY, name TEXT, last_message_time TIMESTAMP);
  CREATE TABLE messages (
    id TEXT, chat_jid TEXT, sender TEXT, content TEXT, timestamp TIMESTAMP,
    is_from_me BOOLEAN, media_type TEXT, filename TEXT,
    PRIMARY KEY (id, chat_jid)
  );
`);

const zeloDb = openZeloDb();

after(() => {
  bridgeDb.close();
  zeloDb.close();
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(FAKE_BRIDGE + suffix, { force: true });
    rmSync(config.zeloDbPath + suffix, { force: true });
  }
});

const ALICE = "5511900000001@s.whatsapp.net";
const BOB = "5511900000002@s.whatsapp.net";

let seq = 0;
function insert(chatJid: string, content: string, fromMe = false, media = ""): void {
  seq++;
  bridgeDb
    .prepare(
      `INSERT INTO messages (id, chat_jid, sender, content, timestamp, is_from_me, media_type, filename)
       VALUES (?, ?, ?, ?, ?, ?, ?, '')`,
    )
    .run(
      `m${seq}`,
      chatJid,
      fromMe ? "me" : chatJid,
      content,
      new Date().toISOString(),
      fromMe ? 1 : 0,
      media,
    );
}

describe("collectNewMessages", () => {
  it("avança o cursor e marca o chat como pendente", () => {
    const state = createWatcherState(null);
    insert(ALICE, "oi");
    insert(ALICE, "tudo bem?");

    const found = collectNewMessages(zeloDb, bridgeDb, state);
    assert.equal(found, 2);
    assert.equal(getCursor(zeloDb), 2);
    assert.ok(state.pending.has(ALICE));
  });

  it("não reprocessa o que já passou pelo cursor", () => {
    const state = createWatcherState(null);
    assert.equal(collectNewMessages(zeloDb, bridgeDb, state), 0);
    assert.equal(state.pending.size, 0);
  });

  it("uma mensagem minha cancela o debounce em curso", () => {
    // Se o Lucas já respondeu do celular, o agente não deve responder também —
    // caso contrário a pessoa recebe duas respostas para a mesma pergunta.
    const state = createWatcherState(null);
    insert(BOB, "consegue quinta?");
    collectNewMessages(zeloDb, bridgeDb, state);
    assert.ok(state.pending.has(BOB));

    insert(BOB, "consigo sim!", true);
    collectNewMessages(zeloDb, bridgeDb, state);
    assert.ok(
      !state.pending.has(BOB),
      "resposta minha deveria ter removido o chat da fila de pendentes",
    );
  });

  it("o cursor avança mesmo por mensagens que não geram resposta", () => {
    // O cursor rastreia o que já foi visto, não o que foi respondido. Se ele
    // parasse nas mensagens próprias, o mesmo bloco seria relido para sempre.
    const before = getCursor(zeloDb);
    const state = createWatcherState(null);
    insert(ALICE, "anotado", true);
    insert(ALICE, "valeu", true);
    collectNewMessages(zeloDb, bridgeDb, state);
    assert.equal(getCursor(zeloDb), before + 2);
    assert.equal(state.pending.size, 0);
  });

  it("registra que o chat tem áudio, para tentar transcrever depois", () => {
    const state = createWatcherState(null);
    insert(ALICE, "", false, "audio");
    collectNewMessages(zeloDb, bridgeDb, state);
    assert.equal(state.pending.get(ALICE)?.hasAudio, true);
  });

  it("o gatilho aponta para a última mensagem recebida", () => {
    const state = createWatcherState(null);
    insert(BOB, "primeira");
    insert(BOB, "segunda");
    insert(BOB, "terceira");
    collectNewMessages(zeloDb, bridgeDb, state);
    // Três mensagens seguidas viram UM processamento, disparado pela última.
    assert.equal(state.pending.size, 1);
    assert.equal(state.pending.get(BOB)?.triggerMessageId, `m${seq}`);
  });

  it("um cursor no fim torna o primeiro boot inerte", () => {
    // Sem isto, todo o histórico importado apareceria como mensagem nova e o
    // agente tentaria responder conversas encerradas há meses.
    const head = bridgeDb.prepare("SELECT MAX(rowid) AS m FROM messages").get() as
      Record<string, unknown>;
    setCursor(zeloDb, Number(head["m"]));

    const state = createWatcherState(null);
    assert.equal(collectNewMessages(zeloDb, bridgeDb, state), 0);
  });
});
