"use client";

import { useTransition } from "react";
import { setChatMediaAction } from "@/lib/actions";

/**
 * Autoriza o download de mídia desta conversa.
 *
 * Desligado por padrão em todas: são 2.797 imagens e 1.024 vídeos no histórico,
 * material de terceiros que ninguém pediu para guardar no disco. Ligar aqui vale
 * só para esta conversa, e nada é baixado antes de você clicar em cada anexo.
 */
export function MediaToggle({
  chatJid,
  enabled,
}: {
  chatJid: string;
  enabled: boolean;
}) {
  const [pending, start] = useTransition();

  return (
    <div
      className="control"
      title="Autoriza baixar imagens e vídeos desta conversa. Cada anexo só é buscado quando você clica nele."
    >
      <label>mídia</label>
      <button
        className={enabled ? "btn-ok btn-sm" : "btn-sm"}
        disabled={pending}
        onClick={() => start(() => void setChatMediaAction(chatJid, !enabled))}
      >
        {enabled ? "baixa" : "não baixa"}
      </button>
    </div>
  );
}
