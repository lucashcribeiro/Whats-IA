"use client";

import { useState, useTransition } from "react";
import { loginAction } from "@/lib/actions";

export function LoginForm({ de, email: inicial }: { de: string; email: string }) {
  const [pending, start] = useTransition();
  const [email, setEmail] = useState(inicial);
  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  const entrar = () =>
    start(async () => {
      setErro(null);
      const ok = await loginAction(email, senha, de);
      // Só chega aqui quando falhou: no sucesso a ação redireciona.
      if (!ok) {
        // Sem dizer qual dos dois errou: contar isso confirma um e-mail válido.
        setErro("E-mail ou senha incorretos.");
        setSenha("");
      }
    });

  return (
    <div className="card">
      <label className="faint" htmlFor="email">
        e-mail
      </label>
      <input
        id="email"
        type="email"
        value={email}
        autoComplete="username"
        onChange={(e) => setEmail(e.target.value)}
        style={{ width: "100%", marginTop: 4, marginBottom: "var(--sp-3)" }}
      />

      <label className="faint" htmlFor="senha">
        senha
      </label>
      <input
        id="senha"
        type="password"
        value={senha}
        autoComplete="current-password"
        onChange={(e) => setSenha(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && senha !== "" && email !== "" && !pending) entrar();
        }}
        style={{ width: "100%", marginTop: 4 }}
      />

      <button
        className="btn-ok"
        disabled={pending || senha === "" || email === ""}
        onClick={entrar}
        style={{ marginTop: "var(--sp-3)", width: "100%" }}
      >
        {pending ? "…" : "Entrar"}
      </button>

      {erro && (
        <div style={{ marginTop: "var(--sp-2)", color: "var(--danger)" }}>
          {erro}
        </div>
      )}
    </div>
  );
}
