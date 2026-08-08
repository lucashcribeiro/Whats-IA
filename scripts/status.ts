/**
 * Diagnóstico de linha de comando: o que está pronto e o que falta.
 * Útil quando algo não funciona e não está claro qual das peças caiu.
 */
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { config, hasCalendar, hasWhisper } from "@zelo/core/config";
import { isBridgeUp, maxMessageRowid, openBridgeDb } from "@zelo/core/bridge";
import { getCursor, getSettings, openZeloDb } from "@zelo/core/store";
import { daysAgo, usageTotals } from "@zelo/core/usage";

const ok = (v: boolean) => (v ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m");
const warn = "\x1b[33m!\x1b[0m";

console.log("\nZelo — diagnóstico\n");

// --- bridge
const dbExists = existsSync(config.bridgeDbPath);
console.log(`${ok(dbExists)} banco do bridge  ${config.bridgeDbPath}`);
if (!dbExists) {
  console.log("    → rode `pnpm bridge` e escaneie o QR code\n");
}

if (dbExists) {
  const probe = new DatabaseSync(config.bridgeDbPath, { readOnly: true });
  const row = probe.prepare("PRAGMA journal_mode").get() as Record<string, unknown>;
  const mode = String(row["journal_mode"]);
  const isWal = mode === "wal";
  console.log(`${isWal ? ok(true) : warn} journal_mode      ${mode}`);
  if (!isWal) {
    console.log("    → pare o bridge e rode `pnpm db:wal`, senão o daemon leva SQLITE_BUSY");
  }
  probe.close();

  const bridgeDb = openBridgeDb();
  const head = maxMessageRowid(bridgeDb);
  const chats = bridgeDb.prepare("SELECT COUNT(*) AS c FROM chats").get() as Record<string, unknown>;
  console.log(`${ok(head > 0)} histórico         ${head} mensagens, ${Number(chats["c"] ?? 0)} conversas`);
  bridgeDb.close();
}

const up = await isBridgeUp();
console.log(`${ok(up)} API do bridge     ${config.bridgeUrl}`);
if (!up) console.log("    → o bridge precisa estar rodando para enviar mensagens");

// --- zelo
const zeloDb = openZeloDb();
const settings = getSettings(zeloDb);
const cursor = getCursor(zeloDb);
console.log(`${ok(true)} zelo.db           ${config.zeloDbPath} (cursor ${cursor})`);

// --- api
// Duas formas de autenticar, e ausência de chave não é erro: sem ela o Claude
// Agent SDK usa a credencial do Claude Code (a assinatura). O que seria erro é
// uma chave presente porém inválida — ela tem precedência e quebraria tudo
// silenciosamente.
const rawKey = process.env.ANTHROPIC_API_KEY ?? "";
if (rawKey === "") {
  console.log(`${ok(true)} autenticação      assinatura, via Claude Agent SDK`);
} else if (rawKey.startsWith("sk-ant-") && rawKey.length > 30) {
  console.log(`${ok(true)} autenticação      API key ${rawKey.slice(0, 14)}…`);
} else {
  console.log(
    `${ok(false)} autenticação      ANTHROPIC_API_KEY inválida ("${rawKey.slice(0, 12)}…")`,
  );
  console.log("    → comente a linha no .env para usar a assinatura");
}
console.log(`${ok(true)} modelo            ${config.model}`);
console.log(`${hasCalendar() ? ok(true) : warn} agenda (MCP)      ${hasCalendar() ? config.calendarMcpCommand : "não configurada — responde sem consultar horários"}`);
console.log(`${hasWhisper() ? ok(true) : warn} transcrição       ${hasWhisper() ? config.whisperBin : "não configurada — áudios não são lidos"}`);

// --- estado operacional
console.log("\nOperação\n");
console.log(`  kill switch ....... ${settings.killSwitch ? "\x1b[31mLIGADO\x1b[0m" : "desligado"}`);
console.log(`  envio automático .. ${settings.sendingEnabled ? "\x1b[33mLIGADO\x1b[0m" : "desligado"}`);
console.log(`  padrão 1:1 ........ ${settings.defaultMode}`);
console.log(`  grupos ............ ${settings.groupsEnabled ? "responde" : "só lê"}`);
console.log(`  janela de cancel .. ${settings.sendDelaySeconds}s`);

const month = usageTotals(zeloDb, daysAgo(30));
console.log("\nCusto (30 dias)\n");
console.log(`  chamadas .......... ${month.calls}`);
console.log(`  custo ............. $${month.costUsd.toFixed(4)}`);
console.log(`  erros ............. ${month.errors}`);
console.log("");

zeloDb.close();
