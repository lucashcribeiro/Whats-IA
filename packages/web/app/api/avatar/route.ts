import { config } from "@zelo/core/config";

/**
 * Proxy para a foto de perfil servida pelo bridge Go.
 *
 * Existe para o navegador não precisar falar direto com a porta 8080 (CORS, e
 * o endereço do bridge é configuração do servidor, não do cliente). O bridge
 * cacheia a imagem em disco; aqui só repassamos com um cache HTTP longo, já
 * que foto de perfil muda raramente.
 */
export async function GET(request: Request): Promise<Response> {
  const jid = new URL(request.url).searchParams.get("jid");
  if (!jid) return new Response("missing jid", { status: 400 });

  try {
    const upstream = await fetch(
      `${config.bridgeUrl}/api/avatar?jid=${encodeURIComponent(jid)}`,
      { signal: AbortSignal.timeout(20_000) },
    );

    if (!upstream.ok) {
      // 404 é o caso normal: contato sem foto, ou foto restrita por privacidade.
      return new Response(null, { status: 404 });
    }

    return new Response(upstream.body, {
      headers: {
        "Content-Type": upstream.headers.get("Content-Type") ?? "image/jpeg",
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch {
    // Bridge fora do ar — o componente cai no avatar de iniciais.
    return new Response(null, { status: 404 });
  }
}
