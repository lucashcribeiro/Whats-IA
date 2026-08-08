"use client";

import { useTransition } from "react";
import { toggleKillSwitch } from "@/lib/actions";

export function KillSwitch({ active }: { active: boolean }) {
  const [pending, start] = useTransition();

  return (
    <button
      className={active ? "btn-ok" : "btn-danger"}
      style={{ width: "100%", fontWeight: 600 }}
      disabled={pending}
      onClick={() => start(() => void toggleKillSwitch(!active))}
    >
      {pending ? "…" : active ? "▶ Retomar" : "■ Parar tudo"}
    </button>
  );
}
