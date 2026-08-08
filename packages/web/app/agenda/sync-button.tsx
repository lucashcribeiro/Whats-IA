"use client";

import { useState, useTransition } from "react";
import { syncCalendarNow } from "@/lib/actions";

/**
 * Sincronização sob demanda.
 *
 * O daemon já espelha a agenda a cada 10 minutos; este botão existe para quando
 * o Lucas acabou de mexer na agenda e não quer esperar o próximo ciclo.
 */
export function SyncButton() {
  const [pending, start] = useTransition();
  const [erro, setErro] = useState<string | null>(null);

  return (
    <div className="row">
      {erro && <span className="faint" style={{ color: "var(--danger)" }}>{erro}</span>}
      <button
        disabled={pending}
        onClick={() =>
          start(async () => {
            setErro(null);
            const r = await syncCalendarNow();
            if (!r.ok) setErro(r.error ?? "falhou");
          })
        }
        title="Lê a agenda agora. Leva alguns segundos."
      >
        {pending ? "lendo agenda…" : "Atualizar agora"}
      </button>
    </div>
  );
}
