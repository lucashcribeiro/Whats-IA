import { query } from "@anthropic-ai/claude-agent-sdk";
import type { DatabaseSync } from "node:sqlite";
import { config } from "@zelo/core/config";
import type { TriageCategory } from "@zelo/core/types";
import type { Agent } from "@zelo/core/agents";
import { listCategories } from "@zelo/core/categories";
import {
  getDefaultModel,
  getProviderKey,
  getTriageModel,
  providerOf,
} from "@zelo/core/providers";
import { geminiStructured } from "./gemini.ts";
import { openaiStructured } from "./openai.ts";
import { recordUsage } from "@zelo/core/usage";
import { buildClassifierSystem, buildClassifierPrompt } from "./prompts.ts";
import { contextForPrompt } from "@zelo/core/knowledge";
import {
  describeAvailability,
  getSchedulingRules,
  mirrorIsFresh,
} from "@zelo/core/calendar";

export type Classification = {
  category: TriageCategory;
  summary: string;
  reply: string;
  confidence: number;
  needsCalendar: boolean;
  /** A resposta já saiu com a disponibilidade real embutida. */
  calendarInline: boolean;
  /** Compromisso assumido nesta resposta, se houver. */
  promise: { what: string; when: string } | null;
  /** Ids de pendências que a conversa mostra terem sido cumpridas. */
  promisesKept: number[];
  needsYou: boolean;
  reasoning: string;
  /** Fatos novos aprendidos sobre o contato nesta conversa. */
  newFacts: string[];
  tokensIn: number;
  tokensOut: number;
};

/**
 * Schema do structured output. `additionalProperties: false` e `required`
 * completo são exigidos pela API.
 *
 * `reply` é sempre string (vazia quando não há o que responder) em vez de
 * nullable — uniões com null complicam o schema sem ganho aqui.
 */
function buildResponseSchema(
  slugs: string[],
  silenciosas: string[],
): Record<string, unknown> {
  const regraVazia =
    silenciosas.length > 0
      ? `Vazia apenas se category for ${silenciosas.join(" ou ")}.`
      : "Vazia quando não houver o que responder.";
  return {
  type: "object",
  properties: {
    category: {
      type: "string",
      // O enum vem do banco, não de uma constante: as etiquetas são editáveis
      // pelo Lucas, e um enum fixo faria o modelo devolver um slug que a
      // gravação recusaria.
      enum: slugs,
      description: "Classificação da conversa para o resumo do dia.",
    },
    summary: {
      type: "string",
      description: "Uma frase curta em português resumindo o estado da conversa.",
    },
    reply: {
      type: "string",
      description: `Mensagem a enviar no WhatsApp. ${regraVazia}`,
    },
    confidence: {
      type: "number",
      description: "0 a 1. Confiança de que a resposta é adequada e segura.",
    },
    needs_calendar: {
      type: "boolean",
      description: "True se responder bem exige consultar ou alterar a agenda.",
    },
    needs_you: {
      type: "boolean",
      description: "True se o Lucas precisa olhar essa conversa pessoalmente.",
    },
    reasoning: {
      type: "string",
      description: "Uma frase justificando a escolha. Só vai para o log.",
    },
    new_facts: {
      type: "array",
      items: { type: "string" },
      description:
        "Fatos duráveis sobre ESTE contato que valem lembrar em conversas futuras. Vazio na maioria das vezes.",
    },
    promise_made: {
      type: "boolean",
      description:
        "true SOMENTE se a sua resposta assume um compromisso concreto que a outra pessoa vai cobrar: enviar algo, verificar algo, retornar sobre algo. 'vou ver' e 'depois a gente fala' NÃO contam.",
    },
    promise_what: {
      type: "string",
      description:
        "O compromisso em uma frase, na primeira pessoa e específico o bastante para o Lucas saber o que fazer sem reler a conversa. Ex: 'mandar os documentos da simulação de financiamento'. Vazio se promise_made for false.",
    },
    promise_when: {
      type: "string",
      description:
        "O prazo, com as palavras usadas na conversa: 'hoje', 'amanhã', 'semana que vem'. Vazio se nenhum prazo foi dito.",
    },
    promises_kept: {
      type: "array",
      items: { type: "integer" },
      description:
        "Ids das pendências listadas em 'O que você já prometeu' que a conversa mostra terem sido cumpridas. Vazio quase sempre — só marque com evidência clara na conversa.",
    },
  },
  required: [
    "category",
    "summary",
    "reply",
    "confidence",
    "needs_calendar",
    "needs_you",
    "reasoning",
    "new_facts",
    "promise_made",
    "promise_what",
    "promise_when",
    "promises_kept",
  ],
  additionalProperties: false,
  };
}


/**
 * Traduz a saída bruta do modelo para `Classification`.
 *
 * Compartilhada entre os dois provedores de propósito: o Claude e o Gemini
 * devolvem o mesmo schema, e ter duas cópias desta tradução seria o jeito mais
 * fácil de as duas divergirem sem ninguém notar — uma delas parando de podar
 * `new_facts`, por exemplo.
 */
function montar(
  raw: Record<string, unknown>,
  ctx: {
    categorias: { slug: string; silent: boolean }[];
    slugs: string[];
    availability: string | null;
    tokensIn: number;
    tokensOut: number;
  },
): Classification {
  // Slug fora da lista cai na primeira etiqueta não silenciosa: melhor rotular
  // errado e a conversa aparecer na tela Hoje do que rotular como silêncio e
  // ela sumir sem ninguém ver.
  const bruto = raw["category"];
  const fallback: TriageCategory =
    ctx.categorias.find((c) => !c.silent)?.slug ?? ctx.slugs[0] ?? "social";
  const category: TriageCategory =
    typeof bruto === "string" && ctx.slugs.includes(bruto) ? bruto : fallback;
  const confidence = Number(raw["confidence"]);

  return {
    category,
    summary: String(raw["summary"] ?? "").trim(),
    reply: String(raw["reply"] ?? "").trim(),
    confidence: Number.isFinite(confidence)
      ? Math.min(1, Math.max(0, confidence))
      : 0,
    needsCalendar: raw["needs_calendar"] === true,
    calendarInline: ctx.availability !== null,
    promise:
      raw["promise_made"] === true && String(raw["promise_what"] ?? "").trim() !== ""
        ? {
            what: String(raw["promise_what"]).trim(),
            when: String(raw["promise_when"] ?? "").trim(),
          }
        : null,
    promisesKept: Array.isArray(raw["promises_kept"])
      ? (raw["promises_kept"] as unknown[])
          .map((n) => Number(n))
          .filter((n) => Number.isInteger(n) && n > 0)
      : [],
    needsYou: raw["needs_you"] === true,
    reasoning: String(raw["reasoning"] ?? "").trim(),
    newFacts: Array.isArray(raw["new_facts"])
      ? (raw["new_facts"] as unknown[])
          .map((f) => String(f).trim())
          .filter((f) => f !== "" && f.length <= 200)
          .slice(0, 3)
      : [],
    tokensIn: ctx.tokensIn,
    tokensOut: ctx.tokensOut,
  };
}

/**
 * Etapa 1 do pipeline: classifica a conversa e já redige a resposta.
 *
 * Usa o Claude Agent SDK em vez do SDK da API porque ele herda as credenciais
 * do Claude Code — o Zelo roda na assinatura do Lucas, sem ANTHROPIC_API_KEY.
 *
 * `settingSources: []` e `allowedTools: []` não são opcionais: sem eles o
 * harness carrega CLAUDE.md, settings do disco e as definições de todas as
 * ferramentas embutidas, o que mediu ~17.700 tokens de contexto por chamada
 * contra ~560 com eles desligados. São 30x de desperdício numa tarefa que só
 * precisa ler uma conversa e devolver um JSON.
 *
 * Quando `needsCalendar` volta false — a maioria dos casos — a resposta daqui
 * é a final e a etapa 2 nem roda.
 */
export async function classify(
  db: DatabaseSync,
  input: {
    chatName: string;
    chatJid: string;
    conversation: string;
    styleCard: string | null;
    contactMemory: string[];
    personaNote: string | null;
    /** O agente da conversa. Traz identidade, voz, modelo e política. */
    agent: Agent | null;
    /** Pendências em aberto desta conversa, para o agente saber o que já deve. */
    openPromises?: { id: number; what: string }[];
    /**
     * A conversa está desligada — só será lida, nunca respondida.
     *
     * Quando verdadeiro, vale o modelo de leitura, que costuma ser o mais
     * barato. A resposta gerada é descartada de qualquer forma; o que importa
     * dela é a etiqueta e o resumo.
     */
    somenteLeitura?: boolean;
  },
): Promise<Classification> {
  const started = performance.now();

  const categorias = listCategories(db);
  const slugs = categorias.map((c) => c.slug);
  const silenciosas = categorias.filter((c) => c.silent).map((c) => c.slug);

  // Com o espelho fresco, a disponibilidade entra direto no prompt e a etapa 2
  // não precisa rodar: uma chamada em vez de duas, ~11s a menos quando o
  // assunto é horário.
  const rules = getSchedulingRules(db);
  const availability =
    rules.enabled && mirrorIsFresh(db)
      ? describeAvailability(db, rules)
      : null;

  // Conversa que só será lida usa o modelo de leitura, quando configurado. A
  // escolha do agente continua valendo para quem de fato responde.
  const leitura = input.somenteLeitura ? getTriageModel(db).trim() : "";
  const agentModel = input.agent?.model ?? "";
  const model =
    leitura !== ""
      ? leitura
      : agentModel.trim() !== ""
        ? agentModel.trim()
        : getDefaultModel(db, config.model);

  const fail = (err: unknown): never => {
    recordUsage(db, {
      stage: "classifier",
      model,
      chatJid: input.chatJid,
      tokens: { inputTokens: 0, outputTokens: 0 },
      latencyMs: performance.now() - started,
      ok: false,
      error: String(err),
    });
    throw err instanceof Error ? err : new Error(String(err));
  };

  const systemPrompt = buildClassifierSystem({
    identity: {
      speaksAs: input.agent?.speaksAs ?? "lucas",
      personaName: input.agent?.personaName ?? "",
      personaBrief: input.agent?.personaBrief ?? "",
    },
    categories: categorias,
    replyPolicy: input.agent?.replyPolicy ?? "",
  });

  const userPrompt = buildClassifierPrompt({
    ...input,
    // Persona com voz própria não recebe o perfil de tom do Lucas: uma IA
    // assumida imitando o jeito dele de escrever cai no vale da estranheza.
    styleCard: input.agent?.usesStyleCard === false ? null : input.styleCard,
    agentInstructions: input.agent?.instructions ?? null,
    availability,
    contexto: contextForPrompt(db, input.chatJid),
  });

  const schema = buildResponseSchema(slugs, silenciosas);

  // Provedores por HTTP direto, sem o harness do Agent SDK.
  //
  // Só a origem da resposta muda. O prompt é o mesmo, o schema é o mesmo, e o
  // que sai daqui passa pelas mesmas barreiras — inclusive o redact, que roda
  // depois, no watcher. Trocar de modelo não pode significar trocar de regras.
  const provider = providerOf(model);
  if (provider !== "claude") {
    const apiKey = getProviderKey(db, provider);
    if (apiKey === "") {
      fail(new Error(`o modelo ${model} exige a chave de ${provider}, que não está configurada`));
    }
    try {
      const r =
        provider === "gemini"
          ? await geminiStructured({ apiKey, model, systemPrompt, prompt: userPrompt, schema })
          : await openaiStructured({ apiKey, model, systemPrompt, prompt: userPrompt, schema });
      recordUsage(db, {
        stage: "classifier",
        model,
        chatJid: input.chatJid,
        tokens: { inputTokens: r.inputTokens, outputTokens: r.outputTokens },
        latencyMs: performance.now() - started,
        ok: true,
      });
      return montar(r.data, {
        categorias,
        slugs,
        availability,
        tokensIn: r.inputTokens,
        tokensOut: r.outputTokens,
      });
    } catch (err) {
      fail(err);
    }
  }

  const response = query({
    prompt: userPrompt,
    options: {
      model,
      systemPrompt,
      settingSources: [],
      allowedTools: [],
      maxTurns: 1,
      // Sem thinking. O harness liga raciocínio estendido por padrão, e medindo
      // em produção isso rendeu ~1.865 tokens de saída para uma resposta de
      // WhatsApp de 30 — a conta de latência inteira estava aí (26s de média).
      // Classificar uma conversa curta e escrever uma frase não precisa disso.
      thinking: { type: "disabled" },
      outputFormat: { type: "json_schema", schema },
    },
  });

  for await (const message of response) {
    if (message.type !== "result") continue;

    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    for (const usage of Object.values(message.modelUsage ?? {})) {
      const u = usage as Record<string, unknown>;
      inputTokens += Number(u["inputTokens"] ?? 0);
      outputTokens += Number(u["outputTokens"] ?? 0);
      cacheReadTokens += Number(u["cacheReadInputTokens"] ?? 0);
      cacheWriteTokens += Number(u["cacheCreationInputTokens"] ?? 0);
    }

    const ok = message.subtype === "success";
    recordUsage(db, {
      stage: "classifier",
      model,
      chatJid: input.chatJid,
      tokens: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
      latencyMs: performance.now() - started,
      ok,
      error: ok ? null : message.subtype,
      // Nominal: rodando na assinatura, isto é o que a chamada teria custado
      // via API, não o que foi cobrado.
      costUsd: message.total_cost_usd,
    });

    if (!ok) {
      throw new Error(`classificação falhou: ${message.subtype}`);
    }

    const raw = message.structured_output as Record<string, unknown> | undefined;
    if (!raw || typeof raw !== "object") {
      throw new Error(
        `sem saída estruturada (result: ${String(message.result).slice(0, 160)})`,
      );
    }

    return montar(raw, {
      categorias,
      slugs,
      availability,
      tokensIn: inputTokens,
      tokensOut: outputTokens,
    });
  }

  return fail(new Error("o agente encerrou sem mensagem de resultado"));
}
