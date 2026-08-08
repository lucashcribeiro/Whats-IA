import { log } from "./log.ts";

/**
 * Cliente da OpenAI, pelo Chat Completions.
 *
 * Mesma escolha do cliente do Gemini: `fetch` puro, sem SDK. E o mesmo cuidado
 * com o que se assume — os IDs e os preços dos modelos vieram da página oficial
 * conferida na hora, não de memória. O episódio do `gemini-2.5-flash-lite`, que
 * tinha preço publicado, aparecia na listagem e devolvia 404, deixou claro que
 * nenhuma dessas fontes prova que um modelo funciona.
 *
 * Chat Completions e não Responses: os dois suportam saída estruturada, e o
 * formato do Chat Completions é o mais estável e o mais documentado. Não há
 * nada aqui que peça o que só a Responses oferece.
 */

const ENDPOINT = "https://api.openai.com/v1/chat/completions";
const MODELOS_ENDPOINT = "https://api.openai.com/v1/models";

export type OpenAIResult = {
  data: Record<string, unknown>;
  inputTokens: number;
  outputTokens: number;
};

function num(raw: unknown): number {
  const n = Number(raw ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Uma chamada com saída estruturada garantida pelo servidor.
 *
 * `strict: true` exige duas coisas do schema: `additionalProperties: false` e
 * todas as propriedades listadas em `required`. O schema do classificador já
 * atende as duas — foi escrito assim para a API da Anthropic, que exige o
 * mesmo. Sem `strict`, o modelo pode omitir campo e a resposta viraria erro de
 * leitura lá na frente, longe da causa.
 */
export async function openaiStructured(input: {
  apiKey: string;
  model: string;
  systemPrompt: string;
  prompt: string;
  schema: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<OpenAIResult> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${input.apiKey}`,
    },
    body: JSON.stringify({
      model: input.model,
      messages: [
        { role: "system", content: input.systemPrompt },
        { role: "user", content: input.prompt },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "resposta",
          strict: true,
          schema: input.schema,
        },
      },
    }),
    signal: AbortSignal.timeout(input.timeoutMs ?? 60_000),
  });

  const texto = await res.text();
  if (!res.ok) {
    throw new Error(`OpenAI respondeu ${res.status}: ${texto.slice(0, 300)}`);
  }

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(texto) as Record<string, unknown>;
  } catch {
    throw new Error(`OpenAI devolveu corpo não-JSON: ${texto.slice(0, 200)}`);
  }

  const escolhas = body["choices"];
  const primeira = Array.isArray(escolhas)
    ? (escolhas[0] as Record<string, unknown> | undefined)
    : undefined;
  const mensagem = primeira?.["message"] as Record<string, unknown> | undefined;

  // Recusa do modelo é campo próprio, e não erro HTTP: sem olhar aqui, ela
  // viraria "JSON inválido" e o motivo real ficaria escondido.
  const recusa = mensagem?.["refusal"];
  if (typeof recusa === "string" && recusa.trim() !== "") {
    throw new Error(`OpenAI recusou a resposta: ${recusa.slice(0, 200)}`);
  }

  const conteudo = String(mensagem?.["content"] ?? "");
  if (conteudo.trim() === "") {
    throw new Error(`OpenAI devolveu resposta vazia: ${texto.slice(0, 200)}`);
  }

  let data: Record<string, unknown>;
  try {
    data = JSON.parse(conteudo) as Record<string, unknown>;
  } catch {
    throw new Error(`OpenAI não devolveu JSON válido: ${conteudo.slice(0, 200)}`);
  }

  const uso = (body["usage"] ?? {}) as Record<string, unknown>;
  return {
    data,
    inputTokens: num(uso["prompt_tokens"]),
    outputTokens: num(uso["completion_tokens"]),
  };
}

export async function openaiPing(
  apiKey: string,
  model: string,
): Promise<{ ok: boolean; detalhe: string }> {
  const inicio = performance.now();
  try {
    const r = await openaiStructured({
      apiKey,
      model,
      systemPrompt: "Responda exatamente o que for pedido.",
      prompt: 'Responda com o campo ok igual a "pong".',
      schema: {
        type: "object",
        properties: { ok: { type: "string" } },
        required: ["ok"],
        additionalProperties: false,
      },
      timeoutMs: 20_000,
    });
    // O tempo entra porque "qual é mais rápido?" não se responde por tabela.
    // É um piso, não uma previsão: este prompt tem 23 tokens e o do
    // classificador tem ~2.200, então a conta real é maior. Serve para comparar
    // modelos entre si, que é o que a pergunta quer saber.
    const ms = Math.round(performance.now() - inicio);
    return {
      ok: true,
      detalhe: `respondeu "${String(r.data["ok"] ?? "")}" em ${ms} ms — ${r.inputTokens} tokens de entrada, ${r.outputTokens} de saída`,
    };
  } catch (err) {
    log.warn("teste da OpenAI falhou", { erro: String(err).slice(0, 200) });
    return { ok: false, detalhe: String(err).slice(0, 400) };
  }
}

export async function openaiPingAll(
  apiKey: string,
  models: string[],
): Promise<{ model: string; ok: boolean; detalhe: string }[]> {
  return Promise.all(
    models.map(async (model) => ({ model, ...(await openaiPing(apiKey, model)) })),
  );
}

/** Os modelos que esta chave enxerga. Não prova que todos funcionam. */
export async function listOpenaiModels(apiKey: string): Promise<string[]> {
  const res = await fetch(MODELOS_ENDPOINT, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(20_000),
  });

  const texto = await res.text();
  if (!res.ok) {
    throw new Error(`OpenAI respondeu ${res.status}: ${texto.slice(0, 300)}`);
  }

  const body = JSON.parse(texto) as { data?: { id?: string }[] };
  return (body.data ?? [])
    .map((m) => String(m.id ?? ""))
    .filter((id) => id !== "")
    .sort();
}
