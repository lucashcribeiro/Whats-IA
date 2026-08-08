import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { Space_Grotesk, Work_Sans, JetBrains_Mono } from "next/font/google";
import { getSettings } from "@zelo/core/store";
import { countOpenPromises } from "@zelo/core/promises";
import { zelo } from "@/lib/db";
import { NavLink } from "./nav-link";
import { requireAuth } from "@/lib/auth";
import { KillSwitch } from "./kill-switch";
import { AutoRefresh } from "./auto-refresh";
import { Logo } from "./logo";
import { ThemeToggle } from "./theme-toggle";
import "./globals.css";

export const metadata: Metadata = {
  title: "Zelo",
  description: "Agente de WhatsApp local",
};

export const dynamic = "force-dynamic";

// Tipografia do brand book do Vetor. `next/font` baixa e serve localmente, sem
// requisição a CDN em tempo de execução.
const display = Space_Grotesk({
  subsets: ["latin"],
  weight: ["500", "700"],
  variable: "--font-display",
});
const body = Work_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-body",
});
const mono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono",
});

/**
 * O tema vem de um cookie, e não do localStorage.
 *
 * Com localStorage era preciso um <script> no topo do body para aplicar o tema
 * antes da primeira pintura — e um <script> dentro de um componente React nunca
 * executa na navegação do cliente, além de fazer o servidor e o navegador
 * discordarem do HTML. Lendo o cookie aqui, o atributo já sai correto do
 * servidor: sem script, sem pisco e sem divergência de hidratação.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const tema = (await cookies()).get("zelo-tema")?.value;
  const temaFixo = tema === "light" || tema === "dark" ? tema : undefined;

  // A guarda mora aqui de propósito: uma página nova nasce protegida sem
  // ninguém lembrar de nada. O proxy já filtrou quem não tem cookie nenhum;
  // esta é a checagem que confere a assinatura e vale de verdade.
  const caminho = (await headers()).get("x-zelo-path") ?? "";
  const naTelaDeLogin = caminho.startsWith("/login");
  if (!naTelaDeLogin) await requireAuth();

  // A tela de login não usa a casca do painel: barra lateral com kill switch
  // atrás de quem ainda não entrou seria mostrar o que ele não pode tocar.
  if (naTelaDeLogin) {
    return (
      <html
        lang="pt-BR"
        data-theme={temaFixo}
        className={`${display.variable} ${body.variable} ${mono.variable}`}
      >
        <body>{children}</body>
      </html>
    );
  }

  const settings = getSettings(zelo());
  // O que o agente prometeu e ainda não foi cumprido. Fica na barra porque a
  // dívida não some ao trocar de página.
  const promessas = countOpenPromises(zelo());
  const var_gap = "var(--sp-1)";

  return (
    <html
      lang="pt-BR"
      data-theme={temaFixo}
      className={`${display.variable} ${body.variable} ${mono.variable}`}
    >
      <body>
        <div className="shell">
          <nav className="sidebar">
            <div className="brand">
              <Logo />
              <div>
                Zelo
                <small>agente de WhatsApp</small>
              </div>
            </div>

            <NavLink href="/">Hoje</NavLink>
            <NavLink href="/outbox">Fila</NavLink>
            <NavLink href="/chats">Conversas</NavLink>
            <NavLink href="/agenda">Agenda</NavLink>
            <NavLink href="/agentes">Agentes</NavLink>
            <NavLink href="/etiquetas">Etiquetas</NavLink>
            <NavLink href="/provedores">Provedores</NavLink>
            <NavLink href="/contexto">Contexto</NavLink>
            <NavLink href="/avaliacao">Avaliação</NavLink>
            <NavLink href="/analise">Análise</NavLink>

            {/* Rodapé enxuto: os três estados cabem numa linha de chips, e os
                detalhes ficam em Conversas. A barra precisa caber sem rolar. */}
            <div style={{ marginTop: "auto", paddingTop: "var(--sp-4)" }}>
              <div className="row" style={{ gap: var_gap, marginBottom: "var(--sp-2)" }}>
                <span
                  className={settings.sendingEnabled ? "badge badge-ok" : "badge"}
                  title="Envio automático"
                >
                  {settings.sendingEnabled ? "envia" : "não envia"}
                </span>
                {settings.defaultMode === "auto" && (
                  <span className="badge badge-accent" title="Padrão 1:1">
                    1:1
                  </span>
                )}
                {settings.groupsEnabled && (
                  <span className="badge badge-accent" title="Grupos">
                    grupos
                  </span>
                )}
                {promessas.total > 0 && (
                  <a
                    href="/"
                    className={
                      promessas.vencidas > 0 ? "badge badge-danger" : "badge"
                    }
                    title={
                      promessas.vencidas > 0
                        ? `${promessas.vencidas} promessa(s) com prazo estourado — alguém está esperando há mais tempo que o combinado.`
                        : "Compromissos que o agente assumiu no seu nome e ainda não foram cumpridos."
                    }
                  >
                    {promessas.total} pendência{promessas.total > 1 ? "s" : ""}
                  </a>
                )}
              </div>
              <div style={{ marginBottom: "var(--sp-2)" }}>
                <AutoRefresh />
              </div>
              <div style={{ marginBottom: "var(--sp-2)" }}>
                <ThemeToggle />
              </div>
              <KillSwitch active={settings.killSwitch} />
            </div>
          </nav>

          <main className="main">{children}</main>
        </div>
      </body>
    </html>
  );
}
