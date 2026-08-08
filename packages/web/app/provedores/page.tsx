import {
  MODELS,
  PROVIDERS,
  getDefaultModel,
  getTriageModel,
  getProviderKey,
  maskKey,
  modelAvailable,
  type ModelInfo,
} from "@zelo/core/providers";
import { listAgents } from "@zelo/core/agents";
import { config } from "@zelo/core/config";
import { daysAgo, usageByModel } from "@zelo/core/usage";
import { zelo } from "@/lib/db";
import { DefaultModel } from "./default-model";
import { ProviderCard } from "./provider-card";

export const dynamic = "force-dynamic";

/** 1.234.567 → "1,23 M". Contagem de token não se lê dígito a dígito. */
function compacto(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(".", ",")} M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(".", ",")} k`;
  return String(n);
}

export default function Provedores() {
  const db = zelo();
  const agentes = listAgents(db);
  const padrao = getDefaultModel(db, config.model);

  // Consumo dos últimos 30 dias, por modelo. Sem isto a tela mostrava preço de
  // tabela e nada sobre o que foi de fato gasto — que é a informação que decide
  // se vale trocar de modelo.
  const consumo = new Map(
    usageByModel(db, daysAgo(30)).map((u) => [u.model, u]),
  );

  /** Quem usa cada modelo hoje. O padrão conta os agentes que herdam dele. */
  const usoDe = (id: string): string[] => {
    const nomes = agentes.filter((a) => a.model === id).map((a) => a.name);
    // Agente sem modelo próprio responde pelo padrão — sem isto, a coluna
    // diria "ninguém" para o modelo que atende quase todas as conversas.
    if (id === padrao) {
      const herdam = agentes.filter((a) => a.model === "").length;
      if (herdam > 0) nomes.unshift(`padrão (${herdam})`);
    }
    return nomes;
  };

  const tabela = (modelos: ModelInfo[], apagada: boolean) => (
    <div style={{ overflowX: "auto", marginTop: 12 }}>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th style={{ textAlign: "left" }}>modelo</th>
            <th style={{ textAlign: "left", whiteSpace: "nowrap" }}>
              US$ / 1M in · out
            </th>
            <th style={{ textAlign: "left", whiteSpace: "nowrap" }}>
              30 dias
            </th>
            <th style={{ textAlign: "left" }}>quem usa</th>
          </tr>
        </thead>
        <tbody>
          {modelos.map((m) => {
            const usam = usoDe(m.id);
            const uso = consumo.get(m.id);
            const cobra = PROVIDERS.find((p) => p.id === m.provider)?.precisaChave;
            return (
              <tr key={m.id} style={{ opacity: apagada ? 0.55 : 1 }}>
                <td>
                  <strong>{m.label}</strong>
                  {m.id === padrao && (
                    <span className="badge badge-accent" style={{ marginLeft: 6 }}>
                      padrão
                    </span>
                  )}
                  <div className="faint" style={{ fontSize: "0.85em" }}>
                    {m.hint}
                  </div>
                  <code style={{ fontSize: "0.78em" }}>{m.id}</code>
                </td>
                <td className="num" style={{ whiteSpace: "nowrap" }}>
                  ${m.input.toFixed(2)} / ${m.output.toFixed(2)}
                </td>
                <td className="num" style={{ whiteSpace: "nowrap" }}>
                  {uso ? (
                    <>
                      <div style={{ fontWeight: 600 }}>
                        ${uso.costUsd.toFixed(uso.costUsd < 1 ? 4 : 2)}
                        {cobra ? "" : "*"}
                      </div>
                      <div className="faint" style={{ fontSize: "0.8em" }}>
                        {compacto(uso.inputTokens)} in · {compacto(uso.outputTokens)} out
                      </div>
                      <div className="faint" style={{ fontSize: "0.8em" }}>
                        {uso.calls} chamada{uso.calls > 1 ? "s" : ""}
                        {uso.errors > 0 && ` · ${uso.errors} erro${uso.errors > 1 ? "s" : ""}`}
                        {uso.avgLatencyMs > 0 &&
                          ` · ${Math.round(uso.avgLatencyMs)} ms`}
                      </div>
                    </>
                  ) : (
                    <span className="faint">nunca usado</span>
                  )}
                </td>
                <td>
                  {usam.length > 0 ? (
                    usam.map((n) => (
                      <span key={n} className="badge" style={{ marginRight: 4 }}>
                        {n}
                      </span>
                    ))
                  ) : (
                    <span className="faint">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <>
      <h1 style={{ marginBottom: 3 }}>Provedores</h1>
      <p className="subtitle">
        De onde vem a inteligência do agente. Aqui fica o padrão e as chaves; a
        escolha por conversa é na tela de Agentes.
      </p>

      <DefaultModel
        atual={padrao}
        leitura={getTriageModel(db)}
        opcoes={MODELS.map((m) => ({
          id: m.id,
          label: m.label,
          hint: m.hint,
          provider: m.provider,
          disponivel: modelAvailable(db, m.id),
        }))}
      />

      {/* Um container por provedor, com a chave e os modelos dele dentro. */}
      {PROVIDERS.map((p) => {
        const modelos = MODELS.filter((m) => m.provider === p.id);
        const chave = p.precisaChave ? getProviderKey(db, p.id) : "";
        const semChave = p.precisaChave && chave === "";

        // O Claude roda na assinatura e não tem chave para configurar, então
        // não ganha formulário nem botão de teste.
        if (!p.precisaChave) {
          return (
            <div className="card" key={p.id}>
              <div
                className="row"
                style={{ alignItems: "baseline", flexWrap: "wrap" }}
              >
                <h2 style={{ fontSize: "1.1em", margin: 0 }}>{p.label}</h2>
                <span className="badge badge-ok">assinatura</span>
              </div>
              <p className="faint" style={{ marginTop: 4 }}>
                {p.nota}
              </p>
              {tabela(modelos, false)}
              <p className="faint" style={{ marginTop: 8, fontSize: "0.85em" }}>
                * o custo é nominal — é o que a chamada teria custado via API.
                Você não paga por ela.
              </p>
            </div>
          );
        }

        return (
          <ProviderCard
            key={p.id}
            provider={p.id}
            titulo={p.label}
            nota={p.nota}
            selo={{ texto: "cobrado por token", classe: "badge badge-accent" }}
            mascarada={maskKey(chave)}
            temChave={chave !== ""}
            candidatos={modelos.map((m) => m.id)}
          >
            {tabela(modelos, semChave)}
            {semChave ? (
              <p className="faint" style={{ marginTop: 8, color: "var(--warn)" }}>
                Sem chave, estes modelos não aparecem para escolher — nem aqui em
                cima, nem na tela de Agentes.
              </p>
            ) : (
              <p className="faint" style={{ marginTop: 8, fontSize: "0.85em" }}>
                Estar na lista da sua chave não garante que um modelo funcione: o
                Gemini 2.5&nbsp;Flash-Lite aparecia lá e devolvia 404. Teste antes
                de apontar um agente para um modelo que você não experimentou.
              </p>
            )}
          </ProviderCard>
        );
      })}
    </>
  );
}
