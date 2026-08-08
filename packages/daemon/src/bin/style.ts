/**
 * Gera (ou regenera) o perfil de tom a partir do histórico do próprio Lucas.
 *
 * Uso: pnpm style [quantidade-de-mensagens]
 */
import { openBridgeDb } from "@zelo/core/bridge";
import { openZeloDb } from "@zelo/core/store";
import { generateStyleProfile } from "../style.ts";

const sampleSize = Number.parseInt(process.argv[2] ?? "400", 10) || 400;

const zeloDb = openZeloDb();
const bridgeDb = openBridgeDb();

const result = await generateStyleProfile(zeloDb, bridgeDb, sampleSize);

if (!result) {
  console.error(
    "\nNão foi possível gerar o perfil: histórico insuficiente.\n" +
      "Deixe o bridge sincronizar mais tempo e tente de novo.",
  );
  process.exit(1);
}

console.log(`\n${"─".repeat(60)}\n${result.card}\n${"─".repeat(60)}`);
console.log(`\nBaseado em ${result.sampleCount} mensagens suas.\n`);

zeloDb.close();
bridgeDb.close();
