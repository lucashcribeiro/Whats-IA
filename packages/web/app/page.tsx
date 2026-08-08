import Link from "next/link";
import { readChat } from "@zelo/core/bridge";
import { Aviso, Avisos } from "./avisos";
import { resolveName } from "@zelo/core/contacts";
import { getSettings, listPendingDrafts, listTriage, today } from "@zelo/core/store";
import { qualityStats, usageByModel } from "@zelo/core/usage";
import { listCategories } from "@zelo/core/categories";
import { zelo, bridge } from "@/lib/db";
import { categoryClass, timeAgo } from "@/lib/format";
import { PendingDraft } from "./pending-draft";
import { Promessas } from "./promessas";
import { TokensHoje } from "./tokens-hoje";
import { isOverdue, listOpenPromises, resolvedPromises } from "@zelo/core/promises";

export const dynamic = "force-dynamic";

export default function Hoje() {
  const db = zelo();
  const bridgeDb = bridge();
  const settings = getSettings(db);

  const triage = listTriage(db, today());
  const pending = listPendingDrafts(db);

  // As etiquetas são editáveis, então o rótulo vem do banco e o "não mostrar"
  // vem da flag, não de um slug escrito aqui: renomear "ignorável" pelo painel
  // não pode fazer as conversas silenciosas reaparecerem nesta lista.
  // Consumo do dia, quebrado por modelo. Fica no topo porque é a pergunta que
  // se faz ao abrir a tela quando há mais de um provedor pagando a conta.
  const consumoHoje = usageByModel(db, today());

  const categorias = listCategories(db);
  const rotulos = new Map(categorias.map((c) => [c.slug, c.label]));
  const rotulo = (slug: string): string => rotulos.get(slug) ?? slug;
  const silenciosas = new Set(
    categorias.filter((c) => c.silent).map((c) => c.slug),
  );

  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const quality = qualityStats(db, startOfDay.toISOString());

  const chatName = (jid: string): string => {
    const chat = bridgeDb ? readChat(bridgeDb, jid) : null;
    return resolveName(jid, chat?.name);
  };

  // Pendências que o agente assumiu no seu nome — o outro lado está esperando.
  const promessas = listOpenPromises(db).map((p) => ({
    id: p.id,
    chatJid: p.chatJid,
    chatName: chatName(p.chatJid),
    what: p.what,
    dueAt: p.dueAt,
    createdAt: p.createdAt,
    draft: p.draft,
    vencida: isOverdue(p),
  }));
  const vencidas = promessas.filter((p) => p.vencida).length;
  // O histórico do que já foi resolvido, para consulta e para desfazer engano.
  const fechadasAgora = resolvedPromises(db, 40).map((p) => ({
    id: p.id,
    what: p.what,
    chatName: chatName(p.chatJid),
    status: p.status,
    resolvedAt: p.resolvedAt,
  }));

  const needsYou = triage.filter((t) => t.needsYou);
  const rest = triage.filter((t) => !t.needsYou && !silenciosas.has(t.category));

  return (
    <>
      <h1>Hoje</h1>

      <TokensHoje porModelo={consumoHoje} />
      {/*
        * Os números do dia moram aqui e nos títulos das seções.
        *
        * Antes eram quatro caixas de contagem no topo — e metade delas repetia
        * o que estava logo abaixo: "2 precisam de você" sobre uma seção com
        * dois cards, "10 triadas" sobre a lista das mesmas conversas. Sobrou o
        * que não aparece em nenhum outro lugar: quantas o agente respondeu e o
        * que ainda não saiu.
        */}
      <p className="subtitle">
        {new Date().toLocaleDateString("pt-BR", {
          weekday: "long",
          day: "numeric",
          month: "long",
        })}
        <span className="sep">·</span>
        <span title="Mensagens que o agente enviou hoje.">
          <b>{quality.sent}</b> respondidas
        </span>
        <span className="sep">·</span>
        <span title="Rascunhos escritos que ainda não saíram.">
          {pending.length === 0 ? (
            "fila vazia"
          ) : (
            <>
              <b>{pending.length}</b> na fila
            </>
          )}
        </span>
      </p>

      {settings.killSwitch && (
        <Avisos>
          <Aviso
            tom="danger"
            detalhe={
              "Nada está sendo classificado nem enviado. " +
              (pending.length > 0
                ? `Ainda há ${pending.length} rascunho${pending.length > 1 ? "s" : ""} na fila — o daemon vai cancelá-${pending.length > 1 ? "los" : "lo"} na próxima rodada, e o envio é bloqueado antes de cada mensagem sair. Se o daemon não estiver rodando, cancele manualmente em Fila.`
                : "A fila está vazia.")
            }
          >
            kill switch ativo
          </Aviso>
        </Avisos>
      )}

      {/*
        * O bridge desconectado continua sendo bloco, e não badge: o texto traz
        * dois comandos de terminal que o Lucas precisa copiar, e não se
        * seleciona texto de tooltip. Sem bridge a página está vazia de qualquer
        * forma — o espaço não faz falta a nada.
        */}
      {!bridgeDb && (
        <div className="alert alert-warn">
          <strong>O bridge do WhatsApp ainda não foi conectado.</strong>
          Rode <code>cd Zelo/whatsapp-bridge &amp;&amp; go run main.go</code> e escaneie o QR
          code. Depois pare o bridge e rode <code>pnpm db:wal</code>.
        </div>
      )}

      {pending.length > 0 && (
        <>
          <h2>
            Na fila
            {settings.sendingEnabled ? (
              <span className="badge badge-warn" style={{ marginLeft: 8 }}>
                envia em {settings.sendDelaySeconds}s
              </span>
            ) : (
              <span className="badge" style={{ marginLeft: 8 }}>
                envio desligado — não vai sair
              </span>
            )}
          </h2>
          {pending.map((draft) => (
            <PendingDraft
              key={draft.id}
              id={draft.id}
              chatName={chatName(draft.chatJid)}
              draft={draft.draft}
              confidence={draft.confidence}
              reasoning={draft.reasoning}
              scheduledAt={draft.scheduledAt}
              sendingEnabled={settings.sendingEnabled}
            />
          ))}
        </>
      )}

      {(promessas.length > 0 || fechadasAgora.length > 0) && (
        <>
          {/*
            * Vem antes de "Precisam de você" de propósito: ali estão pedidos que
            * chegaram, aqui está o que já foi prometido em seu nome e alguém
            * está esperando. A segunda dívida é mais antiga que a primeira.
            */}
          <h2>
            Pendências
            <span className={vencidas > 0 ? "h2-num is-late" : "h2-num"}>
              {promessas.length}
            </span>
          </h2>
          <Promessas itens={promessas} fechadas={fechadasAgora} />
        </>
      )}

      <h2>
        Precisam de você
        {needsYou.length > 0 && <span className="h2-num">{needsYou.length}</span>}
      </h2>
      {needsYou.length === 0 ? (
        <div className="card empty">Nada pendente da sua parte.</div>
      ) : (
        needsYou.map((t) => (
          // O badge fica colado no nome que ele qualifica. Jogado na borda
          // direita de um card largo, "urgente" ficava a mais de mil pixels
          // de "Cristiane" — o olho não junta as duas coisas.
          // Um item aqui existe para ser aberto — deixá-lo inerte obriga a
          // procurar a mesma pessoa em Conversas para fazer o que a página
          // acabou de pedir.
          <Link
            className="pend"
            key={t.chatJid}
            href={`/chats/${encodeURIComponent(t.chatJid)}`}
          >
            <div className="pend-head">
              <strong>{chatName(t.chatJid)}</strong>
              <span className={categoryClass(t.category)}>
                {rotulo(t.category)}
              </span>
              <span className="faint pend-when">{timeAgo(t.updatedAt)} atrás</span>
            </div>
            <div className="dim pend-sum">{t.summary}</div>
          </Link>
        ))
      )}

      <h2>
        Resto do dia
        {rest.length > 0 && <span className="h2-num">{rest.length}</span>}
      </h2>
      {rest.length === 0 ? (
        <div className="card empty">
          {triage.length === 0
            ? "Nenhuma conversa triada ainda. O daemon está rodando?"
            : "Só conversas ignoráveis."}
        </div>
      ) : (
        <div className="table-wrap table-livre">
          <table>
            <thead>
              <tr>
                <th style={{ width: 170 }}>Conversa</th>
                <th style={{ width: 140 }}>Categoria</th>
                <th>Resumo</th>
                <th className="num" style={{ width: 70 }}>Quando</th>
              </tr>
            </thead>
            <tbody>
              {rest.map((t) => (
                <tr key={t.chatJid}>
                  <td>
                    <Link href={`/chats/${encodeURIComponent(t.chatJid)}`}>
                      {chatName(t.chatJid)}
                    </Link>
                  </td>
                  <td>
                    <span className={categoryClass(t.category)}>
                      {rotulo(t.category)}
                    </span>
                  </td>
                  <td className="dim">{t.summary}</td>
                  <td className="num faint">{timeAgo(t.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
