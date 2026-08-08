"use client";

import { useState, useTransition } from "react";
import { createAgentAction } from "@/lib/actions";

export function NewAgent() {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");

  if (!open) {
    return (
      <button style={{ marginBottom: 14 }} onClick={() => setOpen(true)}>
        + Novo agente
      </button>
    );
  }

  const valid = name.trim() !== "" && instructions.trim() !== "";

  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <strong>Novo agente</strong>

      <div className="row" style={{ marginTop: 10 }}>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="nome, ex: Clientes"
          style={{ width: 180 }}
          autoFocus
        />
        <input
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="para que serve (opcional)"
          style={{ flex: 1, minWidth: 200 }}
        />
      </div>

      <textarea
        value={instructions}
        onChange={(e) => setInstructions(e.target.value)}
        rows={7}
        placeholder={
          "Como este agente deve responder.\n\n" +
          "Ex: Tom profissional mas próximo. Resolva o que der na própria mensagem.\n" +
          "Nunca cite preços ou prazos que não estejam na conversa — diga que confirma e marque para eu ver."
        }
        style={{ width: "100%", marginTop: 8, lineHeight: 1.5 }}
      />

      <div className="row" style={{ marginTop: 8 }}>
        <button
          className="btn-ok"
          disabled={pending || !valid}
          onClick={() =>
            start(async () => {
              await createAgentAction(name, description, instructions);
              setName("");
              setDescription("");
              setInstructions("");
              setOpen(false);
            })
          }
        >
          {pending ? "…" : "Criar"}
        </button>
        <button disabled={pending} onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
