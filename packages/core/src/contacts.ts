import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { config } from "./config.ts";

/**
 * Nomes de contato e identidade canônica, lidos do store do próprio whatsmeow.
 *
 * O bridge grava em `chats.name` o melhor nome que tinha no instante em que a
 * conversa apareceu, o que na prática deixa a maioria como número cru. Mas o
 * whatsmeow mantém, em `whatsapp.db`, duas tabelas com a informação boa:
 *
 * - `whatsmeow_contacts`: `full_name` é o nome da SUA agenda (sincronizado do
 *   telefone), `push_name` é como a pessoa se chama para os outros.
 * - `whatsmeow_lid_map`: o WhatsApp moderno identifica contatos por LID
 *   (`168139849523357@lid`) além do telefone. Sem esse mapa, a mesma pessoa
 *   vira duas conversas e o agente responde vendo só metade do histórico.
 */

const CONTACTS_DB = join(dirname(config.bridgeDbPath), "whatsapp.db");

type ContactIndex = {
  /** JID (telefone ou LID) → melhor nome disponível. */
  names: Map<string, string>;
  /** LID → JID de telefone. */
  lidToPhone: Map<string, string>;
  /** JID de telefone → LID. */
  phoneToLid: Map<string, string>;
};

let cache: { index: ContactIndex; loadedAt: number } | null = null;

/** O store muda devagar; recarregar de minuto em minuto é suficiente. */
const TTL_MS = 60_000;

function str(raw: unknown): string {
  return typeof raw === "string" ? raw : raw == null ? "" : String(raw);
}

function loadIndex(): ContactIndex {
  const names = new Map<string, string>();
  const lidToPhone = new Map<string, string>();
  const phoneToLid = new Map<string, string>();

  if (!existsSync(CONTACTS_DB)) return { names, lidToPhone, phoneToLid };

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(CONTACTS_DB, { readOnly: true, timeout: 5_000 });

    const lids = db
      .prepare("SELECT lid, pn FROM whatsmeow_lid_map")
      .all() as Record<string, unknown>[];
    for (const row of lids) {
      const lid = str(row["lid"]);
      const phone = str(row["pn"]);
      if (lid === "" || phone === "") continue;
      // As tabelas guardam o identificador sem o sufixo de servidor.
      lidToPhone.set(`${lid}@lid`, `${phone}@s.whatsapp.net`);
      phoneToLid.set(`${phone}@s.whatsapp.net`, `${lid}@lid`);
    }

    const contacts = db
      .prepare(
        `SELECT their_jid, full_name, push_name, business_name
         FROM whatsmeow_contacts`,
      )
      .all() as Record<string, unknown>[];

    for (const row of contacts) {
      const jid = str(row["their_jid"]);
      if (jid === "") continue;

      // Ordem deliberada: o nome que o Lucas salvou vence o que a pessoa
      // escolheu para si. É por ele que o Lucas reconhece o contato.
      const name =
        str(row["full_name"]).trim() ||
        str(row["push_name"]).trim() ||
        str(row["business_name"]).trim();
      if (name === "") continue;

      names.set(jid, name);
      // O mesmo nome serve para o LID equivalente, que é onde a conversa
      // costuma aparecer.
      const lid = phoneToLid.get(jid);
      if (lid) names.set(lid, name);
    }
  } catch {
    // Store indisponível (bridge escrevendo, arquivo ausente): seguimos com o
    // que houver. Nome é enriquecimento, não requisito.
  } finally {
    db?.close();
  }

  return { names, lidToPhone, phoneToLid };
}

function index(): ContactIndex {
  if (!cache || Date.now() - cache.loadedAt > TTL_MS) {
    cache = { index: loadIndex(), loadedAt: Date.now() };
  }
  return cache.index;
}

/** Força a releitura na próxima consulta. */
export function invalidateContacts(): void {
  cache = null;
}

/** Telefone formatado a partir de um JID brasileiro, quando reconhecível. */
function formatPhone(jid: string): string {
  const local = jid.split("@")[0] ?? jid;
  if (!/^\d+$/.test(local)) return local;

  // 55 + DDD (2) + número (8 ou 9)
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(local);
  if (m) return `(${m[1]}) ${m[2]}-${m[3]}`;
  return `+${local}`;
}

/**
 * O melhor nome para um JID.
 *
 * `fallbackName` é o que o bridge gravou em `chats.name` — usado só quando não
 * é o próprio número repetido, que é o caso da maioria das conversas.
 */
export function resolveName(jid: string, fallbackName?: string): string {
  const { names, lidToPhone } = index();

  // O telefone vem primeiro, mesmo quando o LID tem nome próprio: a entrada do
  // LID costuma trazer só o `push_name` (como a pessoa se chama), enquanto a
  // do telefone carrega o `full_name` da agenda do Lucas. Ele reconhece o
  // contato pelo segundo — "Amor", não "Mirilaini".
  const phone = lidToPhone.get(jid);
  if (phone) {
    const viaPhone = names.get(phone);
    if (viaPhone) return viaPhone;
  }

  const direct = names.get(jid);
  if (direct) return direct;

  const fallback = fallbackName?.trim() ?? "";
  const local = jid.split("@")[0] ?? "";
  // O bridge grava o próprio identificador em `chats.name` quando não sabe o
  // nome; isso não é nome, é ruído.
  if (fallback !== "" && fallback !== local) return fallback;

  if (jid.endsWith("@g.us")) return "Grupo sem nome";

  // Um LID é um identificador interno do WhatsApp e não significa nada para
  // quem lê. Sem telefone mapeado nem nome, é melhor dizer que não sabemos do
  // que despejar 15 dígitos opacos na tela.
  if (jid.endsWith("@lid") && !phone) return "Contato sem nome";

  return formatPhone(phone ?? jid);
}

/** O telefone por trás de um LID, quando conhecido. */
export function phoneFor(jid: string): string | null {
  return index().lidToPhone.get(jid) ?? null;
}

/**
 * Identidade canônica de uma conversa: o telefone, quando o JID é um LID.
 *
 * Serve para reconhecer que duas conversas são a mesma pessoa. As mensagens
 * continuam armazenadas sob o JID original — isto é só a chave de identidade.
 */
export function canonicalJid(jid: string): string {
  return index().lidToPhone.get(jid) ?? jid;
}

/**
 * Todos os JIDs que representam a mesma pessoa.
 *
 * O WhatsApp entrega a mesma conversa ora pelo telefone, ora pelo LID, e o
 * bridge guarda cada um como um chat separado. Ler só um dos dois faz o agente
 * responder enxergando metade do histórico — e uma resposta baseada em meia
 * conversa é pior que nenhuma.
 */
export function aliasesFor(jid: string): string[] {
  const { lidToPhone, phoneToLid } = index();
  const canonical = lidToPhone.get(jid) ?? jid;
  const lid = phoneToLid.get(canonical);
  return lid && lid !== canonical ? [canonical, lid] : [canonical];
}

/** Quantos contatos e mapeamentos foram carregados. Usado no diagnóstico. */
export function contactStats(): { names: number; lids: number } {
  const { names, lidToPhone } = index();
  return { names: names.size, lids: lidToPhone.size };
}

/**
 * Quem escreveu, num grupo.
 *
 * O bridge grava o remetente SEM sufixo de servidor — só `166937510281404`. E
 * esse número é quase sempre um LID, não um telefone: o WhatsApp moderno
 * identifica participante de grupo assim. Presumir `@s.whatsapp.net` faz o
 * `resolveName` cair no formatador de telefone e devolver `+166937510281404`,
 * que parece um número internacional e não é nada — enquanto `@lid` no mesmo
 * identificador devolve "Gabriella Sagratzki".
 *
 * Por isso o `@lid` vem primeiro. Um identificador de 15 dígitos não é telefone
 * brasileiro nenhum, e tratá-lo como tal só produz lixo com aparência de dado.
 */
export function senderName(sender: string, fallback: string): string {
  const bruto = sender.trim();
  if (bruto === "") return fallback;

  const candidatos = bruto.includes("@")
    ? [bruto]
    : [`${bruto}@lid`, `${bruto}@s.whatsapp.net`];

  for (const jid of candidatos) {
    const nome = resolveName(jid);
    // Os dois casos em que `resolveName` desiste: LID desconhecido e telefone
    // sem contato salvo, que ele devolve formatado.
    if (nome === "Contato sem nome" || nome.startsWith("+")) continue;
    if (nome !== "" && nome !== bruto) return nome;
  }

  // Ninguém achou nome. O telefone, quando existe, é a melhor identificação
  // restante; senão, um rótulo curto que ao menos distingue um desconhecido do
  // outro — três "Contato sem nome" no mesmo grupo apagariam quem falou o quê.
  //
  // O sufixo sai antes do corte: com ele, os últimos quatro caracteres seriam
  // "@lid" para todos, e o rótulo que existe para distinguir passaria a
  // igualar.
  const local = bruto.split("@")[0] ?? bruto;
  const telefone = phoneFor(`${local}@lid`);
  if (telefone) return formatPhone(telefone);
  return `desconhecido-${local.slice(-4)}`;
}

/**
 * O JID completo de quem escreveu.
 *
 * Mesma lógica de `senderName`, exposta à parte porque a foto de perfil precisa
 * do identificador e não do nome — e usar sufixos diferentes nos dois faria a
 * foto de uma pessoa aparecer ao lado do nome de outra.
 */
export function senderJid(sender: string): string {
  const bruto = sender.trim();
  if (bruto === "") return bruto;
  if (bruto.includes("@")) return bruto;
  // Se o mapa de LID conhece este identificador, ele é um LID.
  return phoneFor(`${bruto}@lid`) || resolveName(`${bruto}@lid`) !== "Contato sem nome"
    ? `${bruto}@lid`
    : `${bruto}@s.whatsapp.net`;
}
