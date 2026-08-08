import { query } from "@anthropic-ai/claude-agent-sdk";
import type { DatabaseSync } from "node:sqlite";
import { config } from "@zelo/core/config";
import { readOwnMessages } from "@zelo/core/bridge";
import { activeStyleCard, getStyleProfile, setStyleProfile } from "@zelo/core/store";
import { recordUsage } from "@zelo/core/usage";
import { STYLE_SYSTEM, STYLE_SYSTEM_FULL } from "./prompts.ts";
import { log } from "./log.ts";

const REGENERATE_AFTER_DAYS = 7;
const MIN_SAMPLES = 30;

/**
 * Extrai o perfil de tom das mensagens que o próprio Lucas escreveu.
 *
 * Sem isto o agente escreve como atendimento de suporte — correto, educado e
 * imediatamente reconhecível como não sendo ele.
 */
export async function generateStyleProfile(
  zeloDb: DatabaseSync,
  bridgeDb: DatabaseSync,
  sampleSize = 400,
): Promise<{ card: string; cardShort: string; sampleCount: number } | null> {
  const own = readOwnMessages(bridgeDb, sampleSize);

  if (own.length < MIN_SAMPLES) {
    log.warn("poucas mensagens próprias para extrair o perfil de tom", {
      encontradas: own.length,
      minimo: MIN_SAMPLES,
    });
    return null;
  }

  const sample = own.map((m) => m.content.replace(/\s+/g, " ").trim()).join("\n");
  const prompt =
    `Aqui estão ${own.length} mensagens de WhatsApp escritas pelo Lucas, ` +
    `uma por linha, da mais recente para a mais antiga:\n\n${sample}`;

  /** Uma passada do extrator, com o system prompt da versão pedida. */
  const extrair = async (systemPrompt: string): Promise<string> => {
    const started = performance.now();
    const response = query({
      prompt,
      options: {
        model: config.model,
        systemPrompt,
        settingSources: [],
        allowedTools: [],
        maxTurns: 1,
        thinking: { type: "disabled" },
      },
    });

    for await (const message of response) {
      if (message.type !== "result") continue;

      let inputTokens = 0;
      let outputTokens = 0;
      for (const usage of Object.values(message.modelUsage ?? {})) {
        const u = usage as Record<string, unknown>;
        inputTokens += Number(u["inputTokens"] ?? 0);
        outputTokens += Number(u["outputTokens"] ?? 0);
      }

      const ok = message.subtype === "success";
      recordUsage(zeloDb, {
        stage: "style",
        model: config.model,
        tokens: { inputTokens, outputTokens },
        latencyMs: performance.now() - started,
        ok,
        error: ok ? null : message.subtype,
        costUsd: message.total_cost_usd,
      });

      if (!ok) throw new Error(`perfil de tom falhou: ${message.subtype}`);
      return message.result.trim();
    }

    throw new Error("o agente encerrou sem mensagem de resultado");
  };

  // As duas versões são geradas juntas para que trocar de modo seja instantâneo
  // — sem esperar uma nova extração no meio de uma conversa.
  const cardShort = await extrair(STYLE_SYSTEM);
  const card = await extrair(STYLE_SYSTEM_FULL);

  if (cardShort === "" && card === "") {
    throw new Error("perfil de tom voltou vazio");
  }

  setStyleProfile(zeloDb, card, own.length, cardShort);
  log.info("perfil de tom gerado (completo + condensado)", {
    amostras: own.length,
    completo: card.length,
    condensado: cardShort.length,
  });

  return { card, cardShort, sampleCount: own.length };
}

/** O perfil atual, regenerando se estiver velho ou ausente. */
export async function ensureStyleProfile(
  zeloDb: DatabaseSync,
  bridgeDb: DatabaseSync,
): Promise<string | null> {
  const existing = getStyleProfile(zeloDb);

  if (existing) {
    const ageMs = Date.now() - new Date(existing.generatedAt).getTime();
    const ageDays = ageMs / 86_400_000;
    if (ageDays < REGENERATE_AFTER_DAYS) return activeStyleCard(zeloDb);
    log.info("perfil de tom vencido, regenerando", {
      dias: Math.floor(ageDays),
    });
  }

  try {
    await generateStyleProfile(zeloDb, bridgeDb);
    return activeStyleCard(zeloDb);
  } catch (err) {
    // Perfil velho é melhor que nenhum — não vale derrubar o loop por isso.
    log.error("falha ao gerar o perfil de tom", { erro: String(err) });
    return activeStyleCard(zeloDb);
  }
}
