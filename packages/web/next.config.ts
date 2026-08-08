import type { NextConfig } from "next";

const config: NextConfig = {
  // O core é TypeScript não compilado, consumido direto do workspace.
  transpilePackages: ["@zelo/core", "@zelo/daemon"],
  typescript: {
    // O typecheck do monorepo roda em `pnpm typecheck`, contra todos os pacotes
    // de uma vez. Repetir aqui só torna o build mais lento.
    ignoreBuildErrors: true,
  },
  experimental: {
    // As páginas leem SQLite direto; nada de serialização entre processos.
    serverActions: { bodySizeLimit: "1mb" },
  },
};

export default config;
