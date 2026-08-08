"use client";

import { useState, useTransition } from "react";
import {
  listProviderModelsAction,
  setProviderKeyAction,
  testProviderAction,
} from "@/lib/actions";
import type { ProviderId } from "@zelo/core/providers";



/**
 * Um provedor: chave, teste e os modelos dele, tudo no mesmo container.
 *
 * Genérico porque já são três. A chave e os modelos que ela destrava ficavam em
 * cards separados, e a relação entre as duas coisas sumia da tela.
 */
export function ProviderCard({
  provider,
  titulo,
  nota,
  selo,
  mascarada,
  temChave,
  candidatos,
  children,
}: {
  provider: ProviderId;
  titulo: string;
  nota: string;
  selo: { texto: string; classe: string };
  mascarada: string;
  temChave: boolean;
  /** Os modelos do catálogo, para testar todos de uma vez. */
  candidatos: string[];
  /** A tabela de modelos do provedor, renderizada no servidor. */
  children: React.ReactNode;
}) {
  const [pending, start] = useTransition();
  const [nova, setNova] = useState("");
  const [editando, setEditando] = useState(!temChave);
  const [resultado, setResultado] = useState<
    { model: string; ok: boolean; detalhe: string }[] | null
  >(null);
  const [disponiveis, setDisponiveis] = useState<string[] | null>(null);
  const [erroLista, setErroLista] = useState<string | null>(null);

  const salvar = () =>
    start(async () => {
      await setProviderKeyAction(provider, nova);
      setNova("");
      setEditando(false);
      setResultado(null);
    });

  const testar = () =>
    start(async () => {
      setResultado(null);
      setResultado(await testProviderAction(provider, candidatos));
    });

  const listar = () =>
    start(async () => {
      setDisponiveis(null);
      setErroLista(null);
      const r = await listProviderModelsAction(provider);
      if (r.ok) setDisponiveis(r.models);
      else setErroLista(r.erro ?? "falhou");
    });

  return (
    <div className="card">
      <div className="row" style={{ alignItems: "baseline", flexWrap: "wrap" }}>
        <h2 style={{ fontSize: "1.1em", margin: 0 }}>{titulo}</h2>
        <span className={selo.classe}>{selo.texto}</span>
      </div>
      <p className="faint" style={{ marginTop: 4 }}>{nota}</p>

      {!editando ? (
        <div className="row" style={{ marginTop: 12, alignItems: "center" }}>
          <code style={{ flex: 1 }}>{mascarada}</code>
          <button className="btn-sm" disabled={pending} onClick={() => setEditando(true)}>
            Trocar
          </button>
        </div>
      ) : (
        <div style={{ marginTop: 12 }}>
          <input
            type="password"
            value={nova}
            placeholder={`cole a chave de ${titulo}`}
            autoComplete="off"
            onChange={(e) => setNova(e.target.value)}
            style={{ width: "100%" }}
          />
          <div className="row" style={{ marginTop: 8 }}>
            <button
              className={nova.trim() !== "" ? "btn-ok" : ""}
              disabled={pending || nova.trim() === ""}
              onClick={salvar}
            >
              {pending ? "…" : "Salvar"}
            </button>
            {temChave && (
              <button
                className="btn-sm"
                disabled={pending}
                onClick={() => {
                  setNova("");
                  setEditando(false);
                }}
              >
                Cancelar
              </button>
            )}
          </div>
        </div>
      )}

      {temChave && !editando && (
        <div className="row" style={{ marginTop: 12, flexWrap: "wrap" }}>
          <button disabled={pending} onClick={testar}>
            {pending ? "testando…" : "Testar os modelos"}
          </button>
          <button className="btn-sm" disabled={pending} onClick={listar}>
            Ver o que a sua chave aceita
          </button>
        </div>
      )}

      {/* O resultado vem cru de propósito. Este caminho nunca foi exercitado
          contra a API real durante o desenvolvimento — a chave é do Lucas —,
          então quando falhar o que importa é a mensagem inteira do Google, não
          um "deu erro" que não ajuda ninguém a consertar. */}
      {resultado?.map((r) => (
        <pre
          key={r.model}
          style={{
            marginTop: 8,
            padding: 10,
            borderRadius: 6,
            whiteSpace: "pre-wrap",
            fontSize: "0.8em",
            background: "var(--surface-2)",
            border: `1px solid ${r.ok ? "var(--ok)" : "var(--danger)"}`,
            color: r.ok ? "var(--text)" : "var(--danger)",
          }}
        >
          {r.ok ? "✓ " : "✕ "}
          <strong>{r.model}</strong> — {r.detalhe}
        </pre>
      ))}

      {/* A lista real da chave. A tabela de preços do Google mostra modelos que
          uma chave nova não pode usar; só a API sabe o que vale para esta. */}
      {disponiveis && (
        <div style={{ marginTop: 10 }}>
          <div className="faint" style={{ fontSize: "0.85em", marginBottom: 4 }}>
            {disponiveis.length} modelos disponíveis para esta chave:
          </div>
          <div
            style={{
              maxHeight: 220,
              overflowY: "auto",
              padding: 10,
              borderRadius: 6,
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              fontSize: "0.8em",
              fontFamily: "var(--font-mono, monospace)",
              lineHeight: 1.7,
            }}
          >
            {disponiveis.map((m) => (
              <div key={m}>{m}</div>
            ))}
          </div>
        </div>
      )}

      {erroLista && (
        <pre
          style={{
            marginTop: 10,
            padding: 10,
            borderRadius: 6,
            whiteSpace: "pre-wrap",
            fontSize: "0.8em",
            background: "var(--surface-2)",
            border: "1px solid var(--danger)",
            color: "var(--danger)",
          }}
        >
          {erroLista}
        </pre>
      )}

      {children}
    </div>
  );
}
