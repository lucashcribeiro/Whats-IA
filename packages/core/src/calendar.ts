import type { DatabaseSync } from "node:sqlite";
import { getSetting, nowIso } from "./store.ts";
import { canonicalJid } from "./contacts.ts";

/**
 * Espelho local da agenda e regras de agendamento.
 *
 * Consultar o connector custa ~14 segundos, tempo demais para o carregamento de
 * uma página. O daemon sincroniza em segundo plano e a interface lê daqui — a
 * agenda de verdade continua sendo a do Google; isto é uma cópia para leitura.
 */

export type CalendarEvent = {
  id: string;
  calendarId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  location: string | null;
  syncedAt: string;
};

/** Regras que o agente respeita ao propor horários. */
export type SchedulingRules = {
  enabled: boolean;
  /** Pode criar o evento sozinho, ou apenas propor horários. */
  autoCreate: boolean;
  workStart: string;
  workEnd: string;
  /** 1 = segunda … 7 = domingo. */
  workDays: number[];
  slotMinutes: number;
  minNoticeHours: number;
};

function num(raw: unknown): number {
  if (typeof raw === "bigint") return Number(raw);
  if (typeof raw === "number") return raw;
  const n = Number(raw ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function str(raw: unknown): string {
  return typeof raw === "string" ? raw : raw == null ? "" : String(raw);
}

const DIAS = ["", "segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"];

export function getSchedulingRules(db: DatabaseSync): SchedulingRules {
  const read = (k: string, d: string) => getSetting(db, k) ?? d;
  const dias = read("work_days", "1,2,3,4,5")
    .split(",")
    .map((d) => Number.parseInt(d.trim(), 10))
    .filter((d) => d >= 1 && d <= 7);

  return {
    enabled: read("scheduling_enabled", "0") === "1",
    autoCreate: read("scheduling_auto_create", "0") === "1",
    workStart: read("work_start", "09:00"),
    workEnd: read("work_end", "18:00"),
    workDays: dias.length > 0 ? dias : [1, 2, 3, 4, 5],
    slotMinutes: Math.max(15, num(read("slot_minutes", "60"))),
    minNoticeHours: Math.max(0, num(read("min_notice_hours", "2"))),
  };
}

/** As regras em português, prontas para entrar no prompt do agente. */
export function describeRules(rules: SchedulingRules): string {
  const dias = rules.workDays.map((d) => DIAS[d] ?? "").filter(Boolean).join(", ");
  const linhas = [
    `Só ofereça horários entre ${rules.workStart} e ${rules.workEnd}, de ${dias}.`,
    `Cada compromisso dura ${rules.slotMinutes} minutos, salvo indicação em contrário.`,
  ];
  if (rules.minNoticeHours > 0) {
    linhas.push(
      `Não ofereça nada com menos de ${rules.minNoticeHours}h de antecedência.`,
    );
  }
  linhas.push(
    rules.autoCreate
      ? "Quando o horário estiver acertado, crie o evento na agenda."
      : "Nunca crie evento. Apenas proponha ou confirme horários — o Lucas registra depois.",
  );
  return linhas.join("\n");
}

// ------------------------------------------------------------------ eventos

function rowToEvent(row: Record<string, unknown>): CalendarEvent {
  return {
    id: str(row["id"]),
    calendarId: str(row["calendar_id"]),
    title: str(row["title"]),
    startsAt: str(row["starts_at"]),
    endsAt: str(row["ends_at"]),
    allDay: num(row["all_day"]) === 1,
    location: row["location"] == null ? null : str(row["location"]),
    syncedAt: str(row["synced_at"]),
  };
}

/**
 * Substitui a janela sincronizada inteira.
 *
 * Apagar antes de inserir é o que faz eventos cancelados no Google sumirem
 * daqui — um upsert deixaria compromissos fantasma para sempre.
 */
export function replaceEvents(
  db: DatabaseSync,
  events: Omit<CalendarEvent, "syncedAt">[],
): void {
  const now = nowIso();
  db.exec("BEGIN");
  try {
    db.exec("DELETE FROM calendar_events");
    const insert = db.prepare(
      `INSERT OR REPLACE INTO calendar_events
         (id, calendar_id, title, starts_at, ends_at, all_day, location, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const e of events) {
      insert.run(
        e.id,
        e.calendarId,
        e.title,
        e.startsAt,
        e.endsAt,
        e.allDay ? 1 : 0,
        e.location,
        now,
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function listEvents(db: DatabaseSync, limit = 100): CalendarEvent[] {
  const rows = db
    .prepare(
      "SELECT * FROM calendar_events ORDER BY starts_at ASC LIMIT ?",
    )
    .all(limit) as Record<string, unknown>[];
  return rows.map(rowToEvent);
}

/** Quando a agenda foi sincronizada pela última vez. */
/**
 * Registra uma tentativa de sincronização.
 *
 * Chamada mesmo quando a sincronização falha ou volta vazia — é justamente o
 * registro dessas que permite distinguir "a agenda está vazia" de "a consulta
 * não trouxe tudo".
 */
export function recordSync(
  db: DatabaseSync,
  input: { count: number; ok: boolean; error?: string | null },
): void {
  const anterior = syncStatus(db);
  db.prepare(
    `INSERT INTO calendar_sync (id, synced_at, event_count, previous_count, ok, error)
     VALUES (1, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       synced_at = excluded.synced_at,
       event_count = excluded.event_count,
       previous_count = excluded.previous_count,
       ok = excluded.ok,
       error = excluded.error`,
  ).run(
    nowIso(),
    input.count,
    // Só uma sincronização boa vira referência: comparar contra o resultado de
    // uma que falhou faria a próxima parecer uma recuperação.
    anterior?.ok ? anterior.count : (anterior?.previousCount ?? 0),
    input.ok ? 1 : 0,
    input.error ?? null,
  );
}

export type SyncStatus = {
  syncedAt: string;
  count: number;
  previousCount: number;
  ok: boolean;
  error: string | null;
};

export function syncStatus(db: DatabaseSync): SyncStatus | null {
  const row = db.prepare("SELECT * FROM calendar_sync WHERE id = 1").get() as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  return {
    syncedAt: String(row["synced_at"]),
    count: Number(row["event_count"] ?? 0),
    previousCount: Number(row["previous_count"] ?? 0),
    ok: Number(row["ok"] ?? 0) === 1,
    error: row["error"] == null ? null : String(row["error"]),
  };
}

/**
 * O espelho parece incompleto?
 *
 * Uma queda brusca na contagem não acontece por si: a janela é de 28 dias
 * rolantes, e os eventos saem dela aos poucos. Perder metade de uma vez é
 * sintoma de consulta cortada no meio — o `error_max_turns` que aparece no log
 * é exatamente isso —, e nesse caso responder rápido pelo espelho é responder
 * errado. Melhor pagar os ~11s do caminho ao vivo.
 */
export function mirrorSuspect(db: DatabaseSync): boolean {
  const s = syncStatus(db);
  if (!s) return false;
  if (!s.ok) return true;
  if (s.previousCount >= 5 && s.count < s.previousCount * 0.5) return true;
  return s.count === 0 && s.previousCount > 0;
}

export function lastSync(db: DatabaseSync): string | null {
  const s = syncStatus(db);
  if (s) return s.syncedAt;

  // Banco anterior a esta tabela: cai no comportamento antigo em vez de
  // parecer que nunca sincronizou.
  const row = db
    .prepare("SELECT MAX(synced_at) AS m FROM calendar_events")
    .get() as Record<string, unknown> | undefined;
  const value = row?.["m"];
  return value == null ? null : String(value);
}

/**
 * Eventos que tocam o intervalo pedido.
 *
 * A comparação é por sobreposição, e não por início dentro da janela: um evento
 * que começa no domingo e atravessa a madrugada de segunda pertence às duas
 * semanas, e sumiria de uma delas se filtrássemos só pelo início.
 */
export function listEventsBetween(
  db: DatabaseSync,
  startIso: string,
  endIso: string,
): CalendarEvent[] {
  const rows = db
    .prepare(
      `SELECT * FROM calendar_events
       WHERE starts_at < ? AND ends_at > ?
       ORDER BY starts_at ASC`,
    )
    .all(endIso, startIso) as Record<string, unknown>[];
  return rows.map(rowToEvent);
}

/** Eventos agrupados por dia, para a interface. */
export function eventsByDay(
  db: DatabaseSync,
  limit = 100,
): { day: string; events: CalendarEvent[] }[] {
  const grupos = new Map<string, CalendarEvent[]>();
  for (const e of listEvents(db, limit)) {
    const dia = e.startsAt.slice(0, 10);
    const lista = grupos.get(dia);
    if (lista) lista.push(e);
    else grupos.set(dia, [e]);
  }
  return [...grupos.entries()].map(([day, events]) => ({ day, events }));
}

/**
 * Idade máxima do espelho para ele valer como fonte de disponibilidade.
 *
 * A sincronização roda a cada 10 minutos; 25 dá folga para uma rodada falhar
 * sem que o agente comece a propor horário com base em dado velho.
 */
export const MIRROR_MAX_AGE_MS = 25 * 60_000;

/** O espelho é recente o bastante para responder sobre horários sem consultar? */
export function mirrorIsFresh(db: DatabaseSync, now = Date.now()): boolean {
  // Espelho suspeito não é fresco, por mais recente que seja o carimbo. Um
  // espelho incompleto responde "livre" para horário ocupado, e isso é pior do
  // que responder devagar.
  if (mirrorSuspect(db)) return false;

  const sincronizado = lastSync(db);
  if (!sincronizado) return false;
  const t = new Date(sincronizado).getTime();
  return Number.isFinite(t) && now - t <= MIRROR_MAX_AGE_MS;
}

/**
 * Disponibilidade em texto, para entrar direto no prompt do agente.
 *
 * Esta função é o que torna a resposta de agendamento rápida. Consultar o
 * connector ao vivo custa ~14s e ~10k tokens de contexto; ler o espelho custa
 * microssegundos, e o agente responde na mesma velocidade de qualquer outra
 * mensagem.
 *
 * O preço é a defasagem: os dados têm até 10 minutos. Para propor horário isso
 * é aceitável — a chance de alguém marcar algo nesses minutos e a proposta
 * colidir é pequena, e o Lucas confirma antes de virar compromisso.
 */
export function describeAvailability(
  db: DatabaseSync,
  rules: SchedulingRules,
  days = 10,
  now = new Date(),
): string {
  const inicio = new Date(now.getTime() + rules.minNoticeHours * 3_600_000);
  const fim = new Date(now.getTime() + days * 86_400_000);
  const eventos = listEventsBetween(db, inicio.toISOString(), fim.toISOString());

  const [hIni = 9, mIni = 0] = rules.workStart.split(":").map(Number);
  const [hFim = 18, mFim = 0] = rules.workEnd.split(":").map(Number);

  const linhas: string[] = [];

  for (let d = 0; d < days; d++) {
    const dia = new Date(now);
    dia.setDate(dia.getDate() + d);
    dia.setHours(0, 0, 0, 0);

    // getDay() devolve 0 para domingo; as regras usam 1=segunda … 7=domingo.
    const semana = dia.getDay() === 0 ? 7 : dia.getDay();
    if (!rules.workDays.includes(semana)) continue;

    const abre = new Date(dia);
    abre.setHours(hIni, mIni, 0, 0);
    const fecha = new Date(dia);
    fecha.setHours(hFim, mFim, 0, 0);

    // Nada antes da antecedência mínima — hoje costuma já estar parcialmente
    // vencido quando a mensagem chega.
    const limite = abre < inicio ? inicio : abre;
    if (limite >= fecha) continue;

    const ocupados = eventos
      .filter((e) => {
        const s = new Date(e.startsAt);
        const t = new Date(e.endsAt);
        return s < fecha && t > limite;
      })
      .map((e) => ({ s: new Date(e.startsAt), t: new Date(e.endsAt), allDay: e.allDay }))
      .sort((a, b) => a.s.getTime() - b.s.getTime());

    if (ocupados.some((o) => o.allDay)) {
      linhas.push(`${formatDia(dia)}: indisponível o dia todo`);
      continue;
    }

    const livres: string[] = [];
    let cursor = limite;
    for (const o of ocupados) {
      if (o.s > cursor) {
        const fimVago = o.s < fecha ? o.s : fecha;
        if (fimVago.getTime() - cursor.getTime() >= rules.slotMinutes * 60_000) {
          livres.push(`${hhmm(cursor)}–${hhmm(fimVago)}`);
        }
      }
      if (o.t > cursor) cursor = o.t;
    }
    if (cursor < fecha && fecha.getTime() - cursor.getTime() >= rules.slotMinutes * 60_000) {
      livres.push(`${hhmm(cursor)}–${hhmm(fecha)}`);
    }

    linhas.push(
      livres.length > 0
        ? `${formatDia(dia)}: ${livres.join(", ")}`
        : `${formatDia(dia)}: sem horário livre`,
    );
  }

  return linhas.length > 0
    ? linhas.join("\n")
    : "Nenhum horário disponível nos próximos dias dentro das regras.";
}

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatDia(d: Date): string {
  const nomes = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
  return `${nomes[d.getDay()]} ${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}

// ------------------------------------------- eventos criados pelo agente

/**
 * Um compromisso que o próprio agente marcou.
 *
 * A procedência é a única coisa que separa "remarcar o que eu marquei" de
 * "mexer na agenda do Lucas". O Google não guarda essa distinção: depois de
 * criado, um evento do agente é igual a qualquer outro. Por isso o registro é
 * local, e é feito no instante da criação.
 */
export type AgentEvent = {
  eventId: string;
  chatJid: string;
  title: string;
  startsAt: string;
  endsAt: string;
  createdAt: string;
  updatedAt: string | null;
};

function rowToAgentEvent(row: Record<string, unknown>): AgentEvent {
  return {
    eventId: str(row["event_id"]),
    chatJid: str(row["chat_jid"]),
    title: str(row["title"]),
    startsAt: str(row["starts_at"]),
    endsAt: str(row["ends_at"]),
    createdAt: str(row["created_at"]),
    updatedAt: row["updated_at"] == null ? null : str(row["updated_at"]),
  };
}

/** Registra um evento recém-criado. A chave da conversa é canonizada. */
export function recordAgentEvent(
  db: DatabaseSync,
  event: {
    eventId: string;
    chatJid: string;
    title: string;
    startsAt: string;
    endsAt: string;
  },
): void {
  if (event.eventId.trim() === "") return;
  db.prepare(
    `INSERT OR REPLACE INTO agent_events
       (event_id, chat_jid, title, starts_at, ends_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL)`,
  ).run(
    event.eventId.trim(),
    canonicalJid(event.chatJid),
    event.title,
    event.startsAt,
    event.endsAt,
    nowIso(),
  );
}

/**
 * Compromissos que o agente marcou nesta conversa e que ainda não aconteceram.
 *
 * É esta lista que entra no prompt, e é ela que define o que o agente consegue
 * remarcar: o que não está aqui ele não tem como nomear, porque nunca viu.
 * Passado fica de fora — remarcar o que já aconteceu não é remarcar.
 */
export function agentEventsFor(db: DatabaseSync, chatJid: string): AgentEvent[] {
  const rows = db
    .prepare(
      `SELECT * FROM agent_events
       WHERE chat_jid = ? AND starts_at > ?
       ORDER BY starts_at ASC`,
    )
    .all(canonicalJid(chatJid), new Date().toISOString()) as Record<
    string,
    unknown
  >[];
  return rows.map(rowToAgentEvent);
}

/**
 * O evento é remarcável por esta conversa?
 *
 * Segunda barreira, conferida imediatamente antes da escrita. A primeira é o
 * prompt não conter o que não pode ser tocado; esta existe porque uma barreira
 * só, feita de texto, é sugestão.
 */
export function canRescheduleFrom(
  db: DatabaseSync,
  chatJid: string,
  eventId: string,
): boolean {
  const row = db
    .prepare("SELECT chat_jid, starts_at FROM agent_events WHERE event_id = ?")
    .get(eventId) as Record<string, unknown> | undefined;
  if (!row) return false;
  if (str(row["chat_jid"]) !== canonicalJid(chatJid)) return false;
  return str(row["starts_at"]) > new Date().toISOString();
}

/** Atualiza o horário registrado depois de um remarque bem-sucedido. */
export function updateAgentEvent(
  db: DatabaseSync,
  eventId: string,
  startsAt: string,
  endsAt: string,
): void {
  db.prepare(
    `UPDATE agent_events SET starts_at = ?, ends_at = ?, updated_at = ?
     WHERE event_id = ?`,
  ).run(startsAt, endsAt, nowIso(), eventId);
}
