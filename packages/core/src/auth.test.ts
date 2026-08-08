import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { SCHEMA } from "./schema.ts";
import {
  createSession,
  hasPassword,
  revokeAllSessions,
  setPassword,
  verifyCredentials,
  verifySession,
} from "./auth.ts";

/**
 * Este painel manda mensagem no nome do dono, lê o histórico e desliga
 * todos os freios. Vai deixar de morar em localhost. Um furo aqui não aparece
 * como erro em lugar nenhum — aparece como alguém dentro.
 */
const EMAIL = "painel@example.com";

function bancoLimpo(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  return db;
}

describe("senha do painel", () => {
  it("um banco novo não tem senha", () => {
    assert.equal(hasPassword(bancoLimpo()), false);
  });

  it("aceita a senha certa e recusa a errada", () => {
    const db = bancoLimpo();
    setPassword(db, EMAIL, "uma senha longa");
    assert.equal(hasPassword(db), true);
    assert.equal(verifyCredentials(db, EMAIL, "uma senha longa"), true);
    assert.equal(verifyCredentials(db, EMAIL, "uma senha longq"), false);
    assert.equal(verifyCredentials(db, EMAIL, ""), false);
  });

  it("recusa senha curta demais", () => {
    assert.throws(() => setPassword(bancoLimpo(), EMAIL, "1234567"));
  });

  // O arquivo do banco vai para a VPS e para backup. O que estiver escrito ali
  // sai da máquina junto.
  it("não guarda a senha em texto", () => {
    const db = bancoLimpo();
    setPassword(db, EMAIL, "senha-secreta-do-lucas");
    const row = db
      .prepare("SELECT value FROM settings WHERE key = 'auth_password'")
      .get() as Record<string, unknown>;
    assert.ok(!String(row["value"]).includes("senha-secreta-do-lucas"));
  });

  it("a mesma senha em bancos diferentes gera hashes diferentes", () => {
    const a = bancoLimpo();
    const b = bancoLimpo();
    setPassword(a, EMAIL, "mesma senha aqui");
    setPassword(b, EMAIL, "mesma senha aqui");
    const leia = (db: DatabaseSync) =>
      String(
        (
          db
            .prepare("SELECT value FROM settings WHERE key = 'auth_password'")
            .get() as Record<string, unknown>
        )["value"],
      );
    assert.notEqual(leia(a), leia(b), "sem salt, dois hashes iguais entregam os dois");
  });
});

describe("sessão", () => {
  it("aceita a sessão que ela mesma emitiu", () => {
    const db = bancoLimpo();
    setPassword(db, EMAIL, "uma senha longa");
    assert.equal(verifySession(db, createSession(db)), true);
  });

  it("recusa vazio, lixo e formato errado", () => {
    const db = bancoLimpo();
    setPassword(db, EMAIL, "uma senha longa");
    for (const t of [undefined, "", "lixo", "1.2.3", "abc.def"]) {
      assert.equal(verifySession(db, t), false, `deveria recusar: ${String(t)}`);
    }
  });

  // O ataque óbvio: pegar o cookie e empurrar a validade para frente.
  it("recusa validade esticada sem assinatura nova", () => {
    const db = bancoLimpo();
    setPassword(db, EMAIL, "uma senha longa");
    const token = createSession(db);
    const [, sig] = token.split(".");
    const futuro = Date.now() + 999 * 24 * 3600_000;
    assert.equal(verifySession(db, `${futuro}.${sig}`), false);
  });

  it("recusa sessão vencida", () => {
    const db = bancoLimpo();
    setPassword(db, EMAIL, "uma senha longa");
    const vencida = Date.now() - 1000;
    assert.equal(verifySession(db, `${vencida}.qualquercoisa`), false);
  });

  it("sessão de um banco não vale no outro", () => {
    const a = bancoLimpo();
    const b = bancoLimpo();
    setPassword(a, EMAIL, "uma senha longa");
    setPassword(b, EMAIL, "uma senha longa");
    assert.equal(verifySession(b, createSession(a)), false);
  });

  it("trocar a senha derruba as sessões abertas", () => {
    const db = bancoLimpo();
    setPassword(db, EMAIL, "senha antiga aqui");
    const antes = createSession(db);
    assert.equal(verifySession(db, antes), true);

    setPassword(db, EMAIL, "senha nova aqui");
    assert.equal(
      verifySession(db, antes),
      false,
      "quem sabia a senha antiga não pode continuar dentro",
    );
  });

  it("revogar derruba tudo sem trocar a senha", () => {
    const db = bancoLimpo();
    setPassword(db, EMAIL, "uma senha longa");
    const antes = createSession(db);
    revokeAllSessions(db);
    assert.equal(verifySession(db, antes), false);
    assert.equal(verifyCredentials(db, EMAIL, "uma senha longa"), true);
  });
});

describe("e-mail no login", () => {
  it("exige o e-mail certo junto da senha certa", () => {
    const db = bancoLimpo();
    setPassword(db, EMAIL, "uma senha longa");
    assert.equal(verifyCredentials(db, EMAIL, "uma senha longa"), true);
    assert.equal(
      verifyCredentials(db, "outro@example.com", "uma senha longa"),
      false,
      "senha certa com e-mail errado não entra",
    );
  });

  it("não implica com maiúsculas nem espaço", () => {
    const db = bancoLimpo();
    setPassword(db, "  Dono@Example.COM ", "uma senha longa");
    assert.equal(verifyCredentials(db, "dono@example.com", "uma senha longa"), true);
    assert.equal(verifyCredentials(db, " DONO@EXAMPLE.com ", "uma senha longa"), true);
  });

  it("recusa cadastro sem e-mail", () => {
    assert.throws(() => setPassword(bancoLimpo(), "   ", "uma senha longa"));
  });
});
