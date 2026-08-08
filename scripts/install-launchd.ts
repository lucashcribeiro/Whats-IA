/**
 * Instala o daemon como LaunchAgent, para subir junto com o login e reiniciar
 * sozinho se cair.
 *
 * Só o daemon roda em background: o painel é aberto quando o Lucas quiser, e o
 * bridge Go é deixado de fora de propósito — quando a sessão do WhatsApp expira
 * (a cada ~20 dias) ele precisa mostrar um QR code, e um processo em background
 * não tem onde mostrá-lo.
 *
 * Uso:  pnpm launchd:install    |    pnpm launchd:uninstall
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

const LABEL = "com.zelo.daemon";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const plistPath = resolve(homedir(), "Library/LaunchAgents", `${LABEL}.plist`);
const logDir = resolve(root, "data/logs");

const uninstall = process.argv.includes("--uninstall");

async function bootout(): Promise<void> {
  try {
    await run("launchctl", ["bootout", `gui/${process.getuid?.() ?? 501}/${LABEL}`]);
  } catch {
    // Não estava carregado — é o caso normal na primeira instalação.
  }
}

if (uninstall) {
  await bootout();
  rmSync(plistPath, { force: true });
  console.log(`Removido: ${plistPath}`);
  process.exit(0);
}

const nodeBin = process.execPath;
mkdirSync(logDir, { recursive: true });

if (!existsSync(resolve(root, ".env"))) {
  console.error("Falta o arquivo .env na raiz. Copie de .env.example antes.");
  process.exit(1);
}

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>

  <key>ProgramArguments</key>
  <array>
    <string>${nodeBin}</string>
    <string>--env-file=${root}/.env</string>
    <string>${root}/packages/daemon/src/main.ts</string>
  </array>

  <key>WorkingDirectory</key>
  <string>${root}</string>

  <key>RunAtLoad</key>
  <true/>

  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>

  <!-- Um crash em loop não deve martelar a API da Anthropic. -->
  <key>ThrottleInterval</key>
  <integer>30</integer>

  <key>StandardOutPath</key>
  <string>${logDir}/daemon.log</string>
  <key>StandardErrorPath</key>
  <string>${logDir}/daemon.error.log</string>
</dict>
</plist>
`;

mkdirSync(dirname(plistPath), { recursive: true });
await bootout();
writeFileSync(plistPath, plist, "utf8");
await run("launchctl", [
  "bootstrap",
  `gui/${process.getuid?.() ?? 501}`,
  plistPath,
]);

console.log(`
Daemon instalado como LaunchAgent.

  plist ..... ${plistPath}
  logs ...... ${logDir}/daemon.log

  acompanhar .... tail -f ${logDir}/daemon.log
  parar ......... launchctl bootout gui/$(id -u)/${LABEL}
  desinstalar ... pnpm launchd:uninstall

O bridge do WhatsApp NÃO sobe por aqui: quando a sessão expira ele precisa
mostrar um QR code, e isso exige um terminal. Rode \`pnpm bridge\` quando
precisar reautenticar.
`);
