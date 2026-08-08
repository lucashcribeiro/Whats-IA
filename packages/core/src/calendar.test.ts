import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import {
  agentEventsFor,
  canRescheduleFrom,
  describeAvailability,
  mirrorIsFresh,
  mirrorSuspect,
  recordSync,
  recordAgentEvent,
  replaceEvents,
  updateAgentEvent,
  type SchedulingRules,
} from "./calendar.ts";
import { SCHEMA } from "./schema.ts";

/**
 * A disponibilidade decide quais horários o agente oferece a uma pessoa real.
 * Um furo aqui não dá erro em lugar nenhum: vira uma call marcada em cima de
 * outra, e o Lucas só descobre na hora.
 */

const REGRAS: SchedulingRules = {
  enabled: true,
  autoCreate: false,
  workStart: "09:00",
  workEnd: "18:00",
  workDays: [1, 2, 3, 4, 5],
  slotMinutes: 60,
  minNoticeHours: 0,
};

/** Banco em memória com a agenda pedida. */
function comEventos(
  eventos: { inicio: string; fim: string; allDay?: boolean }[],
): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  replaceEvents(
    db,
    eventos.map((e, i) => ({
      id: `e${i}`,
      calendarId: "principal",
      title: "reunião",
      startsAt: e.inicio,
      endsAt: e.fim,
      allDay: e.allDay ?? false,
      location: null,
    })),
  );
  return db;
}

/** Data local, para o teste não depender do fuso da máquina. */
function local(dia: number, hora: number, minuto = 0): string {
  const d = new Date(2026, 7, dia, hora, minuto, 0, 0);
  return d.toISOString();
}

describe("describeAvailability", () => {
  it("mostra o expediente inteiro quando não há nada marcado", () => {
    const db = comEventos([]);
    // Segunda, 10 de agosto de 2026, às 8h — antes de o expediente abrir.
    const texto = describeAvailability(db, REGRAS, 1, new Date(2026, 7, 10, 8));
    assert.match(texto, /segunda 10\/08: 09:00–18:00/);
    db.close();
  });

  it("abre buraco em volta do que está marcado", () => {
    const db = comEventos([{ inicio: local(10, 12), fim: local(10, 13) }]);
    const texto = describeAvailability(db, REGRAS, 1, new Date(2026, 7, 10, 8));
    assert.match(texto, /09:00–12:00/);
    assert.match(texto, /13:00–18:00/);
    db.close();
  });

  it("descarta vão menor que a duração do compromisso", () => {
    // Sobram 30 minutos entre os dois eventos, e a regra pede blocos de 60.
    // Oferecer esse vão marcaria uma call de uma hora num buraco de meia.
    const db = comEventos([
      { inicio: local(10, 9), fim: local(10, 12) },
      { inicio: local(10, 12, 30), fim: local(10, 18) },
    ]);
    const texto = describeAvailability(db, REGRAS, 1, new Date(2026, 7, 10, 8));
    assert.match(texto, /segunda 10\/08: sem horário livre/);
    db.close();
  });

  it("funde eventos sobrepostos em vez de contar o vão duas vezes", () => {
    const db = comEventos([
      { inicio: local(10, 10), fim: local(10, 14) },
      { inicio: local(10, 11), fim: local(10, 12) },
    ]);
    const texto = describeAvailability(db, REGRAS, 1, new Date(2026, 7, 10, 8));
    assert.match(texto, /09:00–10:00/);
    assert.match(texto, /14:00–18:00/);
    // O evento de dentro não pode reabrir o intervalo que o de fora ocupa.
    assert.doesNotMatch(texto, /12:00–/);
    db.close();
  });

  it("bloqueia o dia inteiro quando há evento de dia inteiro", () => {
    const db = comEventos([
      { inicio: local(10, 0), fim: local(11, 0), allDay: true },
    ]);
    const texto = describeAvailability(db, REGRAS, 1, new Date(2026, 7, 10, 8));
    assert.match(texto, /indisponível o dia todo/);
    db.close();
  });

  it("pula os dias fora do expediente", () => {
    const db = comEventos([]);
    // Sexta 7 a domingo 9: o fim de semana não pode aparecer.
    const texto = describeAvailability(db, REGRAS, 3, new Date(2026, 7, 7, 8));
    assert.match(texto, /sexta 07\/08/);
    assert.doesNotMatch(texto, /sábado/);
    assert.doesNotMatch(texto, /domingo/);
    db.close();
  });

  it("respeita a antecedência mínima cortando o começo de hoje", () => {
    const db = comEventos([]);
    const regras = { ...REGRAS, minNoticeHours: 3 };
    // 09:00 + 3h de antecedência: nada antes das 12:00.
    const texto = describeAvailability(db, regras, 1, new Date(2026, 7, 10, 9));
    assert.match(texto, /12:00–18:00/);
    db.close();
  });

  it("não oferece nada quando a agenda está cheia o período todo", () => {
    const db = comEventos([{ inicio: local(10, 9), fim: local(10, 18) }]);
    const texto = describeAvailability(db, REGRAS, 1, new Date(2026, 7, 10, 8));
    assert.match(texto, /sem horário livre/);
    db.close();
  });
});

// ---------------------------------------------------------------------------
// Procedência dos eventos.
//
// A regra do Lucas: a agente pode criar e remarcar o que ela criou, e jamais
// tocar num compromisso que já estava na agenda. Como o Google não guarda essa
// distinção, ela vive aqui — e é conferida imediatamente antes de qualquer
// escrita, não só no prompt.
describe("eventos criados pelo agente", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);

  const SQUAD = "120363000000000001@g.us";
  const OUTRA = "5511999999999@s.whatsapp.net";

  function daquiA(horas: number): string {
    return new Date(Date.now() + horas * 3600_000).toISOString();
  }

  it("registra um evento criado e o encontra pela conversa", () => {
    recordAgentEvent(db, {
      eventId: "evt-call-bia",
      chatJid: SQUAD,
      title: "Call sobre automatização",
      startsAt: daquiA(48),
      endsAt: daquiA(49),
    });

    const meus = agentEventsFor(db, SQUAD);
    assert.equal(meus.length, 1);
    assert.equal(meus[0]?.eventId, "evt-call-bia");
  });

  it("o evento de uma conversa não aparece em outra", () => {
    assert.equal(agentEventsFor(db, OUTRA).length, 0);
  });

  it("pode remarcar o que criou, na conversa que criou", () => {
    assert.equal(canRescheduleFrom(db, SQUAD, "evt-call-bia"), true);
  });

  // O caso que a regra existe para impedir: mover o compromisso do dentista
  // para abrir espaço para uma call.
  it("não pode remarcar evento que não foi ele que criou", () => {
    assert.equal(canRescheduleFrom(db, SQUAD, "evt-dentista"), false);
  });

  it("não pode remarcar a partir de outra conversa", () => {
    assert.equal(canRescheduleFrom(db, OUTRA, "evt-call-bia"), false);
  });

  it("não pode remarcar o que já aconteceu", () => {
    recordAgentEvent(db, {
      eventId: "evt-passado",
      chatJid: SQUAD,
      title: "Já foi",
      startsAt: daquiA(-48),
      endsAt: daquiA(-47),
    });
    assert.equal(canRescheduleFrom(db, SQUAD, "evt-passado"), false);
    assert.equal(
      agentEventsFor(db, SQUAD).some((e) => e.eventId === "evt-passado"),
      false,
      "evento passado não entra na lista que vai para o prompt",
    );
  });

  it("evento sem id não é registrado — falha fechada", () => {
    recordAgentEvent(db, {
      eventId: "",
      chatJid: SQUAD,
      title: "Sem id",
      startsAt: daquiA(72),
      endsAt: daquiA(73),
    });
    assert.equal(
      agentEventsFor(db, SQUAD).some((e) => e.title === "Sem id"),
      false,
    );
  });

  it("o remarque atualiza o horário registrado", () => {
    const novo = daquiA(72);
    updateAgentEvent(db, "evt-call-bia", novo, daquiA(73));
    const e = agentEventsFor(db, SQUAD).find((x) => x.eventId === "evt-call-bia");
    assert.equal(e?.startsAt, novo);
    assert.ok(e?.updatedAt);
  });
});

// ---------------------------------------------------------------------------
// Frescura do espelho.
//
// A disponibilidade que o agente lê vem daqui. Um espelho incompleto responde
// "livre" para horário ocupado — e com a criação de evento ligada isso vira
// uma call marcada em cima de outra, sem erro em lugar nenhum.
describe("frescura e desconfiança do espelho", () => {
  function novo(): DatabaseSync {
    const db = new DatabaseSync(":memory:");
    db.exec(SCHEMA);
    return db;
  }

  it("sem sincronização nenhuma, não é fresco", () => {
    const db = novo();
    assert.equal(mirrorIsFresh(db), false);
    assert.equal(mirrorSuspect(db), false);
  });

  it("uma sincronização boa deixa o espelho fresco", () => {
    const db = novo();
    recordSync(db, { count: 69, ok: true });
    assert.equal(mirrorIsFresh(db), true);
    assert.equal(mirrorSuspect(db), false);
  });

  // O caso que motivou tudo isto: o connector estourou os turnos, a consulta
  // voltou cortada, e o carimbo recente fez o espelho parecer confiável.
  it("queda brusca na contagem torna o espelho suspeito", () => {
    const db = novo();
    recordSync(db, { count: 69, ok: true });
    recordSync(db, { count: 3, ok: true });
    assert.equal(mirrorSuspect(db), true);
    assert.equal(
      mirrorIsFresh(db),
      false,
      "suspeito não pode passar por fresco, por mais recente que seja",
    );
  });

  it("cair para zero depois de ter eventos é suspeito", () => {
    const db = novo();
    recordSync(db, { count: 40, ok: true });
    recordSync(db, { count: 0, ok: true });
    assert.equal(mirrorSuspect(db), true);
  });

  // Agenda vazia de verdade não pode ser tratada como erro para sempre.
  it("agenda que sempre esteve vazia não é suspeita", () => {
    const db = novo();
    recordSync(db, { count: 0, ok: true });
    recordSync(db, { count: 0, ok: true });
    assert.equal(mirrorSuspect(db), false);
    assert.equal(mirrorIsFresh(db), true);
  });

  it("uma sincronização que falhou torna o espelho suspeito", () => {
    const db = novo();
    recordSync(db, { count: 69, ok: true });
    recordSync(db, { count: 0, ok: false, error: "error_max_turns" });
    assert.equal(mirrorSuspect(db), true);
    assert.equal(mirrorIsFresh(db), false);
  });

  // Sem isto, a falha viraria a referência e a sincronização seguinte pareceria
  // uma recuperação enorme a partir de zero.
  it("a falha não vira a contagem de referência", () => {
    const db = novo();
    recordSync(db, { count: 69, ok: true });
    recordSync(db, { count: 0, ok: false, error: "error_max_turns" });
    recordSync(db, { count: 4, ok: true });
    assert.equal(
      mirrorSuspect(db),
      true,
      "4 contra os 69 de antes continua sendo queda brusca",
    );
  });

  it("uma queda pequena é normal — eventos saem da janela", () => {
    const db = novo();
    recordSync(db, { count: 69, ok: true });
    recordSync(db, { count: 62, ok: true });
    assert.equal(mirrorSuspect(db), false);
  });
});
