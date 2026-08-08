/** Log de linha única, legível no terminal e no `tail -f` do launchd. */

type Level = "info" | "warn" | "error";

function emit(level: Level, msg: string, extra?: Record<string, unknown>): void {
  const time = new Date().toISOString().slice(11, 19);
  const tail = extra
    ? " " +
      Object.entries(extra)
        .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
        .join(" ")
    : "";
  const line = `${time} ${level.toUpperCase().padEnd(5)} ${msg}${tail}`;
  if (level === "error") console.error(line);
  else console.log(line);
}

export const log = {
  info: (msg: string, extra?: Record<string, unknown>) => emit("info", msg, extra),
  warn: (msg: string, extra?: Record<string, unknown>) => emit("warn", msg, extra),
  error: (msg: string, extra?: Record<string, unknown>) => emit("error", msg, extra),
};

/** Corta um JID longo para caber no log sem virar ruído. */
export function shortJid(jid: string): string {
  const at = jid.indexOf("@");
  const local = at === -1 ? jid : jid.slice(0, at);
  const suffix = jid.endsWith("@g.us") ? "(grupo)" : "";
  return local.length > 16 ? `${local.slice(0, 8)}…${local.slice(-4)}${suffix}` : local + suffix;
}
