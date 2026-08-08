# Zelo

Agente local que lê, analisa e responde o WhatsApp usando Claude Haiku, com
acesso à agenda. Roda inteiramente na sua máquina: as mensagens ficam num SQLite
local e só vão para a API da Anthropic no momento em que o agente precisa
raciocinar sobre elas.

## Como funciona

```
whatsapp-bridge (Go, whatsmeow)     ← QR code, sincronização, REST :8080
        │ escreve
        ▼
  messages.db  ──lê (cursor de rowid, readonly + WAL)──┐
        ▲                                              │
        │ POST /api/send                               ▼
        └──────────────────────────  zelo-daemon (Node, 24/7)
                                        · watcher + debounce
                                        · regras por chat
                                        · classificador (Haiku)
                                        · agente de agenda (MCP)
                                        · fila com janela de cancelamento
                                              │
                                              ▼
                                        zelo.db  ←──  painel (Next.js :3000)
```

O **bridge** é o [whatsapp-mcp](https://github.com/lharries/whatsapp-mcp), usado
como está — todo o código do Zelo vive em `packages/`.

O **daemon** observa mensagens novas a cada 3 segundos e, depois de 8 segundos de
silêncio no chat (para não responder ao primeiro fragmento de três mensagens
seguidas), monta o contexto e decide.

O **pipeline tem duas etapas**: um classificador com saída estruturada resolve a
maioria dos casos numa chamada; o agente com ferramentas de agenda só entra
quando responder bem exige consultar horários.

## Instalação

Requer Node 22.5+, pnpm, Go e uma chave da API da Anthropic.

```bash
pnpm install
cp .env.example .env      # preencha ANTHROPIC_API_KEY
pnpm db:init
```

### Conectar o WhatsApp

```bash
pnpm bridge
```

> O clone do whatsapp-mcp foi atualizado: a versão original do `whatsmeow`
> (março/2025) é recusada pelo WhatsApp com `405 Client outdated` e nem chega a
> mostrar o QR code. `whatsmeow` foi atualizado para a versão atual e cinco
> chamadas em `main.go` receberam o `context.Context` que a nova API exige
> (`Download`, `sqlstore.New`, `GetFirstDevice`, `GetGroupInfo`, `GetContact`).
> Se você refizer o clone do upstream, vai precisar repetir isso.

Escaneie o QR code em **WhatsApp → Configurações → Aparelhos conectados** e deixe
sincronizar alguns minutos. Depois pare o bridge (`Ctrl+C`) e rode:

```bash
pnpm db:wal
```

Isso liga o modo WAL no banco do bridge. **Não é opcional**: o bridge abre o
SQLite em journal mode padrão, onde um leitor e um escritor não coexistem, e sem
WAL o daemon leva `SQLITE_BUSY` a cada poll durante uma escrita. `journal_mode` é
propriedade persistente do arquivo, então basta uma vez e o código Go não muda.

### Subir tudo

```bash
pnpm dev          # bridge + daemon + painel, saída prefixada
pnpm run status   # diagnóstico: o que está pronto e o que falta
```

O painel fica em <http://localhost:3000>.

## Como colocar em produção com segurança

Uma instalação nova **não envia nada**: `sending_enabled=0`, `default_mode=off`,
`groups_enabled=0`. A sequência que o projeto assume:

**1. Deixe ler por alguns dias.** O daemon triará as conversas e o painel mostra
o resumo do dia sem que nada saia. Risco zero, e você já ganha a triagem.

**2. Gere o perfil de tom.**

```bash
pnpm style
```

Lê as suas últimas ~400 mensagens enviadas e extrai como você escreve — gírias,
comprimento, pontuação, como abre e encerra conversa. Sem isso o agente escreve
como atendimento de suporte, e quem te conhece percebe na primeira mensagem.

**3. Meça antes de soltar.**

```bash
pnpm eval 20
```

Gera respostas para 20 conversas reais suas, sem enviar nada, e leva para
`/avaliacao`. Julgue cada uma como se estivesse prestes a mandar. **Abaixo de 80%
de aprovação, ajuste o prompt e repita** — a página compara rodadas, então dá
para ver se a mudança melhorou de fato.

**4. Ligue para um chat só.** Em *Conversas*, ligue o envio automático mas
mantenha o padrão em "só lê" e libere um único contato. Valide o ciclo completo.

**5. Depois abra o que quiser.** O padrão global cobre as conversas 1:1; grupos
são uma flag separada; e qualquer chat pode ter regra própria que vence as duas.

### Os freios

- **Parar tudo** (barra lateral) esvazia a fila na hora e interrompe o
  processamento. É checado imediatamente antes de cada envio, não só quando o
  rascunho é enfileirado.
- **Janela de cancelamento**: o rascunho fica N segundos na fila com contador
  visível antes de sair (padrão 30s; `0` envia na hora). O envio continua sendo
  automático — isso é um freio à mão, não uma aprovação.
- **Tudo fica registrado**: a tabela `outbox` é fila e log de auditoria ao mesmo
  tempo. Nada é apagado, só muda de status.

## Custo

`/analise` mostra custo por dia, por etapa e por conversa, latência p50/p95/p99,
taxa de erro e projeção mensal. Na prática, com Haiku 4.5, uma resposta custa em
torno de **$0,003** — cerca de **$9/mês** a 100 respostas por dia.

A mesma página traz a **calibração da confiança**: se a taxa de cancelamento não
cai conforme a confiança sobe, o número de confiança não significa nada e não
serve como filtro.

## Opcionais

### Agenda

O agente responde normalmente sem agenda — apenas não consulta horários. Para
ligar, aponte um MCP server de Google Calendar no `.env`:

```bash
ZELO_CALENDAR_MCP_COMMAND=npx
ZELO_CALENDAR_MCP_ARGS=-y,@cocal/google-calendar-mcp
```

O agente recebe **apenas** as ferramentas desse servidor. As ferramentas
embutidas do Claude Agent SDK (`Bash`, `Write`, `Edit`, …) são bloqueadas
explicitamente: um agente autônomo dirigido por mensagens de terceiros com acesso
a shell é a *lethal trifecta* que o próprio README do whatsapp-mcp adverte.

### Transcrição de áudio

Sem isso, o agente responde a um áudio reconhecendo que recebeu sem fingir ter
entendido. Com [whisper.cpp](https://github.com/ggerganov/whisper.cpp) instalado,
ele transcreve localmente — nada de áudio sai da máquina:

```bash
ZELO_WHISPER_BIN=/opt/homebrew/bin/whisper-cli
ZELO_WHISPER_MODEL=/caminho/ggml-large-v3-turbo.bin
```

### Iniciar com o sistema

```bash
pnpm launchd:install     # daemon como LaunchAgent
pnpm launchd:uninstall
```

O bridge fica de fora de propósito: quando a sessão do WhatsApp expira (a cada
~20 dias) ele precisa mostrar um QR code, e um processo em background não tem
onde mostrá-lo.

## Desenvolvimento

```bash
pnpm test         # testes do core e do watcher
pnpm typecheck
pnpm demo:seed    # banco de WhatsApp falso, sem tocar no real
pnpm demo:panel   # popula o painel com dados de exemplo
```

`demo:seed` cria conversas plausíveis em `data/demo-messages.db`, para exercitar
o pipeline inteiro sem depender do WhatsApp nem de mensagens de pessoas reais:

```bash
ZELO_BRIDGE_DB=data/demo-messages.db ZELO_DB=data/demo-zelo.db pnpm daemon
```

## Estrutura

```
packages/core     schema, acesso aos dois bancos, custo, avaliação
packages/daemon   watcher, classificador, agente de agenda, envio
packages/web      painel Next.js
scripts           dev runner, diagnóstico, seeds, launchd
Zelo/             clone do whatsapp-mcp — não modificado
```

## Privacidade

Todo o histórico fica em SQLite na sua máquina. O que sai dela são os trechos de
conversa que o agente precisa ler para decidir, enviados à API da Anthropic no
momento da decisão. Áudio, se você ligar a transcrição, é processado localmente.
Os bancos estão no `.gitignore`.
