/**
 * Verifica a configuração do Google Agenda e testa a conexão de ponta a ponta.
 *
 * A autorização em si é sua: exige a sua conta Google e o consentimento no
 * navegador. Este script cobre o resto — confere o que falta, explica o passo
 * exato e, quando tudo está no lugar, faz o agente listar seus calendários de
 * verdade para provar que funciona.
 *
 * Uso: pnpm calendar:setup
 */
import { existsSync, readFileSync } from "node:fs";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { config, hasCalendar } from "@zelo/core/config";

const ok = (v: boolean) => (v ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m");

console.log("\nGoogle Agenda — verificação\n");

const credPath = process.env["GOOGLE_OAUTH_CREDENTIALS"] ?? "";
const temCred = credPath !== "" && existsSync(credPath);
const temComando = hasCalendar();

console.log(`${ok(temComando)} servidor MCP     ${temComando ? `${config.calendarMcpCommand} ${config.calendarMcpArgs.join(" ")}` : "não configurado no .env"}`);
console.log(`${ok(temCred)} credenciais      ${credPath || "GOOGLE_OAUTH_CREDENTIALS não definida"}`);

if (temCred) {
  try {
    const json = JSON.parse(readFileSync(credPath, "utf8")) as Record<string, unknown>;
    const tipo = json["installed"] ? "aplicativo desktop" : json["web"] ? "aplicativo web" : "desconhecido";
    console.log(`${ok(tipo === "aplicativo desktop")} tipo do OAuth    ${tipo}`);
    if (tipo !== "aplicativo desktop") {
      console.log("    → o MCP espera credenciais de 'Desktop app'; recrie com esse tipo");
    }
  } catch {
    console.log(`${ok(false)} tipo do OAuth    arquivo não é um JSON válido`);
  }
}

if (!temComando || !temCred) {
  console.log(`
${"─".repeat(66)}
Como configurar — os passos que exigem a sua conta Google:

  1. Acesse  https://console.cloud.google.com/projectcreate
     e crie um projeto (nome livre, ex: "zelo").

  2. Ative a API do Calendar:
     https://console.cloud.google.com/apis/library/calendar-json.googleapis.com

  3. Em "Tela de permissão OAuth", escolha "Externo", preencha o nome do app
     e o seu e-mail. Em "Usuários de teste", adicione o seu próprio e-mail —
     sem isso o Google recusa a autorização.

  4. Em "Credenciais" → "Criar credenciais" → "ID do cliente OAuth" →
     tipo "App para computador". Baixe o JSON.

  5. Salve o arquivo e aponte o .env para ele:

       ZELO_CALENDAR_MCP_COMMAND=npx
       ZELO_CALENDAR_MCP_ARGS=-y,@cocal/google-calendar-mcp
       GOOGLE_OAUTH_CREDENTIALS=/caminho/para/o/arquivo.json
       GOOGLE_CALENDAR_MCP_TOKEN_PATH=${process.cwd()}/data/google-token.json

  6. Rode este script de novo. Na primeira vez o navegador abre pedindo
     autorização; depois o token fica salvo e não pergunta mais.
${"─".repeat(66)}
`);
  process.exit(1);
}

console.log("\nTestando a conexão — o navegador pode abrir pedindo autorização…\n");

const response = query({
  prompt:
    "Liste os calendários disponíveis. Responda apenas com os nomes, um por linha.",
  options: {
    model: config.model,
    systemPrompt: "Você consulta a agenda e responde de forma mínima.",
    settingSources: [],
    mcpServers: {
      calendar: {
        type: "stdio",
        command: config.calendarMcpCommand,
        args: config.calendarMcpArgs,
        env: config.calendarMcpEnv,
      },
    },
    allowedTools: ["mcp__calendar__list-calendars"],
    thinking: { type: "disabled" },
    maxTurns: 4,
  },
});

for await (const message of response) {
  if (message.type !== "result") continue;

  if (message.subtype !== "success") {
    console.error(`\n\x1b[31mFalhou:\x1b[0m ${message.subtype}`);
    console.error(
      "\nCausas mais comuns: autorização não concluída no navegador, seu e-mail\n" +
        "não está em 'Usuários de teste', ou a API do Calendar não foi ativada.",
    );
    process.exit(1);
  }

  console.log("\x1b[32mConectado.\x1b[0m Seus calendários:\n");
  console.log(message.result.trim());
  console.log(
    "\nO agente já pode consultar horários. Marque conversas de agendamento\n" +
      "com o agente “Agendamento” em Conversas.\n",
  );
}
