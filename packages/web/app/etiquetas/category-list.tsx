"use client";

import { useState, useTransition } from "react";
import {
  deleteCategoryAction,
  reorderCategoriesAction,
  updateCategoryAction,
} from "@/lib/actions";

type Category = {
  slug: string;
  label: string;
  description: string;
  position: number;
  silent: boolean;
};

export function CategoryList({ categories }: { categories: Category[] }) {
  const silenciosas = categories.filter((c) => c.silent).length;

  return (
    <>
      {categories.map((c, idx) => (
        <CategoryRow
          key={c.slug}
          category={c}
          // A última silenciosa não sai: sem nenhuma, o agente perde o único
          // jeito de decidir não responder. A recusa também é da camada de
          // dados — isto aqui só evita o clique que ia falhar.
          travada={c.silent && silenciosas <= 1}
          primeira={idx === 0}
          ultima={idx === categories.length - 1}
          ordem={categories.map((x) => x.slug)}
          indice={idx}
        />
      ))}
    </>
  );
}

function CategoryRow({
  category,
  travada,
  primeira,
  ultima,
  ordem,
  indice,
}: {
  category: Category;
  travada: boolean;
  primeira: boolean;
  ultima: boolean;
  ordem: string[];
  indice: number;
}) {
  const [pending, start] = useTransition();
  const [label, setLabel] = useState(category.label);
  const [desc, setDesc] = useState(category.description);
  const [silent, setSilent] = useState(category.silent);
  const [erro, setErro] = useState<string | null>(null);

  const changed =
    label.trim() !== category.label.trim() ||
    desc.trim() !== category.description.trim() ||
    silent !== category.silent;

  const mover = (delta: number) => {
    const nova = [...ordem];
    const alvo = indice + delta;
    const atual = nova[indice];
    const trocado = nova[alvo];
    if (atual === undefined || trocado === undefined) return;
    nova[indice] = trocado;
    nova[alvo] = atual;
    start(() => void reorderCategoriesAction(nova));
  };

  return (
    <div className="card">
      <div className="row">
        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          style={{ width: 180 }}
        />
        <input
          type="text"
          value={desc}
          onChange={(e) => setDesc(e.target.value)}
          placeholder="quando usar esta etiqueta — o agente lê isto"
          style={{ flex: 1, minWidth: 220 }}
        />
      </div>

      <div className="row" style={{ marginTop: 8, alignItems: "center" }}>
        <label
          className="row"
          style={{ cursor: travada ? "not-allowed" : "pointer", gap: 6 }}
          title={
            travada
              ? "É a última etiqueta de silêncio. Sem nenhuma, o agente responderia toda mensagem."
              : "Recebendo esta etiqueta, o agente não responde."
          }
        >
          <input
            type="checkbox"
            checked={silent}
            disabled={travada}
            onChange={(e) => setSilent(e.target.checked)}
          />
          <span className="faint">não responder</span>
        </label>

        <span className="faint" style={{ fontSize: "0.8em" }}>
          chave interna: {category.slug}
        </span>

        <span style={{ flex: 1 }} />

        <button
          className="btn-sm"
          disabled={pending || primeira}
          onClick={() => mover(-1)}
          title="Subir na ordem da tela Hoje"
        >
          ↑
        </button>
        <button
          className="btn-sm"
          disabled={pending || ultima}
          onClick={() => mover(1)}
          title="Descer na ordem da tela Hoje"
        >
          ↓
        </button>
      </div>

      <div className="row" style={{ marginTop: 8 }}>
        <button
          className={changed ? "btn-ok" : ""}
          disabled={pending || !changed}
          onClick={() =>
            start(async () => {
              const ok = await updateCategoryAction(category.slug, {
                label,
                description: desc,
                silent,
              });
              if (!ok) {
                setSilent(category.silent);
                setErro("é a última etiqueta de silêncio — não dá para tirar");
              }
            })
          }
        >
          {pending ? "…" : "Salvar"}
        </button>

        <button
          className="btn-danger btn-sm"
          disabled={pending || travada}
          onClick={() =>
            start(async () => {
              const ok = await deleteCategoryAction(category.slug);
              if (!ok) setErro("não foi possível remover");
            })
          }
          title={
            travada
              ? "É a última etiqueta de silêncio."
              : "As conversas já rotuladas com ela continuam no histórico."
          }
        >
          Remover
        </button>
      </div>

      {erro && (
        <div className="faint" style={{ marginTop: 6, color: "var(--danger)" }}>
          {erro}
        </div>
      )}
    </div>
  );
}
