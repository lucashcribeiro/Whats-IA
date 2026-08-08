import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { config } from "./config.ts";
import type { BridgeChat, BridgeMessage } from "./types.ts";

/**
 * Acesso ao SQLite do bridge Go.
 *
 * Sempre somente leitura: o bridge é o dono deste arquivo, e uma escrita nossa
 * poderia corromper o estado de sincronização do WhatsApp. O `timeout` cobre
 * os momentos em que o bridge está no meio de uma escrita.
 */
export function openBridgeDb(): DatabaseSync {
  if (!existsSync(config.bridgeDbPath)) {
    throw new Error(
      `Banco do bridge não existe em ${config.bridgeDbPath}.\n` +
        "Rode o bridge Go e escaneie o QR code primeiro:\n" +
        "  cd Zelo/whatsapp-bridge && go run main.go",
    );
  }
  return new DatabaseSync(config.bridgeDbPath, {
    readOnly: true,
    timeout: 5_000,
  });
}

/**
 * O driver Go grava TIMESTAMP como texto ("2006-01-02 15:04:05.999-07:00"),
 * que o construtor Date do JS não aceita de forma confiável por causa do espaço
 * no lugar do "T". Normalizamos antes de parsear.
 */
export function parseBridgeTimestamp(raw: unknown): Date {
  if (raw instanceof Date) return raw;
  if (typeof raw === "number") return new Date(raw);
  if (typeof raw !== "string" || raw === "") return new Date(0);

  const direct = new Date(raw);
  if (!Number.isNaN(direct.getTime())) return direct;

  // "2025-08-06 10:26:00.123456789-03:00" -> "2025-08-06T10:26:00.123-03:00"
  // (o JS aceita no máximo milissegundos na fração)
  const normalized = raw
    .replace(" ", "T")
    .replace(/(\.\d{3})\d+/, "$1");
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? new Date(0) : parsed;
}

function toBool(raw: unknown): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return raw !== 0;
  if (typeof raw === "bigint") return raw !== 0n;
  if (typeof raw === "string") return raw === "1" || raw.toLowerCase() === "true";
  return false;
}

function toStr(raw: unknown): string {
  return typeof raw === "string" ? raw : raw == null ? "" : String(raw);
}

function toNum(raw: unknown): number {
  if (typeof raw === "bigint") return Number(raw);
  if (typeof raw === "number") return raw;
  return Number(raw ?? 0);
}

function rowToMessage(row: Record<string, unknown>): BridgeMessage {
  return {
    rowid: toNum(row["rowid"]),
    id: toStr(row["id"]),
    chatJid: toStr(row["chat_jid"]),
    sender: toStr(row["sender"]),
    content: toStr(row["content"]),
    timestamp: parseBridgeTimestamp(row["timestamp"]),
    isFromMe: toBool(row["is_from_me"]),
    mediaType: toStr(row["media_type"]),
    filename: toStr(row["filename"]),
  };
}

const MESSAGE_COLUMNS =
  "rowid, id, chat_jid, sender, content, timestamp, is_from_me, media_type, filename";

/**
 * Mensagens com rowid acima do cursor, em ordem de inserção.
 *
 * O rowid é o cursor certo aqui — `timestamp` sai fora de ordem durante o sync
 * inicial do WhatsApp, quando o histórico chega em blocos desordenados.
 */
export function readMessagesAfter(
  db: DatabaseSync,
  afterRowid: number,
  limit = 500,
): BridgeMessage[] {
  const rows = db
    .prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM messages
       WHERE rowid > ? ORDER BY rowid ASC LIMIT ?`,
    )
    .all(afterRowid, limit) as Record<string, unknown>[];
  return rows.map(rowToMessage);
}

/** Maior rowid presente hoje. Usado para posicionar o cursor no primeiro boot. */
export function maxMessageRowid(db: DatabaseSync): number {
  const row = db.prepare("SELECT MAX(rowid) AS m FROM messages").get() as
    | Record<string, unknown>
    | undefined;
  return row ? toNum(row["m"] ?? 0) : 0;
}

/** Últimas N mensagens de um chat, em ordem cronológica (mais antiga primeiro). */
export function readRecentMessages(
  db: DatabaseSync,
  chatJid: string,
  limit = 30,
): BridgeMessage[] {
  const rows = db
    .prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM messages
       WHERE chat_jid = ? ORDER BY timestamp DESC, rowid DESC LIMIT ?`,
    )
    .all(chatJid, limit) as Record<string, unknown>[];
  return rows.map(rowToMessage).reverse();
}

/**
 * Últimas N mensagens de uma pessoa, somando todos os JIDs dela.
 *
 * Uma conversa pode estar partida entre o JID de telefone e o LID; mesclar por
 * timestamp reconstitui o fio real do diálogo, que é o que o agente precisa ler
 * para responder com sentido.
 */
export function readRecentMessagesMulti(
  db: DatabaseSync,
  chatJids: string[],
  limit = 30,
): BridgeMessage[] {
  if (chatJids.length === 0) return [];
  if (chatJids.length === 1) {
    return readRecentMessages(db, chatJids[0]!, limit);
  }

  const placeholders = chatJids.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM messages
       WHERE chat_jid IN (${placeholders})
       ORDER BY timestamp DESC, rowid DESC LIMIT ?`,
    )
    .all(...chatJids, limit) as Record<string, unknown>[];

  return rows
    .map(rowToMessage)
    .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
}

/**
 * Amostra das mensagens escritas pelo próprio usuário, para extrair o perfil
 * de tom. Filtra mensagens muito curtas ("ok", "kkk") e mídia, que não
 * carregam estilo.
 */
export function readOwnMessages(db: DatabaseSync, limit = 500): BridgeMessage[] {
  const rows = db
    .prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM messages
       WHERE is_from_me = 1
         AND media_type = ''
         AND LENGTH(content) >= 15
       ORDER BY timestamp DESC LIMIT ?`,
    )
    .all(limit) as Record<string, unknown>[];
  return rows.map(rowToMessage);
}

export function readChat(db: DatabaseSync, jid: string): BridgeChat | null {
  const row = db
    .prepare("SELECT jid, name, last_message_time FROM chats WHERE jid = ?")
    .get(jid) as Record<string, unknown> | undefined;
  if (!row) return null;
  const raw = row["last_message_time"];
  return {
    jid: toStr(row["jid"]),
    name: toStr(row["name"]),
    lastMessageTime: raw == null ? null : parseBridgeTimestamp(raw),
  };
}

export function listChats(db: DatabaseSync, limit = 200): BridgeChat[] {
  const rows = db
    .prepare(
      // Status, canais e avisos do sistema ficam de fora: não são conversa com
      // ninguém, e apareciam na lista como um número sem dono.
      `SELECT jid, name, last_message_time FROM chats
        WHERE jid <> 'status@broadcast'
          AND jid NOT LIKE '%@newsletter'
          AND jid NOT LIKE '%@broadcast'
          AND jid NOT LIKE '0@%'
        ORDER BY last_message_time DESC LIMIT ?`,
    )
    .all(limit) as Record<string, unknown>[];
  return rows.map((row) => {
    const raw = row["last_message_time"];
    return {
      jid: toStr(row["jid"]),
      name: toStr(row["name"]),
      lastMessageTime: raw == null ? null : parseBridgeTimestamp(raw),
    };
  });
}

/** Envia uma mensagem via API REST do bridge Go. */
export async function sendMessage(
  recipient: string,
  message: string,
): Promise<void> {
  const res = await fetch(`${config.bridgeUrl}/api/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipient, message }),
    signal: AbortSignal.timeout(30_000),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`bridge respondeu ${res.status}: ${text.slice(0, 300)}`);
  }

  // O bridge responde 200 mesmo em falha lógica, sinalizando via corpo.
  try {
    const body = JSON.parse(text) as { success?: boolean; message?: string };
    if (body.success === false) {
      throw new Error(`bridge recusou o envio: ${body.message ?? text}`);
    }
  } catch (err) {
    if (err instanceof SyntaxError) return; // corpo não-JSON com 200: aceita
    throw err;
  }
}

/** O bridge está no ar? Usado para não enfileirar envios que vão falhar. */
export async function isBridgeUp(): Promise<boolean> {
  try {
    await fetch(`${config.bridgeUrl}/api/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipient: "", message: "" }),
      signal: AbortSignal.timeout(3_000),
    });
    return true; // qualquer resposta HTTP prova que o servidor está de pé
  } catch {
    return false;
  }
}
