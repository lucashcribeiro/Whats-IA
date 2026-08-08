import { strict as assert } from "node:assert";
import { rmSync } from "node:fs";
import { after, describe, it } from "node:test";
import { config } from "./config.ts";
import { parseBridgeTimestamp } from "./bridge.ts";
import { senderName } from "./contacts.ts";
import {
  cancelAllPending,
  cancelDraft,
  claimForSending,
  confirmSent,
  enqueueDraft,
  getSettings,
  listDueDrafts,
  listPendingDrafts,
  markFailed,
  markSent,
  openZeloDb,
  recoverStuckSending,
  resolveMode,
  setChatRule,
  clearChatRule,
  getChatRule,
  setSetting,
  today,
} from "./store.ts";
import type { Settings } from "./types.ts";

const db = openZeloDb();

after(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(config.zeloDbPath + suffix, { force: true });
  }
});

const DM = "5511999999999@s.whatsapp.net";
const GROUP = "120363000000000000@g.us";

function settings(over: Partial<Settings> = {}): Settings {
  return {
    killSwitch: false,
    defaultMode: "off",
    groupsEnabled: false,
    sendDelaySeconds: 30,
    sendingEnabled: false,
    pollMs: 3000,
    debounceMs: 8000,
    ...over,
  };
}

describe("resolveMode", () => {
  it("usa o default global quando não há regra", () => {
    assert.equal(resolveMode(settings({ defaultMode: "off" }), DM, null), "off");
    assert.equal(resolveMode(settings({ defaultMode: "auto" }), DM, null), "auto");
  });

  it("trata grupos como dimensão separada do default global", () => {
    // Liberar 1:1 não pode, sozinho, soltar o agente em grupos.
    const s = settings({ defaultMode: "auto", groupsEnabled: false });
    assert.equal(resolveMode(s, DM, null), "auto");
    assert.equal(resolveMode(s, GROUP, null), "off");
  });

  it("liga grupos independentemente dos chats 1:1", () => {
    const s = settings({ defaultMode: "off", groupsEnabled: true });
    assert.equal(resolveMode(s, DM, null), "off");
    assert.equal(resolveMode(s, GROUP, null), "auto");
  });

  it("o override por chat vence o default e a flag de grupos", () => {
    const rule = {
      chatJid: GROUP,
      mode: "auto" as const,
      personaNote: null,
      agentId: null,
      updatedAt: "",
    };
    const s = settings({ defaultMode: "off", groupsEnabled: false });
    assert.equal(resolveMode(s, GROUP, rule), "auto");

    const off = { ...rule, chatJid: DM, mode: "off" as const };
    assert.equal(
      resolveMode(settings({ defaultMode: "auto" }), DM, off),
      "off",
    );
  });
});

describe("chat_rules", () => {
  it("grava, lê e remove o override", () => {
    setChatRule(db, DM, "auto", "responde curto, é meu irmão");
    const rule = getChatRule(db, DM);
    assert.equal(rule?.mode, "auto");
    assert.equal(rule?.personaNote, "responde curto, é meu irmão");

    clearChatRule(db, DM);
    assert.equal(getChatRule(db, DM), null);
  });
});

describe("outbox", () => {
  it("um rascunho com delay não vence antes da hora", () => {
    const id = enqueueDraft(db, {
      chatJid: DM,
      triggerMessageId: "msg-1",
      draft: "oi, tudo bem?",
      confidence: 0.9,
      reasoning: "saudação simples",
      delaySeconds: 300,
    });

    assert.ok(listPendingDrafts(db).some((d) => d.id === id));
    assert.ok(
      !listDueDrafts(db).some((d) => d.id === id),
      "rascunho agendado para daqui a 5 min não pode estar vencido",
    );

    assert.equal(cancelDraft(db, id), true);
    assert.equal(cancelDraft(db, id), false, "cancelar duas vezes não faz nada");
  });

  it("delay zero vence imediatamente e pode ser marcado como enviado", () => {
    const id = enqueueDraft(db, {
      chatJid: DM,
      triggerMessageId: "msg-2",
      draft: "tô a caminho",
      confidence: 0.8,
      reasoning: null,
      delaySeconds: 0,
    });

    assert.ok(listDueDrafts(db).some((d) => d.id === id));
    markSent(db, id);

    const pending = listPendingDrafts(db).map((d) => d.id);
    assert.ok(!pending.includes(id));
  });

  it("cancelar tudo esvazia a fila — é o que o kill switch faz", () => {
    for (let i = 0; i < 3; i++) {
      enqueueDraft(db, {
        chatJid: DM,
        triggerMessageId: `bulk-${i}`,
        draft: "rascunho",
        confidence: null,
        reasoning: null,
        delaySeconds: 60,
      });
    }
    assert.ok(cancelAllPending(db) >= 3);
    assert.equal(listPendingDrafts(db).length, 0);
  });

  it("um rascunho enviado não pode ser cancelado depois", () => {
    const id = enqueueDraft(db, {
      chatJid: DM,
      triggerMessageId: "msg-3",
      draft: "já foi",
      confidence: null,
      reasoning: null,
      delaySeconds: 0,
    });
    markSent(db, id);
    assert.equal(cancelDraft(db, id), false);
  });
});

describe("settings", () => {
  it("lê os defaults conservadores de uma instalação nova", () => {
    const s = getSettings(db);
    assert.equal(s.sendingEnabled, false, "envio começa desligado");
    assert.equal(s.defaultMode, "off", "chats 1:1 começam sem resposta automática");
    assert.equal(s.groupsEnabled, false, "grupos começam desligados");
  });

  it("converte valores gravados como texto", () => {
    setSetting(db, "send_delay_seconds", "45");
    setSetting(db, "kill_switch", "1");
    const s = getSettings(db);
    assert.equal(s.sendDelaySeconds, 45);
    assert.equal(s.killSwitch, true);
    setSetting(db, "kill_switch", "0");
  });
});

describe("parseBridgeTimestamp", () => {
  it("aceita o formato que o driver Go grava", () => {
    // mattn/go-sqlite3 grava com espaço no lugar do "T" e nanossegundos.
    const d = parseBridgeTimestamp("2025-08-06 10:26:00.123456789-03:00");
    assert.equal(d.getUTCFullYear(), 2025);
    assert.equal(d.getUTCHours(), 13, "offset -03:00 deve ser aplicado");
  });

  it("aceita ISO 8601 direto", () => {
    const d = parseBridgeTimestamp("2025-08-06T10:26:00Z");
    assert.equal(d.toISOString(), "2025-08-06T10:26:00.000Z");
  });

  it("não explode com lixo", () => {
    assert.equal(parseBridgeTimestamp(null).getTime(), 0);
    assert.equal(parseBridgeTimestamp("").getTime(), 0);
    assert.equal(parseBridgeTimestamp("não é data").getTime(), 0);
  });
});

describe("today", () => {
  it("usa o dia local, não UTC", () => {
    // 23h em São Paulo (UTC-3) ainda é o mesmo dia local, mas já é o dia
    // seguinte em UTC. A triagem precisa seguir o dia do Lucas.
    const late = new Date(2025, 7, 6, 23, 30);
    assert.equal(today(late), "2025-08-06");
  });
});

/**
 * Telefone e LID são a mesma pessoa.
 *
 * A regra da conversa era gravada com o identificador que veio na mensagem, e
 * lida do mesmo jeito — funcionava por coincidência. Bastava o mesmo contato
 * chegar pelos dois caminhos para existirem duas regras: "responde" por um,
 * "só lê" pelo outro, dependendo de como a mensagem entrasse.
 */
describe("chave da conversa nas regras", () => {
  it("guarda e lê a regra por uma chave só", () => {
    const db = openZeloDb();
    const jid = "5599111112222@s.whatsapp.net";

    setChatRule(db, jid, "auto", null);
    const lida = getChatRule(db, jid);
    assert.equal(lida?.mode, "auto");
    // A chave gravada precisa ser a canônica, não o que veio na chamada.
    assert.equal(lida?.chatJid, jid);

    clearChatRule(db, jid);
    assert.equal(getChatRule(db, jid), null);
    db.close();
  });
});

// Trocar o modo pela interface não pode desatribuir o agente da conversa.
//
// Era o comportamento antes: a ação do painel chama setChatRule só com o modo, e
// os padrões `null` zeravam agente e nota junto. Numa conversa com persona
// assumida como IA, o efeito é o agente voltar a se passar pelo Lucas depois de
// um clique que só prometia ligar ou desligar a resposta.
describe("setChatRule preserva o que não foi passado", () => {
  const jid = "5511999999999@s.whatsapp.net";
  // A foreign key exige um agente que exista de verdade.
  const agenteId = Number(
    (db.prepare("SELECT id FROM agents LIMIT 1").get() as Record<string, unknown>)["id"],
  );

  it("trocar só o modo mantém agente e nota", () => {
    setChatRule(db, jid, "auto", "chama de doutor", agenteId);
    setChatRule(db, jid, "off");

    const r = getChatRule(db, jid);
    assert.equal(r?.mode, "off");
    assert.equal(r?.agentId, agenteId);
    assert.equal(r?.personaNote, "chama de doutor");
  });

  it("null continua apagando de propósito", () => {
    setChatRule(db, jid, "auto", "nota", agenteId);
    setChatRule(db, jid, "auto", null, null);

    const r = getChatRule(db, jid);
    assert.equal(r?.agentId, null);
    assert.equal(r?.personaNote, null);
  });
});

// Envio duplicado: a mesma mensagem chegando duas vezes no WhatsApp.
//
// A causa era a fila ser compartilhada entre dois processos. O envio manual do
// painel gravava o rascunho como `pending` e só o marcava enviado DEPOIS que o
// POST ao bridge voltava — 170ms a 1s. Nesse intervalo a linha estava pendente e
// vencida na mesma fila que o daemon drena a cada 500ms, e o daemon mandava de
// novo. Medido em produção: 185ms de POST não duplicou, 431ms e 969ms sim.
//
// A reivindicação tira a linha da fila ANTES do envio, e é atômica: quem chegar
// depois recebe false e não manda nada.
describe("reivindicação de rascunho antes do envio", () => {
  const jid = "5511888888888@s.whatsapp.net";

  function enfileira(texto: string): number {
    return enqueueDraft(db, {
      chatJid: jid,
      triggerMessageId: null,
      draft: texto,
      confidence: null,
      reasoning: null,
      delaySeconds: 0,
    });
  }

  it("um rascunho vencido está na fila até ser reivindicado", () => {
    const id = enfileira("oi");
    assert.ok(listDueDrafts(db).some((d) => d.id === id));

    assert.equal(claimForSending(db, id), true);
    assert.equal(
      listDueDrafts(db).some((d) => d.id === id),
      false,
      "depois de reivindicado, o daemon não pode mais ver este rascunho",
    );
  });

  it("a segunda reivindicação do mesmo rascunho é recusada", () => {
    const id = enfileira("essa é a que duplicava");
    assert.equal(claimForSending(db, id), true);
    assert.equal(
      claimForSending(db, id),
      false,
      "o segundo processo não pode enviar a mesma mensagem",
    );
  });

  it("a pendência só nasce na confirmação, não na reivindicação", () => {
    const id = enqueueDraft(db, {
      chatJid: jid,
      triggerMessageId: null,
      draft: "mando os documentos hoje",
      confidence: null,
      reasoning: null,
      delaySeconds: 0,
      promiseWhat: "mandar os documentos",
      promiseWhen: "hoje",
    });

    claimForSending(db, id);
    assert.equal(promisesFor(db, id), 0, "reivindicar não cria pendência");

    confirmSent(db, id);
    assert.equal(promisesFor(db, id), 1, "confirmar cria a pendência");

    confirmSent(db, id);
    assert.equal(promisesFor(db, id), 1, "confirmar de novo não duplica");
  });
});

function promisesFor(database: typeof db, outboxId: number): number {
  const row = database
    .prepare("SELECT COUNT(*) AS c FROM promises WHERE outbox_id = ?")
    .get(outboxId) as Record<string, unknown>;
  return Number(row["c"]);
}

describe("falha e recuperação de um rascunho reivindicado", () => {
  const jid = "5511777777777@s.whatsapp.net";

  function enfileiraEReivindica(texto: string): number {
    const id = enqueueDraft(db, {
      chatJid: jid,
      triggerMessageId: null,
      draft: texto,
      confidence: null,
      reasoning: null,
      delaySeconds: 0,
    });
    claimForSending(db, id);
    return id;
  }

  function statusDe(id: number): string {
    const row = db
      .prepare("SELECT status FROM outbox WHERE id = ?")
      .get(id) as Record<string, unknown>;
    return String(row["status"]);
  }

  it("markFailed alcança um rascunho já reivindicado", () => {
    const id = enfileiraEReivindica("vai falhar");
    markFailed(db, id, "bridge fora do ar");
    assert.equal(statusDe(id), "failed");
  });

  // Se o processo morre entre reivindicar e confirmar, não há como saber se a
  // mensagem chegou. Ela é fechada como falha e NÃO volta para a fila: reenviar
  // às cegas é o duplicado que a reivindicação existe para impedir.
  it("um rascunho preso em envio vira falha no boot e não volta para a fila", () => {
    const id = enfileiraEReivindica("processo morreu aqui");
    assert.equal(statusDe(id), "sending");

    assert.ok(recoverStuckSending(db) >= 1);
    assert.equal(statusDe(id), "failed");
    assert.equal(
      listDueDrafts(db).some((d) => d.id === id),
      false,
      "não pode voltar para a fila: reenviar às cegas duplicaria",
    );
  });
});

// Num grupo, o bridge entrega o remetente como LID — um número opaco. O painel
// e o prompt mostravam esse número cru, então o agente lia a conversa sem saber
// quem era quem.
describe("nome de quem escreveu num grupo", () => {
  it("nunca devolve o identificador cru", () => {
    const r = senderName("27075641610404@lid", "Grupo Teste");
    assert.notEqual(r, "27075641610404");
  });

  it("desconhecidos continuam distinguíveis entre si", () => {
    const a = senderName("999999999999901@lid", "grupo");
    const b = senderName("999999999999902@lid", "grupo");
    assert.notEqual(
      a,
      b,
      "dois desconhecidos com o mesmo rótulo apagam quem falou o quê",
    );
  });

  it("remetente vazio cai no nome da conversa", () => {
    assert.equal(senderName("", "Grupo Teste"), "Grupo Teste");
    assert.equal(senderName("   ", "Grupo Teste"), "Grupo Teste");
  });

  it("aceita remetente com e sem o sufixo do servidor", () => {
    assert.equal(
      senderName("5511999998888", "x"),
      senderName("5511999998888@s.whatsapp.net", "x"),
    );
  });
});

// Ler custa. Medido em 30 dias: 47 conversas eram lidas e nunca respondidas, e
// isso foi 56% do gasto. O estado "ignorar" existe para cortar isso — e a
// diferença entre ele e "off" é justamente onde a checagem acontece.
describe("estado ignorar", () => {
  const grupo = "120363000000000001@g.us";

  it("aceita os três estados", () => {
    for (const m of ["auto", "off", "ignorar"] as const) {
      setChatRule(db, grupo, m);
      assert.equal(getChatRule(db, grupo)?.mode, m);
    }
  });

  // Duas camadas: o CHECK recusa o valor estranho na escrita, e `modoDe` cobre
  // linha vinda de banco antigo, gravada antes de a constraint existir. A
  // segunda só é exercitável em bancos migrados, então aqui se afirma a
  // primeira — que é a que impede o estado inválido de nascer.
  it("o banco recusa modo que não existe", () => {
    assert.throws(
      () =>
        db
          .prepare(
            "INSERT OR REPLACE INTO chat_rules (chat_jid, mode, updated_at) VALUES (?, 'lixo', ?)",
          )
          .run("5511777000001@s.whatsapp.net", "2026-08-07T00:00:00Z"),
      "um modo inválido gravado viraria comportamento imprevisível no daemon",
    );
  });

  it("resolveMode devolve ignorar quando a conversa pede", () => {
    setChatRule(db, grupo, "ignorar");
    const settings = { ...getSettings(db), groupsEnabled: true };
    assert.equal(
      resolveMode(settings, grupo, getChatRule(db, grupo)),
      "ignorar",
      "a regra da conversa vence o padrão global, inclusive para não ler",
    );
  });
});
