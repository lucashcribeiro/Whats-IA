import { config, hasCalendar, hasWhisper } from "@zelo/core/config";
import { maxMessageRowid, openBridgeDb } from "@zelo/core/bridge";
import { getCursor, getSettings, openZeloDb, setCursor } from "@zelo/core/store";
import { ensureStyleProfile } from "./style.ts";
import { drainOutbox } from "./sender.ts";
import { recoverStuckSending } from "@zelo/core/store";
import { SYNC_INTERVAL_MS, syncCalendar } from "./calendar-sync.ts";
import { getSchedulingRules } from "@zelo/core/calendar";
import {
  collectNewMessages,
  createWatcherState,
  processPending,
} from "./watcher.ts";
import { log } from "./log.ts";

const zeloDb = openZeloDb();
const bridgeDb = openBridgeDb();

/**
 * No primeiro boot o cursor está em zero, e todo o histórico importado do
 * WhatsApp — que pode ser de anos — apareceria como "mensagem nova". O agente
 * tentaria responder a conversas encerradas há meses.
 *
 * Posicionar o cursor no fim do que já existe torna o primeiro boot inerte:
 * o daemon só reage ao que chegar a partir de agora.
 */
if (getCursor(zeloDb) === 0) {
  const head = maxMessageRowid(bridgeDb);
  setCursor(zeloDb, head);
  log.info("primeiro boot: cursor posicionado no fim do histórico", {
    rowid: head,
  });
}

// Rascunhos que ficaram 'sending' de um processo que morreu no meio do POST.
//
// Não há como saber se chegaram. Ficam marcados como falha e NÃO voltam para a
// fila: reenviar às cegas é justamente o duplicado que a reivindicação existe
// para impedir. O Lucas vê na Fila e decide.
const presos = recoverStuckSending(zeloDb);
if (presos > 0) {
  log.warn("rascunhos presos em envio, marcados como falha", { qtd: presos });
}

const settings = getSettings(zeloDb);
log.info("Zelo iniciando", {
  modelo: config.model,
  envio: settings.sendingEnabled ? "LIGADO" : "desligado",
  padrao: settings.defaultMode,
  grupos: settings.groupsEnabled ? "auto" : "off",
  delay: `${settings.sendDelaySeconds}s`,
  poll: `${settings.pollMs}ms`,
  debounce: `${settings.debounceMs}ms`,
  agenda: hasCalendar() ? "sim" : "não",
  audio: hasWhisper() ? "sim" : "não",
});

if (settings.killSwitch) {
  log.warn("kill switch está LIGADO — nada será processado nem enviado");
}

const styleCard = await ensureStyleProfile(zeloDb, bridgeDb);
if (!styleCard) {
  log.warn(
    "sem perfil de tom: as respostas vão soar genéricas até haver histórico suficiente",
  );
}

const state = createWatcherState(styleCard);

let stopping = false;
let ticking = false;
/** Começa em 0 para a primeira rodada já sincronizar. */
let lastCalendarSync = 0;

async function tick(): Promise<void> {
  // Um tick lento não pode empilhar sobre o próximo — o loop lida com uma
  // rodada por vez.
  if (ticking || stopping) return;
  ticking = true;
  try {
    const found = collectNewMessages(zeloDb, bridgeDb, state);
    if (found > 0) log.info("mensagens novas", { qtd: found });

    await processPending(zeloDb, bridgeDb, state);
    await drainOutbox(zeloDb);

    // A agenda é espelhada em segundo plano para que a interface não pague os
    // ~14s da consulta. Só roda quando o agendamento está ligado.
    if (
      getSchedulingRules(zeloDb).enabled &&
      Date.now() - lastCalendarSync > SYNC_INTERVAL_MS
    ) {
      lastCalendarSync = Date.now();
      void syncCalendar(zeloDb).catch((err) =>
        log.warn("agenda: sync falhou", { erro: String(err).slice(0, 120) }),
      );
    }
  } catch (err) {
    // Nenhuma falha de rodada derruba o daemon: ele precisa sobreviver ao
    // bridge reiniciando, à rede caindo e à API ficando indisponível.
    log.error("erro no ciclo", { erro: String(err).slice(0, 300) });
  } finally {
    ticking = false;
  }
}

/**
 * O intervalo é relido a cada rodada em vez de fixado num setInterval: assim,
 * mudar o ritmo na interface vale imediatamente, sem reiniciar o daemon.
 */
let timer: NodeJS.Timeout;
function schedule(): void {
  if (stopping) return;
  const { pollMs } = getSettings(zeloDb);
  timer = setTimeout(async () => {
    await tick();
    schedule();
  }, pollMs);
}

void tick();
schedule();

log.info(
  `observando (poll ${settings.pollMs}ms, debounce ${settings.debounceMs}ms)`,
);

function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  log.info(`recebi ${signal}, encerrando`);
  clearTimeout(timer);
  zeloDb.close();
  bridgeDb.close();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
