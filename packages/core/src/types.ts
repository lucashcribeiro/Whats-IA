/**
 * Modo de operação de um chat.
 *
 * `off` NÃO é o mesmo que `ignorar`. Em `off` o agente lê a conversa, classifica
 * e ela aparece na tela Hoje — só não responde. Em `ignorar` ele nem abre: nada
 * é enviado ao modelo, nada é classificado, nada custa.
 *
 * A distinção existe porque ler custa. Medido em 30 dias: 47 conversas eram
 * lidas e nunca respondidas, e isso era 56% do gasto.
 */
export type ChatMode = "auto" | "off" | "ignorar";

/**
 * Etiqueta de triagem: o slug de uma linha de `categories`.
 *
 * Era uma união fechada, espelhando um CHECK no banco. Virou `string` quando as
 * etiquetas passaram a ser editáveis pelo painel — o conjunto válido agora vive
 * no banco, e quem precisa validar consulta `listCategories`. O tipo aberto é
 * honesto: em tempo de compilação não há como saber o que o Lucas criou.
 */
export type TriageCategory = string;

export type OutboxStatus = "pending" | "sent" | "cancelled" | "failed";

/** Uma mensagem como o bridge Go a persiste. */
export type BridgeMessage = {
  rowid: number;
  id: string;
  chatJid: string;
  /** JID de quem enviou. Em grupos, identifica o participante. */
  sender: string;
  content: string;
  timestamp: Date;
  isFromMe: boolean;
  /** Vazio em mensagens de texto; "audio", "image", "video", "document" etc. */
  mediaType: string;
  filename: string;
};

export type BridgeChat = {
  jid: string;
  name: string;
  lastMessageTime: Date | null;
};

export type ChatRule = {
  chatJid: string;
  mode: ChatMode;
  personaNote: string | null;
  /** Agente escolhido para esta conversa. `null` usa o padrão. */
  agentId: number | null;
  updatedAt: string;
};

export type OutboxEntry = {
  id: number;
  chatJid: string;
  triggerMessageId: string | null;
  draft: string;
  confidence: number | null;
  reasoning: string | null;
  status: OutboxStatus;
  scheduledAt: string;
  sentAt: string | null;
  error: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  createdAt: string;
};

export type TriageEntry = {
  chatJid: string;
  day: string;
  category: TriageCategory;
  summary: string;
  needsYou: boolean;
  updatedAt: string;
};

/** Configuração global, já convertida a partir da tabela `settings`. */
export type Settings = {
  /** Quando ligado, o daemon não classifica nem envia nada. */
  killSwitch: boolean;
  /** Comportamento de chats 1:1 sem regra própria. */
  defaultMode: ChatMode;
  /** Grupos são tratados à parte: só respondem se isto estiver ligado. */
  groupsEnabled: boolean;
  /** Janela de cancelamento antes do envio. 0 envia imediatamente. */
  sendDelaySeconds: number;
  /** Interruptor mestre do envio. A Fase 1 e a Fase 2 rodam com isto desligado. */
  sendingEnabled: boolean;
  /** Intervalo entre varreduras por mensagens novas. */
  pollMs: number;
  /** Silêncio exigido no chat antes de processar. */
  debounceMs: number;
};

/** Grupos do WhatsApp usam este sufixo no JID; conversas 1:1 usam @s.whatsapp.net. */
export function isGroup(chatJid: string): boolean {
  return chatJid.endsWith("@g.us");
}

/**
 * Endereços do WhatsApp que não são conversa com gente.
 *
 * `status@broadcast` é o canal de Status — os stories que os contatos postam,
 * que o whatsmeow entrega como se fossem mensagens de um chat. Não aparecem
 * como conversa no aplicativo, e responder ali não devolve ao "chat": vira
 * mensagem privada para quem publicou. Um agente autônomo comentando o story
 * de cada contato é o tipo de coisa que ninguém pediu.
 *
 * `@newsletter` são os Canais, que só transmitem. `0@s.whatsapp.net` é o
 * próprio WhatsApp mandando aviso de sistema.
 *
 * Além do risco de resposta, há o de privacidade: o conteúdo de um status é de
 * terceiros e não precisa passar por um modelo para virar resumo do seu dia.
 */
export function isSystemChat(chatJid: string): boolean {
  return (
    chatJid === "status@broadcast" ||
    chatJid.endsWith("@newsletter") ||
    chatJid.endsWith("@broadcast") ||
    chatJid.startsWith("0@")
  );
}
