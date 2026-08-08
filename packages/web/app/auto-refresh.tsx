"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

type Estado = "conectando" | "ao-vivo" | "caiu" | "pausado";

/**
 * Atualização em tempo real via Server-Sent Events.
 *
 * O servidor mantém a conexão aberta e avisa quando o banco muda; o navegador
 * só reage. Isso troca a espera fixa do polling por latência de até um segundo
 * — o tempo entre a mensagem tocar o WhatsApp e a tela mudar.
 *
 * `router.refresh()` re-executa os Server Components e troca o conteúdo no
 * lugar, preservando o que foi digitado na busca e a posição do scroll.
 */
export function AutoRefresh() {
  const router = useRouter();
  // Pausa e conexão são coisas diferentes e por isso vivem separadas.
  //
  // Antes o efeito dependia do estado inteiro, e o rótulo mudar de "conectando"
  // para "ao vivo" derrubava a conexão que tinha acabado de abrir. Pior na
  // queda: o navegador reconecta sozinho, o "open" mudava o estado, o efeito
  // rodava de novo e fechava a conexão recém-restabelecida — duas lógicas de
  // reconexão brigando. Só a pausa deve abrir e fechar o stream.
  const [pausado, setPausado] = useState(false);
  const [conexao, setConexao] = useState<Estado>("conectando");
  const [ultima, setUltima] = useState<number | null>(null);
  const [ago, setAgo] = useState(0);

  const estado: Estado = pausado ? "pausado" : conexao;

  useEffect(() => {
    if (pausado) return;

    const source = new EventSource("/api/stream");

    source.addEventListener("open", () => setConexao("ao-vivo"));

    source.addEventListener("change", () => {
      router.refresh();
      setUltima(Date.now());
      setAgo(0);
    });

    source.addEventListener("error", () => {
      // O EventSource reconecta sozinho; o rótulo só reflete o estado atual.
      setConexao("caiu");
    });

    return () => source.close();
  }, [router, pausado]);

  useEffect(() => {
    if (ultima === null) return;
    const timer = setInterval(
      () => setAgo(Math.floor((Date.now() - ultima) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, [ultima]);

  const alternar = () => {
    setPausado((p) => !p);
    setConexao("conectando");
  };

  // "há 308s" ao lado de "ao vivo" se lê como conexão travada, quando na
  // verdade significa que o WhatsApp está quieto. O rótulo diz o que aconteceu,
  // e a unidade acompanha a grandeza — ninguém converte 308 segundos de cabeça.
  const desde = (s: number) =>
    s < 60
      ? `${s}s`
      : s < 3600
        ? `${Math.floor(s / 60)} min`
        : `${Math.floor(s / 3600)}h`;

  const rotulo =
    estado === "pausado"
      ? "‖ pausado"
      : estado === "caiu"
        ? "◌ reconectando"
        : estado === "conectando"
          ? "◌ conectando"
          : "● ao vivo";

  return (
    <div className="row" style={{ gap: 6 }}>
      <button
        className={estado === "ao-vivo" ? "btn-sm btn-ok" : "btn-sm"}
        onClick={alternar}
        title={
          estado === "ao-vivo"
            ? "Recebendo atualizações em tempo real"
            : "Clique para retomar"
        }
      >
        {rotulo}
      </button>
      {estado === "ao-vivo" && ultima !== null && (
        <span className="faint" title="Quando a última mensagem chegou">
          {ago < 10 ? "agora" : `sem novidade há ${desde(ago)}`}
        </span>
      )}
    </div>
  );
}
