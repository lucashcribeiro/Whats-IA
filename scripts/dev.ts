/**
 * Sobe os três processos do Zelo com saída prefixada e desligamento conjunto.
 *
 * O bridge Go precisa ser o primeiro: daemon e web dependem do banco que ele
 * mantém. Ele também é o único que pode pedir o QR code, e nesse caso precisa
 * do terminal — por isso herda stdio direto em vez de ter a saída capturada.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bridgeDb = resolve(root, "Zelo/whatsapp-bridge/store/messages.db");
const firstRun = !existsSync(bridgeDb);

const COLORS: Record<string, string> = {
  bridge: "\x1b[35m",
  daemon: "\x1b[36m",
  web: "\x1b[32m",
};
const RESET = "\x1b[0m";

const children: ChildProcess[] = [];

function start(
  name: string,
  command: string,
  args: string[],
  cwd: string,
  inherit = false,
): ChildProcess {
  const child = spawn(command, args, {
    cwd,
    stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    env: process.env,
  });

  if (!inherit) {
    const prefix = `${COLORS[name] ?? ""}[${name}]${RESET} `;
    const pipe = (stream: NodeJS.ReadableStream | null, to: NodeJS.WriteStream) => {
      stream?.on("data", (chunk: Buffer) => {
        for (const line of chunk.toString().split("\n")) {
          if (line.trim() !== "") to.write(prefix + line + "\n");
        }
      });
    };
    pipe(child.stdout, process.stdout);
    pipe(child.stderr, process.stderr);
  }

  child.on("exit", (code) => {
    if (!stopping) {
      console.log(`\n[${name}] saiu com código ${code}. Encerrando o resto.`);
      shutdown();
    }
  });

  children.push(child);
  return child;
}

let stopping = false;
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => process.exit(0), 500);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

if (firstRun) {
  console.log(`
┌─────────────────────────────────────────────────────────────┐
│  Primeira execução: o WhatsApp ainda não está conectado.     │
│                                                              │
│  O bridge vai imprimir um QR code aqui embaixo. Escaneie     │
│  com o celular em:                                           │
│    WhatsApp → Configurações → Aparelhos conectados           │
│                                                              │
│  Depois de sincronizar, pare tudo (Ctrl+C), rode             │
│    pnpm db:wal                                               │
│  e suba de novo com  pnpm dev.                               │
└─────────────────────────────────────────────────────────────┘
`);
  // Sozinho e com o terminal inteiro: o QR code é arte ASCII e fica ilegível
  // se dividir a tela com o log dos outros processos.
  start("bridge", "go", ["run", "main.go"], resolve(root, "Zelo/whatsapp-bridge"), true);
} else {
  start("bridge", "go", ["run", "main.go"], resolve(root, "Zelo/whatsapp-bridge"));
  start("daemon", "node", ["--env-file=.env", "packages/daemon/src/main.ts"], root);
  start("web", "pnpm", ["--filter", "@zelo/web", "dev"], root);

  console.log(`
  Zelo no ar.

    painel ....... http://localhost:3000
    bridge ....... http://localhost:8080

  Ctrl+C encerra os três.
`);
}
