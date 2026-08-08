import "server-only";

import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  createSession,
  hasPassword,
  SESSION_MAX_AGE_S,
  verifyCredentials,
  verifySession,
} from "@zelo/core/auth";
import { zelo } from "./db";

/**
 * A camada que de fato autoriza.
 *
 * O `proxy.ts` também checa a sessão, mas o próprio doc do Next 16 avisa que
 * proxy é checagem otimista e não deve ser a única linha de defesa: ele roda
 * antes da rota, inclusive em prefetch, e não enxerga o que a rota faz. A
 * autorização que vale é esta, chamada o mais perto possível dos dados.
 *
 * `cache` memoiza dentro de um render: várias páginas e ações podem chamar
 * `requireAuth` na mesma requisição sem reabrir o banco toda vez.
 */
export const currentSession = cache(async (): Promise<{ authed: boolean }> => {
  const db = zelo();

  // Sem senha definida, nada entra.
  //
  // A alternativa — deixar aberto até alguém definir uma — cria uma janela em
  // que o primeiro a achar o endereço fica com o painel, e essa janela dura
  // exatamente o tempo entre subir na VPS e lembrar de rodar `pnpm senha`.
  // Falhar fechado transforma um esquecimento em "não consigo entrar", que é
  // um problema que se percebe.
  if (!hasPassword(db)) return { authed: false };

  const token = (await cookies()).get(COOKIE)?.value;
  return { authed: verifySession(db, token) };
});

export const COOKIE = "zelo_session";

/** Barra o acesso ou segue. Use no início de toda página e ação protegida. */
export async function requireAuth(): Promise<void> {
  const { authed } = await currentSession();
  if (!authed) redirect("/login");
}

/**
 * A mesma checagem, para server actions.
 *
 * Ações não redirecionam bem no meio de um POST, e engolir o erro faria a ação
 * parecer bem-sucedida. Lançar deixa o erro visível e a ação sem efeito.
 */
export async function assertAuth(): Promise<void> {
  const { authed } = await currentSession();
  if (!authed) throw new Error("não autenticado");
}

/** O painel está sem senha? A tela de login usa para avisar. */
export function painelAberto(): boolean {
  return !hasPassword(zelo());
}

export async function login(email: string, senha: string): Promise<boolean> {
  const db = zelo();
  if (!verifyCredentials(db, email, senha)) return false;

  (await cookies()).set(COOKIE, createSession(db), {
    httpOnly: true,
    sameSite: "lax",
    // Só em HTTPS quando estiver em produção: em localhost o navegador
    // recusaria o cookie e o login nunca completaria.
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_S,
  });
  return true;
}

export async function logout(): Promise<void> {
  (await cookies()).delete(COOKIE);
}
