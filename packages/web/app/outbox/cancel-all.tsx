"use client";

import { useTransition } from "react";
import { cancelAllDrafts } from "@/lib/actions";

export function CancelAll({ count }: { count: number }) {
  const [pending, start] = useTransition();
  return (
    <button
      className="btn-danger"
      disabled={pending}
      onClick={() => start(() => void cancelAllDrafts())}
    >
      {pending ? "…" : `Cancelar os ${count} da fila`}
    </button>
  );
}
