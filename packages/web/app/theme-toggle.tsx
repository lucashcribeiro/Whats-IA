"use client";

import { useEffect, useState } from "react";

/**
 * Escolha de tema, com "sistema" como padrão.
 *
 * Antes o tema vinha só de `prefers-color-scheme`, e não havia como discordar
 * do Mac: quem trabalha com a tela escura o dia todo mas quer o painel claro
 * não tinha saída. As três opções ficam explícitas, e "sistema" continua sendo
 * o comportamento de quem nunca mexer nisto.
 *
 * O valor mora num cookie, e não no `localStorage`, para que o servidor possa
 * lê-lo e já mandar o HTML com o tema certo — ver `layout.tsx`. Assim não é
 * preciso um script aplicando o tema depois, nem a página nasce clara e
 * escurece ao hidratar.
 */

type Tema = "system" | "light" | "dark";

const OPCOES: { valor: Tema; rotulo: string; dica: string }[] = [
  { valor: "light", rotulo: "claro", dica: "Sempre claro" },
  { valor: "dark", rotulo: "escuro", dica: "Sempre escuro" },
  { valor: "system", rotulo: "auto", dica: "Acompanha o tema do macOS" },
];

export function ThemeToggle() {
  // Começa em null e não em "system": o valor real vive no localStorage, que o
  // servidor não conhece. Renderizar um palpite aqui daria divergência de
  // hidratação sempre que o Lucas tivesse escolhido outra coisa.
  const [tema, setTema] = useState<Tema | null>(null);

  useEffect(() => {
    const salvo = document.cookie
      .split("; ")
      .find((c) => c.startsWith("zelo-tema="))
      ?.split("=")[1] as Tema | undefined;
    setTema(salvo ?? "system");
  }, []);

  const escolher = (valor: Tema) => {
    setTema(valor);
    // Um ano de validade e escopo global: o servidor lê este cookie no layout
    // e já devolve o HTML com o tema aplicado.
    document.cookie = `zelo-tema=${valor}; path=/; max-age=31536000; samesite=lax`;
    const raiz = document.documentElement;
    if (valor === "system") raiz.removeAttribute("data-theme");
    else raiz.setAttribute("data-theme", valor);
  };

  return (
    <div className="tema" role="group" aria-label="Tema">
      {OPCOES.map((o) => (
        <button
          key={o.valor}
          className={tema === o.valor ? "tema-btn is-on" : "tema-btn"}
          onClick={() => escolher(o.valor)}
          title={o.dica}
          aria-pressed={tema === o.valor}
        >
          {o.rotulo}
        </button>
      ))}
    </div>
  );
}
