"use client";

import { useState, useTransition } from "react";
import {
  deleteAgentAction,
  makeDefaultAgent,
  updateAgentAction,
} from "@/lib/actions";

export type SpeaksAs = "lucas" | "persona";

/**
 * As regras que nenhum agente desliga.
 *
 * Ficam à vista, com o motivo ao lado, porque a tela deixa editar quase tudo o
 * mais — e sem esta lista o Lucas não teria como saber o que continua de pé.
 */
const TRAVADAS: { regra: string; porque: string }[] = [
  {
    regra: "O Lucas é anônimo",
    porque:
      "e-mail, telefone, CPF, PIX, endereço, onde trabalha, o que faz. Vale mesmo para uma persona que sabe a resposta.",
  },
  {
    regra: "Cada conversa é isolada",
    porque:
      "nada dito numa conversa aparece em outra, nem nomes de terceiros.",
  },
  {
    regra: "Não inventar fatos",
    porque: "compromisso, valor ou prazo que não está na conversa não é afirmado.",
  },
  {
    regra: "Filtro de saída",
    porque:
      "toda mensagem passa por uma verificação determinística antes de sair. O que casar ali não é enviado, seja qual for a instrução.",
  },
];

export function AgentEditor({
  id,
  name,
  description,
  instructions,
  model,
  speaksAs,
  personaName,
  personaBrief,
  usesStyleCard,
  replyPolicy,
  minConfidence,
  isDefault,
  usedBy,
  globalModel,
  modelos,
  promptMontado,
}: {
  id: number;
  name: string;
  description: string;
  instructions: string;
  model: string;
  speaksAs: SpeaksAs;
  personaName: string;
  personaBrief: string;
  usesStyleCard: boolean;
  replyPolicy: string;
  minConfidence: number;
  isDefault: boolean;
  usedBy: number;
  globalModel: string;
  /** Modelos que podem ser escolhidos agora — o Gemini some sem chave. */
  modelos: { id: string; label: string; hint: string }[];
  /** O system prompt como está salvo. Recalculado no servidor a cada save. */
  promptMontado: string;
}) {
  const [pending, start] = useTransition();
  const [n, setN] = useState(name);
  const [d, setD] = useState(description);
  const [i, setI] = useState(instructions);
  const [m, setM] = useState(model);
  const [fala, setFala] = useState<SpeaksAs>(speaksAs);
  const [pn, setPn] = useState(personaName);
  const [pb, setPb] = useState(personaBrief);
  const [style, setStyle] = useState(usesStyleCard);
  const [rp, setRp] = useState(replyPolicy);
  const [conf, setConf] = useState(String(minConfidence));
  const [erro, setErro] = useState<string | null>(null);

  const confNum = Number.parseFloat(conf);
  const confValida = Number.isFinite(confNum) && confNum >= 0 && confNum <= 0.95;

  const changed =
    n.trim() !== name.trim() ||
    d.trim() !== description.trim() ||
    i.trim() !== instructions.trim() ||
    m !== model ||
    fala !== speaksAs ||
    pn.trim() !== personaName.trim() ||
    pb.trim() !== personaBrief.trim() ||
    style !== usesStyleCard ||
    rp.trim() !== replyPolicy.trim() ||
    (confValida && confNum !== minConfidence);

  const salvar = () =>
    start(() =>
      void updateAgentAction(id, {
        name: n,
        description: d,
        instructions: i,
        model: m,
        speaksAs: fala,
        personaName: pn,
        personaBrief: pb,
        usesStyleCard: style,
        replyPolicy: rp,
        minConfidence: confValida ? confNum : minConfidence,
      }),
    );

  return (
    <details className="card">
      <summary style={{ cursor: "pointer", listStyle: "revert", userSelect: "none" }}>
        <span style={{ fontWeight: 500 }}>{name}</span>{" "}
        {isDefault && <span className="badge badge-accent">padrão</span>}{" "}
        {speaksAs === "persona" && (
          <span className="badge badge-accent" title="Se apresenta como IA do Lucas.">
            IA assumida
          </span>
        )}{" "}
        {usedBy > 0 && (
          <span className="badge">
            {usedBy} conversa{usedBy > 1 ? "s" : ""}
          </span>
        )}
        {description && <span className="faint"> — {description}</span>}
      </summary>

      <div style={{ marginTop: 12 }} className="row">
        <input
          type="text"
          value={n}
          onChange={(e) => setN(e.target.value)}
          placeholder="nome"
          style={{ width: 180 }}
        />
        <input
          type="text"
          value={d}
          onChange={(e) => setD(e.target.value)}
          placeholder="para que serve (só para você lembrar)"
          style={{ flex: 1, minWidth: 200 }}
        />
      </div>

      {/* Identidade. É o único campo que muda o núcleo do prompt, e por isso é
          escolha explícita em vez de texto livre: instrução dizendo "diga que
          você é uma IA" brigaria com a regra do núcleo e a persona oscilaria. */}
      <div className="row" style={{ marginTop: 10 }}>
        <label className="faint" style={{ minWidth: 52 }}>fala como</label>
        <select
          value={fala}
          onChange={(e) => setFala(e.target.value as SpeaksAs)}
          title="Quem a outra pessoa acha que está falando."
        >
          <option value="lucas">o Lucas — nunca admite ser IA</option>
          <option value="persona">ela mesma — assume que é a IA do Lucas</option>
        </select>
      </div>

      {fala === "persona" && (
        <div
          style={{
            marginTop: 8,
            paddingLeft: 12,
            borderLeft: "2px solid var(--accent)",
          }}
        >
          <div className="row">
            <label className="faint" style={{ minWidth: 52 }}>nome</label>
            <input
              type="text"
              value={pn}
              onChange={(e) => setPn(e.target.value)}
              placeholder="Alice"
              style={{ width: 180 }}
            />
          </div>

          <textarea
            value={pb}
            onChange={(e) => setPb(e.target.value)}
            rows={4}
            placeholder="Quem ela é e o que ela sabe — para entender o assunto, não para anunciar."
            style={{ width: "100%", marginTop: 8, lineHeight: 1.5 }}
          />
          <div className="faint" style={{ marginTop: 4, fontSize: "0.85em" }}>
            Isto é repertório: ajuda ela a entender a conversa. Ela não sai
            contando, e continua proibida de dizer onde você trabalha.
          </div>

          <label className="row" style={{ marginTop: 8, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={style}
              onChange={(e) => setStyle(e.target.checked)}
            />
            <span className="faint">
              usar o seu perfil de tom — uma IA assumida escrevendo igual a você
              costuma soar estranho
            </span>
          </label>
        </div>
      )}

      <div className="row" style={{ marginTop: 10 }}>
        <label className="faint" style={{ minWidth: 52 }}>modelo</label>
        <select
          value={m}
          onChange={(e) => setM(e.target.value)}
          title="Claude roda na assinatura, sem cobrança. Gemini cobra por token e exige a chave configurada em Provedores."
        >
          <option value="">padrão ({globalModel})</option>
          {modelos.map((m) => (
            <option key={m.id} value={m.id} title={m.hint}>
              {m.label}
            </option>
          ))}
        </select>
      </div>

      <textarea
        value={i}
        onChange={(e) => setI(e.target.value)}
        rows={7}
        placeholder="Como este agente deve responder…"
        style={{ width: "100%", marginTop: 10, lineHeight: 1.5 }}
      />

      <textarea
        value={rp}
        onChange={(e) => setRp(e.target.value)}
        rows={3}
        placeholder="Quando ficar calada — ex: quando o assunto for entre outras duas pessoas."
        style={{ width: "100%", marginTop: 8, lineHeight: 1.5 }}
      />

      <div className="row" style={{ marginTop: 8 }}>
        <label className="faint" style={{ minWidth: 52 }}>confiança</label>
        <input
          type="number"
          value={conf}
          min={0}
          max={0.95}
          step={0.05}
          onChange={(e) => setConf(e.target.value)}
          style={{ width: 90 }}
          title="Abaixo disto a resposta não é enviada; a conversa é marcada para você ver. 0 desliga."
        />
        <span className="faint" style={{ fontSize: "0.85em" }}>
          {confNum > 0
            ? "abaixo disso a resposta fica retida para você olhar"
            : "sem limiar — toda resposta segue para a fila"}
        </span>
      </div>
      {!confValida && (
        <div className="faint" style={{ marginTop: 4, color: "var(--danger)" }}>
          precisa ser um número entre 0 e 0,95
        </div>
      )}

      {/* O prompt inteiro à vista. Editar o núcleo continua fora: apagar uma
          linha do anonimato sem perceber é erro que só aparece depois de a
          mensagem ter saído. */}
      <details style={{ marginTop: 12 }}>
        <summary style={{ cursor: "pointer", listStyle: "revert" }}>
          <span className="faint">ver o prompt que este agente recebe</span>
        </summary>

        <div className="faint" style={{ margin: "8px 0", fontSize: "0.85em" }}>
          Reflete o que está salvo. Salve para ver as suas mudanças aqui.
        </div>

        <pre
          style={{
            whiteSpace: "pre-wrap",
            fontSize: "0.8em",
            lineHeight: 1.45,
            maxHeight: 340,
            overflowY: "auto",
            padding: 10,
            borderRadius: 6,
            background: "var(--bg-soft, rgba(127,127,127,0.08))",
          }}
        >
          {promptMontado}
        </pre>

        <div style={{ marginTop: 10 }}>
          <div className="faint" style={{ fontSize: "0.85em", marginBottom: 4 }}>
            Não editável, em nenhum agente:
          </div>
          {TRAVADAS.map((t) => (
            <div key={t.regra} className="faint" style={{ fontSize: "0.85em" }}>
              🔒 <strong>{t.regra}</strong> — {t.porque}
            </div>
          ))}
        </div>
      </details>

      <div className="row" style={{ marginTop: 12 }}>
        <button
          className={changed ? "btn-ok" : ""}
          disabled={pending || !changed || !confValida}
          onClick={salvar}
        >
          {pending ? "…" : "Salvar"}
        </button>

        {!isDefault && (
          <>
            <button
              disabled={pending}
              onClick={() => start(() => void makeDefaultAgent(id))}
              title="Passa a valer para toda conversa que não escolheu agente."
            >
              Tornar padrão
            </button>
            <button
              className="btn-danger btn-sm"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const ok = await deleteAgentAction(id);
                  if (!ok) setErro("não foi possível remover");
                })
              }
              title={
                usedBy > 0
                  ? `${usedBy} conversa(s) voltam ao agente padrão`
                  : undefined
              }
            >
              Remover
            </button>
          </>
        )}

        {isDefault && (
          <span className="faint">
            O padrão não pode ser removido — as conversas sem escolha própria
            ficariam sem instrução.
          </span>
        )}
      </div>

      {erro && (
        <div className="faint" style={{ marginTop: 6, color: "var(--danger)" }}>
          {erro}
        </div>
      )}
    </details>
  );
}
