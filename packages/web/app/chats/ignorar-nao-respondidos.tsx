"use client";

import { useState, useTransition } from "react";
import { ignoreUnansweredAction } from "@/lib/actions";

/**
 * Desliga a leitura dos grupos que o agente nunca respondeu.
 *
 * Existe porque fazer isso conversa por conversa são mais de vinte cliques, e a
 * lista é exatamente a que o banco já sabe montar: teve chamada ao modelo,
 * nunca teve mensagem enviada.
 */
export function IgnorarNaoRespondidos({ quantos }: { quantos: number }) {
  const [pending, start] = useTransition();
  const [feito, setFeito] = useState<number | null>(null);

  if (quantos === 0 && feito === null) return null;

  return (
    <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
      <button
        className="btn-sm"
        disabled={pending}
        onClick={() => start(async () => setFeito(await ignoreUnansweredAction()))}
        title="Marca como ignorados os grupos que o agente lê e nunca responde. Eles somem da tela Hoje e param de custar."
      >
        {pending
          ? "…"
          : `Parar de ler ${quantos} grupo${quantos > 1 ? "s" : ""} que nunca respondi`}
      </button>
      {feito !== null && (
        <span className="faint" style={{ fontSize: "0.85em" }}>
          {feito} conversa{feito === 1 ? "" : "s"} ignorada
          {feito === 1 ? "" : "s"} — some da tela Hoje e para de custar.
        </span>
      )}
    </div>
  );
}
