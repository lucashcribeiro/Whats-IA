import { strict as assert } from "node:assert";
import { rmSync } from "node:fs";
import { after, describe, it } from "node:test";
import { config } from "./config.ts";
import { openZeloDb } from "./store.ts";
import {
  createCategory,
  deleteCategory,
  listCategories,
  reorderCategories,
  silentSlugs,
  slugify,
  updateCategory,
} from "./categories.ts";

const db = openZeloDb();

after(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(config.zeloDbPath + suffix, { force: true });
  }
});

describe("etiquetas da triagem", () => {
  it("nasce com as cinco de sempre e uma silenciosa", () => {
    const cats = listCategories(db);
    assert.equal(cats.length, 5);
    assert.deepEqual([...silentSlugs(db)], ["ignoravel"]);
  });

  it("renomear não mexe no slug — o histórico da triagem continua válido", () => {
    assert.equal(updateCategory(db, "aguardando_voce", { label: "me responde" }), true);
    const c = listCategories(db).find((x) => x.slug === "aguardando_voce");
    assert.equal(c?.label, "me responde");
    assert.equal(c?.slug, "aguardando_voce");
  });

  it("cria etiqueta nova com slug sem acento", () => {
    const slug = createCategory(db, { label: "rolê", description: "combinar rolê." });
    assert.equal(slug, "role");
    assert.ok(listCategories(db).some((c) => c.slug === "role"));
  });

  it("dois rótulos que normalizam igual não colidem", () => {
    const a = createCategory(db, { label: "role", description: "outro." });
    assert.equal(a, "role_2");
  });

  it("slugify não devolve string vazia", () => {
    assert.equal(slugify("!!!"), "etiqueta");
    assert.equal(slugify("Aguardando Você"), "aguardando_voce");
  });

  it("reordena pela lista recebida", () => {
    const antes = listCategories(db).map((c) => c.slug);
    reorderCategories(db, [...antes].reverse());
    assert.deepEqual(listCategories(db).map((c) => c.slug), [...antes].reverse());
  });

  // Sem nenhuma etiqueta silenciosa o agente perde o único jeito de decidir
  // não responder, e passa a responder toda mensagem que chega. Por isso a
  // recusa é da camada de dados, e não só da interface.
  it("recusa apagar a última etiqueta silenciosa", () => {
    assert.equal(deleteCategory(db, "ignoravel"), false);
    assert.ok(listCategories(db).some((c) => c.slug === "ignoravel"));
  });

  it("recusa tirar a flag de silêncio da última silenciosa", () => {
    assert.equal(updateCategory(db, "ignoravel", { silent: false }), false);
    assert.equal(silentSlugs(db).has("ignoravel"), true);
  });

  it("com duas silenciosas, apagar uma delas passa", () => {
    createCategory(db, { label: "quieto", description: "nada.", silent: true });
    assert.equal(silentSlugs(db).size, 2);
    assert.equal(deleteCategory(db, "quieto"), true);
    assert.equal(silentSlugs(db).size, 1);
  });

  it("apagar uma etiqueta comum passa", () => {
    assert.equal(deleteCategory(db, "role_2"), true);
    assert.ok(!listCategories(db).some((c) => c.slug === "role_2"));
  });

  it("apagar etiqueta que não existe devolve false", () => {
    assert.equal(deleteCategory(db, "nao_existe"), false);
  });
});

describe("a triagem aceita etiqueta criada depois", () => {
  // O CHECK antigo em triage.category rejeitaria isto. A migração o remove; sem
  // ela, a primeira etiqueta nova quebraria a gravação no daemon, com a
  // conversa já classificada e o erro só no log.
  it("grava uma categoria que não existia no enum original", () => {
    const slug = createCategory(db, { label: "cobrança", description: "cobrar." });
    db.prepare(
      `INSERT OR REPLACE INTO triage (chat_jid, day, category, summary, needs_you, updated_at)
       VALUES (?, ?, ?, ?, 0, ?)`,
    ).run("teste@s.whatsapp.net", "2026-08-07", slug, "resumo", "2026-08-07T00:00:00Z");

    const row = db
      .prepare("SELECT category FROM triage WHERE chat_jid = ?")
      .get("teste@s.whatsapp.net") as Record<string, unknown>;
    assert.equal(String(row["category"]), "cobranca");
  });
});
