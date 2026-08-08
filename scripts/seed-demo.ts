/**
 * Cria um banco de bridge falso com conversas plausíveis.
 *
 * Serve para exercitar o pipeline inteiro — watcher, classificador, fila,
 * painel — antes de o WhatsApp real estar conectado, e para reproduzir
 * problemas sem depender de mensagens de pessoas de verdade.
 *
 * Uso:
 *   pnpm demo:seed
 *   ZELO_BRIDGE_DB=data/demo-messages.db ZELO_DB=data/demo-zelo.db pnpm daemon
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = resolve(root, "data/demo-messages.db");

for (const suffix of ["", "-wal", "-shm"]) {
  rmSync(dbPath + suffix, { force: true });
}
mkdirSync(dirname(dbPath), { recursive: true });

const db = new DatabaseSync(dbPath);
db.exec("PRAGMA journal_mode=WAL;");
db.exec(`
  CREATE TABLE chats (
    jid TEXT PRIMARY KEY, name TEXT, last_message_time TIMESTAMP
  );
  CREATE TABLE messages (
    id TEXT, chat_jid TEXT, sender TEXT, content TEXT, timestamp TIMESTAMP,
    is_from_me BOOLEAN, media_type TEXT, filename TEXT, url TEXT,
    media_key BLOB, file_sha256 BLOB, file_enc_sha256 BLOB, file_length INTEGER,
    PRIMARY KEY (id, chat_jid)
  );
`);

type Turn = { me: boolean; text: string; media?: string };

const CONVERSAS: { jid: string; nome: string; turns: Turn[] }[] = [
  {
    jid: "5511988887777@s.whatsapp.net",
    nome: "Marina Costa",
    turns: [
      { me: false, text: "oi Lucas, tudo bem?" },
      { me: true, text: "opa Marina, tudo e você?" },
      { me: false, text: "tudo! consegue me atender quinta de manhã?" },
      { me: false, text: "preciso fechar aquele orçamento até sexta" },
    ],
  },
  {
    jid: "5511977776666@s.whatsapp.net",
    nome: "Pedro (irmão)",
    turns: [
      { me: false, text: "mano vc vai no aniversário da tia domingo?" },
      { me: true, text: "acho que sim, que horas?" },
      { me: false, text: "meio dia. leva a sobremesa?" },
    ],
  },
  {
    jid: "5511966665555@s.whatsapp.net",
    nome: "Dr. Almeida",
    turns: [
      { me: true, text: "boa tarde doutor, consegui remarcar?" },
      { me: false, text: "Boa tarde Lucas. Sim, remarquei para dia 14 às 16h." },
      { me: false, text: "Por favor confirme se está bom para você." },
    ],
  },
  {
    jid: "5511955554444@s.whatsapp.net",
    nome: "Camila",
    turns: [
      { me: false, text: "kkkkk vc viu aquele vídeo que te mandei" },
      { me: true, text: "vi kkkk absurdo" },
      { me: false, text: "" , media: "audio" },
    ],
  },
  {
    jid: "5511944443333@s.whatsapp.net",
    nome: "João Locação",
    turns: [
      { me: false, text: "Bom dia! O pagamento do aluguel venceu ontem." },
      { me: false, text: "Consegue regularizar hoje? Qualquer coisa me avisa." },
    ],
  },
  {
    jid: "120363111222333444@g.us",
    nome: "Churrasco do Sábado",
    turns: [
      { me: false, text: "gente quem leva a carne?" },
      { me: false, text: "eu levo a bebida" },
      { me: false, text: "Lucas vc leva o carvão?" },
    ],
  },
  {
    jid: "5511933332222@s.whatsapp.net",
    nome: "Ana RH",
    turns: [
      { me: false, text: "Lucas, bom dia! Tudo certo com a documentação?" },
      { me: true, text: "bom dia Ana! mandei tudo ontem por email" },
      { me: false, text: "Perfeito, recebi. Obrigada!" },
    ],
  },
  {
    jid: "5511922221111@s.whatsapp.net",
    nome: "Promoções Loja X",
    turns: [
      { me: false, text: "🔥 SUPER OFERTA! 70% OFF só hoje! Clique aqui" },
    ],
  },
];

const insertChat = db.prepare(
  "INSERT INTO chats (jid, name, last_message_time) VALUES (?, ?, ?)",
);
const insertMsg = db.prepare(
  `INSERT INTO messages
     (id, chat_jid, sender, content, timestamp, is_from_me, media_type, filename, url, file_length)
   VALUES (?, ?, ?, ?, ?, ?, ?, '', '', 0)`,
);

// Formato de timestamp do driver Go (espaço no lugar do "T", com offset).
function goTimestamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}-03:00`
  );
}

let clock = Date.now() - 90 * 60_000;
let counter = 0;

for (const conversa of CONVERSAS) {
  let last = new Date(clock);
  for (const turn of conversa.turns) {
    clock += 60_000 + Math.floor(counter % 7) * 30_000;
    last = new Date(clock);
    insertMsg.run(
      `demo-${++counter}`,
      conversa.jid,
      turn.me ? "me" : conversa.jid,
      turn.text,
      goTimestamp(last),
      turn.me ? 1 : 0,
      turn.media ?? "",
    );
  }
  insertChat.run(conversa.jid, conversa.nome, goTimestamp(last));
}

// Mensagens próprias antigas, para o extrator de perfil de tom ter material.
const MINHAS = [
  "opa, beleza? consigo sim, só me confirma o horário depois",
  "fechou, vou ver aqui e te falo ainda hoje",
  "desculpa a demora, tava numa reunião. o que precisa?",
  "acho que consigo sim, deixa eu conferir a agenda",
  "boa! qualquer coisa me chama que a gente resolve",
  "pode deixar comigo, amanhã te dou um retorno",
  "poxa que chato, mas relaxa que a gente dá um jeito",
  "então, o negócio é o seguinte: preciso ver isso com calma antes",
  "manda ai que eu dou uma olhada hoje à noite",
  "eita, esqueci completamente. me perdoa, vou fazer agora",
];

let past = Date.now() - 30 * 86_400_000;
for (const [i, texto] of MINHAS.entries()) {
  past += 3600_000;
  insertMsg.run(
    `demo-own-${i}`,
    CONVERSAS[i % CONVERSAS.length]!.jid,
    "me",
    texto,
    goTimestamp(new Date(past)),
    1,
    "",
  );
}

const count = db.prepare("SELECT COUNT(*) AS c FROM messages").get() as Record<string, unknown>;
db.close();

console.log(`
Banco de demonstração criado: data/demo-messages.db
  ${CONVERSAS.length} conversas · ${Number(count["c"])} mensagens

Rode o daemon contra ele (sem tocar no WhatsApp real):

  ZELO_BRIDGE_DB=data/demo-messages.db ZELO_DB=data/demo-zelo.db pnpm daemon

E o painel, em outro terminal:

  ZELO_BRIDGE_DB=data/demo-messages.db ZELO_DB=data/demo-zelo.db pnpm web
`);
