"use client";

import { useTransition } from "react";
import { updateSetting } from "@/lib/actions";
import type { ChatMode } from "@zelo/core/types";

/**
 * Ajustes globais numa faixa de uma linha.
 *
 * Deliberadamente compacto: o conteúdo principal desta página é a lista de
 * conversas, e quatro cartões de configuração empurravam a lista para fora da
 * primeira tela. Cada controle carrega seu rótulo; a explicação longa vive no
 * `title`, ao alcance de quem precisar.
 */
export function GlobalControls({
  sendingEnabled,
  defaultMode,
  groupsEnabled,
  sendDelaySeconds,
  pollMs,
  debounceMs,
  activeCount,
}: {
  sendingEnabled: boolean;
  defaultMode: ChatMode;
  groupsEnabled: boolean;
  sendDelaySeconds: number;
  pollMs: number;
  debounceMs: number;
  /** Conversas que o agente responde sozinho agora. */
  activeCount: number;
}) {
  const [pending, start] = useTransition();
  const set = (key: string, value: string) =>
    start(() => void updateSetting(key, value));

  /**
   * Três tempos somam a latência da resposta: varredura, silêncio de debounce e
   * espera na fila. Ajustá-los um a um é confuso, então os presets movem os
   * três juntos para combinações que fazem sentido.
   *
   * O debounce nunca vai a zero: pessoas mandam a mesma ideia em três
   * mensagens, e responder à primeira produz três respostas descoordenadas.
   */
  const presets = [
    { nome: "imediato", poll: 500, debounce: 1500, delay: 0, dica: "o mais rápido possível — responde assim que o modelo terminar, sem janela para cancelar" },
    { nome: "rápido", poll: 1000, debounce: 4000, delay: 5, dica: "espera 4s de silêncio antes de responder; 5s para você cancelar" },
    { nome: "calmo", poll: 3000, debounce: 8000, delay: 30, dica: "espera 8s de silêncio; 30s para você cancelar" },
  ];

  const atual =
    presets.find(
      (p) =>
        p.poll === pollMs && p.debounce === debounceMs && p.delay === sendDelaySeconds,
    )?.nome ?? "personalizado";

  const aplicar = (p: (typeof presets)[number]) =>
    start(async () => {
      await updateSetting("poll_ms", String(p.poll));
      await updateSetting("debounce_ms", String(p.debounce));
      await updateSetting("send_delay_seconds", String(p.delay));
    });

  /** Milissegundos em segundos: "0,5s" se lê melhor que "500 ms". */
  const seg = (ms: number) =>
    `${(ms / 1000).toFixed(ms % 1000 === 0 ? 0 : 1).replace(".", ",")}s`;

  const resumo = [
    sendingEnabled ? "envia" : "não envia",
    `1:1 ${defaultMode === "auto" ? "responde" : "só lê"}`,
    `grupos ${groupsEnabled ? "responde" : "só lê"}`,
    `ritmo ${atual}`,
  ].join(" · ");

  return (
    // Recolhido por padrão: são ajustes de uso ocasional, e expandidos comiam a
    // altura que a lista de conversas precisa.
    <details className="card" style={{ marginBottom: 12, padding: "10px 14px" }}>
      <summary style={{ cursor: "pointer", listStyle: "revert", userSelect: "none" }}>
        <span style={{ fontWeight: 500 }}>Ajustes</span>{" "}
        <span className="faint">— {resumo}</span>

        {/*
          * O aviso fica no cabeçalho, e não dentro do painel: os ajustes ficam
          * recolhidos quase sempre, e um alerta que só aparece depois de abrir
          * não alerta ninguém. Aqui ele é visto nas duas posições — inclusive
          * enquanto o Lucas mexe justamente no que o provoca.
          */}
        {sendingEnabled && activeCount > 0 && (
          <span
            className="badge badge-warn summary-aviso"
            title={
              sendDelaySeconds === 0
                ? "As mensagens saem assim que o agente termina de escrever, sem janela para cancelar. Aumente a espera nos ajustes se quiser tempo de revisar."
                : `As mensagens ficam ${sendDelaySeconds}s na fila antes de sair — esse é o tempo que você tem para cancelar em Hoje.`
            }
          >
            responde sozinho em {activeCount} conversa{activeCount > 1 ? "s" : ""}
          </span>
        )}
      </summary>

    <div className="controls" style={{ marginTop: 10, marginBottom: 8 }}>
      <div
        className="control"
        title="Quão rápido o agente responde depois que a mensagem chega, e quanto tempo você tem para cancelar."
      >
        <label>ritmo</label>
        {presets.map((p) => (
          <button
            key={p.nome}
            className={atual === p.nome ? "btn-ok btn-sm" : "btn-sm"}
            disabled={pending}
            onClick={() => aplicar(p)}
            title={p.dica}
          >
            {p.nome}
          </button>
        ))}
        {atual === "personalizado" && (
          <span className="badge">personalizado</span>
        )}

        {/*
          * Os três tempos são momentos de uma sequência, não ajustes soltos — e
          * lidos como números independentes ninguém entende a diferença entre
          * "varredura" e "silêncio". A linha fica ao lado dos presets porque é o
          * que cada um deles significa: mudar o botão muda estes números.
          */}
        <div className="ritmo-linha">
          <span title="De quanto em quanto tempo o Zelo olha se chegou mensagem nova. Não custa nada: é uma consulta a um arquivo no seu Mac.">
            vê <b>{seg(pollMs)}</b>
          </span>
          <i>→</i>
          <span title="Depois de ver, espera este silêncio para o caso de a pessoa ainda estar digitando. Se chegar mensagem enquanto o agente escreve, ele descarta o rascunho e refaz com tudo.">
            espera <b>{seg(debounceMs)}</b>
          </span>
          <i>→</i>
          <span title="Tempo que o modelo leva para ler a conversa e escrever a resposta. Não é ajustável.">
            escreve <b>~10s</b>
          </span>
          <i>→</i>
          <span title="Rascunho pronto parado na fila. É a sua janela para cancelar em Hoje. Em 0 a mensagem sai na hora.">
            envia{" "}
            <b>{sendDelaySeconds === 0 ? "na hora" : `+${sendDelaySeconds}s`}</b>
          </span>
        </div>
      </div>
    </div>

    <div className="controls">
      <div
        className="control"
        title="Interruptor mestre. Desligado, os rascunhos só se acumulam na fila."
      >
        <label>envio</label>
        <button
          className={sendingEnabled ? "btn-ok btn-sm" : "btn-sm"}
          disabled={pending}
          onClick={() => set("sending_enabled", sendingEnabled ? "0" : "1")}
        >
          {sendingEnabled ? "ligado" : "desligado"}
        </button>
      </div>

      <div className="control-sep" />

      <div
        className="control"
        title="Vale para as conversas 1:1 que não têm regra própria na lista."
      >
        <label>padrão 1:1</label>
        <select
          value={defaultMode}
          disabled={pending}
          onChange={(e) => set("default_mode", e.target.value)}
        >
          <option value="off">só lê</option>
          <option value="auto">responde</option>
        </select>
      </div>

      <div
        className="control"
        title="Independente do padrão 1:1 — audiência maior, menos contexto."
      >
        <label>grupos</label>
        <button
          className={groupsEnabled ? "btn-ok btn-sm" : "btn-sm"}
          disabled={pending}
          onClick={() => set("groups_enabled", groupsEnabled ? "0" : "1")}
        >
          {groupsEnabled ? "responde" : "só lê"}
        </button>
      </div>

      <div className="control-sep" />

      <div
        className="control"
        title="Depois de escrever, o agente espera este tempo antes de mandar. É a sua janela para cancelar em Hoje. Em 0 a mensagem sai na hora."
      >
        <label>espera</label>
        <input
          type="number"
          min={0}
          max={600}
          defaultValue={sendDelaySeconds}
          key={`delay-${sendDelaySeconds}`}
          disabled={pending}
          style={{ width: 56 }}
          onBlur={(e) => {
            const value = Math.max(
              0,
              Math.min(600, Number.parseInt(e.target.value, 10) || 0),
            );
            if (value !== sendDelaySeconds) set("send_delay_seconds", String(value));
          }}
        />
        <span className="faint">s antes de enviar</span>
      </div>

    </div>
    </details>
  );
}
