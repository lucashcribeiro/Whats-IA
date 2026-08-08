import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "./store.ts";

/**
 * Agentes: perfis de resposta que o Lucas pode atribuir por conversa.
 *
 * As `instructions` de um agente são somadas ao núcleo do system prompt, nunca
 * o substituem. O núcleo define o formato da saída e as regras que não podem
 * ser desligadas — isolamento entre conversas, não inventar fatos, anonimato do
 * Lucas. Um agente escolhe persona e prioridades; não move a fronteira de
 * segurança.
 *
 * `speaksAs` é a única exceção, e é deliberada. Uma persona assumida como IA
 * não cabe em instrução somada: o núcleo diz "não se identifique como IA" e a
 * instrução diria o contrário, com as duas frases chegando juntas ao modelo.
 * Medido, o efeito é a persona se apresentar numa mensagem e negar na seguinte.
 * Por isso a identidade é campo, e não texto livre — o núcleo emite um
 * parágrafo ou o outro, nunca os dois.
 */
export type SpeaksAs = "lucas" | "persona";

export type Agent = {
  id: number;
  name: string;
  description: string | null;
  instructions: string;
  /** Vazio herda o modelo global do .env. */
  model: string;
  /** 'lucas' escreve como se fosse ele; 'persona' fala com identidade própria. */
  speaksAs: SpeaksAs;
  /** Como a persona se chama. Só usado quando speaksAs é 'persona'. */
  personaName: string;
  /** O que a persona SABE, para entender o assunto. Não é o que ela conta. */
  personaBrief: string;
  /** Falso escreve com voz própria, sem o perfil de tom do Lucas. */
  usesStyleCard: boolean;
  /** Quando ficar calada. Entra no prompt como instrução. */
  replyPolicy: string;
  /** Abaixo disto o rascunho não é enfileirado. Checado fora do modelo. */
  minConfidence: number;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
};

/** Os campos que a interface edita. Nome e instruções são obrigatórios. */
export type AgentInput = {
  name: string;
  description: string | null;
  instructions: string;
  model?: string;
  speaksAs?: SpeaksAs;
  personaName?: string;
  personaBrief?: string;
  usesStyleCard?: boolean;
  replyPolicy?: string;
  minConfidence?: number;
};

function num(raw: unknown): number {
  if (typeof raw === "bigint") return Number(raw);
  if (typeof raw === "number") return raw;
  const n = Number(raw ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function str(raw: unknown): string {
  return typeof raw === "string" ? raw : raw == null ? "" : String(raw);
}

function rowToAgent(row: Record<string, unknown>): Agent {
  return {
    id: num(row["id"]),
    name: str(row["name"]),
    description: row["description"] == null ? null : str(row["description"]),
    instructions: str(row["instructions"]),
    model: str(row["model"]),
    // Qualquer valor inesperado cai em 'lucas'. O default seguro é o
    // comportamento antigo: um banco meio migrado não deve começar a se
    // apresentar como IA por conta própria.
    speaksAs: str(row["speaks_as"]) === "persona" ? "persona" : "lucas",
    personaName: str(row["persona_name"]),
    personaBrief: str(row["persona_brief"]),
    // Ausente (banco antigo) conta como ligado, que era o comportamento único.
    usesStyleCard: row["uses_style_card"] == null
      ? true
      : num(row["uses_style_card"]) === 1,
    replyPolicy: str(row["reply_policy"]),
    minConfidence: num(row["min_confidence"]),
    isDefault: num(row["is_default"]) === 1,
    createdAt: str(row["created_at"]),
    updatedAt: str(row["updated_at"]),
  };
}

/** Agentes iniciais, cobrindo os cenários que o Lucas descreveu. */
const SEED: {
  name: string;
  description: string;
  instructions: string;
  isDefault: boolean;
}[] = [
  {
    name: "Padrão",
    description: "Usado em qualquer conversa sem agente próprio.",
    isDefault: true,
    instructions: `Responda de forma natural e breve, como numa conversa cotidiana.
Não assuma compromissos firmes nem prometa prazos que não foram combinados na conversa.
Quando a mensagem for só social, uma resposta curta basta.`,
  },
  {
    name: "Próximos",
    description: "Família e amigos. Bem informal.",
    isDefault: false,
    instructions: `Esta é uma pessoa próxima. Escreva do jeito mais solto possível — minúsculas, gírias, sem formalidade nenhuma.
Pode usar "kkkk" quando couber. Respostas curtas, do tamanho de quem responde no corredor.
Não trate assunto sério com leveza: se a mensagem for sobre saúde, dinheiro ou algo delicado, responda com cuidado e marque que o Lucas precisa ver.`,
  },
  {
    name: "Trabalho",
    description: "Colegas, clientes e contatos profissionais.",
    isDefault: false,
    instructions: `Contexto profissional. Mantenha o tom do Lucas, mas um degrau mais cuidadoso: sem gírias pesadas, sem "kkkk".
Seja objetivo e resolva o que dá para resolver na mensagem.
Nunca cite valores, prazos ou condições comerciais que não estejam explícitos na conversa — se pedirem, diga que confirma e marque que o Lucas precisa ver.`,
  },
  {
    name: "Agendamento",
    description: "Quem chama para marcar horário.",
    isDefault: false,
    instructions: `O foco é resolver a marcação com o menor número de mensagens.
Ofereça horários concretos em vez de perguntar "quando você pode?".
Confirme sempre dia, horário e o que é antes de dar como fechado.
Não confirme nada sem ter consultado a agenda.`,
  },
];

/** Cria os agentes iniciais numa instalação nova. */
export function seedAgents(db: DatabaseSync): void {
  const existing = db.prepare("SELECT COUNT(*) AS c FROM agents").get() as
    | Record<string, unknown>
    | undefined;
  if (num(existing?.["c"]) > 0) return;

  const insert = db.prepare(
    `INSERT INTO agents (name, description, instructions, model, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const now = nowIso();
  for (const a of SEED) {
    insert.run(a.name, a.description, a.instructions, "", a.isDefault ? 1 : 0, now, now);
  }
}

export function listAgents(db: DatabaseSync): Agent[] {
  const rows = db
    .prepare("SELECT * FROM agents ORDER BY is_default DESC, name ASC")
    .all() as Record<string, unknown>[];
  return rows.map(rowToAgent);
}

export function getAgent(db: DatabaseSync, id: number): Agent | null {
  const row = db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToAgent(row) : null;
}

export function getDefaultAgent(db: DatabaseSync): Agent | null {
  const row = db
    .prepare("SELECT * FROM agents WHERE is_default = 1 LIMIT 1")
    .get() as Record<string, unknown> | undefined;
  return row ? rowToAgent(row) : null;
}

/**
 * Confiança mínima válida.
 *
 * Acima de 0.95 na prática cala o agente por completo — a confiança que o
 * classificador devolve raramente passa disso —, e um limiar que zera o agente
 * sem explicar por quê é pior do que não ter limiar.
 */
function clampConfidence(v: number | undefined): number {
  if (v === undefined || !Number.isFinite(v)) return 0;
  return Math.min(0.95, Math.max(0, v));
}

export function createAgent(db: DatabaseSync, input: AgentInput): number {
  const now = nowIso();
  const result = db
    .prepare(
      `INSERT INTO agents (name, description, instructions, model, speaks_as,
                           persona_name, persona_brief, uses_style_card,
                           reply_policy, min_confidence, is_default,
                           created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .run(
      input.name.trim(),
      input.description,
      input.instructions.trim(),
      input.model ?? "",
      input.speaksAs ?? "lucas",
      (input.personaName ?? "").trim(),
      (input.personaBrief ?? "").trim(),
      (input.usesStyleCard ?? true) ? 1 : 0,
      (input.replyPolicy ?? "").trim(),
      clampConfidence(input.minConfidence),
      now,
      now,
    );
  return Number(result.lastInsertRowid);
}

export function updateAgent(
  db: DatabaseSync,
  id: number,
  input: AgentInput,
): void {
  const atual = getAgent(db, id);
  if (!atual) return;

  db.prepare(
    `UPDATE agents SET name = ?, description = ?, instructions = ?, model = ?,
                       speaks_as = ?, persona_name = ?, persona_brief = ?,
                       uses_style_card = ?, reply_policy = ?, min_confidence = ?,
                       updated_at = ?
     WHERE id = ?`,
  ).run(
    input.name.trim(),
    input.description,
    input.instructions.trim(),
    input.model ?? "",
    input.speaksAs ?? atual.speaksAs,
    (input.personaName ?? atual.personaName).trim(),
    (input.personaBrief ?? atual.personaBrief).trim(),
    (input.usesStyleCard ?? atual.usesStyleCard) ? 1 : 0,
    (input.replyPolicy ?? atual.replyPolicy).trim(),
    clampConfidence(input.minConfidence ?? atual.minConfidence),
    nowIso(),
    id,
  );
}

/**
 * Marca o agente como padrão, tirando a marca de quem era.
 *
 * Exatamente um agente é padrão a qualquer momento: é ele que responde por
 * toda conversa sem escolha própria, e ficar sem nenhum deixaria essas
 * conversas sem instrução alguma.
 */
export function setDefaultAgent(db: DatabaseSync, id: number): void {
  db.exec("UPDATE agents SET is_default = 0");
  db.prepare("UPDATE agents SET is_default = 1, updated_at = ? WHERE id = ?").run(
    nowIso(),
    id,
  );
}

/**
 * Remove um agente. O padrão não pode ser removido — sem ele, conversas sem
 * escolha ficariam órfãs.
 *
 * As conversas que usavam este agente voltam ao padrão (o `ON DELETE SET NULL`
 * do schema cuida disso quando as foreign keys estão ligadas; o UPDATE abaixo
 * garante o mesmo em bancos migrados, onde a constraint não existe).
 */
export function deleteAgent(db: DatabaseSync, id: number): boolean {
  const agent = getAgent(db, id);
  if (!agent || agent.isDefault) return false;

  db.prepare("UPDATE chat_rules SET agent_id = NULL WHERE agent_id = ?").run(id);
  db.prepare("DELETE FROM agents WHERE id = ?").run(id);
  return true;
}

/** Quantas conversas usam cada agente. */
export function agentUsage(db: DatabaseSync): Map<number, number> {
  const rows = db
    .prepare(
      `SELECT agent_id, COUNT(*) AS c FROM chat_rules
       WHERE agent_id IS NOT NULL GROUP BY agent_id`,
    )
    .all() as Record<string, unknown>[];
  return new Map(rows.map((r) => [num(r["agent_id"]), num(r["c"])]));
}

/**
 * O agente efetivo de uma conversa: o escolhido, ou o padrão.
 *
 * Nunca devolve null quando existe ao menos um agente — uma conversa sem
 * instrução nenhuma responderia de forma imprevisível.
 */
export function resolveAgent(
  db: DatabaseSync,
  agentId: number | null,
): Agent | null {
  if (agentId != null) {
    const chosen = getAgent(db, agentId);
    if (chosen) return chosen;
  }
  return getDefaultAgent(db);
}
