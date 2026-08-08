"use client";

import { useState } from "react";

/** Paleta estável: o mesmo contato recebe sempre a mesma cor. */
const COLORS = [
  "#6ea8fe", "#4ec9a5", "#e0b341", "#e8695f", "#b07be0",
  "#e08a4e", "#4eb5c9", "#c95f9a", "#7fa84e", "#8a8fe0",
];

function hashCode(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (hash << 5) - hash + value.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

/** Iniciais legíveis; números viram os dois últimos dígitos. */
function initials(name: string): string {
  const clean = name.replace(/^\+/, "").trim();
  if (clean === "") return "?";

  const words = clean.split(/\s+/).filter((w) => /[a-zA-ZÀ-ÿ]/.test(w));
  if (words.length === 0) return clean.slice(-2);
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[words.length - 1]![0]!).toUpperCase();
}

/**
 * Foto de perfil com degradação em duas etapas.
 *
 * Muitos contatos não têm foto, ou a escondem por privacidade, e o bridge pode
 * estar fora do ar — nesses casos o avatar de iniciais é o resultado esperado,
 * não uma falha. Renderizar as iniciais primeiro e trocar pela imagem quando
 * (e se) ela carregar evita o piscar de um espaço vazio na lista.
 */
export function Avatar({
  jid,
  name,
  size = 32,
}: {
  jid: string;
  name: string;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  const color = COLORS[hashCode(jid) % COLORS.length]!;

  const base: React.CSSProperties = {
    width: size,
    height: size,
    borderRadius: "50%",
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: size * 0.38,
    fontWeight: 600,
    letterSpacing: "-0.02em",
    color: "#fff",
    background: color,
    overflow: "hidden",
    userSelect: "none",
  };

  if (failed) {
    return (
      <span style={base} title={name} aria-label={name}>
        {initials(name)}
      </span>
    );
  }

  return (
    <span style={base} title={name}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/api/avatar?jid=${encodeURIComponent(jid)}`}
        alt={name}
        width={size}
        height={size}
        loading="lazy"
        onError={() => setFailed(true)}
        style={{ width: "100%", height: "100%", objectFit: "cover" }}
      />
    </span>
  );
}
