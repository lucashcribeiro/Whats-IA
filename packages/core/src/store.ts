import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config.ts";
import { SCHEMA } from "./schema.ts";
import { seedAgents } from "./agents.ts";
import { seedCategories } from "./categories.ts";
import type {
  ChatMode,
  ChatRule,
  OutboxEntry,
  OutboxStatus,
  Settings,
  TriageCategory,
  TriageEntry,
} from "./types.ts";
import { isGroup } from "./types.ts";
import { canonicalJid } from "./contacts.ts";

/**
 * Defaults conservadores de propósito: numa instalação nova nada é enviado.
 * O Lucas liga `sending_enabled` e escolhe `default_mode` na UI quando estiver
 * pronto — o sistema nunca decide isso sozinho.
 */
const DEFAULT_SETTINGS: Record<string, string> = {
  kill_switch: "0",
  default_mode: "off",
  groups_enabled: "0",
  send_delay_seconds: "30",
  sending_enabled: "0",
  // Ritmo do daemon. No banco, e não no .env, para poder ser ajustado com o
  // sistema no ar — mudar o tempo de resposta não deveria exigir reinício.
  poll_ms: "3000",
  debounce_ms: "8000",
  // 'rapido' usa o perfil condensado; 'completo' usa o detalhado.
  style_mode: "rapido",

  // --- agendamento ---
  // Desligado por padrão: consultar a agenda é inofensivo, mas criar evento a
  // partir de uma mensagem de terceiro não é, e essa autorização deve ser dada.
  // Tudo bloqueado por padrão: afrouxar é decisão consciente, e o custo de um
  // dado a mais na rua é maior que o de uma conversa marcada para ler.
  blocked_types: "",
  scheduling_enabled: "0",
  // O agente pode criar o evento sozinho, ou apenas propor horários.
  scheduling_auto_create: "0",
  // Janela de atendimento, em hora local.
  work_start: "09:00",
  work_end: "18:00",
  // Dias da semana, 1 = segunda … 7 = domingo.
  work_days: "1,2,3,4,5",
  // Duração padrão de um compromisso proposto, em minutos.
  slot_minutes: "60",
  // Antecedência mínima: não oferecer horário antes disso.
  min_notice_hours: "2",
};

/**
 * Migrações idempotentes para bancos criados antes de uma coluna existir.
 *
 * `CREATE TABLE IF NOT EXISTS` não altera tabelas já criadas, então colunas
 * novas precisam de um ALTER explícito — que erra se a coluna já existe, daí a
 * checagem antes.
 */
function migrate(db: DatabaseSync): void {
  const columns = db.prepare("PRAGMA table_info(chat_rules)").all() as Record<
    string,
    unknown
  >[];
  const hasAgentId = columns.some((c) => String(c["name"]) === "agent_id");
  if (!hasAgentId) {
    db.exec("ALTER TABLE chat_rules ADD COLUMN agent_id INTEGER");
  }

  const agentCols = db.prepare("PRAGMA table_info(agents)").all() as Record<
    string,
    unknown
  >[];
  if (agentCols.length > 0 && !agentCols.some((c) => String(c["name"]) === "model")) {
    db.exec("ALTER TABLE agents ADD COLUMN model TEXT NOT NULL DEFAULT ''");
  }

  const styleCols = db.prepare("PRAGMA table_info(style_profile)").all() as Record<
    string,
    unknown
  >[];
  if (
    styleCols.length > 0 &&
    !styleCols.some((c) => String(c["name"]) === "card_short")
  ) {
    db.exec("ALTER TABLE style_profile ADD COLUMN card_short TEXT NOT NULL DEFAULT ''");
  }

  // A promessa fica no rascunho até o envio confirmar.
  //
  // Gravá-la em `promises` no momento em que o rascunho é escrito criaria
  // pendência para mensagem que o Lucas cancelou ou que falhou no bridge — ele
  // cobraria a si mesmo por algo que ninguém do outro lado chegou a ler.
  // Regras gravadas sob LID antes de a chave canônica valer aqui.
  //
  // Sem isto, uma conversa que já tinha regra deixaria de encontrá-la assim que
  // a leitura passou a canonizar — o modo voltaria ao padrão sem aviso. A fusão
  // mantém a linha mais recente quando as duas existem.
  try {
    const regras = db
      .prepare("SELECT chat_jid, updated_at FROM chat_rules")
      .all() as Record<string, unknown>[];
    for (const r of regras) {
      const bruto = String(r["chat_jid"]);
      const canon = canonicalJid(bruto);
      if (canon === bruto) continue;

      const existente = db
        .prepare("SELECT updated_at FROM chat_rules WHERE chat_jid = ?")
        .get(canon) as Record<string, unknown> | undefined;

      if (!existente) {
        db.prepare("UPDATE chat_rules SET chat_jid = ? WHERE chat_jid = ?").run(
          canon,
          bruto,
        );
      } else if (String(r["updated_at"]) > String(existente["updated_at"])) {
        db.prepare("DELETE FROM chat_rules WHERE chat_jid = ?").run(canon);
        db.prepare("UPDATE chat_rules SET chat_jid = ? WHERE chat_jid = ?").run(
          canon,
          bruto,
        );
      } else {
        db.prepare("DELETE FROM chat_rules WHERE chat_jid = ?").run(bruto);
      }
    }
  } catch {
    // Sem o banco do bridge, canonicalJid devolve o próprio JID e nada muda.
  }

  // Baixar mídia é opt-in por conversa.
  //
  // São 2.797 imagens e 1.024 vídeos no histórico; baixar tudo encheria o disco
  // com material de terceiros que o Lucas nunca pediu para guardar. Ele escolhe
  // de quem vale a pena.
  const ruleCols = db.prepare("PRAGMA table_info(chat_rules)").all() as Record<
    string,
    unknown
  >[];
  if (
    ruleCols.length > 0 &&
    !ruleCols.some((c) => String(c["name"]) === "media_enabled")
  ) {
    db.exec("ALTER TABLE chat_rules ADD COLUMN media_enabled INTEGER NOT NULL DEFAULT 0");
  }

  const kCols = db.prepare("PRAGMA table_info(knowledge)").all() as Record<
    string,
    unknown
  >[];
  if (kCols.length > 0 && !kCols.some((c) => String(c["name"]) === "scope")) {
    db.exec("ALTER TABLE knowledge ADD COLUMN scope TEXT NOT NULL DEFAULT 'todas'");
  }

  const outboxCols = db.prepare("PRAGMA table_info(outbox)").all() as Record<
    string,
    unknown
  >[];
  const nomes = new Set(outboxCols.map((c) => String(c["name"])));
  if (outboxCols.length > 0 && !nomes.has("promise_what")) {
    db.exec("ALTER TABLE outbox ADD COLUMN promise_what TEXT");
    db.exec("ALTER TABLE outbox ADD COLUMN promise_when TEXT");
  }

  // Identidade e política de resposta por agente.
  //
  // Os padrões reproduzem o comportamento anterior linha por linha: todo agente
  // que já existia continua falando como o Lucas, usando o perfil de tom e sem
  // limiar de confiança. Nenhuma conversa muda por causa desta migração.
  if (agentCols.length > 0) {
    const tem = new Set(agentCols.map((c) => String(c["name"])));
    if (!tem.has("speaks_as")) {
      db.exec("ALTER TABLE agents ADD COLUMN speaks_as TEXT NOT NULL DEFAULT 'lucas'");
    }
    if (!tem.has("persona_name")) {
      db.exec("ALTER TABLE agents ADD COLUMN persona_name TEXT NOT NULL DEFAULT ''");
    }
    if (!tem.has("persona_brief")) {
      db.exec("ALTER TABLE agents ADD COLUMN persona_brief TEXT NOT NULL DEFAULT ''");
    }
    if (!tem.has("uses_style_card")) {
      db.exec(
        "ALTER TABLE agents ADD COLUMN uses_style_card INTEGER NOT NULL DEFAULT 1",
      );
    }
    if (!tem.has("reply_policy")) {
      db.exec("ALTER TABLE agents ADD COLUMN reply_policy TEXT NOT NULL DEFAULT ''");
    }
    if (!tem.has("min_confidence")) {
      db.exec("ALTER TABLE agents ADD COLUMN min_confidence REAL NOT NULL DEFAULT 0");
    }
  }

  // O CHECK das etiquetas sai da `triage`.
  //
  // SQLite não altera um CHECK: a tabela precisa ser recriada. Sem isso, a
  // primeira etiqueta que o Lucas criasse pelo painel seria rejeitada na
  // gravação — e o erro apareceria só no log do daemon, com a conversa já
  // classificada e perdida.
  // O CHECK da `outbox` ganha 'sending'.
  //
  // Mesma limitação do SQLite: CHECK não se altera, a tabela se recria. Sem
  // isto, reivindicar um rascunho seria rejeitado pela constraint e o envio
  // manual quebraria inteiro.
  const outboxSql = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'outbox'")
    .get() as Record<string, unknown> | undefined;
  if (outboxSql && !String(outboxSql["sql"] ?? "").includes("'sending'")) {
    db.exec("BEGIN");
    try {
      db.exec(`
        CREATE TABLE outbox_nova (
          id                 INTEGER PRIMARY KEY AUTOINCREMENT,
          chat_jid           TEXT NOT NULL,
          trigger_message_id TEXT,
          draft              TEXT NOT NULL,
          confidence         REAL,
          reasoning          TEXT,
          status             TEXT NOT NULL
                               CHECK (status IN ('pending', 'sending', 'sent',
                                                 'cancelled', 'failed')),
          scheduled_at       TEXT NOT NULL,
          sent_at            TEXT,
          error              TEXT,
          tokens_in          INTEGER,
          tokens_out         INTEGER,
          created_at         TEXT NOT NULL,
          promise_what       TEXT,
          promise_when       TEXT
        );
        INSERT INTO outbox_nova
          SELECT id, chat_jid, trigger_message_id, draft, confidence, reasoning,
                 status, scheduled_at, sent_at, error, tokens_in, tokens_out,
                 created_at, promise_what, promise_when
          FROM outbox;
        DROP TABLE outbox;
        ALTER TABLE outbox_nova RENAME TO outbox;
        CREATE INDEX IF NOT EXISTS idx_outbox_due  ON outbox (status, scheduled_at);
        CREATE INDEX IF NOT EXISTS idx_outbox_chat ON outbox (chat_jid, created_at DESC);
      `);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  // O CHECK de chat_rules.mode ganha 'ignorar'. Mesma limitação do SQLite:
  // CHECK não se altera, a tabela se recria.
  const regrasSql = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chat_rules'")
    .get() as Record<string, unknown> | undefined;
  if (regrasSql && !String(regrasSql["sql"] ?? "").includes("'ignorar'")) {
    db.exec("BEGIN");
    try {
      db.exec(`
        CREATE TABLE chat_rules_nova (
          chat_jid      TEXT PRIMARY KEY,
          mode          TEXT NOT NULL CHECK (mode IN ('auto', 'off', 'ignorar')),
          persona_note  TEXT,
          agent_id      INTEGER,
          media_enabled INTEGER NOT NULL DEFAULT 0,
          updated_at    TEXT NOT NULL
        );
        INSERT INTO chat_rules_nova
          SELECT chat_jid, mode, persona_note, agent_id, media_enabled, updated_at
          FROM chat_rules;
        DROP TABLE chat_rules;
        ALTER TABLE chat_rules_nova RENAME TO chat_rules;
      `);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  const triageSql = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'triage'")
    .get() as Record<string, unknown> | undefined;
  if (triageSql && String(triageSql["sql"] ?? "").includes("CHECK (category")) {
    db.exec("BEGIN");
    try {
      db.exec(`
        CREATE TABLE triage_nova (
          chat_jid   TEXT NOT NULL,
          day        TEXT NOT NULL,
          category   TEXT NOT NULL,
          summary    TEXT NOT NULL,
          needs_you  INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (chat_jid, day)
        );
        INSERT INTO triage_nova
          SELECT chat_jid, day, category, summary, needs_you, updated_at FROM triage;
        DROP TABLE triage;
        ALTER TABLE triage_nova RENAME TO triage;
        CREATE INDEX IF NOT EXISTS idx_triage_day ON triage (day, needs_you DESC);
      `);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}

export function openZeloDb(): DatabaseSync {
  mkdirSync(dirname(config.zeloDbPath), { recursive: true });
  const db = new DatabaseSync(config.zeloDbPath);
  db.exec(SCHEMA);
  migrate(db);

  const insert = db.prepare(
    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
  );
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    insert.run(key, value);
  }
  db.prepare(
    `INSERT OR IGNORE INTO watch_state (id, last_rowid, updated_at)
     VALUES (1, 0, ?)`,
  ).run(nowIso());

  seedAgents(db);
  seedCategories(db);

  return db;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** Dia local em YYYY-MM-DD — a triagem é agrupada pelo dia do Lucas, não UTC. */
export function today(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function str(raw: unknown): string {
  return typeof raw === "string" ? raw : raw == null ? "" : String(raw);
}

function num(raw: unknown): number {
  if (typeof raw === "bigint") return Number(raw);
  if (typeof raw === "number") return raw;
  return Number(raw ?? 0);
}

function nullableStr(raw: unknown): string | null {
  return raw == null ? null : String(raw);
}

function nullableNum(raw: unknown): number | null {
  return raw == null ? null : num(raw);
}

// ---------------------------------------------------------------- settings

export function getSetting(db: DatabaseSync, key: string): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
    | Record<string, unknown>
    | undefined;
  return row ? str(row["value"]) : null;
}

export function setSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

export function getSettings(db: DatabaseSync): Settings {
  const read = (key: string) => getSetting(db, key) ?? DEFAULT_SETTINGS[key] ?? "";
  const mode = read("default_mode");
  return {
    killSwitch: read("kill_switch") === "1",
    defaultMode: mode === "auto" ? "auto" : "off",
    groupsEnabled: read("groups_enabled") === "1",
    sendDelaySeconds: Math.max(0, Number.parseInt(read("send_delay_seconds"), 10) || 0),
    sendingEnabled: read("sending_enabled") === "1",
    // Pisos protegem o sistema de si mesmo: um poll abaixo de 500ms martela o
    // SQLite sem ganho perceptível, e um debounce muito curto faz o agente
    // responder ao primeiro fragmento de uma mensagem quebrada em três.
    pollMs: Math.max(500, Number.parseInt(read("poll_ms"), 10) || 3000),
    debounceMs: Math.max(1000, Number.parseInt(read("debounce_ms"), 10) || 8000),
  };
}

// -------------------------------------------------------------- chat rules

/**
 * A regra da conversa, sempre pela chave canônica.
 *
 * Telefone e LID são a mesma pessoa. Guardar uma regra por identificador daria
 * dois modos para o mesmo contato — "responde" por um caminho e "só lê" pelo
 * outro, dependendo de como a mensagem chegasse.
 */
export function getChatRule(db: DatabaseSync, chatJid: string): ChatRule | null {
  const row = db
    .prepare("SELECT * FROM chat_rules WHERE chat_jid = ?")
    .get(canonicalJid(chatJid)) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    chatJid: str(row["chat_jid"]),
    mode: modoDe(row["mode"]),
    personaNote: nullableStr(row["persona_note"]),
    agentId: nullableNum(row["agent_id"]),
    updatedAt: str(row["updated_at"]),
  };
}

/**
 * Grava a regra de um chat.
 *
 * `undefined` preserva o valor que já estava lá; `null` apaga. A distinção não é
 * preciosismo: a interface troca o modo de uma conversa chamando esta função só
 * com o modo, e a versão anterior — que tinha `null` como padrão — zerava junto
 * o agente e a nota. O efeito era a conversa voltar ao agente padrão em
 * silêncio, num clique que só dizia "só lê" / "responde". Numa conversa onde a
 * persona já se apresentou como IA, isso significa o agente voltar a se passar
 * pelo Lucas no meio do fio, sem nada na tela indicando a troca.
 */
export function setChatRule(
  db: DatabaseSync,
  chatJid: string,
  mode: ChatMode,
  personaNote?: string | null,
  agentId?: number | null,
): void {
  const jid = canonicalJid(chatJid);
  const atual = getChatRule(db, jid);

  db.prepare(
    `INSERT INTO chat_rules (chat_jid, mode, persona_note, agent_id, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (chat_jid) DO UPDATE SET
       mode = excluded.mode,
       persona_note = excluded.persona_note,
       agent_id = excluded.agent_id,
       updated_at = excluded.updated_at`,
  ).run(
    jid,
    mode,
    personaNote === undefined ? (atual?.personaNote ?? null) : personaNote,
    agentId === undefined ? (atual?.agentId ?? null) : agentId,
    nowIso(),
  );
}

/**
 * Troca só o agente da conversa, sem tocar no modo nem na instrução.
 *
 * Escolher um agente para um chat que ainda não tem regra não deve, por si,
 * ligar a resposta automática — por isso o modo criado aqui é `off`, e o
 * padrão global continua valendo até o Lucas mudar explicitamente.
 */
/**
 * Tipos de dado que barram o envio.
 *
 * Vazio no banco significa "todos" — é o padrão seguro, e evita que uma
 * instalação nova comece sem barreira nenhuma por falta de configuração.
 */
export function blockedTypes(db: DatabaseSync, todos: readonly string[]): string[] {
  const raw = getSetting(db, "blocked_types");
  if (raw == null) return [...todos];
  const lista = raw.split(",").map((s) => s.trim()).filter(Boolean);
  return lista.length > 0 || raw === "!" ? lista : [...todos];
}

/** Liga ou desliga o download de mídia para uma conversa. */
export function setChatMedia(
  db: DatabaseSync,
  chatJid: string,
  enabled: boolean,
): void {
  db.prepare(
    `INSERT INTO chat_rules (chat_jid, mode, persona_note, media_enabled, updated_at)
     VALUES (?, 'off', NULL, ?, ?)
     ON CONFLICT (chat_jid) DO UPDATE SET
       media_enabled = excluded.media_enabled,
       updated_at = excluded.updated_at`,
  ).run(canonicalJid(chatJid), enabled ? 1 : 0, nowIso());
}

/** A conversa está autorizada a baixar mídia? */
export function chatMediaEnabled(db: DatabaseSync, chatJid: string): boolean {
  const row = db
    .prepare("SELECT media_enabled FROM chat_rules WHERE chat_jid = ?")
    .get(canonicalJid(chatJid)) as Record<string, unknown> | undefined;
  return Number(row?.["media_enabled"] ?? 0) === 1;
}

export function setChatAgent(
  db: DatabaseSync,
  chatJid: string,
  agentId: number | null,
): void {
  const existing = getChatRule(db, chatJid);
  db.prepare(
    `INSERT INTO chat_rules (chat_jid, mode, persona_note, agent_id, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (chat_jid) DO UPDATE SET
       agent_id = excluded.agent_id,
       updated_at = excluded.updated_at`,
  ).run(canonicalJid(chatJid),
    existing?.mode ?? "off",
    existing?.personaNote ?? null,
    agentId,
    nowIso(),
  );
}

/** Remove o override, devolvendo o chat ao comportamento global. */
export function clearChatRule(db: DatabaseSync, chatJid: string): void {
  db.prepare("DELETE FROM chat_rules WHERE chat_jid = ?").run(chatJid);
}

export function listChatRules(db: DatabaseSync): ChatRule[] {
  const rows = db
    .prepare("SELECT * FROM chat_rules ORDER BY updated_at DESC")
    .all() as Record<string, unknown>[];
  return rows.map((row) => ({
    chatJid: str(row["chat_jid"]),
    mode: modoDe(row["mode"]),
    personaNote: nullableStr(row["persona_note"]),
    agentId: nullableNum(row["agent_id"]),
    updatedAt: str(row["updated_at"]),
  }));
}

/**
 * A regra efetiva de um chat, resolvendo override > grupo > default global.
 *
 * Grupos são deliberadamente uma dimensão separada: ligar o default global para
 * `auto` não deve, sozinho, soltar o agente em grupos — a audiência é maior e o
 * agente tem menos contexto sobre o que está acontecendo lá.
 */
/** Valor desconhecido cai em 'off': ler sem responder é o padrão conservador. */
function modoDe(raw: unknown): ChatMode {
  const v = str(raw);
  return v === "auto" || v === "ignorar" ? v : "off";
}

export function resolveMode(
  settings: Settings,
  chatJid: string,
  rule: ChatRule | null,
): ChatMode {
  if (rule) return rule.mode;
  if (isGroup(chatJid)) return settings.groupsEnabled ? "auto" : "off";
  return settings.defaultMode;
}

// ------------------------------------------------------------ watch cursor

export function getCursor(db: DatabaseSync): number {
  const row = db
    .prepare("SELECT last_rowid FROM watch_state WHERE id = 1")
    .get() as Record<string, unknown> | undefined;
  return row ? num(row["last_rowid"]) : 0;
}

export function setCursor(db: DatabaseSync, rowid: number): void {
  db.prepare(
    "UPDATE watch_state SET last_rowid = ?, updated_at = ? WHERE id = 1",
  ).run(rowid, nowIso());
}

// ------------------------------------------------------------------ outbox

function rowToOutbox(row: Record<string, unknown>): OutboxEntry {
  return {
    id: num(row["id"]),
    chatJid: str(row["chat_jid"]),
    triggerMessageId: nullableStr(row["trigger_message_id"]),
    draft: str(row["draft"]),
    confidence: nullableNum(row["confidence"]),
    reasoning: nullableStr(row["reasoning"]),
    status: str(row["status"]) as OutboxStatus,
    scheduledAt: str(row["scheduled_at"]),
    sentAt: nullableStr(row["sent_at"]),
    error: nullableStr(row["error"]),
    tokensIn: nullableNum(row["tokens_in"]),
    tokensOut: nullableNum(row["tokens_out"]),
    createdAt: str(row["created_at"]),
  };
}

export function enqueueDraft(
  db: DatabaseSync,
  entry: {
    chatJid: string;
    triggerMessageId: string | null;
    draft: string;
    confidence: number | null;
    reasoning: string | null;
    delaySeconds: number;
    tokensIn?: number;
    tokensOut?: number;
    /** Compromisso assumido nesta resposta, se houver. Vira pendência ao enviar. */
    promiseWhat?: string | null;
    promiseWhen?: string | null;
  },
): number {
  const scheduledAt = new Date(
    Date.now() + entry.delaySeconds * 1000,
  ).toISOString();
  const result = db
    .prepare(
      `INSERT INTO outbox
         (chat_jid, trigger_message_id, draft, confidence, reasoning,
          status, scheduled_at, tokens_in, tokens_out, created_at,
          promise_what, promise_when)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      entry.chatJid,
      entry.triggerMessageId,
      entry.draft,
      entry.confidence,
      entry.reasoning,
      scheduledAt,
      entry.tokensIn ?? null,
      entry.tokensOut ?? null,
      nowIso(),
      entry.promiseWhat || null,
      entry.promiseWhen || null,
    );
  return Number(result.lastInsertRowid);
}

/** Rascunhos pendentes cujo tempo de espera já venceu. */
export function listDueDrafts(db: DatabaseSync): OutboxEntry[] {
  const rows = db
    .prepare(
      `SELECT * FROM outbox
       WHERE status = 'pending' AND scheduled_at <= ?
       ORDER BY scheduled_at ASC`,
    )
    .all(nowIso()) as Record<string, unknown>[];
  return rows.map(rowToOutbox);
}

export function listPendingDrafts(db: DatabaseSync): OutboxEntry[] {
  const rows = db
    .prepare(
      "SELECT * FROM outbox WHERE status = 'pending' ORDER BY scheduled_at ASC",
    )
    .all() as Record<string, unknown>[];
  return rows.map(rowToOutbox);
}

export function listRecentOutbox(db: DatabaseSync, limit = 100): OutboxEntry[] {
  const rows = db
    .prepare("SELECT * FROM outbox ORDER BY created_at DESC LIMIT ?")
    .all(limit) as Record<string, unknown>[];
  return rows.map(rowToOutbox);
}

/**
 * A fila do dia inteiro, mais o rastro recente do que veio antes.
 *
 * Um limite fixo cortava o dia nos dias movimentados: o Lucas abria a Fila para
 * conferir o que o agente andou mandando e as primeiras horas já tinham caído
 * fora da lista. O que é de hoje vem inteiro; o teto só se aplica ao histórico
 * anterior, que é contexto e não conferência.
 */
export function listOutboxDoDia(
  db: DatabaseSync,
  anteriores = 100,
): { hoje: OutboxEntry[]; antes: OutboxEntry[] } {
  const inicio = `${today()}T00:00:00`;

  const hoje = (
    db
      .prepare("SELECT * FROM outbox WHERE created_at >= ? ORDER BY created_at DESC")
      .all(inicio) as Record<string, unknown>[]
  ).map(rowToOutbox);

  const antes = (
    db
      .prepare(
        "SELECT * FROM outbox WHERE created_at < ? ORDER BY created_at DESC LIMIT ?",
      )
      .all(inicio, anteriores) as Record<string, unknown>[]
  ).map(rowToOutbox);

  return { hoje, antes };
}

/**
 * Reivindica um rascunho para envio. Devolve false se outro já o pegou.
 *
 * Precisa ser chamada ANTES do POST ao bridge, e não depois.
 *
 * A fila é compartilhada entre dois processos: o daemon, que a drena a cada
 * `poll_ms`, e o painel, que enfileira e envia as mensagens escritas à mão.
 * Enquanto o envio manual esperava o POST voltar para marcar a linha, ela
 * continuava `pending` e vencida — visível para o daemon, que mandava a mesma
 * mensagem de novo. Medido no histórico real: POST de 185ms não duplicou; os de
 * 431ms e 969ms duplicaram, com `poll_ms` em 500ms.
 *
 * A atomicidade está no `AND status = 'pending'`: o SQLite serializa o UPDATE, e
 * só uma das chamadas concorrentes vê `changes === 1`.
 *
 * Marca `sent` de forma otimista. Se o envio falhar, `markFailed` corrige. O
 * erro que isso admite — dizer "enviado" por alguns centésimos antes de o ser —
 * é preferível ao que evita: a mesma mensagem chegando duas vezes.
 */
export function claimForSending(db: DatabaseSync, id: number): boolean {
  const result = db
    .prepare(
      "UPDATE outbox SET status = 'sending' WHERE id = ? AND status = 'pending'",
    )
    .run(id);
  return Number(result.changes) === 1;
}

/**
 * Registra a pendência que a mensagem enviada criou, se houver.
 *
 * Separada da reivindicação de propósito: a promessa só existe depois de a
 * mensagem sair de fato, e reivindicar não é enviar. Idempotente — chamar duas
 * vezes não cria duas pendências.
 */
export function confirmSent(db: DatabaseSync, id: number): void {
  const now = nowIso();
  db.prepare(
    "UPDATE outbox SET status = 'sent', sent_at = ? WHERE id = ? AND status = 'sending'",
  ).run(now, id);

  const jaTem = db
    .prepare("SELECT COUNT(*) AS c FROM promises WHERE outbox_id = ?")
    .get(id) as Record<string, unknown> | undefined;
  if (num(jaTem?.["c"]) > 0) return;

  const row = db
    .prepare(
      "SELECT chat_jid, promise_what, promise_when FROM outbox WHERE id = ?",
    )
    .get(id) as Record<string, unknown> | undefined;

  const what = row?.["promise_what"];
  if (typeof what === "string" && what.trim() !== "") {
    db.prepare(
      `INSERT INTO promises (chat_jid, outbox_id, what, due_at, status, created_at)
       VALUES (?, ?, ?, ?, 'aberta', ?)`,
    ).run(
      canonicalJid(String(row?.["chat_jid"] ?? "")),
      id,
      what.trim(),
      dueDateFrom(row?.["promise_when"], now),
      now,
    );
  }
}

/**
 * Fecha rascunhos que ficaram presos em 'sending'.
 *
 * Só acontece se o processo morreu entre reivindicar e confirmar. Não dá para
 * saber se a mensagem chegou, então eles viram falha e NÃO voltam para a fila:
 * reenviar às cegas é exatamente o duplicado que a reivindicação impede. Chamada
 * no boot do daemon; devolve quantos foram fechados.
 */
export function recoverStuckSending(db: DatabaseSync): number {
  const result = db
    .prepare(
      `UPDATE outbox SET status = 'failed',
         error = 'processo encerrou durante o envio; entrega desconhecida'
       WHERE status = 'sending'`,
    )
    .run();
  return Number(result.changes);
}

export function markSent(db: DatabaseSync, id: number): void {
  const now = nowIso();
  const result = db
    .prepare(
      "UPDATE outbox SET status = 'sent', sent_at = ? WHERE id = ? AND status = 'pending'",
    )
    .run(now, id);

  // A promessa nasce aqui, e não quando o rascunho foi escrito: só existe
  // compromisso quando a outra pessoa de fato leu a frase. O guard de linhas
  // afetadas evita criar pendência duplicada se markSent for chamado de novo.
  if (result.changes === 0) return;

  const row = db
    .prepare(
      "SELECT chat_jid, promise_what, promise_when FROM outbox WHERE id = ?",
    )
    .get(id) as Record<string, unknown> | undefined;

  const what = row?.["promise_what"];
  if (typeof what === "string" && what.trim() !== "") {
    // Chave canônica, e não o JID da outbox.
    //
    // Telefone e LID são a mesma pessoa, e a outbox guarda o que veio na
    // mensagem. O watcher lê as pendências por `canonicalJid`, então gravar cru
    // fazia a busca não achar nada: o agente prometia de novo a mesma coisa e
    // nunca via a confirmação de que já tinha cumprido — justamente o que este
    // registro existe para impedir.
    db.prepare(
      `INSERT INTO promises (chat_jid, outbox_id, what, due_at, status, created_at)
       VALUES (?, ?, ?, ?, 'aberta', ?)`,
    ).run(
      canonicalJid(String(row?.["chat_jid"] ?? "")),
      id,
      what.trim(),
      dueDateFrom(row?.["promise_when"], now),
      now,
    );
  }
}

/**
 * Converte o prazo dito em conversa numa data.
 *
 * O agente escreve "hoje", "amanhã", "segunda" — não ISO. Sem uma data, a
 * promessa nunca vence e some no fim da lista; com uma data errada, cobra cedo
 * demais. Só converto o que é inequívoco e deixo o resto nulo, porque uma
 * pendência sem prazo é honesta e uma com prazo inventado não é.
 */
function dueDateFrom(raw: unknown, agora: string): string | null {
  const texto = String(raw ?? "").toLowerCase().trim();
  if (texto === "") return null;

  const base = new Date(agora);
  const fimDoDia = (d: Date) => {
    d.setHours(23, 59, 59, 0);
    return d.toISOString();
  };

  // "jaja" costuma vir sem espaço e sem acento — é como se escreve no WhatsApp,
  // e era assim que o agente escrevia nas duas primeiras promessas reais.
  if (/\bhoje\b|j[áa]\s?j[áa]|\bagora\b|mais tarde|\bna volta\b/.test(texto)) {
    return fimDoDia(new Date(base));
  }
  if (/\bamanh[ãa]\b/.test(texto)) {
    const d = new Date(base);
    d.setDate(d.getDate() + 1);
    return fimDoDia(d);
  }
  if (/\bsemana que vem\b|\bpr[óo]xima semana\b/.test(texto)) {
    const d = new Date(base);
    d.setDate(d.getDate() + 7);
    return fimDoDia(d);
  }
  return null;
}

/** Aceita 'sending' além de 'pending': quem reivindicou precisa poder falhar. */
export function markFailed(db: DatabaseSync, id: number, error: string): void {
  db.prepare(
    `UPDATE outbox SET status = 'failed', error = ?
     WHERE id = ? AND status IN ('pending', 'sending')`,
  ).run(error.slice(0, 1000), id);
}

/** Cancela um rascunho ainda não enviado. Só afeta `pending`. */
export function cancelDraft(db: DatabaseSync, id: number): boolean {
  const result = db
    .prepare("UPDATE outbox SET status = 'cancelled' WHERE id = ? AND status = 'pending'")
    .run(id);
  return num(result.changes) > 0;
}

/** Cancela tudo que está na fila. É o que o kill switch aciona. */
export function cancelAllPending(db: DatabaseSync): number {
  const result = db
    .prepare("UPDATE outbox SET status = 'cancelled' WHERE status = 'pending'")
    .run();
  return num(result.changes);
}

// ------------------------------------------------------------------ triage

export function upsertTriage(
  db: DatabaseSync,
  entry: {
    chatJid: string;
    day: string;
    category: TriageCategory;
    summary: string;
    needsYou: boolean;
  },
): void {
  db.prepare(
    `INSERT INTO triage (chat_jid, day, category, summary, needs_you, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (chat_jid, day) DO UPDATE SET
       category = excluded.category,
       summary = excluded.summary,
       needs_you = excluded.needs_you,
       updated_at = excluded.updated_at`,
  ).run(
    entry.chatJid,
    entry.day,
    entry.category,
    entry.summary,
    entry.needsYou ? 1 : 0,
    nowIso(),
  );
}

export function listTriage(db: DatabaseSync, day: string): TriageEntry[] {
  const rows = db
    .prepare(
      `SELECT * FROM triage WHERE day = ?
       ORDER BY needs_you DESC, updated_at DESC`,
    )
    .all(day) as Record<string, unknown>[];
  return rows.map((row) => ({
    chatJid: str(row["chat_jid"]),
    day: str(row["day"]),
    category: str(row["category"]) as TriageCategory,
    summary: str(row["summary"]),
    needsYou: num(row["needs_you"]) === 1,
    updatedAt: str(row["updated_at"]),
  }));
}

// ----------------------------------------------------------- style profile

export function getStyleProfile(db: DatabaseSync): {
  card: string;
  cardShort: string;
  sampleCount: number;
  generatedAt: string;
} | null {
  const row = db.prepare("SELECT * FROM style_profile WHERE id = 1").get() as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  return {
    card: str(row["card"]),
    cardShort: str(row["card_short"]),
    sampleCount: num(row["sample_count"]),
    generatedAt: str(row["generated_at"]),
  };
}

/**
 * O perfil que o agente deve usar agora.
 *
 * Cai para o outro quando o escolhido não existe — um perfil velho, gerado
 * antes de o modo existir, é melhor que responder sem perfil nenhum.
 */
export function activeStyleCard(db: DatabaseSync): string | null {
  const profile = getStyleProfile(db);
  if (!profile) return null;
  const modo = getSetting(db, "style_mode") ?? "rapido";
  const escolhido = modo === "completo" ? profile.card : profile.cardShort;
  return escolhido.trim() !== ""
    ? escolhido
    : (profile.card || profile.cardShort) || null;
}

export function setStyleProfile(
  db: DatabaseSync,
  card: string,
  sampleCount: number,
  cardShort = "",
): void {
  db.prepare(
    `INSERT INTO style_profile (id, card, card_short, sample_count, generated_at)
     VALUES (1, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       card = excluded.card,
       card_short = excluded.card_short,
       sample_count = excluded.sample_count,
       generated_at = excluded.generated_at`,
  ).run(card, cardShort, sampleCount, nowIso());
}

// ---------------------------------------------------------- contact memory

export function listContactMemory(
  db: DatabaseSync,
  chatJid: string,
  limit = 20,
): string[] {
  const rows = db
    .prepare(
      `SELECT fact FROM contact_memory WHERE chat_jid = ?
       ORDER BY created_at DESC LIMIT ?`,
    )
    .all(chatJid, limit) as Record<string, unknown>[];
  return rows.map((row) => str(row["fact"]));
}

export function addContactMemory(
  db: DatabaseSync,
  chatJid: string,
  fact: string,
): void {
  db.prepare(
    "INSERT INTO contact_memory (chat_jid, fact, created_at) VALUES (?, ?, ?)",
  ).run(chatJid, fact, nowIso());
}

/**
 * Marca como ignoradas as conversas que o agente lê e nunca responde.
 *
 * Existe porque fazer isso conversa por conversa são 23 cliques, e a lista é
 * exatamente a que o banco já sabe montar: teve chamada ao modelo, nunca teve
 * mensagem enviada. Devolve quantas foram marcadas.
 *
 * `somenteGrupos` por padrão: uma conversa 1:1 sem resposta pode ser alguém
 * esperando você, e sumir da tela Hoje é justamente o que não se quer ali.
 * Grupo de comunidade não tem esse risco.
 */
export function ignoreUnansweredChats(
  db: DatabaseSync,
  somenteGrupos = true,
): number {
  const rows = db
    .prepare(
      `SELECT DISTINCT u.chat_jid FROM llm_usage u
       WHERE u.chat_jid IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM outbox o
           WHERE o.chat_jid = u.chat_jid AND o.status = 'sent'
         )`,
    )
    .all() as Record<string, unknown>[];

  let n = 0;
  for (const row of rows) {
    const jid = str(row["chat_jid"]);
    if (jid === "") continue;
    if (somenteGrupos && !isGroup(jid)) continue;
    // Preserva agente e nota: o Lucas pode voltar atrás sem reconfigurar.
    setChatRule(db, jid, "ignorar");
    n++;
  }
  return n;
}

/** Quantos grupos o agente lê e nunca respondeu. Alimenta o botão de mutirão. */
export function countUnansweredGroups(db: DatabaseSync): number {
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT u.chat_jid) AS n FROM llm_usage u
       LEFT JOIN chat_rules r ON r.chat_jid = u.chat_jid
       WHERE u.chat_jid LIKE '%@g.us'
         AND COALESCE(r.mode, '') <> 'ignorar'
         AND NOT EXISTS (
           SELECT 1 FROM outbox o
           WHERE o.chat_jid = u.chat_jid AND o.status = 'sent'
         )`,
    )
    .get() as Record<string, unknown> | undefined;
  return num(row?.["n"]);
}
