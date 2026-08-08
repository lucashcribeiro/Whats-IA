import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  buildClassifierSystem,
  buildSchedulerFastSystem,
  buildSchedulerSystem,
  type Identity,
  type PromptCategory,
} from "./prompts.ts";

const LUCAS: Identity = { speaksAs: "lucas", personaName: "", personaBrief: "" };

const ALICE: Identity = {
  speaksAs: "persona",
  personaName: "Alice",
  personaBrief: "Engenheira de software, trabalha na Empresa Exemplo.",
};

const CATEGORIAS: PromptCategory[] = [
  { slug: "urgente", label: "urgente", description: "precisa agora.", silent: false },
  { slug: "social", label: "social", description: "papo.", silent: false },
  { slug: "ignoravel", label: "ignorável", description: "spam.", silent: true },
];

describe("identidade no prompt do classificador", () => {
  test("falando como o Lucas, mantém a proibição de se identificar como IA", () => {
    const p = buildClassifierSystem({ identity: LUCAS, categories: CATEGORIAS });
    assert.match(p, /Não se identifique como assistente, bot ou IA/);
    assert.match(p, /Você é o Zelo/);
  });

  test("como persona, a proibição some e a permissão entra", () => {
    const p = buildClassifierSystem({ identity: ALICE, categories: CATEGORIAS });
    assert.doesNotMatch(p, /Não se identifique como assistente, bot ou IA/);
    assert.match(p, /Você é Alice, a IA do Lucas/);
    assert.match(p, /Você é uma IA e pode dizer isso/);
  });

  test("como persona, é proibida de se passar pelo Lucas", () => {
    const p = buildClassifierSystem({ identity: ALICE, categories: CATEGORIAS });
    assert.match(p, /Nunca finja ser o Lucas/);
  });

  // O ponto que mais importa: soltar a identidade não pode soltar o anonimato.
  // São duas regras diferentes e só uma delas é configurável.
  test("o anonimato do Lucas continua nos dois modos", () => {
    for (const identity of [LUCAS, ALICE]) {
      const p = buildClassifierSystem({ identity, categories: CATEGORIAS });
      assert.match(p, /O Lucas é anônimo/);
      assert.match(p, /onde trabalha, o que faz/);
    }
  });

  test("o isolamento entre conversas continua nos dois modos", () => {
    for (const identity of [LUCAS, ALICE]) {
      const p = buildClassifierSystem({ identity, categories: CATEGORIAS });
      assert.match(p, /Cada conversa é isolada/);
    }
  });

  test("o repertório da persona entra marcado como repertório, não como fala", () => {
    const p = buildClassifierSystem({ identity: ALICE, categories: CATEGORIAS });
    assert.match(p, /Engenheira de software, trabalha na Empresa Exemplo\./);
    assert.match(p, /não anuncie nada disso/);
    assert.match(p, /nunca conte onde o Lucas trabalha/);
  });

  test("sem repertório, a seção não aparece", () => {
    const p = buildClassifierSystem({
      identity: { speaksAs: "persona", personaName: "Alice", personaBrief: "" },
      categories: CATEGORIAS,
    });
    assert.doesNotMatch(p, /## Quem você é/);
  });

  test("persona sem nome não escreve um nome vazio", () => {
    const p = buildClassifierSystem({
      identity: { speaksAs: "persona", personaName: "", personaBrief: "" },
      categories: CATEGORIAS,
    });
    assert.match(p, /a assistente do Lucas/);
    assert.doesNotMatch(p, /Você é , a IA/);
  });
});

describe("etiquetas no prompt do classificador", () => {
  test("lista as etiquetas recebidas, e não uma constante", () => {
    const p = buildClassifierSystem({
      identity: LUCAS,
      categories: [
        { slug: "role", label: "rolê", description: "combinar rolê.", silent: false },
        { slug: "quieto", label: "quieto", description: "nada a dizer.", silent: true },
      ],
    });
    assert.match(p, /- role: combinar rolê\./);
    assert.match(p, /- quieto: nada a dizer\./);
    assert.doesNotMatch(p, /aguardando_voce/);
  });

  test("a regra da resposta vazia aponta para as etiquetas silenciosas", () => {
    const p = buildClassifierSystem({
      identity: LUCAS,
      categories: [
        { slug: "papo", label: "papo", description: "papo.", silent: false },
        { slug: "quieto", label: "quieto", description: "nada.", silent: true },
      ],
    });
    assert.match(p, /String vazia apenas se a categoria for quieto\./);
  });

  test("lista vazia cai no fallback em vez de mandar prompt sem categoria", () => {
    const p = buildClassifierSystem({ identity: LUCAS, categories: [] });
    assert.match(p, /- social:/);
    assert.match(p, /- ignoravel:/);
  });
});

describe("política de resposta", () => {
  test("entra como seção própria quando existe", () => {
    const p = buildClassifierSystem({
      identity: ALICE,
      categories: CATEGORIAS,
      replyPolicy: "Fique calada quando o assunto for entre outras duas pessoas.",
    });
    assert.match(p, /## Quando ficar calada/);
    assert.match(p, /entre outras duas pessoas/);
  });

  test("não deixa seção vazia quando não existe", () => {
    const p = buildClassifierSystem({ identity: ALICE, categories: CATEGORIAS });
    assert.doesNotMatch(p, /## Quando ficar calada/);
  });
});

// A etapa 2 roda com outro system prompt, logo depois da etapa 1. Sem a mesma
// identidade, a persona se apresentava como IA ao classificar e respondia como
// o Lucas ao confirmar um horário — troca de identidade no meio do fio.
describe("identidade no agendamento", () => {
  test("o agendamento ao vivo herda a identidade", () => {
    assert.match(buildSchedulerSystem(ALICE), /Você é Alice, a IA do Lucas/);
    assert.match(buildSchedulerSystem(LUCAS), /Você é o Zelo/);
  });

  test("o agendamento pelo espelho herda a identidade", () => {
    assert.match(buildSchedulerFastSystem(ALICE), /Você é Alice, a IA do Lucas/);
    assert.match(buildSchedulerFastSystem(LUCAS), /Você é o Zelo/);
  });

  test("como persona, o agendamento não manda escrever no tom do Lucas", () => {
    for (const p of [buildSchedulerSystem(ALICE), buildSchedulerFastSystem(ALICE)]) {
      assert.doesNotMatch(p, /no tom do Lucas/);
      assert.match(p, /com a sua própria voz/);
    }
  });

  test("o isolamento da agenda continua nos dois modos", () => {
    for (const p of [
      buildSchedulerSystem(ALICE),
      buildSchedulerSystem(LUCAS),
      buildSchedulerFastSystem(ALICE),
      buildSchedulerFastSystem(LUCAS),
    ]) {
      assert.match(p, /Cada conversa é isolada/);
    }
  });
});
