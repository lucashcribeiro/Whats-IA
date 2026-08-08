# Google Calendar direto, sem IA na integração

**Data:** 2026-08-07  
**Status:** aprovado  
**Escopo:** substituir o acesso ao Google Calendar feito por Claude + MCP por OAuth Desktop e chamadas REST diretas.

## Contexto

O caminho atual usa o Claude Agent SDK para sincronizar, criar e alterar eventos por meio de ferramentas MCP. Isso transforma operações determinísticas em loops de agente. No recorte analisado, 103 chamadas de Agenda não pertenciam a uma conversa e consumiram aproximadamente US$ 10,68 dos US$ 11,22 atribuídos à etapa.

Também ocorreram chamadas longas, sobreposição de sincronizações e `error_max_turns`. Uma falha podia deixar o espelho local vazio ou antigo e ainda obrigar o agente a tentar outra consulta ao vivo.

O Google Calendar já oferece endpoints determinísticos para todas as operações usadas pelo Zelo. A sincronização não precisa interpretar linguagem natural; criação e alteração já recebem campos estruturados produzidos anteriormente pelo pipeline.

## Objetivos

- Fazer sincronização, criação e alteração pela API REST oficial do Google Calendar.
- Zerar chamadas de modelo e custo de tokens nessas três operações.
- Usar OAuth 2.0 para aplicativo Desktop, com autorização única pelo navegador e renovação automática.
- Preservar o espelho SQLite e a interface de Agenda existentes.
- Preservar as regras atuais de governança: criação depende da configuração existente, alteração só alcança eventos criados pelo Zelo naquela conversa e exclusão não existe.
- Usar Gemini ou OpenAI apenas quando linguagem natural ainda for necessária para redigir uma resposta.
- Nunca converter falha de integração em uma agenda aparentemente vazia.

## Fora de escopo

- Excluir eventos.
- Aceitar ou recusar convites.
- Alterar participantes, título, descrição ou local durante um remarque.
- Criar conta de serviço ou delegação de domínio.
- Introduzir sincronização push por webhook nesta entrega.
- Mudar a política de auto criação configurada pelo usuário.

## Abordagens consideradas

### 1. REST direto com `google-auth-library` — escolhida

O Zelo autentica com OAuth, assina requisições e chama os endpoints REST com dados tipados mínimos. O resultado é previsível, testável sem rede e não depende de um processo MCP.

Vantagens:

- zero tokens para operações de calendário;
- menor latência e menos componentes;
- controle explícito de paginação, timeout, retry e erros;
- facilita garantir que não exista uma operação de exclusão.

Custo: manter um adaptador pequeno para os recursos da API usados pelo Zelo.

### 2. Cliente MCP direto, sem modelo

O daemon poderia iniciar `@cocal/google-calendar-mcp` e chamar suas ferramentas programaticamente. Também zeraria tokens, mas manteria um processo filho, protocolo adicional e contrato de um pacote de terceiros. A autenticação e os nomes das ferramentas continuariam acoplados ao MCP.

### 3. MCP acionado por Gemini ou OpenAI

Reduziria o preço unitário, mas preservaria o problema estrutural: contexto de ferramentas, múltiplos turnos, latência e possibilidade de loop. Foi rejeitada.

## Arquitetura proposta

### Cliente da integração

Um novo módulo no daemon implementará um contrato estreito:

```ts
interface CalendarGateway {
  listEvents(window: { start: Date; end: Date }): Promise<RemoteCalendarEvent[]>;
  createEvent(input: CreateCalendarEvent): Promise<{ id: string }>;
  updateEventTime(input: UpdateCalendarEventTime): Promise<void>;
}
```

A implementação Google será a única parte que conhece OAuth, URLs REST, paginação e formatos remotos. `calendar-sync.ts` e `scheduler.ts` dependerão do contrato, permitindo testes com um gateway em memória.

O módulo usará `google-auth-library` como dependência direta para OAuth e assinatura. O pacote `@cocal/google-calendar-mcp` será removido após a migração.

### Configuração e OAuth

Variáveis:

- `GOOGLE_OAUTH_CREDENTIALS`: caminho do JSON de credenciais Desktop.
- `GOOGLE_CALENDAR_TOKEN_PATH`: caminho do token local; padrão `data/google-calendar-token.json`.

O valor legado `GOOGLE_CALENDAR_MCP_TOKEN_PATH` poderá ser lido apenas como fallback de migração, sem continuar expondo configuração MCP.

`pnpm calendar:setup` passará a:

1. validar o JSON de credenciais e confirmar que contém uma configuração `installed`;
2. iniciar um callback HTTP local em porta efêmera;
3. abrir ou imprimir a URL de autorização;
4. trocar o código pelo token;
5. gravar o token com permissão restrita ao usuário;
6. testar a conexão listando os calendários, sem chamar modelo.

Escopos mínimos para o comportamento atual:

- `https://www.googleapis.com/auth/calendar.events` para ler, criar e alterar eventos;
- `https://www.googleapis.com/auth/calendar.calendarlist.readonly` para listar calendários assinados.

Embora o escopo de eventos permita mais operações, o gateway não oferecerá método de exclusão e nenhuma rota do Zelo poderá construir essa requisição.

### Sincronização

`syncCalendar` fará uma sincronização completa da janela móvel de 28 dias:

1. adquirir um bloqueio em memória para impedir execuções simultâneas;
2. listar todas as agendas visíveis, respeitando paginação;
3. listar eventos de cada agenda com `singleEvents=true`, `orderBy=startTime`, `timeMin` e `timeMax`;
4. seguir todos os `nextPageToken`;
5. normalizar eventos com horário, eventos de dia inteiro, eventos privados e blocos de disponibilidade;
6. compor o identificador local com calendário e id remoto para evitar colisões entre agendas;
7. substituir o espelho em uma única transação somente depois que todas as agendas terminarem;
8. registrar sucesso, quantidade e duração.

Se qualquer página ou calendário falhar, a tentativa será marcada como falha e o último espelho válido permanecerá intacto. Respostas HTTP 401/403 serão tratadas como problema de autorização; 429 e 5xx terão tentativas limitadas com backoff e respeito a `Retry-After`. Todas as requisições terão timeout.

A sincronização completa é suficiente para o volume local atual e mantém a implementação pequena. O contrato deixará espaço para `syncToken` posteriormente, sem tornar isso requisito desta correção.

### Respostas de agendamento

O classificador continuará recebendo a disponibilidade do espelho quando ele estiver fresco. Nesse caso, uma única chamada de linguagem classifica e redige a resposta.

Quando uma mensagem exigir agenda e o espelho estiver velho:

1. o daemon fará uma sincronização REST direta;
2. se ela funcionar, a resposta será produzida com os dados locais atualizados;
3. se falhar, o pipeline manterá a resposta segura da etapa anterior e sinalizará que não confirmou a disponibilidade.

O segundo estágio de linguagem usará o modelo configurado para o agente ou o modelo padrão, desde que seja Gemini ou OpenAI. O código comum de saída estruturada escolherá o provedor e registrará tokens/custo. Nenhuma ferramenta ou MCP será carregado.

### Criação e remarcação

Depois que o modelo devolver `settled`, título, início e fim estruturados:

- criação chama `events.insert` diretamente em `primary`;
- o id remoto retornado é registrado em `agent_events`;
- remarcação passa primeiro por `canRescheduleFrom`;
- somente depois dessa autorização o gateway chama `events.patch` ou `events.update` alterando início e fim;
- início e fim precisam ser RFC 3339 válidos e o fim deve ser posterior ao início;
- nenhuma função de exclusão será implementada.

Falha na escrita deve aparecer no log e não será registrada como sucesso. O espelho poderá ser atualizado logo após a escrita ou invalidado para a próxima sincronização, evitando anunciar como ocupado um horário cuja criação falhou.

## Segurança

- Credenciais e tokens nunca entram em logs nem no banco.
- Arquivo de token fica ignorado pelo Git e com permissão local restrita.
- O callback OAuth valida `state` para evitar troca de código induzida.
- O gateway oferece somente listar, criar e alterar horário.
- A checagem de procedência de remarque permanece no daemon, fora do modelo.
- Payload remoto é validado antes de chegar ao SQLite.
- Mensagens de erro são truncadas e não incluem headers de autorização.

## Observabilidade e custo

Operações REST terão logs de duração, quantidade e estado, mas não criarão linhas de `llm_usage`. Assim o painel deixa de atribuir custo de modelo à sincronização.

As chamadas de linguagem restantes continuam registradas com `stage=scheduler`, modelo real, tokens e custo estimado. O painel passa a separar naturalmente:

- sincronização e escrita no Calendar: US$ 0 em modelo;
- interpretação/redação: custo do Gemini ou OpenAI selecionado.

No recorte observado, a mudança remove 103 chamadas de fundo e aproximadamente US$ 10,68 de custo nominal. O valor restante depende apenas das conversas que realmente exigem redação sobre agenda.

## Testes

A implementação seguirá TDD. Antes de cada mudança de produção serão escritos testes que falham pelo motivo esperado.

Cobertura mínima:

- carregamento e validação de credenciais Desktop;
- armazenamento e reutilização do refresh token;
- paginação da lista de calendários e eventos;
- eventos recorrentes, de dia inteiro, privados e cancelados;
- ids iguais em calendários diferentes;
- sync bem-sucedida vazia versus falha remota;
- preservação do espelho em falha parcial;
- bloqueio de sincronizações concorrentes;
- timeout, 401/403, 429 com `Retry-After` e 5xx;
- payload e resposta de criação;
- remarque autorizado e remarque de evento alheio recusado;
- validação temporal;
- seleção de Gemini ou OpenAI para a parte textual;
- prova de que sincronizar, criar e remarcar não chama o Claude Agent SDK;
- ação manual da interface e ciclo periódico do daemon.

## Migração e aceite

1. Introduzir o gateway e os testes sem remover o comportamento antigo.
2. Migrar sincronização para REST e validar o espelho.
3. Migrar criação e remarcação.
4. Migrar a resposta textual da Agenda para Gemini/OpenAI.
5. Trocar o setup e as variáveis documentadas.
6. Remover MCP e imports do Agent SDK do caminho de Agenda.
7. Executar testes, typecheck e build.
8. Fazer OAuth real e uma sincronização manual somente com autorização/credenciais disponíveis.

Critérios de aceite:

- uma sincronização não cria qualquer registro novo em `llm_usage`;
- a Agenda exibe eventos reais após OAuth;
- sincronizações não se sobrepõem;
- falha remota preserva o último espelho bom;
- criação retorna e registra o id real;
- remarque não alcança eventos fora da allowlist de procedência;
- nenhum caminho de Agenda depende de MCP ou de ferramentas de agente;
- Gemini/OpenAI seguem a seleção configurada no painel;
- suíte, typecheck e build ficam verdes.

## Referências oficiais

- Escopos OAuth: https://developers.google.com/workspace/calendar/api/auth
- Lista de calendários: https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list
- Lista de eventos: https://developers.google.com/workspace/calendar/api/v3/reference/events/list
- Inserção de eventos: https://developers.google.com/workspace/calendar/api/v3/reference/events/insert
- Cotas: https://developers.google.com/workspace/calendar/api/guides/quota

