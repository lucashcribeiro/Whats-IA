import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { promisify } from "node:util";
import { config, hasWhisper } from "@zelo/core/config";
import { log } from "./log.ts";

const run = promisify(execFile);

/**
 * Transcreve um áudio do WhatsApp localmente com whisper.cpp.
 *
 * Local por decisão, não por acaso: áudio de conversa pessoal é o material mais
 * sensível que passa por aqui, e mandá-lo para um serviço de transcrição
 * ampliaria muito a superfície de exposição. Nada sai da máquina.
 *
 * Sem whisper configurado, devolve null e o agente responde reconhecendo que
 * recebeu um áudio sem fingir tê-lo entendido.
 */
export async function transcribeAudio(
  messageId: string,
  chatJid: string,
): Promise<string | null> {
  if (!hasWhisper()) return null;

  let mediaPath: string | null = null;
  try {
    const res = await fetch(`${config.bridgeUrl}/api/download`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message_id: messageId, chat_jid: chatJid }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      log.warn("download de mídia falhou", { status: res.status });
      return null;
    }

    const body = (await res.json()) as { success?: boolean; path?: string };
    if (!body.success || !body.path) return null;
    mediaPath = body.path;

    // whisper.cpp escreve <input>.txt ao lado do arquivo com -otxt.
    await run(
      config.whisperBin,
      [
        "-m", config.whisperModel,
        "-f", mediaPath,
        "-l", "pt",
        "-otxt",
        "-nt",       // sem timestamps
        "--no-prints",
      ],
      { timeout: 180_000, maxBuffer: 10 * 1024 * 1024 },
    );

    const text = (await readFile(`${mediaPath}.txt`, "utf8")).trim();
    await rm(`${mediaPath}.txt`, { force: true });

    if (text === "") return null;
    log.info("áudio transcrito", { chars: text.length });
    return text;
  } catch (err) {
    log.warn("transcrição falhou", { erro: String(err).slice(0, 200) });
    return null;
  }
}
