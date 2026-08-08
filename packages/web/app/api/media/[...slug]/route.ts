import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "@zelo/core/config";
import { chatMediaEnabled } from "@zelo/core/store";
import { canonicalJid } from "@zelo/core/contacts";
import { zelo } from "@/lib/db";

/**
 * Serve uma imagem ou vídeo de uma conversa.
 *
 * O arquivo chega criptografado do WhatsApp e só o bridge sabe decifrá-lo — ele
 * baixa uma vez para `store/` e daí em diante lemos do disco. A primeira
 * abertura leva alguns segundos; as seguintes são instantâneas.
 *
 * O download é opt-in por conversa. São 2.797 imagens e 1.024 vídeos no
 * histórico: baixar tudo encheria o disco com material de terceiros que ninguém
 * pediu para guardar. Sem autorização, esta rota recusa antes de tocar na rede.
 */

const TIPOS: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  ogg: "audio/ogg",
  mp3: "audio/mpeg",
  pdf: "application/pdf",
};

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string[] }> },
) {
  const { slug } = await params;
  const [chatJid, messageId] = slug;

  if (!chatJid || !messageId) {
    return new Response("faltou chat ou mensagem", { status: 400 });
  }

  const db = zelo();
  if (!chatMediaEnabled(db, canonicalJid(chatJid))) {
    return new Response("mídia não autorizada nesta conversa", { status: 403 });
  }

  // O bridge decifra e grava; a resposta traz o caminho no disco.
  let caminho: string;
  try {
    const r = await fetch(`${config.bridgeUrl}/api/download`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message_id: messageId, chat_jid: chatJid }),
      // Vídeo grande demora; o padrão do fetch cortaria antes de terminar.
      signal: AbortSignal.timeout(60_000),
    });
    const data = (await r.json()) as { success?: boolean; path?: string; message?: string };
    if (!data.success || !data.path) {
      return new Response(data.message ?? "o bridge não conseguiu baixar", {
        status: 502,
      });
    }
    caminho = data.path;
  } catch (err) {
    return new Response(`bridge fora do ar: ${String(err)}`, { status: 502 });
  }

  // O caminho vem relativo à pasta do bridge.
  const absoluto = caminho.startsWith("/")
    ? caminho
    : join(config.bridgeDir, caminho);

  try {
    const bytes = await readFile(absoluto);
    const ext = absoluto.split(".").pop()?.toLowerCase() ?? "";
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": TIPOS[ext] ?? "application/octet-stream",
        // O arquivo nunca muda depois de baixado.
        "Cache-Control": "private, max-age=31536000, immutable",
      },
    });
  } catch (err) {
    return new Response(`arquivo não encontrado: ${String(err)}`, { status: 404 });
  }
}
