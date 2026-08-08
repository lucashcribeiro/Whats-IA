"use client";

import { useTransition } from "react";
import { updateSetting } from "@/lib/actions";

/**
 * Escolha entre o perfil de tom completo e o condensado.
 *
 * Os dois são gerados juntos por `pnpm style`, então trocar vale na resposta
 * seguinte — o daemon relê a escolha a cada mensagem.
 */
export function StyleMode({
  modo,
  tamanhoCompleto,
  tamanhoCondensado,
  geradoEm,
}: {
  modo: string;
  tamanhoCompleto: number;
  tamanhoCondensado: number;
  geradoEm: string | null;
}) {
  const [pending, start] = useTransition();
  const set = (v: string) => start(() => void updateSetting("style_mode", v));

  const semPerfil = tamanhoCompleto === 0 && tamanhoCondensado === 0;

  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="spread" style={{ gap: 12, flexWrap: "wrap" }}>
        <div>
          <strong>Perfil de tom</strong>
          <div className="faint">
            {semPerfil
              ? "Nenhum perfil ainda — rode pnpm style no terminal."
              : `Extraído das suas mensagens${geradoEm ? ` em ${new Date(geradoEm).toLocaleDateString("pt-BR")}` : ""}. Ensina o agente a escrever como você.`}
          </div>
        </div>

        {!semPerfil && (
          <div className="row" style={{ gap: 6 }}>
            <button
              className={modo === "rapido" ? "btn-ok btn-sm" : "btn-sm"}
              disabled={pending || tamanhoCondensado === 0}
              onClick={() => set("rapido")}
              title={`Versão condensada (${tamanhoCondensado} caracteres). ~30% mais rápida e, na medição, com respostas mais parecidas com você.`}
            >
              rápido
            </button>
            <button
              className={modo === "completo" ? "btn-ok btn-sm" : "btn-sm"}
              disabled={pending || tamanhoCompleto === 0}
              onClick={() => set("completo")}
              title={`Versão detalhada (${tamanhoCompleto} caracteres). Descreve mais nuances, custa mais tokens e latência.`}
            >
              completo
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
