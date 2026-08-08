import { openBridgeDb } from "@zelo/core/bridge";
import { openZeloDb } from "@zelo/core/store";

export const dynamic = "force-dynamic";
// SSE precisa do runtime Node: o Edge não sustenta uma resposta aberta com
// acesso a SQLite local.
export const runtime = "nodejs";

/**
 * Fluxo de eventos que avisa o navegador quando algo mudou.
 *
 * Sonda o maior rowid do banco do bridge a cada segundo. É uma leitura de
 * índice — custo desprezível — e dá latência de até 1s entre a mensagem tocar
 * o celular e a tela mudar, sem depender de o WhatsApp expor qualquer webhook.
 *
 * Vigiar o arquivo com `fs.watch` seria mais imediato, mas o SQLite em WAL
 * escreve no `-wal` em rajadas e dispara eventos demais, inclusive para
 * escritas que não são mensagem nenhuma.
 */
export async function GET(request: Request): Promise<Response> {
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const zeloDb = openZeloDb();
      let bridgeDb: ReturnType<typeof openBridgeDb> | null = null;
      try {
        bridgeDb = openBridgeDb();
      } catch {
        // Bridge ainda não conectado: o fluxo segue e passa a emitir assim que
        // o banco existir numa próxima conexão.
      }

      let lastBridge = -1;
      let lastOutbox = -1;
      let lastTriage = -1;
      let closed = false;

      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          closed = true;
        }
      };

      const num = (raw: unknown): number => {
        if (typeof raw === "bigint") return Number(raw);
        const n = Number(raw ?? 0);
        return Number.isFinite(n) ? n : 0;
      };

      const check = () => {
        if (closed) return;
        try {
          const bridgeRow = bridgeDb
            ?.prepare("SELECT MAX(rowid) AS m FROM messages")
            .get() as Record<string, unknown> | undefined;
          const outboxRow = zeloDb
            .prepare("SELECT MAX(id) AS m FROM outbox")
            .get() as Record<string, unknown> | undefined;
          const triageRow = zeloDb
            .prepare("SELECT COUNT(*) AS c FROM triage")
            .get() as Record<string, unknown> | undefined;

          const bridge = num(bridgeRow?.["m"]);
          const outbox = num(outboxRow?.["m"]);
          const triage = num(triageRow?.["c"]);

          const first = lastBridge === -1;
          const changed =
            bridge !== lastBridge || outbox !== lastOutbox || triage !== lastTriage;

          lastBridge = bridge;
          lastOutbox = outbox;
          lastTriage = triage;

          // A primeira leitura só estabelece a linha de base — avisar aqui
          // provocaria um refresh redundante logo após o carregamento.
          if (changed && !first) send("change", { bridge, outbox, triage });
        } catch {
          // Uma leitura falha (bridge escrevendo) não derruba o fluxo.
        }
      };

      check();
      const poll = setInterval(check, 1000);
      // Proxies e o próprio navegador encerram conexões ociosas; o comentário
      // periódico mantém o canal vivo sem disparar refresh.
      const beat = setInterval(() => {
        if (!closed) {
          try {
            controller.enqueue(encoder.encode(": ping\n\n"));
          } catch {
            closed = true;
          }
        }
      }, 20_000);

      const cleanup = () => {
        closed = true;
        clearInterval(poll);
        clearInterval(beat);
        zeloDb.close();
        bridgeDb?.close();
        try {
          controller.close();
        } catch {
          // já encerrado
        }
      };

      request.signal.addEventListener("abort", cleanup);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // Impede buffering em qualquer proxy no caminho — sem isto os eventos
      // chegam em blocos e a sensação de tempo real se perde.
      "X-Accel-Buffering": "no",
    },
  });
}
