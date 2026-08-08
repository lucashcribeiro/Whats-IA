import { listKnowledge } from "@zelo/core/knowledge";
import { listChats } from "@zelo/core/bridge";
import { resolveName } from "@zelo/core/contacts";
import { zelo, bridge } from "@/lib/db";
import { TIPOS } from "@zelo/core/redact";
import { blockedTypes } from "@zelo/core/store";
import { listBlocks } from "@zelo/core/blocks";
import { ContextEditor } from "./editor";
import { Regras } from "./regras";

export const dynamic = "force-dynamic";

export default function Contexto() {
  const itens = listKnowledge(zelo());
  const bridgeDb = bridge();
  // As mais recentes bastam: um catálogo se vincula a quem está conversando
  // agora, não a alguém de dois anos atrás.
  const conversas = bridgeDb
    ? listChats(bridgeDb, 120).map((c) => ({
        jid: c.jid,
        name: resolveName(c.jid, c.name),
      }))
    : [];
  const ativos = itens.filter((i) => i.active).length;

  return (
    <>
      <h1>Contexto</h1>
      <p className="subtitle">
        O que o agente pode contar quando perguntam sobre seu trabalho.
        {ativos > 0 && (
          <>
            <span className="sep">·</span>
            <b>{ativos}</b> em uso
          </>
        )}
      </p>

      {/*
        * A distinção que define esta página, dita antes de o Lucas escrever a
        * primeira linha: aqui entra o que ele vende, atende ou constrói — não
        * quem ele é. A barreira de dados pessoais roda por cima de qualquer
        * resposta e barra e-mail, telefone ou CPF mesmo vindos daqui.
        */}
      <div className="alert alert-info">
        <strong>Sobre o trabalho, nunca sobre você.</strong>
        Descreva projetos, serviços, como funciona um atendimento, o que você
        atende e o que não atende. Nada de dado pessoal: e-mail, telefone, CPF,
        PIX e endereço continuam bloqueados na saída, mesmo que apareçam aqui.
      </div>

      <ContextEditor itens={itens} conversas={conversas} />

      <Regras
        tipos={TIPOS}
        bloqueados={blockedTypes(zelo(), TIPOS)}
        customizados={listBlocks(zelo())}
      />
    </>
  );
}
