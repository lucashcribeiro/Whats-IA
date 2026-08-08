"use client";

import { useState, useTransition } from "react";
import { rememberFact, setPersonaNote } from "@/lib/actions";
import type { ChatMode } from "@zelo/core/types";

/**
 * Ajustes da conversa, recolhidos por padrão.
 *
 * São controles de uso ocasional — quem abre a página quer ler e responder, não
 * configurar. Deixá-los expandidos empurrava as mensagens para fora da tela.
 * `<details>` resolve sem JavaScript nem estado.
 */
export function PersonaNote({
  chatJid,
  mode,
  note,
  memory,
}: {
  chatJid: string;
  mode: ChatMode;
  note: string;
  memory: string[];
}) {
  const [pending, start] = useTransition();
  const [draft, setDraft] = useState(note);
  const [fact, setFact] = useState("");

  const changed = draft.trim() !== note.trim();
  return (
    <>
      <div style={{ marginTop: 12 }}>
        <div className="faint" style={{ marginBottom: 6 }}>
          Instrução de tom, injetada no prompt sempre que esta conversa for
          processada.
        </div>
        <div className="row">
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="ex: meu irmão, pode ser bem informal"
            style={{ flex: 1, minWidth: 200 }}
          />
          <button
            disabled={pending || !changed}
            onClick={() => start(() => void setPersonaNote(chatJid, mode, draft))}
          >
            {pending ? "…" : "Salvar"}
          </button>
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        <div className="faint" style={{ marginBottom: 6 }}>
          Fatos que o agente deve lembrar sobre este contato.
        </div>

        {memory.length > 0 && (
          <ul style={{ margin: "0 0 8px", paddingLeft: 18 }}>
            {memory.map((item, i) => (
              <li key={i} className="dim" style={{ marginBottom: 2 }}>
                {item}
              </li>
            ))}
          </ul>
        )}

        <div className="row">
          <input
            type="text"
            value={fact}
            onChange={(e) => setFact(e.target.value)}
            placeholder="ex: aniversário em março; trabalha no hospital"
            style={{ flex: 1, minWidth: 200 }}
          />
          <button
            disabled={pending || fact.trim() === ""}
            onClick={() =>
              start(async () => {
                await rememberFact(chatJid, fact);
                setFact("");
              })
            }
          >
            {pending ? "…" : "Lembrar"}
          </button>
        </div>
      </div>
    </>
  );
}
