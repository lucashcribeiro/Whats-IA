# Google Calendar API Direta Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Substituir Claude + MCP nas operações de Agenda por OAuth Desktop e Google Calendar REST, mantendo Gemini/OpenAI somente na redação de linguagem natural.

**Architecture:** Um `CalendarGateway` estreito separa o domínio do transporte Google. A implementação REST usa `google-auth-library`, pagina toda a janela e só entrega um conjunto completo ao espelho. O scheduler consulta o espelho, chama o provedor estruturado configurado para redigir e usa o gateway diretamente para criar ou remarcar.

**Tech Stack:** Node.js 22+, TypeScript ESM, `node:test`, SQLite `DatabaseSync`, `google-auth-library` 10.9.x, APIs HTTP de Google Calendar, Gemini Interactions e OpenAI Chat Completions.

## Global Constraints

- Sincronização, criação e alteração do Calendar não podem chamar LLM, Claude Agent SDK nem MCP.
- OAuth deve usar credencial Google do tipo Desktop e token local renovável.
- Escopos: `calendar.events` e `calendar.calendarlist.readonly`; não implementar exclusão.
- Só substituir o espelho após sucesso completo de todos os calendários e páginas.
- Criação continua condicionada a `scheduling_auto_create`; remarque continua condicionado a `canRescheduleFrom`.
- O segundo estágio textual aceita somente modelos Gemini ou OpenAI configurados no painel.
- Preservar alterações preexistentes do workspace e não incluir arquivos alheios nos commits.
- Cada mudança de produção começa por teste vermelho e termina com teste verde.
- Node mínimo continua `>=22.5.0`; não adicionar SDK completo `googleapis`.

---

## Mapa de arquivos

- Criar `packages/daemon/src/structured-provider.ts`: roteamento único de saída estruturada para Gemini/OpenAI.
- Criar `packages/daemon/src/structured-provider.test.ts`: seleção, chave ausente e rejeição de Claude.
- Criar `packages/daemon/src/calendar-gateway.ts`: tipos e contrato sem operação destrutiva.
- Criar `packages/daemon/src/google-calendar.ts`: OAuth carregado do disco, transporte REST, paginação, normalização, retry e escritas.
- Criar `packages/daemon/src/google-calendar.test.ts`: contrato HTTP e casos de borda sem rede real.
- Criar `packages/daemon/src/calendar-sync.test.ts`: atomicidade e single-flight da sincronização.
- Criar `packages/daemon/src/calendar-boundary.test.ts`: prova estática de que o caminho não reintroduz MCP ou Agent SDK.
- Modificar `packages/daemon/src/calendar-sync.ts`: orquestração determinística pelo gateway.
- Modificar `packages/daemon/src/scheduler.ts`: espelho + provedor HTTP + escrita direta.
- Modificar `packages/daemon/src/scheduler.test.ts`: fronteira sem Agent SDK/MCP e políticas de escrita.
- Modificar `packages/daemon/src/watcher.ts`: repassar o modelo efetivo ao scheduler.
- Modificar `packages/core/src/config.ts`: caminhos OAuth/token e detecção de agenda configurada.
- Modificar `scripts/calendar-setup.ts`: OAuth Desktop interativo e teste REST.
- Modificar `scripts/status.ts`, `.env.example`, `README.md`: nomenclatura da API direta.
- Modificar `package.json`, `packages/daemon/package.json`, `pnpm-lock.yaml`: remover MCP e declarar `google-auth-library` diretamente.

---

### Task 1: Roteador estruturado Gemini/OpenAI

**Files:**
- Create: `packages/daemon/src/structured-provider.ts`
- Create: `packages/daemon/src/structured-provider.test.ts`
- Modify: `packages/daemon/src/classifier.ts`

**Interfaces:**
- Consumes: `providerOf(model)`, `getProviderKey(db, provider)`, `geminiStructured`, `openaiStructured`.
- Produces: `runStructuredProvider(db, input, backends?) => Promise<StructuredProviderResult>`.

- [ ] **Step 1: Write the failing provider-selection tests**

```ts
import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { SCHEMA } from "../../core/src/schema.ts";
import { setProviderKey } from "@zelo/core/providers";
import { runStructuredProvider } from "./structured-provider.ts";

describe("runStructuredProvider", () => {
  it("routes Gemini with the configured key", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec(SCHEMA);
    setProviderKey(db, "gemini", "g-key");
    let received = "";
    const result = await runStructuredProvider(db, {
      model: "gemini-3.1-flash-lite",
      systemPrompt: "system",
      prompt: "prompt",
      schema: { type: "object", properties: {}, required: [], additionalProperties: false },
    }, {
      gemini: async (input) => {
        received = input.apiKey;
        return { data: { ok: true }, inputTokens: 3, outputTokens: 2 };
      },
      openai: async () => assert.fail("OpenAI não deve ser chamada"),
    });
    assert.equal(received, "g-key");
    assert.deepEqual(result, { data: { ok: true }, inputTokens: 3, outputTokens: 2 });
  });

  it("rejects Claude because scheduler must not load Agent SDK", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec(SCHEMA);
    await assert.rejects(
      runStructuredProvider(db, {
        model: "claude-haiku-4-5",
        systemPrompt: "s",
        prompt: "p",
        schema: { type: "object" },
      }),
      /somente Gemini ou OpenAI/,
    );
  });
});
```

- [ ] **Step 2: Run the test and verify RED**

Run: `node --test packages/daemon/src/structured-provider.test.ts`

Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `structured-provider.ts`.

- [ ] **Step 3: Implement the minimal provider router**

```ts
import type { DatabaseSync } from "node:sqlite";
import { getProviderKey, providerOf } from "@zelo/core/providers";
import { geminiStructured } from "./gemini.ts";
import { openaiStructured } from "./openai.ts";

type Backend = typeof geminiStructured;
export type StructuredProviderResult = Awaited<ReturnType<Backend>>;

export async function runStructuredProvider(
  db: DatabaseSync,
  input: { model: string; systemPrompt: string; prompt: string; schema: Record<string, unknown>; timeoutMs?: number },
  backends: { gemini: Backend; openai: typeof openaiStructured } = {
    gemini: geminiStructured,
    openai: openaiStructured,
  },
): Promise<StructuredProviderResult> {
  const provider = providerOf(input.model);
  if (provider === "claude") {
    throw new Error("a Agenda aceita somente Gemini ou OpenAI");
  }
  const apiKey = getProviderKey(db, provider);
  if (apiKey === "") throw new Error(`chave de ${provider} não configurada`);
  return backends[provider]({ apiKey, ...input });
}
```

- [ ] **Step 4: Add missing-key and OpenAI tests, then run GREEN**

Add one test asserting `/chave de openai não configurada/` and another passing `gpt-5-nano` with an injected OpenAI backend.

Run: `node --test packages/daemon/src/structured-provider.test.ts`

Expected: PASS.

- [ ] **Step 5: Replace the duplicate HTTP branch in classifier**

Import `runStructuredProvider`, replace its Gemini/OpenAI ternary with:

```ts
const r = await runStructuredProvider(db, {
  model,
  systemPrompt,
  prompt: userPrompt,
  schema,
});
```

Keep the existing Claude branch unchanged because non-Agenda agents may still select it.

- [ ] **Step 6: Run focused regression and commit**

Run: `node --test packages/daemon/src/structured-provider.test.ts`

Run: `pnpm typecheck`

Expected: PASS.

Commit:

```bash
git add packages/daemon/src/structured-provider.ts packages/daemon/src/structured-provider.test.ts packages/daemon/src/classifier.ts
git commit -m "refactor: centralizar provedores estruturados"
```

---

### Task 2: Contrato de calendário e cliente REST Google

**Files:**
- Create: `packages/daemon/src/calendar-gateway.ts`
- Create: `packages/daemon/src/google-calendar.ts`
- Create: `packages/daemon/src/google-calendar.test.ts`
- Modify: `packages/daemon/package.json`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Produces: `CalendarGateway`, `RemoteCalendarEvent`, `CreateCalendarEvent`, `UpdateCalendarEventTime`.
- Produces: `createGoogleCalendarGateway(options?) => CalendarGateway`.
- Produces: `loadGoogleOAuthClient(credentialsPath, tokenPath) => Promise<OAuth2Client>`.

- [ ] **Step 1: Write the failing list/pagination test**

Use an injected transport so no test reaches Google:

```ts
const calls: string[] = [];
const gateway = createGoogleCalendarGateway({
  request: async ({ url }) => {
    calls.push(url);
    if (url.includes("users/me/calendarList") && !url.includes("pageToken")) {
      return { status: 200, headers: {}, data: { items: [{ id: "primary", accessRole: "owner" }], nextPageToken: "c2" } };
    }
    if (url.includes("users/me/calendarList")) {
      return { status: 200, headers: {}, data: { items: [{ id: "shared", accessRole: "reader" }] } };
    }
    if (url.includes("calendars/primary/events")) {
      return { status: 200, headers: {}, data: { items: [{ id: "same", summary: "Call", start: { dateTime: "2026-08-08T10:00:00-03:00" }, end: { dateTime: "2026-08-08T11:00:00-03:00" } }] } };
    }
    return { status: 200, headers: {}, data: { items: [{ id: "same", visibility: "private", start: { date: "2026-08-09" }, end: { date: "2026-08-10" } }] } };
  },
  sleep: async () => undefined,
});

const events = await gateway.listEvents({
  start: new Date("2026-08-07T00:00:00Z"),
  end: new Date("2026-09-04T00:00:00Z"),
});
assert.deepEqual(events.map((e) => e.id), ["primary:same", "shared:same"]);
assert.equal(events[1]?.title, "ocupado");
assert.equal(events[1]?.allDay, true);
assert.ok(calls.some((url) => url.includes("pageToken=c2")));
```

- [ ] **Step 2: Run the test and verify RED**

Run: `node --test packages/daemon/src/google-calendar.test.ts`

Expected: FAIL because gateway modules do not exist.

- [ ] **Step 3: Define the non-destructive gateway**

```ts
export type RemoteCalendarEvent = {
  id: string;
  remoteId: string;
  calendarId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  location: string | null;
};

export type CalendarGateway = {
  listEvents(input: { start: Date; end: Date }): Promise<RemoteCalendarEvent[]>;
  createEvent(input: { title: string; startsAt: string; endsAt: string }): Promise<{ id: string }>;
  updateEventTime(input: { eventId: string; startsAt: string; endsAt: string }): Promise<void>;
};
```

Do not add `delete`, `remove`, invite or attendee methods.

- [ ] **Step 4: Implement paginated reads and normalization**

Use these exact query properties for event pages:

```ts
const query = new URLSearchParams({
  singleEvents: "true",
  orderBy: "startTime",
  showDeleted: "false",
  timeMin: input.start.toISOString(),
  timeMax: input.end.toISOString(),
  maxResults: "2500",
});
```

Skip items with `status === "cancelled"` or without id/start/end. Use `summary?.trim() || "ocupado"`; convert `start.date` and `end.date` to midnight ISO while preserving `allDay=true`; encode local mirror ids as `${calendarId}:${eventId}` while retaining `remoteId` separately.

- [ ] **Step 5: Add RED tests for retry and temporal validation**

Add tests proving:

```ts
assert.equal(attempts, 2); // first response 429 with retry-after: 0, then 200
await assert.rejects(
  gateway.createEvent({ title: "x", startsAt: "invalid", endsAt: "2026-08-08T11:00:00Z" }),
  /início inválido/,
);
await assert.rejects(
  gateway.updateEventTime({ eventId: "abc", startsAt: "2026-08-08T12:00:00Z", endsAt: "2026-08-08T11:00:00Z" }),
  /fim precisa ser posterior/,
);
```

Run and confirm failures are about missing retry/validation, not test syntax.

- [ ] **Step 6: Implement bounded retry, create and patch**

- Retry only 429 and 5xx, at most three total attempts.
- Honor numeric `Retry-After`; otherwise delays are 250 ms then 750 ms.
- 401/403 throw `Google Calendar sem autorização` without retry.
- `createEvent` sends `POST /calendars/primary/events` with `{ summary, start: { dateTime }, end: { dateTime } }` and requires a non-empty returned id.
- `updateEventTime` sends `PATCH /calendars/primary/events/{encodedId}` containing only `start` and `end`.
- Every request has a 20-second abort timeout.

- [ ] **Step 7: Add OAuth disk loading**

Declare `google-auth-library: ^10.9.1` in `packages/daemon/package.json`. Implement loading that accepts only:

```ts
type DesktopCredentials = {
  installed: { client_id: string; client_secret: string; redirect_uris?: string[] };
};
```

Read the token JSON, set credentials on `OAuth2Client`, and fail with actionable messages when either file is absent/malformed. Never log JSON contents.

- [ ] **Step 8: Run focused tests and commit**

Run: `pnpm install --lockfile-only`

Run: `node --test packages/daemon/src/google-calendar.test.ts`

Expected: PASS.

Commit:

```bash
git add packages/daemon/src/calendar-gateway.ts packages/daemon/src/google-calendar.ts packages/daemon/src/google-calendar.test.ts packages/daemon/package.json pnpm-lock.yaml
git commit -m "feat: adicionar cliente direto do Google Calendar"
```

---

### Task 3: Sincronização direta, atômica e single-flight

**Files:**
- Create: `packages/daemon/src/calendar-sync.test.ts`
- Modify: `packages/daemon/src/calendar-sync.ts`

**Interfaces:**
- Consumes: `CalendarGateway.listEvents`, `replaceEvents`, `recordSync`.
- Produces: `createCalendarSync(getGateway)`, `syncCalendar(db, days?)`.

- [ ] **Step 1: Write RED tests for no LLM and atomicity**

Test a successful list with two events and assert `calendar_events` is replaced and `llm_usage` count remains zero.

Test failure after a prior good mirror:

```ts
replaceEvents(db, [{ id: "old", calendarId: "primary", title: "Antigo", startsAt, endsAt, allDay: false, location: null }]);
const sync = createCalendarSync(() => ({
  listEvents: async () => { throw new Error("Google 503"); },
  createEvent: async () => assert.fail(),
  updateEventTime: async () => assert.fail(),
}));
assert.equal(await sync(db, 28), null);
assert.deepEqual(listEvents(db).map((e) => e.id), ["old"]);
assert.equal(syncStatus(db)?.ok, false);
```

- [ ] **Step 2: Run and verify RED**

Run: `node --test packages/daemon/src/calendar-sync.test.ts`

Expected: FAIL because `createCalendarSync` is not exported and current code imports `query`.

- [ ] **Step 3: Replace agent synchronization with gateway orchestration**

Remove all schema/tool constants, `query`, `recordUsage`, `config.model` and MCP setup from `calendar-sync.ts`.

Map remote values into `replaceEvents` only after `await gateway.listEvents(...)` resolves completely. On catch, call `recordSync({ count: 0, ok: false, error })`, log a truncated error and return `null` without touching `calendar_events`.

- [ ] **Step 4: Add and satisfy the single-flight test**

Use a deferred promise in the mock gateway. Call `sync(db)` twice before resolving it and assert `listEvents` ran once and both promises resolve to the same count.

Implement one module-level in-flight promise:

```ts
let inFlight: Promise<number | null> | null = null;
return async (db, days = 28) => {
  if (inFlight) return inFlight;
  inFlight = runSync(db, days).finally(() => { inFlight = null; });
  return inFlight;
};
```

- [ ] **Step 5: Run focused and core calendar tests**

Run: `node --test packages/daemon/src/calendar-sync.test.ts packages/core/src/calendar.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/daemon/src/calendar-sync.ts packages/daemon/src/calendar-sync.test.ts
git commit -m "fix: sincronizar agenda sem chamadas de modelo"
```

---

### Task 4: Scheduler sem Claude/MCP e escritas REST governadas

**Files:**
- Modify: `packages/daemon/src/scheduler.ts`
- Modify: `packages/daemon/src/scheduler.test.ts`
- Modify: `packages/daemon/src/watcher.ts`

**Interfaces:**
- Consumes: `runStructuredProvider`, `syncCalendar`, `CalendarGateway`.
- Changes: `SchedulerInput` gains `model: string`.
- Produces: scheduler result with actual `eventCreated`, not an optimistic flag.

- [ ] **Step 1: Replace source-based tool tests with RED boundary tests**

Keep a source guard, but assert the new invariant:

```ts
assert.doesNotMatch(FONTE, /@anthropic-ai\/claude-agent-sdk/);
assert.doesNotMatch(FONTE, /mcp__/i);
assert.doesNotMatch(FONTE, /settingSources|allowedTools|maxTurns/);
assert.doesNotMatch(FONTE, /deleteEvent|events\.delete/);
```

Add behavioral tests with injected dependencies proving that a stale mirror invokes sync once before the provider and that a sync failure returns `null` without invoking the provider.

- [ ] **Step 2: Run and verify RED**

Run: `node --test packages/daemon/src/scheduler.test.ts`

Expected: FAIL because the current scheduler imports Agent SDK and contains MCP tools.

- [ ] **Step 3: Convert reply path to mirror plus structured provider**

Remove `query`, all tool arrays and `replyLive`. In `replyWithCalendar`:

```ts
if (!mirrorIsFresh(db)) {
  const synced = await deps.syncCalendar(db);
  if (synced === null || !mirrorIsFresh(db)) return null;
}
return replyFromMirror(db, input, deps);
```

Inside `replyFromMirror`, call:

```ts
const r = await deps.runStructured(db, {
  model: input.model,
  systemPrompt,
  prompt: parts.join("\n\n"),
  schema: FAST_SCHEMA,
});
```

Record `r.inputTokens` and `r.outputTokens` under `stage=scheduler`; return `turns: 1` and compute estimated cost through the existing usage table rather than Agent SDK fields.

- [ ] **Step 4: Pass the model chosen for the agent**

In `watcher.ts`, derive exactly as the classifier does for an active response:

```ts
model: agent?.model?.trim() || getDefaultModel(zeloDb, config.model),
```

If that model resolves to Claude, log a clear Agenda configuration error and keep the safe stage-one reply; do not silently load Agent SDK.

- [ ] **Step 5: Write RED tests for direct creation and governed update**

Inject a gateway whose `createEvent` returns `{ id: "google-123" }`. Assert `agent_events` contains `google-123` only after success.

For update, seed one `agent_events` record for `chat-a`; assert a request from `chat-b` never calls `updateEventTime`, while `chat-a` calls it once with only id/start/end.

- [ ] **Step 6: Replace create/update agent loops with direct gateway calls**

`createEventLive` becomes an awaited gateway call and records provenance only after the real id returns. `updateEventLive` invokes only `gateway.updateEventTime` after `canRescheduleFrom` succeeds. Catch remote errors, log without secrets and return false.

Do not set `eventCreated=true` before the Google response succeeds.

- [ ] **Step 7: Run scheduler and watcher regressions**

Run: `node --test packages/daemon/src/scheduler.test.ts packages/daemon/src/watcher.test.ts`

Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add packages/daemon/src/scheduler.ts packages/daemon/src/scheduler.test.ts packages/daemon/src/watcher.ts
git commit -m "fix: usar Google direto no agendamento"
```

---

### Task 5: Configuração e fluxo OAuth Desktop

**Files:**
- Modify: `packages/core/src/config.ts`
- Create: `packages/core/src/config.test.ts`
- Modify: `scripts/calendar-setup.ts`
- Modify: `packages/daemon/src/google-calendar.ts`
- Modify: `packages/daemon/package.json`

**Interfaces:**
- Produces: `config.googleOAuthCredentialsPath`, `config.googleCalendarTokenPath`.
- Produces: `hasCalendarCredentials()` and `hasCalendar()`.
- Produces: `authorizeGoogleCalendar(input) => Promise<void>` for setup.

- [ ] **Step 1: Write RED config tests**

Spawn a fresh Node process with controlled environment and assert:

- relative paths resolve from `repoRoot`;
- `GOOGLE_CALENDAR_TOKEN_PATH` wins;
- legacy `GOOGLE_CALENDAR_MCP_TOKEN_PATH` is accepted only when the new name is absent;
- `hasCalendar()` is false until credential and token files both exist.

Run: `node --test packages/core/src/config.test.ts`

Expected: FAIL because the new config fields do not exist.

- [ ] **Step 2: Implement config and remove MCP config**

Delete `calendarMcpCommand`, `calendarMcpArgs` and `calendarMcpEnv`. Add paths with defaults:

```ts
googleOAuthCredentialsPath: fromRoot(env("GOOGLE_OAUTH_CREDENTIALS", "")),
googleCalendarTokenPath: fromRoot(env(
  "GOOGLE_CALENDAR_TOKEN_PATH",
  env("GOOGLE_CALENDAR_MCP_TOKEN_PATH", "data/google-calendar-token.json"),
)),
```

Guard the empty credential path before `fromRoot` so it remains empty rather than resolving to the repository root.

- [ ] **Step 3: Write RED OAuth callback tests**

Export pure helpers for credential parsing and callback validation. Test that:

- JSON without `installed` is rejected with `/aplicativo Desktop/`;
- callback with mismatched `state` returns HTTP 400 and never calls token exchange;
- callback with correct `state` persists JSON with mode `0o600`;
- OAuth denial returns a readable error and closes the local server.

- [ ] **Step 4: Implement one-time authorization**

Use `OAuth2Client.generateAuthUrl` with:

```ts
{
  access_type: "offline",
  prompt: "consent",
  scope: [
    "https://www.googleapis.com/auth/calendar.events",
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  ],
  state,
}
```

Listen only on `127.0.0.1` with an ephemeral port, use the exact loopback redirect URI in the client, validate `state`, call `getToken(code)`, and save credentials with `{ mode: 0o600 }`. Attempt to open the URL using the platform command; always print it as fallback.

- [ ] **Step 5: Rewrite `calendar:setup` without LLM**

The script must print checks for credentials/token, authorize when needed, instantiate the gateway, list a one-day window or calendar list, and report success. Remove every import and reference to `query`, MCP, model, tools and `total_cost_usd`.

- [ ] **Step 6: Run tests and commit**

Run: `node --test packages/core/src/config.test.ts packages/daemon/src/google-calendar.test.ts`

Expected: PASS.

Commit:

```bash
git add packages/core/src/config.ts packages/core/src/config.test.ts packages/daemon/src/google-calendar.ts packages/daemon/package.json scripts/calendar-setup.ts
git commit -m "feat: configurar OAuth Desktop do Calendar"
```

---

### Task 6: Runtime, documentação e remoção do MCP

**Files:**
- Create: `packages/daemon/src/calendar-boundary.test.ts`
- Modify: `packages/daemon/src/main.ts`
- Modify: `packages/daemon/package.json`
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`
- Modify: `scripts/status.ts`
- Modify: `.env.example`
- Modify: `README.md`

**Interfaces:**
- Runtime keeps `syncCalendar(db)` and `pnpm calendar:setup` commands stable.
- Removes dependency `@cocal/google-calendar-mcp`.

- [ ] **Step 1: Add a RED source-boundary test**

Create a test that scans `calendar-sync.ts`, `scheduler.ts`, `calendar-setup.ts`, manifests and `.env.example`, then asserts:

```ts
assert.doesNotMatch(joined, /@cocal\/google-calendar-mcp/);
assert.doesNotMatch(joined, /ZELO_CALENDAR_MCP_/);
assert.doesNotMatch(joined, /mcp__/i);
```

Allow the legacy token variable only in `config.ts`, where it is an explicit fallback.

- [ ] **Step 2: Run and verify RED**

Run: `node --test packages/daemon/src/calendar-boundary.test.ts`

Expected: FAIL showing current MCP references.

- [ ] **Step 3: Update runtime labels and environment example**

Use:

```dotenv
# --- Google Agenda (opcional) ---
# Rode `pnpm calendar:setup` para autorizar e testar.
# GOOGLE_OAUTH_CREDENTIALS=/caminho/para/client_secret.json
# GOOGLE_CALENDAR_TOKEN_PATH=./data/google-calendar-token.json
```

`scripts/status.ts` must label it `agenda (Google API)`. `main.ts` must log `agenda: hasCalendar() ? "sim" : "não"` and keep the 10-minute background schedule, now protected by single-flight.

- [ ] **Step 4: Remove MCP dependency and stale docs**

Delete `@cocal/google-calendar-mcp` from root dependencies, remove MCP claims from README and explain that historical values remain visible in the 30-day cost window while new syncs create no LLM usage.

Run: `pnpm install --lockfile-only`

- [ ] **Step 5: Run boundary test and commit**

Run: `node --test packages/daemon/src/calendar-boundary.test.ts`

Expected: PASS.

Commit:

```bash
git add packages/daemon/src/main.ts packages/daemon/src/calendar-boundary.test.ts packages/daemon/package.json package.json pnpm-lock.yaml scripts/status.ts .env.example README.md
git commit -m "docs: remover configuração MCP da agenda"
```

---

### Task 7: Verificação completa e autenticação real

**Files:**
- Modify only if verification exposes a defect in files owned by Tasks 1–6.

**Interfaces:**
- Validates all acceptance criteria from the design.

- [ ] **Step 1: Run the complete test suite**

Run: `pnpm test`

Expected: all tests pass with zero failures.

- [ ] **Step 2: Run TypeScript checks**

Run: `pnpm typecheck`

Expected: exit 0 with no diagnostics.

- [ ] **Step 3: Build the web application**

Run: `pnpm --filter @zelo/web build`

Expected: successful Next.js production build.

- [ ] **Step 4: Prove the Calendar path has no agent/MCP imports**

Run:

```bash
rg -n "claude-agent-sdk|mcp__|ZELO_CALENDAR_MCP|@cocal/google-calendar-mcp" packages/daemon/src/calendar-sync.ts packages/daemon/src/scheduler.ts scripts/calendar-setup.ts package.json .env.example
```

Expected: no matches.

- [ ] **Step 5: Prove sync creates no LLM usage**

In a temporary SQLite database, seed one successful mocked gateway sync and compare `SELECT COUNT(*) FROM llm_usage` before/after. Expected delta: `0`.

- [ ] **Step 6: Run real OAuth setup when credentials are available**

Run: `pnpm calendar:setup`

Expected: browser authorization succeeds, token file exists with user-only permissions and the connection test lists the Calendar without any LLM usage. If the credentials JSON is not present, report that single external prerequisite without weakening automated verification.

- [ ] **Step 7: Run one manual sync and inspect the UI**

Run the daemon or the Agenda sync button, then verify:

- `/agenda` displays real future events;
- `calendar_sync.ok = 1` and count matches the mirror;
- no new background row appears under `llm_usage.stage = 'scheduler'`;
- logs show milliseconds and event count, not turns/tokens.

- [ ] **Step 8: Review final diff and commit verification fixes only**

Run: `git diff --check`

Run: `git status --short`

Commit only files changed to fix an observed verification failure. Do not rewrite or stage unrelated user changes.
