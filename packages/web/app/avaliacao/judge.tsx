"use client";

import { useTransition } from "react";
import { judgeEval } from "@/lib/actions";
import type { EvalVerdict } from "@zelo/core/eval";

export function Judge({ id, verdict }: { id: number; verdict: EvalVerdict }) {
  const [pending, start] = useTransition();
  const decide = (next: EvalVerdict) =>
    start(() => void judgeEval(id, verdict === next ? "pendente" : next));

  return (
    <div className="row">
      <button
        className={verdict === "enviaria" ? "btn-ok btn-sm" : "btn-sm"}
        disabled={pending}
        onClick={() => decide("enviaria")}
      >
        Enviaria
      </button>
      <button
        className={verdict === "nao_enviaria" ? "btn-danger btn-sm" : "btn-sm"}
        disabled={pending}
        onClick={() => decide("nao_enviaria")}
      >
        Não enviaria
      </button>
    </div>
  );
}
