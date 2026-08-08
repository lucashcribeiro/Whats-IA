import Link from "next/link";
import { notFound } from "next/navigation";
import { readChat, readRecentMessagesMulti } from "@zelo/core/bridge";
import {
  chatMediaEnabled,
  getChatRule,
  getSettings,
  listContactMemory,
  listTriage,
  resolveMode,
  today,
} from "@zelo/core/store";
import { isGroup } from "@zelo/core/types";
import {
  aliasesFor,
  canonicalJid,
  resolveName,
  senderName,
  senderJid,
  phoneFor,
} from "@zelo/core/contacts";
import { getDefaultAgent, listAgents } from "@zelo/core/agents";
import { zelo, bridge } from "@/lib/db";
import { categoryClass } from "@/lib/format";
import { listCategories } from "@zelo/core/categories";
import { ChatModeSelect } from "../chat-mode-select";
import { AgentSelect } from "./agent-select";
import { PersonaNote } from "./persona-note";
import { Media } from "./media";
import { MediaToggle } from "./media-toggle";
import { Composer } from "./composer";
import { Avatar } from "@/app/avatar";

export const dynamic = "force-dynamic";

/** Rótulo para mensagens sem texto — o mesmo que o agente enxerga. */
function mediaLabel(mediaType: string): string {
  const labels: Record<string, string> = {
    audio: "🎤 áudio",
    image: "🖼 imagem",
    video: "🎬 vídeo",
    document: "📄 documento",
    sticker: "figurinha",
  };
  return labels[mediaType] ?? `[${mediaType}]`;
}

export default async function Conversa({
  params,
}: {
  params: Promise<{ jid: string }>;
}) {
  const { jid: rawJid } = await params;
  const jid = decodeURIComponent(rawJid);

  const db = zelo();
  // O rótulo da etiqueta vem do banco: elas são editáveis, e um mapa fixo aqui
  // mostraria o nome antigo depois de renomear.
  const rotulo = (slug: string): string =>
    listCategories(db).find((c) => c.slug === slug)?.label ?? slug;

  const bridgeDb = bridge();
  if (!bridgeDb) notFound();

  const chat = readChat(bridgeDb, jid);
  // Junta telefone e LID: senão a conversa aparece pela metade.
  const messages = readRecentMessagesMulti(bridgeDb, aliasesFor(jid), 60);
  if (!chat && messages.length === 0) notFound();

  const name = resolveName(jid, chat?.name);
  const group = isGroup(jid);
  const settings = getSettings(db);
  const rule = getChatRule(db, jid);
  // Download de mídia é opt-in por conversa: são milhares de arquivos de
  // terceiros no histórico, e nenhum motivo para trazer todos ao disco.
  const midiaLiberada = chatMediaEnabled(db, canonicalJid(jid));
  const mode = resolveMode(settings, jid, rule);
  const memory = listContactMemory(db, jid);
  const triage = listTriage(db, today()).find((t) => t.chatJid === jid);
  const agents = listAgents(db);
  const defaultAgent = getDefaultAgent(db);

  // Para um LID, o número real vem do mapa do whatsmeow — o identificador do
  // próprio JID não é telefone nenhum.
  const phoneJid = phoneFor(jid) ?? (jid.endsWith("@lid") ? null : jid);
  const phone = group
    ? null
    : phoneJid
      ? `+${phoneJid.split("@")[0]}`
      : "número desconhecido";

  return (
    <>
      <div className="row" style={{ marginBottom: 6 }}>
        <Link href="/chats" className="faint">
          ← Conversas
        </Link>
      </div>

      {/*
        * Cabeçalho recolhido: identidade sempre visível, ajustes sob demanda.
        *
        * Os três controles ocupavam uma faixa fixa em cima das mensagens, e são
        * de uso raro — modo, agente e mídia se define uma vez por conversa. O
        * estado atual continua legível na linha fechada, em badges; quem quer
        * mudar abre. A altura que sobra vai para o que a página existe para
        * mostrar.
        */}
      <details className="conv-head">
        <summary>
          <Avatar jid={jid} name={name} size={34} />
          <div className="conv-id">
            <strong>{name}</strong>
            <span className="faint">
              {group ? "grupo" : phone} · {messages.length} mensagens
            </span>
          </div>

          {/* A triagem de hoje na mesma linha da identidade: é uma frase sobre
              esta conversa, e ocupava uma faixa própria acima das mensagens
              para dizer o que cabe ao lado do nome. */}
          {triage && (
            <span className="conv-triagem" title={triage.summary}>
              <span className={categoryClass(triage.category)}>
                {rotulo(triage.category)}
              </span>
              <span className="dim">{triage.summary}</span>
            </span>
          )}
          <span className="conv-estado">
            <span className={mode === "auto" ? "badge badge-ok" : "badge"}>
              {mode === "auto" ? "responde" : "só lê"}
            </span>
            {rule?.agentId != null && (
              <span className="badge badge-accent">
                {agents.find((a) => a.id === rule.agentId)?.name ?? "agente"}
              </span>
            )}
            {midiaLiberada && (
              <span className="badge" title="Esta conversa baixa imagens e vídeos.">
                mídia
              </span>
            )}
            {rule?.personaNote && (
              <span className="badge" title={rule.personaNote}>
                instrução
              </span>
            )}
            {memory.length > 0 && (
              <span
                className="badge"
                title={`O agente lembra: ${memory.join(" · ")}`}
              >
                {memory.length} fato{memory.length > 1 ? "s" : ""}
              </span>
            )}
          </span>
        </summary>

        <div className="controls conv-controles">
          <AgentSelect
            chatJid={jid}
            agentId={rule?.agentId ?? null}
            agents={agents.filter((a) => !a.isDefault).map((a) => ({ id: a.id, name: a.name }))}
            defaultName={defaultAgent?.name ?? "sem agente"}
          />
          <ChatModeSelect chatJid={jid} current={rule ? rule.mode : "default"} />
          <MediaToggle chatJid={jid} enabled={midiaLiberada} />
        </div>

        {/* Instrução de tom e memória do contato moravam num segundo painel
            abaixo da caixa de escrever — longe do resto da configuração e
            atrás de todas as mensagens. São ajustes da mesma conversa; ficam
            no mesmo lugar. */}
        <PersonaNote
          chatJid={jid}
          mode={rule?.mode ?? mode}
          note={rule?.personaNote ?? ""}
          memory={memory}
        />
      </details>

      {/* Daqui para baixo a altura é fixa: a lista de mensagens ocupa o espaço
          restante e é o único elemento que rola. */}
      <div className="fill-height">
      {messages.length === 0 ? (
        <div className="card empty">Nenhuma mensagem sincronizada.</div>
      ) : (
        <div className="chat-scroll">
          {/* Invertido de propósito: o container usa column-reverse, então esta
              ordem aparece na tela cronologicamente e o scroll começa no fim. */}
          {[...messages].reverse().map((m) => {
            const time = m.timestamp.toLocaleString("pt-BR", {
              day: "2-digit",
              month: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
            });
            const body =
              m.content.trim() !== ""
                ? m.content
                : m.mediaType !== ""
                  ? mediaLabel(m.mediaType)
                  : "(vazia)";
            const who = m.isFromMe
              ? "Você"
              : group
                ? senderName(m.sender, name)
                : name;
            // Num grupo, quem falou muda a cada mensagem e o nome sozinho exige
            // ler para saber. A foto identifica antes da leitura.
            const mostraFoto = group && !m.isFromMe;

            return (
              <div
                key={`${m.id}-${m.rowid}`}
                style={{
                  display: "flex",
                  justifyContent: m.isFromMe ? "flex-end" : "flex-start",
                  flexShrink: 0,
                }}
              >
                {mostraFoto && (
                  <div style={{ marginRight: 8, paddingTop: 18 }}>
                    <Avatar jid={senderJid(m.sender)} name={who} size={28} />
                  </div>
                )}
                <div style={{ maxWidth: "78%" }}>
                  <div
                    className="faint"
                    style={{
                      marginBottom: 2,
                      textAlign: m.isFromMe ? "right" : "left",
                    }}
                  >
                    {who} · {time}
                  </div>
                  <div
                    className="msg"
                    style={{
                      background: m.isFromMe
                        ? "color-mix(in srgb, var(--accent) 14%, transparent)"
                        : undefined,
                      opacity: m.content.trim() === "" ? 0.6 : 1,
                    }}
                  >
                    {/* Anexo visível: imagem e vídeo abrem aqui mesmo, sob
                        demanda. Áudio e documento continuam como rótulo — um
                        precisa de transcrição, o outro de aplicativo externo. */}
                    {(m.mediaType === "image" || m.mediaType === "video") ? (
                      <>
                        {m.content.trim() !== "" && (
                          <div style={{ marginBottom: 5 }}>{m.content}</div>
                        )}
                        <Media
                          chatJid={jid}
                          messageId={m.id}
                          mediaType={m.mediaType}
                          filename={m.filename}
                          autorizado={midiaLiberada}
                        />
                      </>
                    ) : (
                      body
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Composer
        chatJid={jid}
        chatName={name}
        killSwitch={settings.killSwitch}
      />

      </div>
    </>
  );
}
