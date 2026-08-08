"use client";

import { useTransition } from "react";
import { assignAgent } from "@/lib/actions";

export function AgentSelect({
  chatJid,
  agentId,
  agents,
  defaultName,
}: {
  chatJid: string;
  agentId: number | null;
  agents: { id: number; name: string }[];
  defaultName: string;
}) {
  const [pending, start] = useTransition();

  return (
    <select
      value={agentId ?? ""}
      disabled={pending}
      title="Qual perfil de resposta usar nesta conversa"
      onChange={(e) => {
        const value = e.target.value === "" ? null : Number(e.target.value);
        start(() => void assignAgent(chatJid, value));
      }}
    >
      <option value="">padrão ({defaultName})</option>
      {agents.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </select>
  );
}
