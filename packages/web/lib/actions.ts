"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  addContactMemory,
  cancelAllPending,
  cancelDraft,
  claimForSending,
  clearChatRule,
  confirmSent,
  enqueueDraft,
  markFailed,
  markSent,
  setChatAgent,
  setChatRule,
  ignoreUnansweredChats,
  setSetting,
  setChatMedia,
} from "@zelo/core/store";
import { sendMessage } from "@zelo/core/bridge";
import {
  createAgent,
  deleteAgent,
  setDefaultAgent,
  updateAgent,
} from "@zelo/core/agents";
import {
  createCategory,
  deleteCategory,
  reorderCategories,
  updateCategory,
} from "@zelo/core/categories";
import {
  getProviderKey,
  setDefaultModel,
  setTriageModel,
  setProviderKey,
  type ProviderId,
} from "@zelo/core/providers";
import { setEvalVerdict } from "@zelo/core/eval";
import type { ChatMode } from "@zelo/core/types";
import type { EvalVerdict } from "@zelo/core/eval";
import { zelo } from "./db";
import { assertAuth, login, logout } from "./auth";
import { reopenPromise, resolvePromise } from "@zelo/core/promises";
import { canonicalJid } from "@zelo/core/contacts";
import {
  createBlock,
  deleteBlock,
  updateBlock,
} from "@zelo/core/blocks";
import {
  createKnowledge,
  deleteKnowledge,
  setKnowledgeChats,
  updateKnowledge,
  type Scope,
} from "@zelo/core/knowledge";

function refreshAll(): void {
  revalidatePath("/", "layout");
}

// ------------------------------------------------------------------- sessão

/**
 * Entra no painel. Devolve false na senha errada.
 *
 * O redirect fica aqui, e não no cliente, porque `redirect` lança: no sucesso
 * a função nunca retorna, e o `false` só chega ao formulário quando a senha
 * não bate.
 */
export async function loginAction(
  email: string,
  senha: string,
  de: string,
): Promise<boolean> {
  if (!(await login(email, senha))) return false;
  // Só caminho interno: um "de" vindo da URL não pode virar redirect para fora.
  const destino = de.startsWith("/") && !de.startsWith("//") ? de : "/";
  redirect(destino);
}

export async function logoutAction(): Promise<void> {
  await logout();
  redirect("/login");
}

/**
 * Liga e desliga o kill switch.
 *
 * Ligar cancela imediatamente tudo que está na fila — a intenção de quem aperta
 * isto é "pare agora", não "pare depois de mandar o que já estava agendado".
 */
export async function toggleKillSwitch(active: boolean): Promise<void> {
  await assertAuth();
  const db = zelo();
  setSetting(db, "kill_switch", active ? "1" : "0");
  if (active) cancelAllPending(db);
  refreshAll();
}

export async function updateSetting(key: string, value: string): Promise<void> {
  await assertAuth();
  setSetting(zelo(), key, value);
  refreshAll();
}

export async function setChatMode(
  chatJid: string,
  mode: ChatMode | "default",
): Promise<void> {
  await assertAuth();
  const db = zelo();
  if (mode === "default") clearChatRule(db, chatJid);
  else setChatRule(db, chatJid, mode);
  revalidatePath("/chats");
}

export async function setPersonaNote(
  chatJid: string,
  mode: ChatMode,
  note: string,
): Promise<void> {
  await assertAuth();
  setChatRule(zelo(), chatJid, mode, note.trim() === "" ? null : note.trim());
  revalidatePath("/chats");
}

export async function cancelOutboxDraft(id: number): Promise<void> {
  await assertAuth();
  cancelDraft(zelo(), id);
  revalidatePath("/outbox");
  revalidatePath("/");
}

export async function cancelAllDrafts(): Promise<void> {
  await assertAuth();
  cancelAllPending(zelo());
  revalidatePath("/outbox");
  revalidatePath("/");
}

export async function judgeEval(
  id: number,
  verdict: EvalVerdict,
): Promise<void> {
  await assertAuth();
  setEvalVerdict(zelo(), id, verdict);
  revalidatePath("/avaliacao");
}

/**
 * Envia uma mensagem escrita pelo Lucas, direto pelo bridge.
 *
 * O kill switch NÃO bloqueia isto de propósito: ele existe para conter o
 * agente, não para impedir o Lucas de usar o próprio WhatsApp. Justamente
 * quando o agente está parado é que faz sentido responder à mão.
 *
 * O envio é registrado na `outbox` como qualquer outro, para o histórico da
 * conversa ficar completo — com confiança nula, que é o que distingue uma
 * mensagem sua de uma redigida pelo modelo.
 */
export async function sendManualMessage(
  chatJid: string,
  text: string,
): Promise<{ ok: boolean; error?: string }> {
  await assertAuth();
  const body = text.trim();
  if (body === "") return { ok: false, error: "mensagem vazia" };

  const db = zelo();
  const id = enqueueDraft(db, {
    chatJid,
    triggerMessageId: null,
    draft: body,
    confidence: null,
    reasoning: "enviada por você pelo painel",
    delaySeconds: 0,
  });

  // Reivindica antes de mandar, e não depois.
  //
  // Este é o processo do painel; o daemon é outro, e drena a mesma fila a cada
  // `poll_ms`. Enquanto este `await` estava em voo, a linha ficava `pending` e
  // vencida — o daemon a via e mandava a mesma mensagem de novo, e a frase
  // chegava duas vezes no WhatsApp. Reivindicar tira a linha da fila antes do
  // POST, então não há janela para o daemon pegar.
  if (!claimForSending(db, id)) {
    return { ok: false, error: "o rascunho já estava sendo enviado" };
  }

  try {
    await sendMessage(chatJid, body);
    confirmSent(db, id);
    revalidatePath(`/chats/${encodeURIComponent(chatJid)}`);
    revalidatePath("/outbox");
    return { ok: true };
  } catch (err) {
    const message = String(err);
    markFailed(db, id, message);
    revalidatePath("/outbox");
    return { ok: false, error: message.slice(0, 200) };
  }
}

export async function rememberFact(chatJid: string, fact: string): Promise<void> {
  await assertAuth();
  if (fact.trim() === "") return;
  addContactMemory(zelo(), chatJid, fact.trim());
  revalidatePath("/chats");
}

// ------------------------------------------------------------------ agentes

/** Os campos que a tela do agente edita. */
export type AgentFields = {
  name: string;
  description: string;
  instructions: string;
  model?: string;
  speaksAs?: "lucas" | "persona";
  personaName?: string;
  personaBrief?: string;
  usesStyleCard?: boolean;
  replyPolicy?: string;
  minConfidence?: number;
};

export async function createAgentAction(
  name: string,
  description: string,
  instructions: string,
): Promise<void> {
  await assertAuth();
  if (name.trim() === "" || instructions.trim() === "") return;
  createAgent(zelo(), {
    name,
    description: description.trim() === "" ? null : description.trim(),
    instructions,
  });
  revalidatePath("/agentes");
}

export async function updateAgentAction(
  id: number,
  fields: AgentFields,
): Promise<void> {
  await assertAuth();
  if (fields.name.trim() === "" || fields.instructions.trim() === "") return;
  updateAgent(zelo(), id, {
    ...fields,
    description:
      fields.description.trim() === "" ? null : fields.description.trim(),
  });
  revalidatePath("/agentes");
  // O rótulo do agente aparece na lista de conversas.
  revalidatePath("/chats");
}

export async function makeDefaultAgent(id: number): Promise<void> {
  await assertAuth();
  setDefaultAgent(zelo(), id);
  revalidatePath("/agentes");
}

/** O padrão não pode ser removido: conversas sem escolha ficariam sem instrução. */
export async function deleteAgentAction(id: number): Promise<boolean> {
  await assertAuth();
  const removed = deleteAgent(zelo(), id);
  revalidatePath("/agentes");
  revalidatePath("/chats");
  return removed;
}

export async function assignAgent(
  chatJid: string,
  agentId: number | null,
): Promise<void> {
  await assertAuth();
  setChatAgent(zelo(), chatJid, agentId);
  revalidatePath(`/chats/${encodeURIComponent(chatJid)}`);
  revalidatePath("/chats");
}

// ------------------------------------------------------------------ agenda

/**
 * Sincroniza a agenda sob demanda.
 *
 * A leitura passa pelo agente e leva ~14s, por isso vive numa ação explícita e
 * não no carregamento da página.
 */
export async function syncCalendarNow(): Promise<{ ok: boolean; error?: string }> {
  await assertAuth();
  try {
    const { syncCalendar } = await import("@zelo/daemon/calendar-sync");
    const total = await syncCalendar(zelo());
    revalidatePath("/agenda");
    return total === null
      ? { ok: false, error: "a agenda não respondeu" }
      : { ok: true };
  } catch (err) {
    return { ok: false, error: String(err).slice(0, 160) };
  }
}

/**
 * Fecha uma pendência que o agente assumiu em nome do Lucas.
 *
 * "cumprida" e "dispensada" viram status diferentes de propósito: a primeira diz
 * que a promessa foi honrada, a segunda que ela não valia. Guardar as duas
 * separadas é o que permite depois responder se o agente promete demais.
 */
export async function resolvePromiseAction(
  id: number,
  status: "cumprida" | "dispensada",
): Promise<void> {
  await assertAuth();
  resolvePromise(zelo(), id, status);
  revalidatePath("/");
}

/** Devolve à lista uma pendência fechada por engano. */
export async function reopenPromiseAction(id: number): Promise<void> {
  await assertAuth();
  reopenPromise(zelo(), id);
  revalidatePath("/");
}

/** Liga ou desliga o download de mídia de uma conversa. */
export async function setChatMediaAction(
  chatJid: string,
  enabled: boolean,
): Promise<void> {
  await assertAuth();
  setChatMedia(zelo(), canonicalJid(chatJid), enabled);
  revalidatePath(`/chats/${encodeURIComponent(chatJid)}`);
}

/** Assuntos que o agente pode contar sobre o trabalho do Lucas. */
export async function createKnowledgeAction(
  title: string,
  body: string,
): Promise<void> {
  await assertAuth();
  createKnowledge(zelo(), title, body);
  revalidatePath("/contexto");
}

export async function updateKnowledgeAction(
  id: number,
  fields: { title?: string; body?: string; active?: boolean; scope?: Scope },
): Promise<void> {
  await assertAuth();
  updateKnowledge(zelo(), id, fields);
  revalidatePath("/contexto");
}

export async function deleteKnowledgeAction(id: number): Promise<void> {
  await assertAuth();
  deleteKnowledge(zelo(), id);
  revalidatePath("/contexto");
}

/** Conversas que recebem um assunto de escopo restrito. */
export async function setKnowledgeChatsAction(
  id: number,
  chatJids: string[],
): Promise<void> {
  await assertAuth();
  setKnowledgeChats(zelo(), id, chatJids);
  revalidatePath("/contexto");
}

/** Bloqueios de conteúdo criados pelo Lucas. */
export async function createBlockAction(label: string, terms: string): Promise<void> {
  await assertAuth();
  createBlock(zelo(), label, terms);
  revalidatePath("/contexto");
}

export async function updateBlockAction(
  id: number,
  fields: { label?: string; terms?: string; active?: boolean },
): Promise<void> {
  await assertAuth();
  updateBlock(zelo(), id, fields);
  revalidatePath("/contexto");
}

export async function deleteBlockAction(id: number): Promise<void> {
  await assertAuth();
  deleteBlock(zelo(), id);
  revalidatePath("/contexto");
}

// ----------------------------------------------------------------- etiquetas

export async function createCategoryAction(
  label: string,
  description: string,
): Promise<void> {
  await assertAuth();
  if (label.trim() === "") return;
  createCategory(zelo(), { label, description });
  revalidateEtiquetas();
}

export async function updateCategoryAction(
  slug: string,
  fields: { label?: string; description?: string; silent?: boolean },
): Promise<boolean> {
  await assertAuth();
  const ok = updateCategory(zelo(), slug, fields);
  revalidateEtiquetas();
  return ok;
}

/** Devolve false quando a recusa vem da camada de dados — a última silenciosa. */
export async function deleteCategoryAction(slug: string): Promise<boolean> {
  await assertAuth();
  const ok = deleteCategory(zelo(), slug);
  revalidateEtiquetas();
  return ok;
}

export async function reorderCategoriesAction(slugs: string[]): Promise<void> {
  await assertAuth();
  reorderCategories(zelo(), slugs);
  revalidateEtiquetas();
}

/** A tela Hoje mostra as etiquetas; a dos agentes as lista no prompt montado. */
function revalidateEtiquetas(): void {
  revalidatePath("/etiquetas");
  revalidatePath("/agentes");
  revalidatePath("/");
}

/** Desliga a leitura dos grupos que o agente nunca respondeu. */
export async function ignoreUnansweredAction(): Promise<number> {
  await assertAuth();
  const n = ignoreUnansweredChats(zelo());
  revalidatePath("/chats");
  revalidatePath("/");
  return n;
}

// ---------------------------------------------------------------- provedores

export async function setDefaultModelAction(id: string): Promise<void> {
  await assertAuth();
  setDefaultModel(zelo(), id);
  refreshAll();
}

export async function setTriageModelAction(id: string): Promise<void> {
  await assertAuth();
  setTriageModel(zelo(), id);
  refreshAll();
}

export async function setProviderKeyAction(
  provider: ProviderId,
  key: string,
): Promise<void> {
  await assertAuth();
  setProviderKey(zelo(), provider, key);
  revalidatePath("/provedores");
  revalidatePath("/agentes");
}

/**
 * Chama o provedor de verdade e devolve o resultado cru de cada modelo.
 *
 * Existe porque nem a documentação nem o endpoint de listagem provam que um
 * modelo funciona: o `gemini-2.5-flash-lite` tinha preço publicado, aparecia na
 * listagem da chave, e devolvia 404. Só a chamada prova.
 */
export async function testProviderAction(
  provider: ProviderId,
  models: string[],
): Promise<{ model: string; ok: boolean; detalhe: string }[]> {
  await assertAuth();
  const key = getProviderKey(zelo(), provider);
  if (key === "") {
    return [{ model: "-", ok: false, detalhe: "nenhuma chave configurada" }];
  }

  if (provider === "gemini") {
    const { geminiPingAll } = await import("@zelo/daemon/gemini");
    return geminiPingAll(key, models);
  }
  const { openaiPingAll } = await import("@zelo/daemon/openai");
  return openaiPingAll(key, models);
}

export async function listProviderModelsAction(
  provider: ProviderId,
): Promise<{ ok: boolean; models: string[]; erro?: string }> {
  await assertAuth();
  const key = getProviderKey(zelo(), provider);
  if (key === "") return { ok: false, models: [], erro: "nenhuma chave configurada" };

  try {
    if (provider === "gemini") {
      const { listGeminiModels } = await import("@zelo/daemon/gemini");
      return { ok: true, models: await listGeminiModels(key) };
    }
    const { listOpenaiModels } = await import("@zelo/daemon/openai");
    return { ok: true, models: await listOpenaiModels(key) };
  } catch (err) {
    return { ok: false, models: [], erro: String(err).slice(0, 400) };
  }
}
