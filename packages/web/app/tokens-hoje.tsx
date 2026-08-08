import { PROVIDERS, providerOf } from "@zelo/core/providers";
import type { ModelUsage } from "@zelo/core/usage";

/** 1.234.567 → "1,23 M". Contagem de token não se lê dígito a dígito. */
function compacto(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(".", ",")} M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(".", ",")} k`;
  return String(n);
}

function dolar(v: number): string {
  return `$${v.toFixed(v < 1 ? 4 : 2)}`;
}

/**
 * O consumo do dia, no topo da tela Hoje.
 *
 * Separa o que é cobrança de verdade do que é nominal. O Claude roda na
 * assinatura: o custo dele é o que a chamada teria custado via API, não o que
 * saiu do bolso. Somar os dois num número só produziria uma conta que não
 * corresponde a fatura nenhuma — e é justamente a conta que alguém olharia para
 * decidir trocar de modelo.
 */
export function TokensHoje({ porModelo }: { porModelo: ModelUsage[] }) {
  if (porModelo.length === 0) return null;

  const entrada = porModelo.reduce((s, m) => s + m.inputTokens, 0);
  const saida = porModelo.reduce((s, m) => s + m.outputTokens, 0);
  const chamadas = porModelo.reduce((s, m) => s + m.calls, 0);

  const cobrado = porModelo
    .filter((m) => {
      const p = PROVIDERS.find((x) => x.id === providerOf(m.model));
      return p?.precisaChave === true;
    })
    .reduce((s, m) => s + m.costUsd, 0);

  const nominal = porModelo
    .filter((m) => {
      const p = PROVIDERS.find((x) => x.id === providerOf(m.model));
      return p?.precisaChave !== true;
    })
    .reduce((s, m) => s + m.costUsd, 0);

  const item = (rotulo: string, valor: string, dica: string) => (
    <div title={dica} style={{ minWidth: 92 }}>
      <div
        className="faint"
        style={{
          fontSize: "0.7rem",
          letterSpacing: "0.08em",
          textTransform: "uppercase",
        }}
      >
        {rotulo}
      </div>
      <div
        style={{
          fontSize: "1.15rem",
          fontWeight: 600,
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {valor}
      </div>
    </div>
  );

  return (
    <div className="card" style={{ marginBottom: "var(--sp-4)" }}>
      <div
        className="row"
        style={{ gap: "var(--sp-5)", flexWrap: "wrap", alignItems: "flex-start" }}
      >
        {item("tokens hoje", compacto(entrada + saida), "Entrada mais saída, somando todos os modelos.")}
        {item("entrada", compacto(entrada), "O que o agente leu: conversa, perfil de tom, disponibilidade, schema.")}
        {item("saída", compacto(saida), "O que o agente escreveu.")}
        {item("chamadas", String(chamadas), "Quantas vezes um modelo foi consultado hoje.")}
        {cobrado > 0 &&
          item(
            "cobrado",
            dolar(cobrado),
            "Sai da sua conta no provedor. Só conta Gemini e OpenAI.",
          )}
        {nominal > 0 &&
          item(
            "na assinatura",
            dolar(nominal),
            "O que as chamadas do Claude teriam custado via API. Você não paga isto.",
          )}
      </div>

      <div
        className="row"
        style={{ marginTop: "var(--sp-3)", gap: 6, flexWrap: "wrap" }}
      >
        {porModelo.map((m) => {
          const p = PROVIDERS.find((x) => x.id === providerOf(m.model));
          const cobra = p?.precisaChave === true;
          return (
            <span
              key={m.model}
              className="badge"
              title={`${m.calls} chamada(s) · ${compacto(m.inputTokens)} de entrada · ${compacto(m.outputTokens)} de saída · ${dolar(m.costUsd)}${cobra ? "" : " (nominal)"}`}
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {m.model} · {compacto(m.inputTokens + m.outputTokens)} ·{" "}
              {dolar(m.costUsd)}
              {cobra ? "" : "*"}
            </span>
          );
        })}
        {nominal > 0 && (
          <span className="faint" style={{ fontSize: "0.78em" }}>
            * nominal — roda na assinatura
          </span>
        )}
      </div>
    </div>
  );
}
