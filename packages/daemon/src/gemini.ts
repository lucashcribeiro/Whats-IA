import { log } from "./log.ts";

/**
 * Cliente do Gemini pela Interactions API.
 *
 * Escrito com `fetch` puro, sem SDK. Uma dependência a mais aqui traria um
 * grafo inteiro para fazer um POST com JSON, e este projeto já carrega o Agent
 * SDK do Claude — dois SDKs para a mesma tarefa é peso sem retorno.
 *
 * O endpoint é `/v1beta/interactions`, e não o `generateContent` que a maioria
 * dos exemplos antigos mostra: o Google trocou a API, e a versão nova exige o
 * header `Api-Revision`.
 */

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";

/**
 * A revisão da API que este código conhece.
 *
 * Fixada de propósito. Sem ela o Google serve a revisão mais nova, e uma
 * mudança de formato do lado deles quebraria as respostas do agente sem uma
 * linha de código ter mudado aqui.
 */
const API_REVISION = "2026-05-20";

export type GeminiResult = {
  /** O JSON já validado contra o schema pedido. */
  data: Record<string, unknown>;
  inputTokens: number;
  outputTokens: number;
};

/**
 * Onde o texto está na resposta.
 *
 * A API expõe `output_text` como conveniência, mas ela é documentada para o
 * SDK; no JSON cru o texto pode vir em blocos. Esta função tenta o caminho
 * fácil e depois varre a estrutura atrás de qualquer campo `text`, em vez de
 * apostar num formato só. Se o Google mexer no encaixe, isto continua achando.
 */
function extrairTexto(body: Record<string, unknown>): string {
  const direto = body["output_text"];
  if (typeof direto === "string" && direto.trim() !== "") return direto;

  const pedacos: string[] = [];
  const visitar = (no: unknown, profundidade: number): void => {
    if (profundidade > 8 || no == null) return;
    if (Array.isArray(no)) {
      for (const item of no) visitar(item, profundidade + 1);
      return;
    }
    if (typeof no !== "object") return;
    for (const [chave, valor] of Object.entries(no as Record<string, unknown>)) {
      if (chave === "text" && typeof valor === "string") pedacos.push(valor);
      else visitar(valor, profundidade + 1);
    }
  };
  visitar(body["output"] ?? body["steps"] ?? body, 0);
  return pedacos.join("");
}

function num(raw: unknown): number {
  const n = Number(raw ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** Os contadores de token, tolerando os dois jeitos de nomear. */
function extrairUso(body: Record<string, unknown>): {
  inputTokens: number;
  outputTokens: number;
} {
  const uso = (body["usage"] ?? body["usage_metadata"] ?? {}) as Record<
    string,
    unknown
  >;
  return {
    inputTokens: num(uso["total_input_tokens"] ?? uso["prompt_token_count"]),
    outputTokens: num(uso["total_output_tokens"] ?? uso["candidates_token_count"]),
  };
}

/**
 * Uma chamada com saída estruturada.
 *
 * `mime_type` e `schema` andam juntos: só o mime é uma dica forte e ainda
 * permite JSON malformado; com o schema a resposta é garantida pelo servidor.
 * O schema conta como token de entrada, e o daemon manda um schema grande —
 * por isso ele entra na contabilidade de custo como qualquer outro token.
 */
export async function geminiStructured(input: {
  apiKey: string;
  model: string;
  systemPrompt: string;
  prompt: string;
  schema: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<GeminiResult> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": input.apiKey,
      "Api-Revision": API_REVISION,
    },
    body: JSON.stringify({
      model: input.model,
      system_instruction: input.systemPrompt,
      input: input.prompt,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: input.schema,
      },
    }),
    signal: AbortSignal.timeout(input.timeoutMs ?? 60_000),
  });

  const texto = await res.text();
  if (!res.ok) {
    // O corpo do erro do Google traz a causa em português claro o bastante
    // (chave inválida, modelo inexistente, cota). Truncado para não despejar
    // uma página de JSON no log a cada falha.
    throw new Error(`Gemini respondeu ${res.status}: ${texto.slice(0, 300)}`);
  }

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(texto) as Record<string, unknown>;
  } catch {
    throw new Error(`Gemini devolveu corpo não-JSON: ${texto.slice(0, 200)}`);
  }

  const conteudo = extrairTexto(body);
  if (conteudo.trim() === "") {
    throw new Error(
      `Gemini devolveu resposta sem texto: ${texto.slice(0, 200)}`,
    );
  }

  let data: Record<string, unknown>;
  try {
    data = JSON.parse(conteudo) as Record<string, unknown>;
  } catch {
    throw new Error(`Gemini não devolveu JSON válido: ${conteudo.slice(0, 200)}`);
  }

  return { data, ...extrairUso(body) };
}

/**
 * Uma chamada mínima para o botão "testar conexão" do painel.
 *
 * Existe porque este cliente não pôde ser testado contra a API real na hora de
 * escrever: a chave é do Lucas e não passou por aqui. O teste devolve o erro
 * cru quando falha, para o problema aparecer inteiro em vez de virar
 * "não funcionou".
 */
export async function geminiPing(
  apiKey: string,
  model: string,
): Promise<{ ok: boolean; detalhe: string }> {
  const inicio = performance.now();
  try {
    const r = await geminiStructured({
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
    log.warn("teste do Gemini falhou", { erro: String(err).slice(0, 200) });
    return { ok: false, detalhe: String(err).slice(0, 400) };
  }
}

/**
 * Os modelos que esta chave pode usar.
 *
 * Existe porque a página de preços e a realidade divergem: o
 * `gemini-2.5-flash-lite` está lá com preço e tudo, e uma chave nova recebe 404
 * dizendo que ele "no longer available to new users". A lista que vale é esta,
 * e ela é diferente por chave.
 *
 * A chave vai no header, e não em `?key=` como boa parte da documentação
 * mostra: query string entra em log de servidor, de proxy e no histórico do
 * navegador. O header não.
 */
export async function listGeminiModels(apiKey: string): Promise<string[]> {
  const res = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200",
    {
      headers: {
        "x-goog-api-key": apiKey,
        "Api-Revision": API_REVISION,
      },
      signal: AbortSignal.timeout(20_000),
    },
  );

  const texto = await res.text();
  if (!res.ok) {
    throw new Error(`Gemini respondeu ${res.status}: ${texto.slice(0, 300)}`);
  }

  const body = JSON.parse(texto) as { models?: { name?: string }[] };
  return (body.models ?? [])
    .map((m) => String(m.name ?? "").replace(/^models\//, ""))
    .filter((id) => id !== "")
    .sort();
}

/**
 * Testa vários modelos de uma vez.
 *
 * Um por um seria três cliques para descobrir que dois não servem. E o que
 * interessa não é "funciona?", é "qual destes funciona?".
 */
export async function geminiPingAll(
  apiKey: string,
  models: string[],
): Promise<{ model: string; ok: boolean; detalhe: string }[]> {
  const resultados = await Promise.all(
    models.map(async (model) => ({ model, ...(await geminiPing(apiKey, model)) })),
  );
  return resultados;
}
