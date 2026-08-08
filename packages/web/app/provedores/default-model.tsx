"use client";

import { useState, useTransition } from "react";
import { setDefaultModelAction, setTriageModelAction } from "@/lib/actions";

export type Opcao = {
  id: string;
  label: string;
  hint: string;
  provider: string;
  disponivel: boolean;
};

/**
 * O modelo que atende quando o agente não escolheu nenhum.
 *
 * Fica no topo porque é a resposta para "quem está respondendo agora?" — a
 * pergunta que se faz ao abrir esta tela. O resto da página é referência.
 */
export function DefaultModel({
  atual,
  leitura,
  opcoes,
}: {
  atual: string;
  /** Modelo que só lê conversa desligada. Vazio usa o mesmo da resposta. */
  leitura: string;
  opcoes: Opcao[];
}) {
  const [pending, start] = useTransition();
  const [escolhido, setEscolhido] = useState(atual);
  const [lendo, setLendo] = useState(leitura);

  const info = opcoes.find((o) => o.id === escolhido);
  const mudou = escolhido !== atual;

  return (
    <div className="card" style={{ borderLeft: "3px solid var(--accent)" }}>
      <div className="row" style={{ alignItems: "baseline", flexWrap: "wrap" }}>
        <h2 style={{ fontSize: "1.1em", margin: 0 }}>Modelo padrão</h2>
        <span className="faint" style={{ fontSize: "0.85em" }}>
          responde em toda conversa cujo agente não escolheu outro
        </span>
      </div>

      <div className="row" style={{ marginTop: 12, flexWrap: "wrap" }}>
        <select
          value={escolhido}
          onChange={(e) => setEscolhido(e.target.value)}
          style={{ minWidth: 220 }}
        >
          {opcoes.map((o) => (
            <option key={o.id} value={o.id} disabled={!o.disponivel}>
              {o.label}
              {o.disponivel ? "" : " — sem chave configurada"}
            </option>
          ))}
        </select>

        {info && (
          <span
            className={info.provider === "claude" ? "badge badge-ok" : "badge badge-accent"}
            title={
              info.provider === "claude"
                ? "Roda na sua assinatura, sem cobrança."
                : "Cobra por token na sua conta do Google."
            }
          >
            {info.provider === "claude" ? "assinatura" : "cobrado"}
          </span>
        )}

        <button
          className={mudou ? "btn-ok" : ""}
          disabled={pending || !mudou || !info?.disponivel}
          onClick={() => start(() => void setDefaultModelAction(escolhido))}
        >
          {pending ? "…" : "Salvar"}
        </button>
      </div>

      {info && (
        <div className="faint" style={{ marginTop: 8, fontSize: "0.88em" }}>
          {info.hint}
        </div>
      )}

      {mudou && (
        <div className="faint" style={{ marginTop: 6, fontSize: "0.85em" }}>
          Vale a partir da próxima mensagem — o daemon relê isto a cada resposta,
          sem precisar reiniciar.
        </div>
      )}

      {/* Ler é uma tarefa mais simples que responder, e cobrar preço de resposta
          para classificar conversa que nunca será respondida foi 56% do gasto
          dos últimos 30 dias. */}
      <div
        style={{
          marginTop: "var(--sp-4)",
          paddingTop: "var(--sp-3)",
          borderTop: "1px solid var(--border)",
        }}
      >
        <div className="row" style={{ alignItems: "baseline", flexWrap: "wrap" }}>
          <strong style={{ fontSize: "0.95em" }}>Modelo de leitura</strong>
          <span className="faint" style={{ fontSize: "0.85em" }}>
            usado só nas conversas em &ldquo;lê e resume, mas não responde&rdquo;
          </span>
        </div>

        <div className="row" style={{ marginTop: 8, flexWrap: "wrap" }}>
          <select
            value={lendo}
            onChange={(e) => setLendo(e.target.value)}
            style={{ minWidth: 220 }}
          >
            <option value="">o mesmo da resposta</option>
            {opcoes.map((o) => (
              <option key={o.id} value={o.id} disabled={!o.disponivel}>
                {o.label}
                {o.disponivel ? "" : " — sem chave configurada"}
              </option>
            ))}
          </select>

          <button
            className={lendo !== leitura ? "btn-ok" : ""}
            disabled={pending || lendo === leitura}
            onClick={() => start(() => void setTriageModelAction(lendo))}
          >
            {pending ? "…" : "Salvar"}
          </button>
        </div>

        <div className="faint" style={{ marginTop: 6, fontSize: "0.85em" }}>
          Classificar é decidir se a conversa é urgente — não precisa do mesmo
          modelo que escreve as mensagens. Nos últimos 30 dias, ler custou
          US$&nbsp;3,91; com o modelo mais barato ficaria perto de
          US$&nbsp;0,30.
        </div>
      </div>
    </div>
  );
}
