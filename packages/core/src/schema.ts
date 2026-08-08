/**
 * Schema do zelo.db.
 *
 * Vive como string TypeScript, e não como um .sql lido em runtime, porque o
 * core é consumido de dois jeitos: pelo daemon (Node executando o fonte, onde
 * `import.meta.dirname` existe) e pelo Next, que bundla o módulo e deixa esse
 * caminho indefinido. Uma constante funciona nos dois.
 */
export const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- Configuração global. Valores são texto; o código converte.
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Agentes: conjuntos de instruções para tipos diferentes de resposta.
--
-- As instruções do agente são SOMADAS ao núcleo do system prompt, nunca o
-- substituem. O núcleo carrega o formato da saída e as regras que não podem
-- ser desligadas — isolamento entre conversas, não inventar fatos, anonimato
-- do Lucas. Um agente define persona e prioridades, não a fronteira de
-- segurança.
--
-- A exceção deliberada é a coluna speaks_as. Ela é o único ponto em que o núcleo muda
-- de forma, e existe porque uma persona assumida como IA não cabe em instrução
-- somada: o núcleo diz "não se identifique como IA" e o agente diria o
-- contrário, com as duas frases chegando juntas ao modelo. O resultado
-- observável era a persona se apresentando numa mensagem e negando na
-- seguinte.
CREATE TABLE IF NOT EXISTS agents (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  description  TEXT,
  instructions TEXT NOT NULL,
  -- Vazio herda o modelo global. Cada agente pode escolher o seu: conversa
  -- delicada merece um modelo mais capaz, confirmação de horário não.
  model        TEXT NOT NULL DEFAULT '',
  -- 'lucas' escreve como se fosse ele e nunca admite ser IA — o comportamento
  -- de sempre. 'persona' fala em nome dele com identidade própria e assumida.
  speaks_as    TEXT NOT NULL DEFAULT 'lucas'
                 CHECK (speaks_as IN ('lucas', 'persona')),
  persona_name TEXT NOT NULL DEFAULT '',
  -- Repertório da persona: o que ela SABE, para entender o assunto. Não é o
  -- que ela conta. O anonimato do Lucas continua valendo por cima disto.
  persona_brief TEXT NOT NULL DEFAULT '',
  -- Uma IA assumida imitando o jeito do Lucas de escrever cai no vale da
  -- estranheza. Persona própria desliga isto e escreve com a voz dela.
  uses_style_card INTEGER NOT NULL DEFAULT 1,
  -- Quando ficar calada. Entra no prompt.
  reply_policy TEXT NOT NULL DEFAULT '',
  -- Abaixo disto o rascunho não é enfileirado. Diferente de reply_policy, este
  -- não é instrução: é checado no watcher depois de o modelo responder.
  min_confidence REAL NOT NULL DEFAULT 0,
  is_default   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

-- Etiquetas da triagem: o que rotula cada conversa na tela Hoje.
--
-- Viraram tabela para o Lucas poder renomear e criar as suas. São globais de
-- propósito: a tela Hoje é uma visão única sobre todas as conversas, e
-- vocabulário por agente faria duas famílias de etiqueta se misturarem na
-- mesma lista.
CREATE TABLE IF NOT EXISTS categories (
  slug        TEXT PRIMARY KEY,
  label       TEXT NOT NULL,
  description TEXT NOT NULL,
  position    INTEGER NOT NULL,
  -- A etiqueta do silêncio: recebendo-a, o agente não responde. É o único jeito
  -- que ele tem de decidir ficar calado, e por isso ao menos uma sempre existe.
  -- O código olha esta flag, e não um slug literal — senão renomear a etiqueta
  -- pelo painel quebraria a decisão de não responder sem aviso nenhum.
  silent      INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL
);

-- Override por chat. A ausência de linha significa "usa o default global".
CREATE TABLE IF NOT EXISTS chat_rules (
  chat_jid     TEXT PRIMARY KEY,
  mode         TEXT NOT NULL CHECK (mode IN ('auto', 'off', 'ignorar')),
  persona_note TEXT,
  agent_id     INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  updated_at   TEXT NOT NULL
);

-- Cursor do watcher sobre messages.rowid do bridge. Linha única.
CREATE TABLE IF NOT EXISTS watch_state (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  last_rowid INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

-- Fila de envio e, ao mesmo tempo, log de auditoria. Nada é apagado daqui:
-- as linhas só mudam de status.
CREATE TABLE IF NOT EXISTS outbox (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_jid           TEXT NOT NULL,
  trigger_message_id TEXT,
  draft              TEXT NOT NULL,
  confidence         REAL,
  reasoning          TEXT,
  -- 'sending' é o estado de quem já foi reivindicado e está com o POST em voo.
  -- Existe porque a fila é compartilhada entre o daemon e o painel: sem um
  -- estado para "alguém já pegou", os dois enviavam a mesma linha e a mensagem
  -- chegava duas vezes no WhatsApp.
  status             TEXT NOT NULL
                       CHECK (status IN ('pending', 'sending', 'sent',
                                         'cancelled', 'failed')),
  scheduled_at       TEXT NOT NULL,
  sent_at            TEXT,
  error              TEXT,
  tokens_in          INTEGER,
  tokens_out         INTEGER,
  created_at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_outbox_due  ON outbox (status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_outbox_chat ON outbox (chat_jid, created_at DESC);

-- Triagem: uma linha por chat por dia, sobrescrita conforme a conversa avança.
--
-- A coluna category não tem CHECK: as etiquetas viraram dados editáveis na
-- tabela categories, e um CHECK aqui rejeitaria qualquer etiqueta nova no instante
-- em que o Lucas a criasse. A integridade passou a ser da camada de dados.
CREATE TABLE IF NOT EXISTS triage (
  chat_jid   TEXT NOT NULL,
  day        TEXT NOT NULL,
  category   TEXT NOT NULL,
  summary    TEXT NOT NULL,
  needs_you  INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (chat_jid, day)
);

CREATE INDEX IF NOT EXISTS idx_triage_day ON triage (day, needs_you DESC);

-- Perfil de tom extraído do próprio histórico do Lucas. Linha única.
CREATE TABLE IF NOT EXISTS style_profile (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  -- Duas versões do mesmo retrato. A completa descreve o estilo em detalhe e
  -- rende respostas um pouco mais fiéis; a condensada tem ~1/3 dos tokens e
  -- mede 30% mais rápido. Qual usar é escolha do Lucas, em settings.style_mode.
  card         TEXT NOT NULL,
  card_short   TEXT NOT NULL DEFAULT '',
  sample_count INTEGER NOT NULL,
  generated_at TEXT NOT NULL
);

-- Uma linha por chamada de LLM. É a base de todo o painel de custo e
-- performance: sem isto, gasto e latência são invisíveis até a fatura chegar.
CREATE TABLE IF NOT EXISTS llm_usage (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  stage              TEXT NOT NULL
                       CHECK (stage IN ('classifier', 'style', 'scheduler', 'eval')),
  model              TEXT NOT NULL,
  chat_jid           TEXT,
  input_tokens       INTEGER NOT NULL DEFAULT 0,
  output_tokens      INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd           REAL    NOT NULL DEFAULT 0,
  latency_ms         INTEGER NOT NULL DEFAULT 0,
  ok                 INTEGER NOT NULL DEFAULT 1,
  error              TEXT,
  day                TEXT NOT NULL,
  created_at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_usage_day    ON llm_usage (day, stage);
CREATE INDEX IF NOT EXISTS idx_usage_chat   ON llm_usage (chat_jid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_recent ON llm_usage (created_at DESC);

-- Resultados do harness de avaliação: rascunhos gerados contra conversas reais
-- do histórico, para julgamento fora do WhatsApp. É como se mede se o agente
-- está pronto antes de deixá-lo enviar qualquer coisa.
CREATE TABLE IF NOT EXISTS eval_results (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id       TEXT NOT NULL,
  chat_jid     TEXT NOT NULL,
  chat_name    TEXT NOT NULL,
  conversation TEXT NOT NULL,
  reply        TEXT NOT NULL,
  category     TEXT,
  confidence   REAL,
  reasoning    TEXT,
  verdict      TEXT NOT NULL DEFAULT 'pendente'
                 CHECK (verdict IN ('pendente', 'enviaria', 'nao_enviaria')),
  note         TEXT,
  created_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_eval_run ON eval_results (run_id, id);

-- Espelho local da agenda.
--
-- Consultar o connector leva ~14s, tempo demais para o carregamento de uma
-- página. O daemon sincroniza em segundo plano e a interface lê daqui; a
-- agenda de verdade continua sendo a do Google, isto é só uma cópia para ler.
CREATE TABLE IF NOT EXISTS calendar_events (
  id           TEXT PRIMARY KEY,
  calendar_id  TEXT NOT NULL,
  title        TEXT NOT NULL,
  starts_at    TEXT NOT NULL,
  ends_at      TEXT NOT NULL,
  all_day      INTEGER NOT NULL DEFAULT 0,
  location     TEXT,
  synced_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_calendar_start ON calendar_events (starts_at);

-- Registro da última sincronização da agenda. Linha única.
--
-- Existe porque a frescura do espelho era deduzida dos próprios eventos, com
-- MAX(synced_at) sobre a tabela. Isso confunde três estados bem diferentes:
-- "nunca sincronizou", "sincronizou e a agenda está vazia mesmo" e
-- "sincronizou e trouxe 3 dos 69". O terceiro é o perigoso: grava carimbo
-- recente, passa como fresco, e o agente lê os 66 horários que faltaram como
-- livres — marcando por cima de compromisso real, sem erro em lugar nenhum.
--
-- Guardando a contagem anterior dá para desconfiar de uma queda brusca e
-- mandar a consulta para o caminho ao vivo em vez de responder errado rápido.
CREATE TABLE IF NOT EXISTS calendar_sync (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  synced_at      TEXT NOT NULL,
  event_count    INTEGER NOT NULL,
  previous_count INTEGER NOT NULL DEFAULT 0,
  ok             INTEGER NOT NULL DEFAULT 1,
  error          TEXT
);

-- Eventos que o próprio agente criou na agenda.
--
-- Existe para responder uma pergunta que o Google Calendar não responde: este
-- compromisso nasceu daqui ou já estava lá? Depois de criado, um evento do
-- agente é indistinguível de um marcado pelo Lucas — e sem essa distinção não
-- há como deixar o agente remarcar o que ele mesmo marcou sem deixá-lo mexer
-- no dentista para abrir espaço para uma call.
--
-- A coluna chat_jid guarda a conversa de origem porque o alcance do remarque é
-- ela: quem marcou por um grupo remarca por aquele grupo, e ninguém de outra conversa
-- mexe num compromisso que não é dele. É o mesmo isolamento que vale para o
-- resto do sistema.
CREATE TABLE IF NOT EXISTS agent_events (
  -- Id do evento no Google. Sem ele o evento nasce, mas fica fora daqui e
  -- portanto não é remarcável — falha fechada, de propósito.
  event_id   TEXT PRIMARY KEY,
  chat_jid   TEXT NOT NULL,
  title      TEXT NOT NULL,
  starts_at  TEXT NOT NULL,
  ends_at    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_agent_events_chat
  ON agent_events (chat_jid, starts_at);

-- Fatos aprendidos sobre um contato, injetados no prompt daquele chat.
-- Compromissos que o agente assumiu em nome do Lucas.
--
-- Seis das vinte primeiras mensagens enviadas continham um: "vou providenciar
-- os documentos e mando pra voce". A pessoa do outro lado passa a esperar, e o
-- Lucas nao fica sabendo que prometeu. Esta tabela e o que fecha esse ciclo.
-- O que o agente pode contar. Nada aqui e sobre o Lucas como pessoa.
--
-- A barreira de dados pessoais (redact.ts) continua valendo por cima disto: se
-- um texto colado aqui contiver e-mail ou telefone, a resposta que o citar sera
-- barrada antes de sair. Este quadro e para o que o Lucas VENDE, ATENDE ou
-- CONSTROI -- nao para quem ele e.
-- Bloqueios que o Lucas cria: um rotulo e os termos que o disparam.
--
-- Sao termos literais, e nao expressao regular, de proposito: uma regex escrita
-- a mao pode travar o processo com backtracking catastrofico, e o caso real e
-- sempre o mesmo -- barrar o nome de uma empresa, de um cliente, de um lugar.
CREATE TABLE IF NOT EXISTS blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  -- Termos separados por virgula. Casam sem acento e sem diferenciar maiuscula.
  terms TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  -- Desligar sem apagar: um projeto que acabou para de ser mencionado, mas o
  -- texto continua ali para quando voltar.
  active INTEGER NOT NULL DEFAULT 1,
  -- 'todas' vale para qualquer conversa; 'selecionadas' so para as vinculadas
  -- em knowledge_chats. Um catalogo de servicos costuma ser 'selecionadas': o
  -- cliente precisa dele, a namorada nao.
  scope TEXT NOT NULL DEFAULT 'todas' CHECK (scope IN ('todas', 'selecionadas')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Quais conversas recebem um assunto de escopo 'selecionadas'.
CREATE TABLE IF NOT EXISTS knowledge_chats (
  knowledge_id INTEGER NOT NULL,
  chat_jid TEXT NOT NULL,
  PRIMARY KEY (knowledge_id, chat_jid)
);

CREATE TABLE IF NOT EXISTS promises (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_jid TEXT NOT NULL,
  -- A mensagem exata que prometeu, para ler a frase no contexto original.
  outbox_id INTEGER,
  what TEXT NOT NULL,
  -- Nulo quando nenhum prazo foi dito; a maioria das promessas e assim.
  due_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('aberta', 'cumprida', 'dispensada')),
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_promises_abertas
  ON promises (status, created_at DESC);

CREATE TABLE IF NOT EXISTS contact_memory (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_jid   TEXT NOT NULL,
  fact       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_contact_memory_chat
  ON contact_memory (chat_jid, created_at DESC);
`;
