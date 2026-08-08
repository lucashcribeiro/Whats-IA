/** Custos ficam abaixo de um centavo com frequência — 4 casas evita virar "$0.00". */
export function usd(value: number): string {
  if (value === 0) return "$0";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  if (value < 1) return `$${value.toFixed(3)}`;
  return `$${value.toFixed(2)}`;
}

export function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function ms(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${Math.round(value)}ms`;
}

export function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "agora";
  if (min < 60) return `${min}min`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Nome legível a partir do JID quando o contato não tem nome salvo. */
export function displayJid(jid: string): string {
  const local = jid.split("@")[0] ?? jid;
  return jid.endsWith("@g.us") ? `grupo ${local.slice(0, 8)}` : `+${local}`;
}

/**
 * A cor de cada etiqueta.
 *
 * Só a cor: o rótulo vem do banco desde que as etiquetas viraram editáveis. Uma
 * etiqueta criada pelo Lucas não tem cor própria e cai no badge neutro — cor é
 * escolha de design, e inventar uma para cada slug novo daria arco-íris.
 */
const CATEGORY_CLASS: Record<string, string> = {
  urgente: "badge badge-danger",
  aguardando_voce: "badge badge-warn",
  compromisso: "badge badge-accent",
};

export function categoryClass(slug: string): string {
  return CATEGORY_CLASS[slug] ?? "badge";
}
