# Alice: identidade por agente e classificador configurável

Data: 2026-08-07

## O problema

O Lucas quer uma persona chamada **Alice** que responda no grupo *grupo de trabalho*,
assumindo abertamente que é a IA dele. Ela tem repertório profissional — engenheira
de software, Empresa Exemplo, entende o dia a dia do squad — mas **não anuncia isso**: sabe,
não conta. É a secretária dele naquele grupo.

Isso não cabe num registro novo na tabela `agents`. Os agentes de hoje somam
instruções ao prompt do classificador e nunca o substituem (`agents.ts:5`,
`prompts.ts:129`). O `CLASSIFIER_SYSTEM` (`prompts.ts:61`) contém, entre as regras
que não se desligam:

> Não se identifique como assistente, bot ou IA. Você está escrevendo como o Lucas.

Uma instrução de agente dizendo o contrário chega ao Haiku brigando com essa linha.
O resultado observável é a persona oscilando: se apresenta numa mensagem, nega na
seguinte.

Junto disso, o Lucas pediu poder ajustar o classificador pelo painel: modelo,
texto do prompt, etiquetas da triagem e o critério de quando ficar calada.

## Decisões tomadas

Levantadas e respondidas com o Lucas antes deste documento:

1. **Identidade** — a Alice se apresenta como IA dele. Não é impersonação nem
   personagem humana disfarçada.
2. **Gatilho** — sem portão de menção. Ela decide falar pelo mesmo caminho dos
   agentes de hoje (categoria `ignorável` → resposta vazia). O Lucas foi avisado
   de que num grupo ativo isso significa a Alice entrando em muita conversa, e
   aceitou; é reversível.
3. **Voz** — própria. Ela **não** recebe o perfil de tom do Lucas. Uma IA assumida
   imitando o jeito dele de escrever cai no vale da estranheza.
4. **Repertório profissional** — ela sabe da Empresa Exemplo, não fala. Isso mantém o
   `redact.ts` fora do caminho: ela nunca escreve "eu trabalho na Empresa Exemplo", que é o
   que a barreira determinística bloquearia.
5. **Etiquetas da triagem** — globais e editáveis (renomear, criar, apagar), não
   por agente. Etiqueta por agente faria a tela Hoje — uma visão única sobre todas
   as conversas — misturar vocabulários e deixar de ser legível de cima a baixo.
6. **Janela de cancelamento** — fica em 0, por escolha explícita do Lucas. A Alice
   manda no grupo na hora, sem janela para abortar. Risco aceito e registrado.
7. **Ordem de entrega** — tudo de uma vez. Recomendei entregar a Alice primeiro e
   o editor depois; o Lucas preferiu a entrega única.

## Arquitetura

O agente passa a ser dono do próprio prompt. `CLASSIFIER_SYSTEM` deixa de ser
constante e vira `buildClassifierSystem(agent, categorias)`. O texto se divide em:

**Núcleo travado** — não editável por ninguém, idêntico para todos os agentes:
formato de saída e significado dos campos; isolamento entre conversas; não inventar
fatos; anonimato do Lucas; tratamento de mídia ilegível; `needs_you` para decisão
que só ele toma.

**Blocos do agente** — montados a partir das colunas do agente: identidade, voz,
etiquetas disponíveis, política de resposta.

O `redact.ts` não é tocado. Continua rodando depois do modelo, determinístico, como
última barreira. Nada que o editor permita desliga isso.

### O bloco de identidade

É o único ponto onde o núcleo muda de forma, e é o que faz a Alice existir.

- `speaks_as = 'lucas'` (padrão, e o que todos os agentes existentes recebem) →
  emite exatamente o parágrafo de hoje, incluindo "não se identifique como IA".
- `speaks_as = 'persona'` → emite no lugar dele: *você é a {persona_name}, a IA do
  Lucas. Pode dizer isso quando fizer sentido. Você fala em nome dele, na primeira
  pessoa sua — não finja ser ele.*

O anonimato do Lucas permanece no núcleo travado nos dois casos. A Alice sabe onde
ele trabalha e não conta, igual a qualquer outro agente.

### O segundo estágio também precisa disso

`SCHEDULER_SYSTEM` e `SCHEDULER_FAST_SYSTEM` (`prompts.ts:269` e `prompts.ts:294`)
abrem com *"escrevendo como se fosse ele no WhatsApp"*. Sem tratamento, uma conversa
de agendamento no grupo faria a Alice voltar a se passar pelo Lucas no meio do
fio. Os dois viram função e recebem o mesmo bloco de identidade.

## Schema

### `agents` — colunas novas

| coluna | tipo | padrão | para quê |
|---|---|---|---|
| `speaks_as` | TEXT | `'lucas'` | `'lucas'` ou `'persona'` |
| `persona_name` | TEXT | `''` | "Alice" |
| `persona_brief` | TEXT | `''` | quem ela é e o que sabe — repertório, não fala |
| `uses_style_card` | INTEGER | `1` | 0 = voz própria, não recebe o perfil de tom |
| `reply_policy` | TEXT | `''` | quando ficar calada |
| `min_confidence` | REAL | `0` | abaixo disso o rascunho não sai |

`model` já existe. Os padrões preservam o comportamento atual de todos os agentes
existentes sem migração de dados.

### `categories` — tabela nova

```sql
CREATE TABLE categories (
  slug        TEXT PRIMARY KEY,
  label       TEXT NOT NULL,
  description TEXT NOT NULL,
  position    INTEGER NOT NULL,
  silent      INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL
)
```

Semeada com as cinco de hoje, `ignoravel` com `silent = 1`.

`silent` é o que hoje está escrito na mão em dois lugares: a descrição do campo
`reply` no schema JSON (`classifier.ts:57`) e o filtro da tela Hoje
(`page.tsx:54`). Ambos passam a olhar a flag. Sem isso, renomear `ignoravel` pelo
painel quebraria a tela Hoje em silêncio.

**Invariante:** pelo menos uma categoria com `silent = 1` sempre existe. Apagar a
última é rejeitado na camada de dados, não só na UI — sem ela o agente perde o
único jeito de decidir não responder.

### Migração da `triage`

`schema.ts:82` tem `CHECK (category IN ('urgente', ...))`. SQLite não permite alterar
um CHECK: exige recriar a tabela. Migração de uma vez só — cria `triage_new` sem o
CHECK, copia, dropa, renomeia, dentro de transação. Roda com o daemon parado.

## Política de resposta

`reply_policy` entra no prompt como bloco do agente. `min_confidence` **não** é
prompt: é checado no watcher, ao lado da verificação do `redact`, depois de o modelo
responder. Abaixo do limiar o rascunho não é enfileirado; a conversa é marcada
`needs_you`. Instrução o modelo pode não seguir; um `if` ele não contorna.

## Interface

**Tela do agente** ganha os campos novos e mostra o prompt montado inteiro: núcleo
travado renderizado em cinza com cadeado e a razão de cada regra ao lado, blocos do
agente como campos editáveis. O Lucas vê o texto todo e edita o que é seguro.

Edição crua do núcleo foi proposta e recusada nesta versão: apagar uma linha do
anonimato sem perceber é erro que só aparece depois de a mensagem ter saído.

**Tela de etiquetas** — nova, lista as categorias com rótulo, descrição e ordem.
Criar, renomear, reordenar, apagar. A `silent` aparece marcada e não pode ser a
última a sair.

## A Alice, concretamente

```
name            Alice
speaks_as       persona
persona_name    Alice
uses_style_card 0
persona_brief   Engenheira de software, trabalha na Empresa Exemplo, conhece o dia a dia
                do time — sprint, PR, cliente, release. Gente boa, prestativa,
                gosta de ajudar os amigos e de resolver o que trava o grupo.
                Isto é repertório para você entender o assunto. NÃO anuncie
                nada disso, e nunca fale onde o Lucas trabalha.
instructions    Você é a secretária do grupo. Ajuda a combinar rolê, lembra do
                que ficou pendente, responde o que dá para responder sozinha.
                Quando for decisão que só o Lucas toma, diga que vai falar com
                ele em vez de responder por ele.
```

`min_confidence` = 0.6. Num grupo, uma resposta ruim é pública: abaixo disso o
rascunho fica retido e a conversa é marcada para o Lucas ver.

Ligação: `chat_rules` de `<grupo@g.us>` com `agent_id` = Alice, criada
por `scripts/seed-alice.ts` (idempotente). Uma regra de chat vence o
`groups_enabled = 0` global (`store.ts:389`), então nenhum outro grupo é afetado.

**Desvio do que foi desenhado:** o `mode` ficou em `off` e não em `auto`. A
Alice lê e tria o grupo sem enviar nada. O motivo é o risco combinado que esta
spec já registra — janela de cancelamento em 0 e nenhum portão de menção — sobre
uma persona que nunca escreveu uma mensagem. Ligar é um clique em Conversas →
grupo de trabalho → responde, e a decisão é do Lucas. O README do próprio projeto
prescreve rodar `pnpm eval` antes de soltar um agente novo.

## Invariantes de segurança

Valem para a Alice igual a todos os outros, e nenhuma delas é editável:

1. O `redact.ts` roda sobre toda mensagem antes de sair.
2. O anonimato do Lucas fica no núcleo travado do prompt.
3. Uma conversa nunca vaza para outra.
4. O kill switch e o `sending_enabled` continuam checados imediatamente antes de
   cada envio.
5. A Alice não ganha ferramenta nenhuma além das de agenda que já existem.

## Testes

- `buildClassifierSystem` com `'lucas'` contém "não se identifique"; com `'persona'`
  contém o nome da persona e **não** contém aquela frase.
- O parágrafo de anonimato aparece nos dois casos.
- `redact.verificar("aqui é a Alice, IA do Lucas")` → seguro.
- `redact.verificar("eu trabalho na Empresa Exemplo")` → bloqueado. Não regride.
- Agente com `uses_style_card = 0` monta prompt sem a seção "Como o Lucas escreve".
- Apagar a última categoria `silent` é rejeitado.
- Resposta com confiança abaixo de `min_confidence` não vai para a `outbox` e marca
  `needs_you`.
- Migração: banco com a `triage` antiga sobe, mantém as linhas e aceita categoria
  fora do enum antigo.

## Riscos aceitos

- **Sem janela de cancelamento.** Escolha do Lucas. O primeiro erro da Alice é
  público, num grupo de amigos.
- **Sem portão de menção.** Ela entra em conversa que ninguém pediu, e o custo por
  dia sobe. Reversível colocando o grupo em "só lê".
- **Projeto sem git.** Não há como reverter por commit. Backup dos arquivos e do
  banco antes de mexer.
