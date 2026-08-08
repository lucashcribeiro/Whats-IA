"use client";

import { useTransition } from "react";
import Link from "next/link";
import { reopenPromiseAction, resolvePromiseAction } from "@/lib/actions";

/**
 * As pendências que o agente assumiu escrevendo como o Lucas.
 *
 * Agrupadas por conversa porque é assim que a dívida existe: o Thiago não está
 * esperando cinco coisas, está esperando o Lucas. Cinco cards separados com o
 * mesmo nome no topo fazem parecer cinco assuntos quando é um só — e escondem
 * justamente o que a lista tem de mais revelador, que é o agente ter prometido
 * a mesma coisa quatro vezes para a mesma pessoa.
 */

export type ItemPromessa = {
  id: number;
  chatJid: string;
  chatName: string;
  what: string;
  dueAt: string | null;
  createdAt: string;
  draft: string | null;
  vencida: boolean;
};

function prazo(iso: string | null, vencida: boolean): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";

  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);
  const dia = new Date(d);
  dia.setHours(0, 0, 0, 0);
  const dif = Math.round((dia.getTime() - hoje.getTime()) / 86_400_000);

  if (vencida) return dif === 0 ? "hoje" : `${-dif}d atrás`;
  if (dif === 0) return "hoje";
  if (dif === 1) return "amanhã";
  return `${dif}d`;
}

export function Promessas({
  itens,
  fechadas,
}: {
  itens: ItemPromessa[];
  /** Fechadas nos últimos minutos, para desfazer um clique errado. */
  fechadas: {
    id: number;
    what: string;
    chatName: string;
    status: string;
    resolvedAt: string | null;
  }[];
}) {
  const [pending, start] = useTransition();

  const fechar = (id: number, status: "cumprida" | "dispensada", oque: string) => {
    // Confirmação antes de tirar da lista: alguém do outro lado está esperando,
    // e um clique errado apagava a única lembrança disso da tela.
    const verbo = status === "cumprida" ? "Marcar como cumprida" : "Dispensar";
    if (!window.confirm(`${verbo}?\n\n${oque}`)) return;
    start(() => void resolvePromiseAction(id, status));
  };

  const reabrir = (id: number) => start(() => void reopenPromiseAction(id));

  // Preserva a ordem que veio do banco — vencidas primeiro, e a conversa com a
  // pendência mais urgente sobe junto com ela.
  const porConversa = new Map<string, ItemPromessa[]>();
  for (const p of itens) {
    const lista = porConversa.get(p.chatJid);
    if (lista) lista.push(p);
    else porConversa.set(p.chatJid, [p]);
  }

  return (
    <>
      {[...porConversa.entries()].map(([jid, lista]) => {
        const atrasadas = lista.filter((p) => p.vencida).length;
        return (
          <div key={jid} className={atrasadas > 0 ? "prom is-late" : "prom"}>
            <div className="prom-head">
              <Link href={`/chats/${encodeURIComponent(jid)}`}>
                <strong>{lista[0]!.chatName}</strong>
              </Link>
              {lista.length > 1 && (
                <span
                  className="badge"
                  title="O agente assumiu vários compromissos nesta conversa sem que nenhum fosse cumprido."
                >
                  {lista.length} pendências
                </span>
              )}
              {atrasadas > 0 && (
                <span className="badge badge-danger">{atrasadas} atrasada{atrasadas > 1 ? "s" : ""}</span>
              )}
            </div>

            <ul className="prom-lista">
              {lista.map((p) => (
                <li
                  key={p.id}
                  className={p.vencida ? "prom-item is-late" : "prom-item"}
                  // A frase original é o que a pessoa leu; o tom dela diz quanto
                  // ela está esperando. Cabe aqui sem ocupar uma linha própria.
                  title={p.draft ? `Você escreveu: “${p.draft}”` : undefined}
                >
                  <span className="prom-what">{p.what}</span>
                  {p.dueAt && (
                    <span className={p.vencida ? "prom-prazo is-late" : "prom-prazo"}>
                      {prazo(p.dueAt, p.vencida)}
                    </span>
                  )}
                  <span className="prom-acoes">
                    <button
                      className="btn-sm btn-ok"
                      disabled={pending}
                      onClick={() => fechar(p.id, "cumprida", p.what)}
                      title="Já fiz — tira da lista"
                    >
                      cumpri
                    </button>
                    <button
                      className="btn-sm"
                      disabled={pending}
                      onClick={() => fechar(p.id, "dispensada", p.what)}
                      title="Não vou fazer, ou não era promessa de verdade"
                    >
                      deixa
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}

      {/*
        * O histórico do que já foi fechado, recolhido.
        *
        * Fica aqui e não numa faixa solta acima porque não é ação do dia: é
        * consulta. E é o único lugar que responde "o que eu já resolvi" — e
        * permite devolver à lista o que foi fechado por engano.
        */}
      {fechadas.length > 0 && (
        <details className="prom-hist">
          <summary>
            Já resolvidas <span className="h2-num">{fechadas.length}</span>
          </summary>
          <ul className="prom-lista">
            {fechadas.map((f) => (
              <li key={f.id} className="prom-item">
                <span className="prom-what">
                  <span className="dim">{f.chatName}</span> · {f.what}
                </span>
                <span className={f.status === "cumprida" ? "badge badge-ok" : "badge"}>
                  {f.status}
                </span>
                {f.resolvedAt && (
                  <span className="prom-prazo">
                    {new Date(f.resolvedAt).toLocaleString("pt-BR", {
                      day: "2-digit",
                      month: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                )}
                <span className="prom-acoes">
                  <button
                    className="btn-sm"
                    disabled={pending}
                    onClick={() => reabrir(f.id)}
                    title="Devolver à lista de pendências"
                  >
                    ↩ reabrir
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
