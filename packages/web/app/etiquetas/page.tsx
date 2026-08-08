import { listCategories } from "@zelo/core/categories";
import { zelo } from "@/lib/db";
import { CategoryList } from "./category-list";
import { NewCategory } from "./new-category";

export const dynamic = "force-dynamic";

export default function Etiquetas() {
  const db = zelo();
  const categories = listCategories(db);

  return (
    <>
      <h1 style={{ marginBottom: 3 }}>Etiquetas</h1>
      <p className="subtitle">
        O rótulo que cada conversa recebe na tela Hoje. Valem para todas as
        conversas: a tela Hoje é uma lista única, e vocabulário por agente
        misturaria duas famílias de rótulo na mesma coluna. Renomear é seguro a
        qualquer momento — o histórico é guardado por uma chave interna que não
        muda.
      </p>

      <NewCategory />
      <CategoryList categories={categories} />
    </>
  );
}
