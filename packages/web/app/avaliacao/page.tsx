import {
  approvalRate,
  latestEvalRunId,
  listEvalResults,
  listEvalRuns,
} from "@zelo/core/eval";
import { zelo } from "@/lib/db";
import { categoryClass, pct } from "@/lib/format";
import { listCategories } from "@zelo/core/categories";
import { Judge } from "./judge";
import { Aviso, Avisos } from "../avisos";

export const dynamic = "force-dynamic";

/** Piso definido no plano para habilitar o envio automático. */
const THRESHOLD = 0.8;

export default async function Avaliacao({
  searchParams,
}: {
  searchParams: Promise<{ run?: string }>;
}) {
  const db = zelo();
  // O rótulo da etiqueta vem do banco: elas são editáveis, e um mapa fixo aqui
  // mostraria o nome antigo depois de renomear.
  const rotulo = (slug: string): string =>
    listCategories(db).find((c) => c.slug === slug)?.label ?? slug;

  const params = await searchParams;

  const runs = listEvalRuns(db, 20);
  const runId = params.run ?? latestEvalRunId(db);
  const results = runId ? listEvalResults(db, runId) : [];
  const current = runs.find((r) => r.runId === runId);

  const rate = current ? approvalRate(current) : 0;
  const pendingCount = results.filter((r) => r.verdict === "pendente").length;

  return (
    <>
      <h1>Avaliação</h1>
      <p className="subtitle">
        Rascunhos gerados contra conversas reais do seu histórico. Nada foi
        enviado — julgue como se estivesse prestes a mandar.
      </p>

      {runs.length === 0 ? (
        <div className="card">
          <strong>Nenhuma rodada ainda.</strong>
          <p className="dim" style={{ marginTop: 6, marginBottom: 0 }}>
            Rode <code>pnpm eval 20</code> no terminal. O agente vai redigir uma
            resposta para 20 conversas suas e trazer aqui para julgamento.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-4">
            <div className="stat">
              <div
                className="stat-value"
                style={{
                  color:
                    current && current.judged > 0
                      ? rate >= THRESHOLD
                        ? "var(--ok)"
                        : "var(--warn)"
                      : undefined,
                }}
              >
                {current && current.judged > 0 ? pct(rate) : "—"}
              </div>
              <div className="stat-label">taxa de aprovação</div>
              <div className="stat-note">
                {current?.judged ?? 0} de {current?.total ?? 0} julgados
              </div>
            </div>
            <div className="stat">
              <div className="stat-value">{current?.wouldSend ?? 0}</div>
              <div className="stat-label">você enviaria</div>
            </div>
            <div className="stat">
              <div className="stat-value">
                {(current?.judged ?? 0) - (current?.wouldSend ?? 0)}
              </div>
              <div className="stat-label">você não enviaria</div>
            </div>
            <div className="stat">
              <div className="stat-value">{pendingCount}</div>
              <div className="stat-label">faltam julgar</div>
            </div>
          </div>

          {current && current.judged >= 5 && (
            <Avisos>
              <Aviso
                tom={rate >= THRESHOLD ? "ok" : "warn"}
                detalhe={
                  rate >= THRESHOLD
                    ? "O agente está pronto para o envio automático — ligue em Conversas, começando por um chat só."
                    : "Ajuste o prompt do classificador ou regenere o perfil de tom com `pnpm style` antes de ligar o envio. Repetir a avaliação depois mostra se melhorou."
                }
              >
                {rate >= THRESHOLD ? "acima" : "abaixo"} do piso de {pct(THRESHOLD)}
              </Aviso>
            </Avisos>
          )}

          {runs.length > 1 && (
            <>
              <h2>Rodadas</h2>
              <div className="table-wrap" style={{ marginBottom: 10 }}>
                <table>
                  <thead>
                    <tr>
                      <th>Rodada</th>
                      <th className="num">Total</th>
                      <th className="num">Julgados</th>
                      <th className="num">Aprovação</th>
                      <th style={{ width: 60 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {runs.map((run) => (
                      <tr key={run.runId}>
                        <td className="mono">
                          {new Date(run.createdAt).toLocaleString("pt-BR", {
                            day: "2-digit",
                            month: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </td>
                        <td className="num">{run.total}</td>
                        <td className="num">{run.judged}</td>
                        <td className="num">
                          {run.judged === 0 ? "—" : pct(approvalRate(run))}
                        </td>
                        <td>
                          {run.runId === runId ? (
                            <span className="badge badge-accent">atual</span>
                          ) : (
                            <a href={`/avaliacao?run=${run.runId}`}>ver</a>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <h2>Rascunhos</h2>
          {results.map((r) => (
            <div className="card" key={r.id}>
              <div className="spread" style={{ marginBottom: 8 }}>
                <div className="row">
                  <strong>{r.chatName}</strong>
                  {r.category && (
                    <span className={categoryClass(r.category)}>
                      {rotulo(r.category)}
                    </span>
                  )}
                  {r.confidence != null && (
                    <span className="badge">
                      confiança {pct(r.confidence)}
                    </span>
                  )}
                </div>
                <Judge id={r.id} verdict={r.verdict} />
              </div>

              <details style={{ marginBottom: 8 }}>
                <summary
                  className="faint"
                  style={{ cursor: "pointer", marginBottom: 6 }}
                >
                  ver a conversa
                </summary>
                <div className="convo">{r.conversation}</div>
              </details>

              {r.reply === "" ? (
                <div className="faint">
                  (o agente decidiu não responder nada)
                </div>
              ) : (
                <div className="msg">{r.reply}</div>
              )}

              {r.reasoning && (
                <div className="faint" style={{ marginTop: 7 }}>
                  {r.reasoning}
                </div>
              )}
            </div>
          ))}
        </>
      )}
    </>
  );
}
