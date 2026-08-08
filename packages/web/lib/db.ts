import "server-only";
import type { DatabaseSync } from "node:sqlite";
import { openZeloDb } from "@zelo/core/store";
import { openBridgeDb } from "@zelo/core/bridge";

/**
 * Conexões reaproveitadas entre requisições.
 *
 * O dev server do Next recria módulos a cada hot reload, então as conexões vão
 * no globalThis — sem isso, cada salvamento de arquivo abriria um novo handle
 * de SQLite e eles se acumulariam até estourar o limite de descritores.
 */
const globalForDb = globalThis as unknown as {
  zeloDb?: DatabaseSync;
  bridgeDb?: DatabaseSync;
};

export function zelo(): DatabaseSync {
  // A conexão fica no globalThis e sobrevive ao hot reload — inclusive quando o
  // schema ganha uma tabela nova. Como `openZeloDb` só aplica o schema ao abrir,
  // a conexão antiga continuaria sem conhecer a tabela e falharia com "no such
  // table" até alguém reiniciar o servidor. Reabrir quando isso acontece custa
  // um handle e resolve sem intervenção.
  globalForDb.zeloDb ??= openZeloDb();
  try {
    globalForDb.zeloDb.prepare("SELECT 1 FROM blocks LIMIT 1").get();
  } catch {
    globalForDb.zeloDb.close();
    globalForDb.zeloDb = openZeloDb();
  }
  return globalForDb.zeloDb;
}

/**
 * O banco do bridge pode não existir ainda (QR não escaneado). A UI precisa
 * subir mesmo assim, para poder explicar o que falta.
 */
export function bridge(): DatabaseSync | null {
  try {
    globalForDb.bridgeDb ??= openBridgeDb();
    return globalForDb.bridgeDb;
  } catch {
    return null;
  }
}
