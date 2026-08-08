import type { DatabaseSync } from "node:sqlite";
import { getSetting, setSetting } from "./store.ts";

/**
 * De onde vem a inteligência de cada agente.
 *
 * Dois provedores com naturezas bem diferentes, e a diferença importa na hora
 * de escolher: o Claude roda na assinatura do Lucas — custo marginal zero, sem
 * chave nenhuma, porque o Agent SDK herda as credenciais do Claude Code. O
 * Gemini cobra por token e exige uma chave que ele coloca no painel.
 *
 * Trocar um pelo outro é trocar "já pago" por "conta no fim do mês". No volume
 * atual dele — 300 chamadas em 30 dias — a conta é de centavos a poucos
 * dólares, então a escolha real é de qualidade, não de preço.
 */
export type ProviderId = "claude" | "gemini" | "openai";

/** O que cada provedor precisa e como ele cobra. */
export const PROVIDERS: {
  id: ProviderId;
  label: string;
  /** Falso quando roda na assinatura e não precisa de chave. */
  precisaChave: boolean;
  nota: string;
}[] = [
  {
    id: "claude",
    label: "Claude",
    precisaChave: false,
    nota:
      "Roda pelo Claude Agent SDK, que herda as suas credenciais. Sem chave e sem cobrança — os preços abaixo são o que a chamada teria custado via API.",
  },
  {
    id: "gemini",
    label: "Gemini",
    precisaChave: true,
    nota:
      "Chave do Google AI Studio. A cobrança é real e sai da sua conta do Google.",
  },
  {
    id: "openai",
    label: "OpenAI",
    precisaChave: true,
    nota:
      "Chave da plataforma da OpenAI. A cobrança é real e sai da sua conta lá.",
  },
];

export type ModelInfo = {
  id: string;
  provider: ProviderId;
  label: string;
  /** Uma linha sobre quando usar. Aparece no seletor. */
  hint: string;
  /** USD por milhão de tokens. */
  input: number;
  output: number;
};

/**
 * Os modelos oferecidos no painel.
 *
 * Três por provedor, um por faixa, e não o catálogo inteiro — a chave do Lucas
 * dá acesso a 58 modelos, e uma lista assim não ajuda ninguém a escolher.
 *
 * Os do Gemini foram escolhidos com teste, não com a tabela de preços. Isso
 * importa: o `gemini-2.5-flash-lite` estava aqui como "o mais barato", tem
 * preço publicado na página oficial, APARECE na lista de modelos que a chave
 * pode ver — e devolve 404 dizendo "no longer available to new users". Nem a
 * documentação nem o endpoint de listagem provam que um modelo funciona; só
 * chamá-lo prova. É para isso que existe o botão de testar no painel.
 *
 * Preview ficou de fora de propósito — pode mudar ou sair do ar sem aviso, e
 * isto aqui manda mensagem para gente de verdade.
 */
export const MODELS: ModelInfo[] = [
  {
    id: "claude-haiku-4-5",
    provider: "claude",
    label: "Claude Haiku 4.5",
    hint: "o padrão de hoje — rápido, e sai de graça na assinatura",
    input: 1.0,
    output: 5.0,
  },
  {
    id: "claude-sonnet-5",
    provider: "claude",
    label: "Claude Sonnet 5",
    hint: "melhor em ironia, ambiguidade e assunto delicado; ~3-5s",
    input: 3.0,
    output: 15.0,
  },
  {
    id: "gemini-3.1-flash-lite",
    provider: "gemini",
    label: "Gemini 3.1 Flash-Lite",
    hint: "o mais barato que funciona — cerca de US$ 0,41/mês no seu volume · testado",
    input: 0.25,
    output: 1.5,
  },
  {
    id: "gemini-3.5-flash-lite",
    provider: "gemini",
    label: "Gemini 3.5 Flash-Lite",
    hint: "intermediário, uma geração acima — cerca de US$ 0,61/mês · não testado",
    input: 0.3,
    output: 2.5,
  },
  {
    id: "gemini-3.6-flash",
    provider: "gemini",
    label: "Gemini 3.6 Flash",
    hint: "o mais capaz da lista — cerca de US$ 2,23/mês no seu volume · testado",
    input: 1.5,
    output: 7.5,
  },
  {
    id: "gpt-5-nano",
    provider: "openai",
    label: "GPT-5 nano",
    hint: "o mais barato de todos aqui — cerca de US$ 0,10/mês no seu volume · não testado",
    input: 0.05,
    output: 0.4,
  },
  {
    id: "gpt-4.1-nano",
    provider: "openai",
    label: "GPT-4.1 nano",
    hint: "geração anterior, para comparar velocidade e escrita — cerca de US$ 0,13/mês · não testado",
    input: 0.1,
    output: 0.4,
  },
  {
    id: "gpt-5.6-luna",
    provider: "openai",
    label: "GPT-5.6 luna",
    hint: "intermediário; mais novo e mais barato que o 5-mini nos dois lados · não testado",
    input: 0.2,
    output: 1.2,
  },
  {
    id: "gpt-5.6-terra",
    provider: "openai",
    label: "GPT-5.6 terra",
    hint: "o mais capaz da lista — cerca de US$ 3,31/mês no seu volume · não testado",
    input: 2.0,
    output: 12.0,
  },
];

export function modelInfo(id: string): ModelInfo | undefined {
  return MODELS.find((m) => m.id === id);
}

/** Um modelo desconhecido cai no Claude, que é o caminho que sempre existiu. */
export function providerOf(modelId: string): ProviderId {
  return modelInfo(modelId)?.provider ?? "claude";
}

// ------------------------------------------------------------------- chaves

const CHAVES: Record<string, string> = {
  gemini: "gemini_api_key",
  openai: "openai_api_key",
};
const CHAVE_MODELO = "default_model";
const CHAVE_MODELO_LEITURA = "triage_model";

/**
 * O modelo que responde quando o agente não escolheu nenhum.
 *
 * Vive no banco, e não só no .env, porque trocar o padrão era editar arquivo e
 * reiniciar o daemon — e a decisão "qual modelo atende por padrão" é do mesmo
 * tipo das outras que já se mudam pela tela. O .env continua sendo o fallback
 * de quem nunca escolheu.
 */
export function getDefaultModel(db: DatabaseSync, doEnv: string): string {
  const escolhido = getSetting(db, CHAVE_MODELO) ?? "";
  return escolhido !== "" ? escolhido : doEnv;
}

export function setDefaultModel(db: DatabaseSync, id: string): void {
  setSetting(db, CHAVE_MODELO, id.trim());
}

/**
 * O modelo que só LÊ as conversas que o agente não vai responder.
 *
 * Classificar é uma tarefa boba — "isso é urgente, sim ou não?" — e não precisa
 * do mesmo modelo que escreve as mensagens. Medido em 30 dias: 47 conversas
 * eram lidas e nunca respondidas, e isso foi 56% do gasto. Lendo com o modelo
 * mais barato disponível, os mesmos $3,91 ficam em torno de $0,30.
 *
 * Vazio faz a leitura usar o mesmo modelo da resposta, que era o comportamento
 * anterior — quem não configurar nada não vê diferença.
 */
export function getTriageModel(db: DatabaseSync): string {
  return getSetting(db, CHAVE_MODELO_LEITURA) ?? "";
}

export function setTriageModel(db: DatabaseSync, id: string): void {
  setSetting(db, CHAVE_MODELO_LEITURA, id.trim());
}

/**
 * As chaves dos provedores, como o Lucas colou no painel.
 *
 * Fica em texto no SQLite. Cifrar aqui daria sensação de segurança sem
 * segurança: a chave de decifrar teria que morar na mesma máquina, e quem lê o
 * banco lê as duas. A proteção real é o arquivo não sair da VPS — e é por isso
 * que ele está no .gitignore.
 */
export function getProviderKey(db: DatabaseSync, provider: ProviderId): string {
  const chave = CHAVES[provider];
  return chave ? (getSetting(db, chave) ?? "") : "";
}

export function setProviderKey(
  db: DatabaseSync,
  provider: ProviderId,
  key: string,
): void {
  const chave = CHAVES[provider];
  if (chave) setSetting(db, chave, key.trim());
}

export function hasProviderKey(db: DatabaseSync, provider: ProviderId): boolean {
  return getProviderKey(db, provider) !== "";
}

/** Atalho antigo, mantido porque o classificador já o usava. */
export function getGeminiKey(db: DatabaseSync): string {
  return getProviderKey(db, "gemini");
}

/** Só o suficiente para o Lucas reconhecer qual chave está lá. Nunca a chave. */
export function maskKey(key: string): string {
  if (key === "") return "";
  if (key.length <= 8) return "•".repeat(key.length);
  return `${key.slice(0, 4)}${"•".repeat(12)}${key.slice(-4)}`;
}

/**
 * O modelo pode ser usado agora?
 *
 * Um modelo do Gemini sem chave configurada não é uma opção: escolher e
 * descobrir depois, quando a resposta não sair, é pior do que não poder
 * escolher.
 */
export function modelAvailable(db: DatabaseSync, id: string): boolean {
  const info = modelInfo(id);
  if (!info) return false;
  const p = PROVIDERS.find((x) => x.id === info.provider);
  if (!p?.precisaChave) return true;
  return hasProviderKey(db, info.provider);
}
