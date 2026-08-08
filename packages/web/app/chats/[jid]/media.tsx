"use client";

import { useState } from "react";

/**
 * Imagem ou vídeo de uma mensagem, carregado sob demanda.
 *
 * Nada é buscado até você clicar. Um chat pode ter centenas de anexos, e abri-lo
 * dispararia centenas de downloads pelo bridge — cada um decifrando um arquivo
 * que talvez ninguém fosse olhar. O primeiro clique custa alguns segundos; do
 * segundo em diante o arquivo já está no disco e o navegador o guarda em cache.
 */

export function Media({
  chatJid,
  messageId,
  mediaType,
  filename,
  autorizado,
}: {
  chatJid: string;
  messageId: string;
  mediaType: string;
  filename: string;
  /** A conversa liberou download de mídia? */
  autorizado: boolean;
}) {
  const [aberto, setAberto] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const src = `/api/media/${encodeURIComponent(chatJid)}/${encodeURIComponent(messageId)}`;
  const rotulo =
    mediaType === "image" ? "imagem" : mediaType === "video" ? "vídeo" : mediaType;

  if (!autorizado) {
    return (
      <span
        className="dim"
        title="Ligue “baixar mídia” no topo desta conversa para ver os anexos."
      >
        📎 {rotulo} · não baixado
      </span>
    );
  }

  if (!aberto) {
    return (
      <button
        className="btn-sm midia-abrir"
        onClick={() => setAberto(true)}
        title={filename}
      >
        {mediaType === "video" ? "▶" : "🖼"} ver {rotulo}
      </button>
    );
  }

  if (erro) {
    return (
      <span className="dim" title={erro}>
        📎 {rotulo} · não foi possível baixar
      </span>
    );
  }

  if (mediaType === "video") {
    return (
      <video
        className="midia"
        controls
        preload="metadata"
        onError={() => setErro("o bridge não conseguiu baixar este vídeo")}
      >
        <source src={src} />
      </video>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element -- arquivo local servido
    // pela nossa própria rota; o otimizador do Next não acrescenta nada aqui.
    <img
      className="midia"
      src={src}
      alt={filename || rotulo}
      onError={() => setErro("o bridge não conseguiu baixar esta imagem")}
    />
  );
}
