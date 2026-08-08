"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ChatModeSelect } from "./chat-mode-select";
import { Avatar } from "@/app/avatar";
import type { ChatMode } from "@zelo/core/types";

export type ChatRow = {
  jid: string;
  name: string;
  isGroup: boolean;
  mode: ChatMode;
  rule: ChatMode | "default";
  personaNote: string | null;
  lastAgo: string;
};

/** Só os dígitos, para comparar "(11) 98888-7777" com "5511988887777". */
function digits(value: string): string {
  return value.replace(/\D/g, "");
}

export function ChatTable({ chats }: { chats: ChatRow[] }) {
  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState<"todos" | "responde" | "grupos">("todos");

  const filtered = useMemo(() => {
    const query = term.trim().toLowerCase();
    const queryDigits = digits(term);

    return chats.filter((chat) => {
      if (filter === "responde" && chat.mode !== "auto") return false;
      if (filter === "grupos" && !chat.isGroup) return false;
      if (query === "") return true;

      if (chat.name.toLowerCase().includes(query)) return true;
      // Busca por telefone: compara só os dígitos, então tanto "98888" quanto
      // "+55 11 98888-7777" encontram o mesmo contato.
      if (queryDigits.length >= 3 && digits(chat.jid).includes(queryDigits)) {
        return true;
      }
      return false;
    });
  }, [chats, term, filter]);

  const active = chats.filter((c) => c.mode === "auto").length;

  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <input
          type="text"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="Buscar por nome ou telefone…"
          style={{ flex: 1, minWidth: 240, padding: "7px 10px" }}
          autoComplete="off"
        />
        <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
          <option value="todos">todas</option>
          <option value="responde">só as que respondem</option>
          <option value="grupos">só grupos</option>
        </select>
        <span className="faint">
          {filtered.length} de {chats.length} · {active} respondendo
        </span>
      </div>

      {filtered.length === 0 ? (
        <div className="card empty">
          Nenhuma conversa encontrada para “{term}”.
        </div>
      ) : (
        <div className="table-wrap table-scroll">
          <table>
            <thead>
              <tr>
                <th>Conversa</th>
                <th style={{ width: 70 }}>Tipo</th>
                <th style={{ width: 90 }}>Efetivo</th>
                <th style={{ width: 150 }}>Regra</th>
                <th className="num" style={{ width: 80 }}>Última</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((chat) => (
                <tr key={chat.jid}>
                  <td>
                    <div className="row" style={{ gap: 9, flexWrap: "nowrap" }}>
                      <Avatar jid={chat.jid} name={chat.name} size={30} />
                      <div style={{ minWidth: 0 }}>
                        <Link href={`/chats/${encodeURIComponent(chat.jid)}`}>
                          {chat.name}
                        </Link>
                        {chat.personaNote && (
                          <div className="faint" style={{ marginTop: 2 }}>
                            {chat.personaNote}
                          </div>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="faint">{chat.isGroup ? "grupo" : "1:1"}</td>
                  <td>
                    <span className={chat.mode === "auto" ? "badge badge-ok" : "badge"}>
                      {chat.mode === "auto" ? "responde" : "só lê"}
                    </span>
                  </td>
                  <td>
                    <ChatModeSelect chatJid={chat.jid} current={chat.rule} />
                  </td>
                  <td className="num faint">{chat.lastAgo}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
