import { readChat } from "@zelo/core/bridge";
import { resolveName } from "@zelo/core/contacts";
import { getSettings, listOutboxDoDia } from "@zelo/core/store";
import { zelo, bridge } from "@/lib/db";
import { clock, pct, timeAgo } from "@/lib/format";
import { CancelAll } from "./cancel-all";
import { Aviso, Avisos } from "../avisos";

export const dynamic = "force-dynamic";

const STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: "na fila", cls: "badge badge-warn" },
  sent: { label: "enviado", cls: "badge badge-ok" },
  cancelled: { label: "cancelado", cls: "badge" },
  failed: { label: "falhou", cls: "badge badge-danger" },
};

export default function Outbox() {
  const db = zelo();
  const bridgeDb = bridge();
  const settings = getSettings(db);
  // O dia inteiro vem sempre; o teto vale só para o histórico anterior.
  const { hoje, antes } = listOutboxDoDia(db, 100);
  const entries = [...hoje, ...antes];

  const chatName = (jid: string): string => {
    const chat = bridgeDb ? readChat(bridgeDb, jid) : null;
    return resolveName(jid, chat?.name);
  };

  const pendingCount = entries.filter((e) => e.status === "pending").length;
  const failed = entries.filter((e) => e.status === "failed");

  return (
    // A fila cresce o dia todo. Sem altura fixa a página inteira virava um
    // rolo de várias telas; agora só a tabela rola, e o cabeçalho fica.
    <div className="fill-height outbox-fill">
      <h1>Fila</h1>
      <p className="subtitle">
        Tudo que o agente redigiu — enviado, cancelado ou aguardando. Nada é
        apagado daqui.
      </p>

      {(!settings.sendingEnabled || failed.length > 0) && (
        <Avisos>
          {!settings.sendingEnabled && (
            <Aviso detalhe="Os rascunhos são gerados e ficam aqui para você avaliar, mas não saem. Ligue em Conversas quando estiver pronto.">
              envio desligado
            </Aviso>
          )}
          {failed.length > 0 && (
            <Aviso
              tom="danger"
              detalhe={`A causa mais comum é o bridge estar fora do ar. Erro mais recente: ${failed[0]?.error?.slice(0, 200) ?? "—"}`}
            >
              {failed.length} envio{failed.length > 1 ? "s" : ""} falhou
            </Aviso>
          )}
        </Avisos>
      )}

      {pendingCount > 0 && (
        <div className="row" style={{ marginBottom: 14 }}>
          <CancelAll count={pendingCount} />
        </div>
      )}

      {entries.length === 0 ? (
        <div className="card empty">
          Nenhum rascunho ainda. O daemon gera conforme as mensagens chegam.
        </div>
      ) : (
        <div className="table-wrap table-fill">
          <table>
            <thead>
              <tr>
                <th style={{ width: 130 }}>Conversa</th>
                <th style={{ width: 90 }}>Estado</th>
                <th>Mensagem</th>
                <th className="num" style={{ width: 70 }}>Conf.</th>
                <th className="num" style={{ width: 80 }}>Quando</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e, i) => (
                <tr
                  key={e.id}
                  // Onde o dia de hoje acaba e o histórico começa, para o
                  // Lucas não confundir mensagem de ontem com de agora.
                  className={i === hoje.length && hoje.length > 0 ? "linha-corte" : undefined}
                >
                  <td>{chatName(e.chatJid)}</td>
                  <td>
                    <span className={STATUS[e.status]?.cls ?? "badge"}>
                      {STATUS[e.status]?.label ?? e.status}
                    </span>
                  </td>
                  <td>
                    <div style={{ whiteSpace: "pre-wrap" }}>{e.draft}</div>
                    {e.error && (
                      <div
                        className="faint"
                        style={{ marginTop: 3, color: "var(--danger)" }}
                      >
                        {e.error.slice(0, 200)}
                      </div>
                    )}
                    {e.reasoning && !e.error && (
                      <div className="faint" style={{ marginTop: 3 }}>
                        {e.reasoning}
                      </div>
                    )}
                  </td>
                  <td className="num">
                    {e.confidence == null ? "—" : pct(e.confidence)}
                  </td>
                  <td className="num faint" title={e.createdAt}>
                    {e.status === "sent" && e.sentAt
                      ? clock(e.sentAt)
                      : timeAgo(e.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
