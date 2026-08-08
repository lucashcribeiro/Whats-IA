"use client";

import { useRef, useState, useTransition } from "react";
import { sendManualMessage } from "@/lib/actions";

/**
 * Caixa de mensagem manual.
 *
 * Fica disponível mesmo com o kill switch ligado: parar o agente não deveria
 * impedir o Lucas de responder à mão — é justamente aí que ele mais precisa.
 */
export function Composer({
  chatJid,
  chatName,
  killSwitch,
}: {
  chatJid: string;
  chatName: string;
  killSwitch: boolean;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ref = useRef<HTMLTextAreaElement>(null);

  const send = () => {
    const body = text.trim();
    if (body === "" || pending) return;
    setError(null);
    start(async () => {
      const result = await sendManualMessage(chatJid, body);
      if (result.ok) {
        setText("");
        ref.current?.focus();
      } else {
        setError(result.error ?? "falha ao enviar");
      }
    });
  };

  return (
    <div className="card" style={{ marginTop: 10 }}>
      <div className="row" style={{ alignItems: "flex-end", gap: 8 }}>
        <textarea
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Enter envia, Shift+Enter quebra linha — a convenção do WhatsApp.
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder={`Escrever para ${chatName}…`}
          rows={2}
          disabled={pending}
          style={{ flex: 1, minWidth: 220, resize: "vertical", lineHeight: 1.5 }}
        />
        <button
          className="btn-ok"
          disabled={pending || text.trim() === ""}
          onClick={send}
          style={{ height: 34 }}
        >
          {pending ? "enviando…" : "Enviar"}
        </button>
      </div>

      <div className="faint" style={{ marginTop: 6 }}>
        Enter envia · Shift+Enter quebra linha
        {killSwitch && " · o kill switch para o agente, não você"}
      </div>

      {error && (
        <div
          className="faint"
          style={{ marginTop: 6, color: "var(--danger)" }}
        >
          {error}
        </div>
      )}
    </div>
  );
}
