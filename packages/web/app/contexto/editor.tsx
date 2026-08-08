"use client";

import { useState, useTransition } from "react";
import {
  createKnowledgeAction,
  deleteKnowledgeAction,
  setKnowledgeChatsAction,
  updateKnowledgeAction,
} from "@/lib/actions";

/**
 * Editor do contexto que o agente pode usar.
 *
 * Cada item é um assunto: um projeto, um serviço, uma regra de atendimento.
 * Separado assim, e não num texto único, porque desligar um projeto que acabou
 * não deveria exigir reescrever tudo.
 */

type Item = {
  id: number;
  title: string;
  body: string;
  active: boolean;
  scope: "todas" | "selecionadas";
  chats: string[];
};

type Conversa = { jid: string; name: string };

const EXEMPLOS = [
  {
    title: "O que eu faço",
    body: "Desenvolvo sistemas sob medida e automações com IA. Atendo empresas que já têm um time de tecnologia e precisam de alguém para acelerar um projeto específico.",
  },
  {
    title: "Como funciona o atendimento",
    body: "Primeira conversa é gratuita, 30 minutos, para entender o problema. Depois disso mando uma proposta com escopo e prazo. Não trabalho por hora — sempre por entrega.",
  },
  {
    title: "O que eu não atendo",
    body: "Não faço manutenção de sistema legado que eu não construí, nem projeto sem escopo definido.",
  },
];

export function ContextEditor({
  itens,
  conversas,
}: {
  itens: Item[];
  conversas: Conversa[];
}) {
  const [pending, start] = useTransition();
  const [novoTitulo, setNovoTitulo] = useState("");
  const [novoCorpo, setNovoCorpo] = useState("");

  const criar = () => {
    if (novoTitulo.trim() === "" || novoCorpo.trim() === "") return;
    start(async () => {
      await createKnowledgeAction(novoTitulo, novoCorpo);
      setNovoTitulo("");
      setNovoCorpo("");
    });
  };

  return (
    <>
      <h2>
        Assuntos
        {itens.length > 0 && <span className="h2-num">{itens.length}</span>}
      </h2>

      {itens.length === 0 ? (
        <div className="card empty">
          Nada ainda. Sem contexto, o agente responde “o Lucas te explica melhor”
          quando perguntam sobre trabalho — que é melhor do que inventar, mas
          pior do que responder.
        </div>
      ) : (
        itens.map((i) => (
          <Linha key={i.id} item={i} conversas={conversas} pending={pending} start={start} />
        ))
      )}

      <h2>Adicionar</h2>
      <div className="card">
        <input
          type="text"
          value={novoTitulo}
          onChange={(e) => setNovoTitulo(e.target.value)}
          placeholder="Assunto — ex: Como funciona o atendimento"
          style={{ width: "100%", marginBottom: 8 }}
        />
        <textarea
          value={novoCorpo}
          onChange={(e) => setNovoCorpo(e.target.value)}
          placeholder="O que o agente deve saber sobre isso…"
          rows={4}
          style={{ width: "100%", marginBottom: 8 }}
        />
        <div className="row" style={{ justifyContent: "space-between" }}>
          <span className="faint">
            Escreva como você explicaria a um cliente novo.
          </span>
          <button
            disabled={pending || novoTitulo.trim() === "" || novoCorpo.trim() === ""}
            onClick={criar}
          >
            {pending ? "…" : "Adicionar"}
          </button>
        </div>
      </div>

      {itens.length === 0 && (
        <>
          <h2>Exemplos</h2>
          <div className="card">
            <div className="faint" style={{ marginBottom: 8 }}>
              Clique para usar como ponto de partida.
            </div>
            {EXEMPLOS.map((e) => (
              <button
                key={e.title}
                className="btn-sm"
                style={{ marginRight: 5, marginBottom: 5 }}
                disabled={pending}
                onClick={() => {
                  setNovoTitulo(e.title);
                  setNovoCorpo(e.body);
                }}
              >
                {e.title}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function Linha({
  item,
  conversas,
  pending,
  start,
}: {
  item: Item;
  conversas: Conversa[];
  pending: boolean;
  start: (fn: () => void) => void;
}) {
  const [corpo, setCorpo] = useState(item.body);
  const [busca, setBusca] = useState("");
  const mudou = corpo.trim() !== item.body.trim();

  const alternarChat = (jid: string) => {
    const atual = new Set(item.chats);
    if (atual.has(jid)) atual.delete(jid);
    else atual.add(jid);
    start(() => void setKnowledgeChatsAction(item.id, [...atual]));
  };

  const filtradas = busca.trim()
    ? conversas.filter((c) => c.name.toLowerCase().includes(busca.toLowerCase()))
    : conversas.slice(0, 8);

  return (
    <div className={item.active ? "card assunto" : "card assunto is-off"}>
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
        <strong>{item.title}</strong>
        <div className="row" style={{ gap: 5 }}>
          {/* Um catálogo de serviços não deve ir para toda conversa: o cliente
              precisa dele, a namorada não. O escopo é por assunto, e não uma
              chave geral, porque "o que eu faço" pode valer para todos enquanto
              a tabela de preços vale para três pessoas. */}
          <select
            value={item.scope}
            disabled={pending}
            onChange={(e) =>
              start(() =>
                void updateKnowledgeAction(item.id, {
                  scope: e.target.value as Item["scope"],
                }),
              )
            }
            title="Em quais conversas este assunto pode ser usado"
          >
            <option value="todas">todas as conversas</option>
            <option value="selecionadas">só as que eu escolher</option>
          </select>
          {/* Mesmo estado escrito por extenso das regras de bloqueio: "em uso"
              sozinho não deixa claro que é um botão nem o que acontece ao
              clicar. */}
          <button
            className={item.active ? "btn-ok btn-sm" : "btn-sm"}
            disabled={pending}
            onClick={() =>
              start(() => void updateKnowledgeAction(item.id, { active: !item.active }))
            }
            title={
              item.active
                ? "Clique para desligar — o texto fica guardado, fora das respostas"
                : "Clique para voltar a usar nas respostas"
            }
          >
            {item.active ? "em uso" : "desligado"}
          </button>

          {/* Apagar só aparece depois de desligar. O caminho natural para parar
              de usar um assunto é o toggle, que não perde o texto; apagar é para
              quem já decidiu que nunca mais vai precisar dele. */}
          {!item.active && (
            <button
              className="btn-sm btn-danger"
              disabled={pending}
              onClick={() => {
                if (!window.confirm(`Apagar “${item.title}” de vez?\n\nDesligado ele já não é usado — apagar só faz sentido se você não quiser mais o texto.`)) return;
                start(() => void deleteKnowledgeAction(item.id));
              }}
            >
              apagar
            </button>
          )}
        </div>
      </div>

      <textarea
        value={corpo}
        onChange={(e) => setCorpo(e.target.value)}
        rows={3}
        style={{ width: "100%" }}
      />
      {mudou && (
        <button
          className="btn-sm btn-ok"
          style={{ marginTop: 6 }}
          disabled={pending}
          onClick={() => start(() => void updateKnowledgeAction(item.id, { body: corpo }))}
        >
          Salvar
        </button>
      )}

      {item.scope === "selecionadas" && (
        <div style={{ marginTop: 8 }}>
          <div className="faint" style={{ marginBottom: 5 }}>
            {item.chats.length === 0
              ? "Nenhuma conversa escolhida — este assunto não está sendo usado em lugar nenhum."
              : `Em uso em ${item.chats.length} conversa${item.chats.length > 1 ? "s" : ""}.`}
          </div>
          <input
            type="text"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar conversa…"
            style={{ width: "100%", marginBottom: 6 }}
          />
          <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
            {[...conversas.filter((c) => item.chats.includes(c.jid)), ...filtradas]
              // A conversa já escolhida aparece primeiro e não repete.
              .filter((c, i, arr) => arr.findIndex((o) => o.jid === c.jid) === i)
              .map((c) => {
                const on = item.chats.includes(c.jid);
                return (
                  <button
                    key={c.jid}
                    className={on ? "btn-sm btn-ok" : "btn-sm"}
                    disabled={pending}
                    onClick={() => alternarChat(c.jid)}
                  >
                    {on ? "✓ " : ""}
                    {c.name}
                  </button>
                );
              })}
          </div>
        </div>
      )}
    </div>
  );
}
