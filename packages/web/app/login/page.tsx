import { redirect } from "next/navigation";
import { getEmail } from "@zelo/core/auth";
import { zelo } from "@/lib/db";
import { currentSession, painelAberto } from "@/lib/auth";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ de?: string }>;
}) {
  // Já logado não vê tela de login — cair aqui de novo depois de entrar é o
  // tipo de detalhe que faz o painel parecer quebrado.
  const { authed } = await currentSession();
  if (authed) redirect("/");

  const { de } = await searchParams;
  const semSenha = painelAberto();

  return (
    <main
      style={{
        minHeight: "100dvh",
        display: "grid",
        placeItems: "center",
        padding: "var(--sp-5)",
      }}
    >
      <div style={{ width: "100%", maxWidth: 340 }}>
        <h1 style={{ marginBottom: 3 }}>Zelo</h1>
        <p className="subtitle" style={{ marginBottom: "var(--sp-5)" }}>
          {semSenha
            ? "Este painel ainda não tem senha, e por isso está trancado."
            : "Entre para continuar."}
        </p>

        {semSenha ? (
          <div className="card">
            <p style={{ marginBottom: "var(--sp-3)" }}>
              Rode isto no terminal, na pasta do projeto:
            </p>
            <pre
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                padding: "var(--sp-3)",
                overflowX: "auto",
              }}
            >
              pnpm senha
            </pre>
            <p className="faint" style={{ marginTop: "var(--sp-3)" }}>
              Ele pede a senha duas vezes e guarda só o hash. Depois recarregue
              esta página.
            </p>
          </div>
        ) : (
          <LoginForm de={de ?? "/"} email={semSenha ? "" : getEmail(zelo())} />
        )}
      </div>
    </main>
  );
}
