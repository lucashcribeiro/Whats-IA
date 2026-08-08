"use client";

import { useEffect, useState, useTransition } from "react";
import { cancelOutboxDraft } from "@/lib/actions";

/**
 * Rascunho na fila, com contagem regressiva.
 *
 * É a janela de cancelamento: o envio é automático e não pede aprovação, mas
 * enquanto o contador corre existe um botão para abortar. Autonomia total com
 * um freio à mão.
 */
export function PendingDraft({
  id,
  chatName,
  draft,
  confidence,
  reasoning,
  scheduledAt,
  sendingEnabled,
}: {
  id: number;
  chatName: string;
  draft: string;
  confidence: number | null;
  reasoning: string | null;
  scheduledAt: string;
  sendingEnabled: boolean;
}) {
  const [pending, start] = useTransition();

  /**
   * `null` até o primeiro efeito rodar no cliente.
   *
   * Calcular o contador durante o render quebraria a hidratação: o servidor
   * renderiza num instante e o cliente hidrata em outro, então os dois chegam
   * a segundos diferentes e o React acusa divergência. Começando em `null`, o
   * HTML do servidor simplesmente não tem o contador, e o cliente o adiciona.
   */
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  useEffect(() => {
    if (!sendingEnabled) return;

    const remaining = () =>
      Math.max(0, Math.ceil((new Date(scheduledAt).getTime() - Date.now()) / 1000));

    setSecondsLeft(remaining());
    const timer = setInterval(() => setSecondsLeft(remaining()), 500);
    return () => clearInterval(timer);
    // `secondsLeft` fora das dependências de propósito — incluí-lo recriaria o
    // intervalo a cada tique.
  }, [scheduledAt, sendingEnabled]);

  const confidencePct = confidence == null ? null : Math.round(confidence * 100);
  const lowConfidence = confidencePct !== null && confidencePct < 60;

  return (
    <div className="card">
      <div className="spread" style={{ marginBottom: 8 }}>
        <div className="row">
          <strong>{chatName}</strong>
          {confidencePct !== null && (
            <span className={lowConfidence ? "badge badge-warn" : "badge"}>
              confiança {confidencePct}%
            </span>
          )}
          {secondsLeft !== null && secondsLeft > 0 && (
            <span className="badge badge-warn">envia em {secondsLeft}s</span>
          )}
          {secondsLeft !== null && secondsLeft <= 0 && (
            <span className="badge badge-accent">enviando…</span>
          )}
        </div>
        <button
          className="btn-danger btn-sm"
          disabled={pending}
          onClick={() => start(() => void cancelOutboxDraft(id))}
        >
          {pending ? "…" : "Cancelar"}
        </button>
      </div>

      <div className="msg">{draft}</div>

      {reasoning && (
        <div className="faint" style={{ marginTop: 7 }}>
          {reasoning}
        </div>
      )}
    </div>
  );
}
