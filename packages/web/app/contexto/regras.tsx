"use client";

import { useState, useTransition } from "react";
import {
  createBlockAction,
  deleteBlockAction,
  updateBlockAction,
  updateSetting,
} from "@/lib/actions";

/**
 * As regras da barreira, editáveis.
 *
 * Ligada, cada regra impede que uma resposta contendo aquele dado seja
 * enfileirada — a conversa fica marcada para o Lucas responder. Todas começam
 * ligadas: afrouxar é decisão consciente, e o custo de um dado a mais na rua é
 * maior que o de uma conversa a mais para ler.
 *
 * Isto não é o prompt. O prompt pede; isto verifica o texto pronto e recusa.
 */

const EXPLICACAO: Record<string, string> = {
  "e-mail": "Qualquer endereço de e-mail na resposta.",
  CPF: "Onze dígitos no formato de CPF, com ou sem pontuação.",
  CNPJ: "Catorze dígitos no formato de CNPJ.",
  telefone: "Número com DDD, com ou sem +55.",
  CEP: "Oito dígitos no formato de CEP.",
  cartão: "Sequência de 13 a 16 dígitos — cartão de crédito.",
  "chave PIX": "Chave aleatória (UUID).",
  RG: "Documento precedido de “RG”.",
  endereço: "Logradouro com número: “rua tal, 123”.",
  "afirmação pessoal":
    "Frases como “eu trabalho com…”, “sou formado em…”, “meu pix é…”. É o que impede o agente de inventar quem você é.",
};

type Bloco = { id: number; label: string; terms: string[]; active: boolean };

export function Regras({
  tipos,
  bloqueados,
  customizados,
}: {
  tipos: readonly string[];
  bloqueados: string[];
  customizados: Bloco[];
}) {
  const [pending, start] = useTransition();
  const [rotulo, setRotulo] = useState("");
  const [termos, setTermos] = useState("");

  const alternar = (tipo: string) => {
    const atual = new Set(bloqueados);
    if (atual.has(tipo)) atual.delete(tipo);
    else atual.add(tipo);
    // A string vazia significa "todos" no banco; para gravar "nenhum" de
    // propósito é preciso um valor que não seja vazio.
    const valor = atual.size === 0 ? "!" : [...atual].join(",");
    start(() => void updateSetting("blocked_types", valor));
  };

  const liberados = tipos.filter((t) => !bloqueados.includes(t));

  return (
    <>
      <h2>O que o agente nunca escreve</h2>

      <div className="card">
        <div style={{ marginBottom: 10 }}>
          Se a resposta pronta contiver um destes, ela <strong>não é enviada</strong>.
          A conversa aparece em Hoje com o motivo, para você responder à mão.
        </div>

        {/* Uma linha por regra, com o estado escrito por extenso. Numa fileira de
            chips iguais não dá para saber se o cadeado quer dizer "está travado"
            ou "clique para travar" — e o custo de entender errado é um CPF na
            rua. */}
        <div className="regras">
          {tipos.map((t) => {
            const on = bloqueados.includes(t);
            return (
              <div key={t} className={on ? "regra" : "regra is-off"}>
                <button
                  className={on ? "btn-sm btn-ok" : "btn-sm btn-danger"}
                  disabled={pending}
                  onClick={() => alternar(t)}
                >
                  {on ? "bloqueado" : "liberado"}
                </button>
                <span className="regra-nome">{t}</span>
                <span className="faint regra-exp">{EXPLICACAO[t] ?? ""}</span>
              </div>
            );
          })}
        </div>
      </div>

      {liberados.length > 0 && (
        <div className="alert alert-warn">
          <strong>
            {liberados.length === 1
              ? "Uma regra está liberada."
              : `${liberados.length} regras estão liberadas.`}
          </strong>
          O agente pode escrever {liberados.join(", ")} numa mensagem que sai
          sozinha, sem você ver antes. Só deixe assim se for informação que você
          daria a qualquer um que perguntasse.
        </div>
      )}

      {/*
        * Os dez de cima cobrem formato — CPF tem cara de CPF. Estes cobrem
        * conteúdo: o nome de um cliente, a empresa, a cidade. Nada disso tem
        * formato reconhecível, só o Lucas sabe o que não pode ser dito.
        */}
      <h2>
        Meus bloqueios
        {customizados.length > 0 && (
          <span className="h2-num">{customizados.length}</span>
        )}
      </h2>

      {customizados.map((b) => (
        <BlocoLinha key={b.id} bloco={b} pending={pending} start={start} />
      ))}

      <div className="card">
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          <input
            type="text"
            value={rotulo}
            onChange={(e) => setRotulo(e.target.value)}
            placeholder="Nome do bloqueio — ex: cliente X"
            style={{ flex: "1 1 200px" }}
          />
          <input
            type="text"
            value={termos}
            onChange={(e) => setTermos(e.target.value)}
            placeholder="Termos separados por vírgula — ex: Acme, Acme Ltda"
            style={{ flex: "2 1 280px" }}
          />
          <button
            disabled={pending || rotulo.trim() === "" || termos.trim() === ""}
            onClick={() =>
              start(async () => {
                await createBlockAction(rotulo, termos);
                setRotulo("");
                setTermos("");
              })
            }
          >
            Adicionar
          </button>
        </div>
        <div className="faint" style={{ marginTop: 6 }}>
          Casa sem acento e sem diferenciar maiúscula. Termos com menos de três
          letras são ignorados — casariam em quase tudo.
        </div>
      </div>
    </>
  );
}

function BlocoLinha({
  bloco,
  pending,
  start,
}: {
  bloco: Bloco;
  pending: boolean;
  start: (fn: () => void) => void;
}) {
  const [termos, setTermos] = useState(bloco.terms.join(", "));
  const mudou = termos.trim() !== bloco.terms.join(", ");

  return (
    <div className="card" style={{ opacity: bloco.active ? 1 : 0.55 }}>
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <strong style={{ flex: "0 0 auto" }}>{bloco.label}</strong>
        <input
          type="text"
          value={termos}
          onChange={(e) => setTermos(e.target.value)}
          style={{ flex: "1 1 240px" }}
        />
        {mudou && (
          <button
            className="btn-sm btn-ok"
            disabled={pending}
            onClick={() =>
              start(() => void updateBlockAction(bloco.id, { terms: termos }))
            }
          >
            salvar
          </button>
        )}
        <button
          className={bloco.active ? "btn-ok btn-sm" : "btn-sm"}
          disabled={pending}
          onClick={() =>
            start(() => void updateBlockAction(bloco.id, { active: !bloco.active }))
          }
        >
          {bloco.active ? "🔒 ativo" : "desligado"}
        </button>
        <button
          className="btn-sm btn-danger"
          disabled={pending}
          onClick={() => {
            if (!window.confirm(`Apagar o bloqueio “${bloco.label}”?`)) return;
            start(() => void deleteBlockAction(bloco.id));
          }}
        >
          apagar
        </button>
      </div>
    </div>
  );
}
