import { listChats } from "@zelo/core/bridge";
import { getSettings, listChatRules, resolveMode } from "@zelo/core/store";
import { isGroup } from "@zelo/core/types";
import { canonicalJid, resolveName } from "@zelo/core/contacts";
import { countUnansweredGroups } from "@zelo/core/store";
import { IgnorarNaoRespondidos } from "./ignorar-nao-respondidos";
import { zelo, bridge } from "@/lib/db";
import { timeAgo } from "@/lib/format";
import { GlobalControls } from "./global-controls";
import { ChatTable, type ChatRow } from "./chat-table";

export const dynamic = "force-dynamic";

export default function Chats() {
  const db = zelo();
  const bridgeDb = bridge();
  const settings = getSettings(db);

  // As regras vivem sob a chave canônica; a lista traz o JID que o WhatsApp
  // usou na conversa, que pode ser o LID. Casar por igualdade crua deixava a
  // regra invisível — a conversa aparecia como "segue o padrão" mesmo tendo
  // uma configuração própria.
  const rules = new Map(listChatRules(db).map((r) => [r.chatJid, r]));
  const chats = bridgeDb ? listChats(bridgeDb, 1000) : [];

  /**
   * Uma linha por pessoa, não por JID.
   *
   * O WhatsApp entrega a mesma conversa pelo telefone e pelo LID, e o bridge
   * guarda as duas. Sem dedupe, a lista mostra o mesmo contato duas vezes e as
   * regras que você define numa das linhas não valem para a outra.
   *
   * A linha que sobrevive é a de atividade mais recente — é a que o WhatsApp
   * está de fato usando para essa conversa hoje.
   */
  const byPerson = new Map<string, ChatRow>();

  for (const chat of chats) {
    const rule = rules.get(canonicalJid(chat.jid)) ?? null;
    const key = canonicalJid(chat.jid);
    const lastMs = chat.lastMessageTime?.getTime() ?? 0;

    const row: ChatRow & { lastMs: number } = {
      jid: chat.jid,
      name: resolveName(chat.jid, chat.name),
      isGroup: isGroup(chat.jid),
      mode: resolveMode(settings, chat.jid, rule),
      rule: rule ? rule.mode : "default",
      personaNote: rule?.personaNote ?? null,
      lastAgo: chat.lastMessageTime
        ? timeAgo(chat.lastMessageTime.toISOString())
        : "—",
      lastMs,
    };

    const existing = byPerson.get(key) as (ChatRow & { lastMs: number }) | undefined;
    if (!existing || lastMs > existing.lastMs) byPerson.set(key, row);
  }

  const rows: ChatRow[] = [...byPerson.values()].sort(
    (a, b) =>
      ((b as ChatRow & { lastMs: number }).lastMs ?? 0) -
      ((a as ChatRow & { lastMs: number }).lastMs ?? 0),
  );

  const active = rows.filter((r) => r.mode === "auto").length;

  return (
    <>
      <h1 style={{ marginBottom: 12 }}>Conversas</h1>

      <GlobalControls
        sendingEnabled={settings.sendingEnabled}
        defaultMode={settings.defaultMode}
        groupsEnabled={settings.groupsEnabled}
        sendDelaySeconds={settings.sendDelaySeconds}
        pollMs={settings.pollMs}
        debounceMs={settings.debounceMs}
        activeCount={active}
      />

      <div style={{ marginBottom: "var(--sp-4)" }}>
        <IgnorarNaoRespondidos quantos={countUnansweredGroups(db)} />
      </div>

      {!bridgeDb ? (
        <div className="card empty">
          O bridge ainda não foi conectado, então não há conversas para listar.
        </div>
      ) : rows.length === 0 ? (
        <div className="card empty">
          Nenhuma conversa sincronizada ainda. Dê alguns minutos ao bridge.
        </div>
      ) : (
        <ChatTable chats={rows} />
      )}
    </>
  );
}
