/**
 * Define a senha do painel.
 *
 * Fica num script de terminal, e não numa tela, porque a primeira senha precisa
 * ser criada quando ainda não há como se autenticar — uma tela pública de
 * "criar senha" seria uma janela em que qualquer um que chegasse antes do Lucas
 * ficaria com o painel.
 *
 * Uso: pnpm senha
 */
import { createInterface } from "node:readline";
import { openZeloDb } from "@zelo/core/store";
import { getEmail, hasPassword, revokeAllSessions, setPassword } from "@zelo/core/auth";

/** Leitura comum, com eco — e-mail não é segredo. */
function pergunta(texto: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(texto, (resposta) => {
      rl.close();
      resolve(resposta);
    });
  });
}

/** Lê sem ecoar: senha digitada não fica no scroll do terminal. */
function perguntaOculta(pergunta: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const stdout = process.stdout as NodeJS.WriteStream & { _write?: unknown };
    process.stdout.write(pergunta);

    const original = stdout.write.bind(stdout);
    // @ts-expect-error — silenciar o eco exige trocar o write por um no-op.
    stdout.write = (chunk: string, ...rest: unknown[]) => {
      if (typeof chunk === "string" && chunk.includes("\n")) {
        return original(chunk, ...(rest as []));
      }
      return true;
    };

    rl.question("", (resposta) => {
      // @ts-expect-error — devolve o write original.
      stdout.write = original;
      process.stdout.write("\n");
      rl.close();
      resolve(resposta);
    });
  });
}

const db = openZeloDb();
const trocando = hasPassword(db);

console.log(
  trocando
    ? "\nTrocando a senha do painel. Todos os aparelhos logados vão cair.\n"
    : "\nDefinindo a senha do painel. Mínimo de 8 caracteres.\n",
);

const atual = getEmail(db);
const email = await pergunta(
  atual === "" ? "e-mail de acesso: " : `e-mail [${atual}]: `,
);
const senha = await perguntaOculta("senha: ");
const confirmacao = await perguntaOculta("confirme: ");

if (senha !== confirmacao) {
  console.error("\nAs duas não batem. Nada foi alterado.");
  process.exit(1);
}

try {
  setPassword(db, email.trim() === "" ? atual : email, senha);
  // Trocar a senha já troca o segredo, mas ser explícito aqui documenta a
  // intenção: quem sabia a senha antiga não continua dentro.
  if (trocando) revokeAllSessions(db);
  console.log(
    trocando
      ? "\nSenha trocada. Entre de novo no painel."
      : "\nSenha definida. O painel agora pede login.",
  );
} catch (err) {
  console.error(`\n${String(err instanceof Error ? err.message : err)}`);
  process.exit(1);
} finally {
  db.close();
}
