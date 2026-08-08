import { readChat } from "@zelo/core/bridge";
import { resolveName } from "@zelo/core/contacts";
import { today } from "@zelo/core/store";
import {
  confidenceHistogram,
  daysAgo,
  latencyPercentiles,
  priceFor,
  qualityStats,
  recentUsage,
  usageByChat,
  usageByDay,
  usageByStage,
  usageTotals,
} from "@zelo/core/usage";
import { config } from "@zelo/core/config";
import { zelo, bridge } from "@/lib/db";
import { ms, pct, tokens, usd } from "@/lib/format";

export const dynamic = "force-dynamic";

const STAGE_LABEL: Record<string, string> = {
  classifier: "Classificação",
  scheduler: "Agenda",
  style: "Perfil de tom",
  eval: "Avaliação",
};

export default function Analise() {
  const db = zelo();
  const bridgeDb = bridge();

  const day = today();
  const last7 = daysAgo(7);
  const last30 = daysAgo(30);

  const todayTotals = usageTotals(db, day);
  const week = usageTotals(db, last7);
  const month = usageTotals(db, last30);

  const byDay = usageByDay(db, 14);
  const byStage = usageByStage(db, last30);
  const byChat = usageByChat(db, last30, 12);
  const latency = latencyPercentiles(db, last7);
  const recent = recentUsage(db, 20);

  const since30 = new Date();
  since30.setDate(since30.getDate() - 30);
  const quality = qualityStats(db, since30.toISOString());
  const histogram = confidenceHistogram(db, since30.toISOString());

  // Projeção pela média diária observada, não pelo total do mês — com poucos
  // dias de histórico o total subestimaria grosseiramente.
  const activeDays = byDay.length || 1;
  const dailyAvg = month.costUsd / activeDays;
  const projection = dailyAvg * 30;

  const price = priceFor(config.model);
  const maxDayCost = Math.max(...byDay.map((d) => d.costUsd), 0.0001);
  const maxChatCost = Math.max(...byChat.map((c) => c.costUsd), 0.0001);

  const chatName = (jid: string): string => {
    const chat = bridgeDb ? readChat(bridgeDb, jid) : null;
    return resolveName(jid, chat?.name);
  };

  const errorRate = month.calls === 0 ? 0 : month.errors / month.calls;

  return (
    <>
      <h1>Análise</h1>
      <p className="subtitle">
        Custo, performance e calibração. Modelo: <span className="mono">{config.model}</span>{" "}
        · ${price.input}/M entrada · ${price.output}/M saída
      </p>

      {month.calls === 0 ? (
        <div className="card empty">
          Nenhuma chamada registrada ainda. Os números aparecem assim que o
          daemon processar a primeira conversa.
        </div>
      ) : (
        <>
          <h2>Custo</h2>
          <div className="grid grid-4">
            <div className="stat">
              <div className="stat-value">{usd(todayTotals.costUsd)}</div>
              <div className="stat-label">hoje</div>
              <div className="stat-note">{todayTotals.calls} chamadas</div>
            </div>
            <div className="stat">
              <div className="stat-value">{usd(week.costUsd)}</div>
              <div className="stat-label">7 dias</div>
              <div className="stat-note">{week.calls} chamadas</div>
            </div>
            <div className="stat">
              <div className="stat-value">{usd(month.costUsd)}</div>
              <div className="stat-label">30 dias</div>
              <div className="stat-note">{month.calls} chamadas</div>
            </div>
            <div className="stat">
              <div className="stat-value">{usd(projection)}</div>
              <div className="stat-label">projeção mensal</div>
              <div className="stat-note">
                {usd(dailyAvg)}/dia em {activeDays} dia{activeDays === 1 ? "" : "s"}
              </div>
            </div>
          </div>

          <h2>Tokens e eficiência</h2>
          <div className="grid grid-4">
            <div className="stat">
              <div className="stat-value">{tokens(month.inputTokens)}</div>
              <div className="stat-label">entrada (30d)</div>
            </div>
            <div className="stat">
              <div className="stat-value">{tokens(month.outputTokens)}</div>
              <div className="stat-label">saída (30d)</div>
            </div>
            <div className="stat">
              <div className="stat-value">{tokens(month.cacheReadTokens)}</div>
              <div className="stat-label">lidos do cache</div>
              <div className="stat-note">
                {month.cacheReadTokens === 0
                  ? "prompt abaixo do mínimo de cache do Haiku"
                  : "custam ~10% do preço de entrada"}
              </div>
            </div>
            <div className="stat">
              <div className="stat-value">
                {month.calls === 0
                  ? "—"
                  : usd(month.costUsd / month.calls)}
              </div>
              <div className="stat-label">custo por chamada</div>
            </div>
          </div>

          <h2>Custo por dia</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 100 }}>Dia</th>
                  <th>Distribuição</th>
                  <th className="num" style={{ width: 90 }}>Custo</th>
                  <th className="num" style={{ width: 80 }}>Chamadas</th>
                  <th className="num" style={{ width: 90 }}>Latência méd.</th>
                </tr>
              </thead>
              <tbody>
                {byDay.map((d) => (
                  <tr key={d.day}>
                    <td className="mono">{d.day.slice(5)}</td>
                    <td>
                      <div className="bar-track">
                        <div
                          className="bar"
                          style={{ width: `${(d.costUsd / maxDayCost) * 100}%` }}
                        />
                      </div>
                    </td>
                    <td className="num">{usd(d.costUsd)}</td>
                    <td className="num">{d.calls}</td>
                    <td className="num faint">{ms(d.avgLatencyMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2>Por etapa do pipeline</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Etapa</th>
                  <th className="num">Chamadas</th>
                  <th className="num">Entrada</th>
                  <th className="num">Saída</th>
                  <th className="num">Latência méd.</th>
                  <th className="num">Custo (30d)</th>
                </tr>
              </thead>
              <tbody>
                {byStage.map((s) => (
                  <tr key={s.stage}>
                    <td>{STAGE_LABEL[s.stage] ?? s.stage}</td>
                    <td className="num">{s.calls}</td>
                    <td className="num">{tokens(s.inputTokens)}</td>
                    <td className="num">{tokens(s.outputTokens)}</td>
                    <td className="num faint">{ms(s.avgLatencyMs)}</td>
                    <td className="num">{usd(s.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2>Performance</h2>
          <div className="grid grid-4">
            <div className="stat">
              <div className="stat-value">{ms(latency.p50)}</div>
              <div className="stat-label">mediana (7d)</div>
            </div>
            <div className="stat">
              <div className="stat-value">{ms(latency.p95)}</div>
              <div className="stat-label">p95</div>
              <div className="stat-note">a cauda que se percebe</div>
            </div>
            <div className="stat">
              <div className="stat-value">{ms(latency.p99)}</div>
              <div className="stat-label">p99</div>
            </div>
            <div className="stat">
              <div
                className="stat-value"
                style={{ color: errorRate > 0.05 ? "var(--danger)" : undefined }}
              >
                {pct(errorRate)}
              </div>
              <div className="stat-label">taxa de erro (30d)</div>
              <div className="stat-note">{month.errors} falhas</div>
            </div>
          </div>

          <h2>Qualidade</h2>
          <div className="grid grid-4">
            <div className="stat">
              <div className="stat-value">{quality.drafts}</div>
              <div className="stat-label">rascunhos (30d)</div>
              <div className="stat-note">
                {quality.sent} enviados · {quality.cancelled} cancelados
              </div>
            </div>
            <div className="stat">
              <div
                className="stat-value"
                style={{
                  color: quality.cancelRate > 0.2 ? "var(--warn)" : undefined,
                }}
              >
                {pct(quality.cancelRate)}
              </div>
              <div className="stat-label">taxa de cancelamento</div>
              <div className="stat-note">quanto você vetou</div>
            </div>
            <div className="stat">
              <div className="stat-value">{pct(quality.avgConfidence)}</div>
              <div className="stat-label">confiança média</div>
            </div>
            <div className="stat">
              <div className="stat-value">
                {quality.cancelled === 0
                  ? "—"
                  : pct(quality.avgConfidenceCancelled)}
              </div>
              <div className="stat-label">confiança dos cancelados</div>
              <div className="stat-note">
                {quality.cancelled === 0
                  ? "nada cancelado ainda"
                  : quality.avgConfidenceCancelled > quality.avgConfidence
                    ? "erra confiante — sinal ruim"
                    : "erra hesitante — calibrado"}
              </div>
            </div>
          </div>

          {histogram.length > 0 && (
            <>
              <h2>Calibração da confiança</h2>
              {/* A margem negativa que havia aqui compensava um colapso que
                  nunca acontecia — `.main` é flex column. Com o espaçamento na
                  escala, o padrão já dá o intervalo certo. */}
              <p className="faint" style={{ marginBottom: "var(--sp-2)" }}>
                Se o modelo é calibrado, a taxa de cancelamento cai conforme a
                confiança sobe. Se não cai, o número de confiança não significa
                nada e não dá para usá-lo como filtro.
              </p>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Faixa de confiança</th>
                      <th className="num">Rascunhos</th>
                      <th className="num">Cancelados</th>
                      <th className="num">Taxa</th>
                    </tr>
                  </thead>
                  <tbody>
                    {histogram.map((h) => {
                      const rate = h.count === 0 ? 0 : h.cancelled / h.count;
                      return (
                        <tr key={h.bucket}>
                          <td className="mono">{h.bucket}</td>
                          <td className="num">{h.count}</td>
                          <td className="num">{h.cancelled}</td>
                          <td
                            className="num"
                            style={{
                              color: rate > 0.3 ? "var(--danger)" : undefined,
                            }}
                          >
                            {pct(rate)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {byChat.length > 0 && (
            <>
              <h2>Conversas mais caras (30d)</h2>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Conversa</th>
                      <th>Distribuição</th>
                      <th className="num">Chamadas</th>
                      <th className="num">Custo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byChat.map((c) => (
                      <tr key={c.chatJid}>
                        <td>{chatName(c.chatJid)}</td>
                        <td>
                          <div className="bar-track">
                            <div
                              className="bar"
                              style={{
                                width: `${(c.costUsd / maxChatCost) * 100}%`,
                              }}
                            />
                          </div>
                        </td>
                        <td className="num">{c.calls}</td>
                        <td className="num">{usd(c.costUsd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <h2>Últimas chamadas</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 70 }}>Hora</th>
                  <th style={{ width: 110 }}>Etapa</th>
                  <th className="num" style={{ width: 80 }}>Entrada</th>
                  <th className="num" style={{ width: 80 }}>Saída</th>
                  <th className="num" style={{ width: 80 }}>Latência</th>
                  <th className="num" style={{ width: 80 }}>Custo</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((r) => (
                  <tr key={r.id}>
                    <td className="mono faint">
                      {new Date(r.createdAt).toLocaleTimeString("pt-BR", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                    <td>{STAGE_LABEL[r.stage] ?? r.stage}</td>
                    <td className="num">{tokens(r.inputTokens)}</td>
                    <td className="num">{tokens(r.outputTokens)}</td>
                    <td className="num faint">{ms(r.latencyMs)}</td>
                    <td className="num">{usd(r.costUsd)}</td>
                    <td>
                      {r.ok ? (
                        <span className="badge badge-ok">ok</span>
                      ) : (
                        <span
                          className="badge badge-danger"
                          title={r.error ?? undefined}
                        >
                          {r.error?.slice(0, 40) ?? "erro"}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
