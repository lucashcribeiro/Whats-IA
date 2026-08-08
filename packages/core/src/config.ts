import { existsSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Sobe a árvore de diretórios até achar a raiz do workspace. */
function findRepoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(resolve(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(
        "Não encontrei a raiz do workspace (pnpm-workspace.yaml) subindo a partir de " +
          fileURLToPath(import.meta.url),
      );
    }
    dir = parent;
  }
}

export const repoRoot: string = findRepoRoot();

/** Resolve um caminho do .env contra a raiz do repositório. */
function fromRoot(p: string): string {
  return isAbsolute(p) ? p : resolve(repoRoot, p);
}

function env(name: string, fallback: string): string {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) {
    throw new Error(`${name} precisa ser um número inteiro, recebi "${raw}"`);
  }
  return n;
}

export const config = {
  /** Caminho do SQLite do bridge Go. Aberto sempre em modo somente leitura. */
  bridgeDbPath: fromRoot(
    env("ZELO_BRIDGE_DB", "Zelo/whatsapp-bridge/store/messages.db"),
  ),
  /** API REST do bridge Go (POST /api/send, POST /api/download). */
  bridgeUrl: env("ZELO_BRIDGE_URL", "http://localhost:8080").replace(/\/+$/, ""),
  /** Pasta do bridge: os caminhos de mídia que ele devolve são relativos a ela. */
  bridgeDir: fromRoot(env("ZELO_BRIDGE_DIR", "Zelo/whatsapp-bridge")),
  /** Banco de estado do Zelo. */
  zeloDbPath: fromRoot(env("ZELO_DB", "data/zelo.db")),
  model: env("ZELO_MODEL", "claude-haiku-4-5"),
  pollMs: envInt("ZELO_POLL_MS", 3_000),
  debounceMs: envInt("ZELO_DEBOUNCE_MS", 8_000),

  /**
   * MCP server de agenda, opcional. Sem isto o agente responde normalmente,
   * apenas sem consultar horários.
   * Ex.: ZELO_CALENDAR_MCP_COMMAND=npx
   *      ZELO_CALENDAR_MCP_ARGS=-y,@cocal/google-calendar-mcp
   */
  calendarMcpCommand: env("ZELO_CALENDAR_MCP_COMMAND", ""),
  calendarMcpArgs: env("ZELO_CALENDAR_MCP_ARGS", "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== ""),

  /**
   * Credenciais do MCP de agenda, repassadas ao processo do servidor.
   * Para o Google Calendar: o JSON de OAuth baixado do Google Cloud Console e
   * onde guardar o token depois da autorização.
   */
  calendarMcpEnv: {
    ...(process.env["GOOGLE_OAUTH_CREDENTIALS"]
      ? { GOOGLE_OAUTH_CREDENTIALS: process.env["GOOGLE_OAUTH_CREDENTIALS"] }
      : {}),
    ...(process.env["GOOGLE_CALENDAR_MCP_TOKEN_PATH"]
      ? {
          GOOGLE_CALENDAR_MCP_TOKEN_PATH:
            process.env["GOOGLE_CALENDAR_MCP_TOKEN_PATH"],
        }
      : {}),
  } as Record<string, string>,

  /** Binário e modelo do whisper.cpp para transcrever áudios. Opcional. */
  whisperBin: env("ZELO_WHISPER_BIN", ""),
  whisperModel: env("ZELO_WHISPER_MODEL", ""),
} as const;

/** Um servidor MCP de agenda declarado no .env. */
export function hasCalendar(): boolean {
  return config.calendarMcpCommand !== "";
}

export function hasWhisper(): boolean {
  return config.whisperBin !== "" && config.whisperModel !== "";
}

/**
 * A chave só é exigida por quem realmente chama a API — a UI e os comandos de
 * banco funcionam sem ela.
 */
export function requireApiKey(): string {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    throw new Error(
      "ANTHROPIC_API_KEY não está definida. Copie .env.example para .env e preencha.",
    );
  }
  return key;
}
