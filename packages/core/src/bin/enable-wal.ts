/**
 * Liga o modo WAL no banco do bridge Go.
 *
 * O bridge abre o banco sem especificar journal mode, então ele fica em
 * `delete` — nesse modo um leitor e um escritor não coexistem, e o daemon
 * levaria SQLITE_BUSY toda vez que fizesse poll durante uma escrita.
 *
 * `journal_mode` é uma propriedade persistente do ARQUIVO, não da conexão:
 * ligar uma vez basta, e o bridge Go continua funcionando sem nenhuma alteração
 * no código Go.
 *
 * Rode com o bridge PARADO — a mudança precisa de lock exclusivo.
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { config } from "../config.ts";

if (!existsSync(config.bridgeDbPath)) {
  console.error(`Banco do bridge não existe em ${config.bridgeDbPath}.`);
  console.error(
    "Rode o bridge e escaneie o QR code primeiro:\n" +
      "  cd Zelo/whatsapp-bridge && go run main.go",
  );
  process.exit(1);
}

const db = new DatabaseSync(config.bridgeDbPath);

const before = db.prepare("PRAGMA journal_mode").get() as Record<string, unknown>;
console.log(`journal_mode antes: ${String(before["journal_mode"])}`);

const after = db.prepare("PRAGMA journal_mode=WAL").get() as Record<string, unknown>;
const mode = String(after["journal_mode"]);
console.log(`journal_mode depois: ${mode}`);

db.close();

if (mode !== "wal") {
  console.error(
    "\nNão consegui ligar o WAL. A causa quase sempre é o bridge estar rodando\n" +
      "e segurando o banco. Pare o bridge e rode de novo.",
  );
  process.exit(1);
}

console.log("\nWAL ligado. O daemon já pode ler enquanto o bridge escreve.");
