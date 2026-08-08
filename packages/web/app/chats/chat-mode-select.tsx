"use client";

import { useTransition } from "react";
import { setChatMode } from "@/lib/actions";
import type { ChatMode } from "@zelo/core/types";

export function ChatModeSelect({
  chatJid,
  current,
}: {
  chatJid: string;
  current: ChatMode | "default";
}) {
  const [pending, start] = useTransition();

  return (
    <select
      value={current}
      disabled={pending}
      onChange={(e) => {
        const value = e.target.value as ChatMode | "default";
        start(() => void setChatMode(chatJid, value));
      }}
    >
      <option value="default">segue o padrão</option>
      <option value="auto">sempre responde</option>
      <option value="off">lê e resume, mas não responde</option>
      <option value="ignorar">ignora — nem lê (não custa nada)</option>
    </select>
  );
}
