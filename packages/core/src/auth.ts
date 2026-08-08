import type { DatabaseSync } from "node:sqlite";
import {
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { getSetting, setSetting } from "./store.ts";

/**
 * Autenticação do painel. Um usuário só — o Lucas.
 *
 * Existe porque o painel vai deixar de morar em localhost. Na máquina dele, não
 * ter senha era irrelevante: ninguém mais alcança 127.0.0.1. Numa VPS, o mesmo
 * painel manda mensagem no nome dele, lê 63 mil conversas e desliga todos os
 * freios — e até agora bastava saber o endereço.
 *
 * Sem biblioteca e sem dependência nova: `node:crypto` traz scrypt e HMAC, que
 * é tudo o que um único usuário precisa. Uma dependência a mais aqui seria mais
 * superfície de ataque do que segurança.
 */

/** Custo do scrypt. O padrão do Node, explícito para não mudar sem querer. */
const SCRYPT_N = 16384;
const KEY_LEN = 64;

/** Trinta dias. Um aparelho só do Lucas; relogar toda semana só o irritaria. */
export const SESSION_MAX_AGE_S = 30 * 24 * 60 * 60;

const CHAVE_EMAIL = "auth_email";
const CHAVE_SENHA = "auth_password";
const CHAVE_SEGREDO = "auth_secret";

function hash(plain: string, salt: string): string {
  return scryptSync(plain.normalize("NFKC"), salt, KEY_LEN, {
    N: SCRYPT_N,
  }).toString("hex");
}

/**
 * Compara sem vazar o tamanho do acerto pelo tempo.
 *
 * Um `===` em string devolve mais rápido quando os primeiros caracteres já
 * diferem, e isso é medível pela rede. Com um usuário só e uma senha só, o
 * ataque é remoto — mas é barato demais fechar para deixar aberto.
 */
function iguais(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export function hasPassword(db: DatabaseSync): boolean {
  return (getSetting(db, CHAVE_SENHA) ?? "") !== "";
}

/** O e-mail cadastrado, ou vazio. A tela de login usa só para preencher. */
export function getEmail(db: DatabaseSync): string {
  return getSetting(db, CHAVE_EMAIL) ?? "";
}

/** Minúsculas e sem espaço nas pontas: ninguém digita e-mail do mesmo jeito. */
function normalizaEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Define ou troca a senha do painel.
 *
 * Guarda `salt:hash`, nunca a senha. Trocar a senha também troca o segredo das
 * sessões, então todo aparelho logado cai — que é exatamente o que se espera de
 * uma troca de senha.
 */
export function setPassword(
  db: DatabaseSync,
  email: string,
  plain: string,
): void {
  if (normalizaEmail(email) === "") {
    throw new Error("informe o e-mail de acesso");
  }
  if (plain.length < 8) {
    throw new Error("a senha precisa ter ao menos 8 caracteres");
  }
  const salt = randomBytes(16).toString("hex");
  setSetting(db, CHAVE_EMAIL, normalizaEmail(email));
  setSetting(db, CHAVE_SENHA, `${salt}:${hash(plain, salt)}`);
  setSetting(db, CHAVE_SEGREDO, randomBytes(32).toString("hex"));
}

/**
 * Confere e-mail e senha.
 *
 * O e-mail é sempre comparado, mesmo quando já errou, e o hash da senha é
 * sempre calculado: devolver mais rápido quando o e-mail não bate contaria a
 * quem está tentando qual dos dois campos ele acertou.
 */
export function verifyCredentials(
  db: DatabaseSync,
  email: string,
  plain: string,
): boolean {
  const emailOk = iguais(normalizaEmail(email), getEmail(db));

  const guardado = getSetting(db, CHAVE_SENHA) ?? "";
  const [salt, esperado] = guardado.split(":");
  if (!salt || !esperado) return false;
  const senhaOk = iguais(hash(plain, salt), esperado);

  return emailOk && senhaOk;
}

/**
 * Segredo que assina as sessões, criado na primeira vez que alguém precisa.
 *
 * Fica no banco, e não no .env, para o Lucas não ter que gerenciar mais um
 * arquivo ao subir na VPS — e porque quem lê o banco já tem tudo mesmo.
 */
function segredo(db: DatabaseSync): string {
  const atual = getSetting(db, CHAVE_SEGREDO) ?? "";
  if (atual !== "") return atual;
  const novo = randomBytes(32).toString("hex");
  setSetting(db, CHAVE_SEGREDO, novo);
  return novo;
}

/**
 * Um cookie de sessão: validade e assinatura, sem estado no servidor.
 *
 * `expira.assinatura`, com a assinatura cobrindo a validade. Não dá para
 * esticar o prazo sem o segredo, e não há tabela de sessões para consultar a
 * cada request.
 */
export function createSession(db: DatabaseSync): string {
  const expira = Date.now() + SESSION_MAX_AGE_S * 1000;
  const sig = createHmac("sha256", segredo(db))
    .update(String(expira))
    .digest("hex");
  return `${expira}.${sig}`;
}

export function verifySession(db: DatabaseSync, token: string | undefined): boolean {
  if (!token) return false;
  const [expiraRaw, sig] = token.split(".");
  if (!expiraRaw || !sig) return false;

  const expira = Number(expiraRaw);
  if (!Number.isFinite(expira) || expira < Date.now()) return false;

  const esperado = createHmac("sha256", segredo(db))
    .update(expiraRaw)
    .digest("hex");
  return iguais(sig, esperado);
}

/** Derruba todas as sessões trocando o segredo. Usado no logout de tudo. */
export function revokeAllSessions(db: DatabaseSync): void {
  setSetting(db, CHAVE_SEGREDO, randomBytes(32).toString("hex"));
}
