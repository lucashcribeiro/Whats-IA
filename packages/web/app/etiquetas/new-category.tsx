"use client";

import { useState, useTransition } from "react";
import { createCategoryAction } from "@/lib/actions";

export function NewCategory() {
  const [pending, start] = useTransition();
  const [label, setLabel] = useState("");
  const [desc, setDesc] = useState("");

  const valid = label.trim() !== "" && desc.trim() !== "";

  return (
    <details className="card">
      <summary style={{ cursor: "pointer", listStyle: "revert", userSelect: "none" }}>
        <span style={{ fontWeight: 500 }}>Nova etiqueta</span>
      </summary>

      <div className="row" style={{ marginTop: 12 }}>
        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="nome — ex: rolê"
          style={{ width: 180 }}
        />
        <input
          type="text"
          value={desc}
          onChange={(e) => setDesc(e.target.value)}
          placeholder="quando usar — o agente lê isto para decidir"
          style={{ flex: 1, minWidth: 220 }}
        />
      </div>

      <div className="faint" style={{ marginTop: 6, fontSize: "0.85em" }}>
        A descrição vai para o prompt de todos os agentes. Escreva como quem
        explica a diferença entre esta etiqueta e as outras.
      </div>

      <div className="row" style={{ marginTop: 8 }}>
        <button
          className={valid ? "btn-ok" : ""}
          disabled={pending || !valid}
          onClick={() =>
            start(async () => {
              await createCategoryAction(label, desc);
              setLabel("");
              setDesc("");
            })
          }
        >
          {pending ? "…" : "Criar"}
        </button>
      </div>
    </details>
  );
}
