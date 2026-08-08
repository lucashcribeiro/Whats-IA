import type { ReactNode } from "react";

/**
 * Avisos como badges, e não como blocos de alerta.
 *
 * Um alerta de três linhas explica bem na primeira vez e atrapalha nas
 * duzentas seguintes — e ocupava justamente a altura de que a lista embaixo
 * precisava. O badge diz o estado; o texto inteiro continua acessível no
 * tooltip, para quem ainda não conhece.
 *
 * Um aviso só vira badge quando o estado cabe em três palavras. Instrução que
 * o Lucas precisa copiar (um comando de terminal) continua sendo bloco: não se
 * seleciona texto de tooltip.
 */

type Tom = "info" | "ok" | "warn" | "danger";

export function Avisos({ children }: { children: ReactNode }) {
  return <div className="avisos">{children}</div>;
}

export function Aviso({
  tom = "info",
  detalhe,
  children,
}: {
  tom?: Tom;
  /** O texto que era o corpo do alerta. Vai para o tooltip. */
  detalhe: string;
  children: ReactNode;
}) {
  return (
    <span
      className={tom === "info" ? "badge" : `badge badge-${tom}`}
      title={detalhe}
    >
      {children}
    </span>
  );
}
