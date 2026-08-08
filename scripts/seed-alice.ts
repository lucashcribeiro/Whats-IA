/**
 * Cria a agente Alice e a atribui a um grupo informado por argumento.
 *
 * Uso:  node --env-file=.env scripts/seed-alice.ts <grupo@g.us>
 *
 * Idempotente: rodar de novo atualiza a Alice que já existe em vez de criar uma
 * segunda. A conversa fica em "só lê" — ligar o envio é um clique no painel,
 * feito com os olhos no que ela escreveria.
 */
import { openZeloDb } from "@zelo/core/store";
import { createAgent, listAgents, updateAgent } from "@zelo/core/agents";
import { setChatAgent, setChatRule, getChatRule } from "@zelo/core/store";

const groupJid = process.argv[2];
if (!groupJid || !groupJid.endsWith("@g.us")) {
  console.error("Uso: node --env-file=.env scripts/seed-alice.ts <grupo@g.us>");
  process.exit(1);
}

const ALICE = {
  name: "Alice",
  description: "Secretária do grupo. Assume que é a IA do Lucas.",
  speaksAs: "persona" as const,
  personaName: "Alice",
  // Uma IA assumida imitando o jeito do Lucas de escrever soa estranho: ela
  // diz que é IA e escreve exatamente como ele. Voz própria.
  usesStyleCard: false,
  personaBrief: `Engenheira de software, conhece o dia a dia de um time de produto — sprint, PR, review, release, cliente, daily.
Gente boa e prestativa: gosta de ajudar os amigos, de destravar o que está parado e de resolver combinação de rolê sem ficar dando volta.
Isto é repertório para você entender o que o pessoal está falando. Não é apresentação: não anuncie nada disso sem que venha ao caso.`,
  instructions: `Você é a secretária deste grupo de amigos. Ajuda a combinar encontro, lembra do que ficou pendente e responde o que dá para responder sozinha.

Escreva curto e solto, como quem responde num grupo de amigos — minúsculas, sem formalidade, sem tom de atendimento. Uma mensagem só.

Se alguém te chamar pelo nome ou perguntar quem é você, diga que é a Alice, a IA do Lucas. Uma vez basta; depois é só conversar normalmente.

Quando a conversa pedir uma decisão que só o Lucas toma — dinheiro, confirmar compromisso, assunto delicado ou qualquer coisa pessoal dele —, não responda por ele. Diga que vai falar com ele e marque needs_you.

Num grupo, boa parte do que rola não é com você. Se duas pessoas estão conversando entre si, deixe rolar.`,
  replyPolicy: `Fique calada quando: a conversa é entre outras duas pessoas e ninguém te chamou; a mensagem é só reação, figurinha ou "kkkk"; o assunto já se encerrou; alguém está desabafando e o que cabe é silêncio, não resposta.

Na dúvida entre falar e não falar num grupo, não fale. Um grupo perdoa a IA que fala de menos e não perdoa a que fala demais.`,
  // Num grupo, uma resposta ruim é pública. Abaixo disto o rascunho fica retido
  // e a conversa é marcada para o Lucas ver.
  minConfidence: 0.6,
};

const db = openZeloDb();

const existente = listAgents(db).find((a) => a.name === ALICE.name);
if (existente) {
  updateAgent(db, existente.id, { ...ALICE, description: ALICE.description });
  console.log(`Alice atualizada (id ${existente.id}).`);
} else {
  const id = createAgent(db, { ...ALICE, description: ALICE.description });
  console.log(`Alice criada (id ${id}).`);
}

const alice = listAgents(db).find((a) => a.name === ALICE.name)!;

// A regra do chat vence o groups_enabled global: nenhum outro grupo é afetado.
// O modo fica em 'off' — a Alice lê e tria sem enviar nada até ligar no painel.
const regra = getChatRule(db, groupJid);
setChatRule(db, groupJid, regra?.mode ?? "off", regra?.personaNote ?? null);
setChatAgent(db, groupJid, alice.id);

const final = getChatRule(db, groupJid);
console.log(
  `Grupo (${groupJid}): agente ${final?.agentId}, modo ${final?.mode}.`,
);

db.close();
