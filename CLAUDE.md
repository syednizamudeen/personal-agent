# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Working agreement — read this first, on every machine

These are the project owner's standing instructions. They live here, in the repo, on
purpose: Claude's own memory is per-laptop, and this file is the one thing every
clone of the repo carries. Anything that must be remembered across machines goes in
this file (or the docs it points to), never only in local memory.

**Git.** Work on the currently checked-out branch; never create or switch branches
unless asked. Never commit, push or force-push without explicit permission — the
owner tests locally (Docker stack, browser) and commits and pushes themselves. Before
starting, run `git status` and note what is already modified or untracked; never
stash, reset, checkout, clean or overwrite those changes, and say so before editing a
file that already had uncommitted changes. Never touch `.env` or other secrets
without asking. When a piece of work is done, list the changed files as
Added / Modified / Deleted (separately from files that were already dirty) and give
a commit message in a plain code block: imperative subject of at most 72 characters,
a blank line, then "- " body lines; no markdown, emojis or co-author lines.

**How to work.** Plan before building and confirm the approach when a change touches
more than ~3 files or the scope is ambiguous. Minimum code that solves the problem.
Flag uncertainty instead of picking silently; surface tradeoffs.

**Test-driven development, always.** Every behaviour change or bug fix starts with a
failing test that is run and seen to fail for the right reason, then the minimum code
to pass it, then the full suite (`npm test`). The suite mocks Postgres/Redis/Ollama,
so after upgrading anything that talks to them, also run the real-service smoke
tests in `scripts/smoke/` (see "Testing" below).

**Every change updates its documents in the same change — not at the end:**

| If the change... | update |
|---|---|
| changes how the app is built, run, configured or deployed | `README.md` (incl. "Going live") and this file |
| adds, renames or removes an API route, or changes a request body | `postman/` collection + environment (see "Postman collection") |
| changes product behaviour or a requirement | `docs/PRD.md` — requirement, Status column, and a Change log line |
| changes anything a user sees or does (screen, button, setting, message) | `docs/USER_MANUAL.md` |
| builds, parks or discovers a feature or chore | the "To-do list" in `README.md` (check off / add) |

After editing `docs/*.md`, run `npm run docs` to regenerate the matching `.docx`
files (`scripts/docs/build-docx.js`) and keep both. The Markdown is the source of
truth; never hand-edit the `.docx`. Plain-language rule for the user manual: its
readers are non-technical business owners — no jargon, exact on-screen labels in
bold, numbered steps.

**Dependencies.** Follow the release cooldown and supply-chain checks in
"Dependency upgrade plan" for every install, not only big upgrades.

## Commands

```bash
npm install                    # install deps
npm test                       # run all Jest tests
npx jest tests/level2Engine.test.js -t "bypasses"   # run a single test by name
npm run dev                    # run server + workers locally with --watch (requires local Postgres/Redis/Ollama or port-forwarded ones)
npm run prisma:generate        # regenerate Prisma client after schema.prisma changes
npm run prisma:migrate         # create/apply a migration in dev
docker compose up -d --build   # start postgres, redis, ollama, and the app together (also auto-pulls the ollama model via the one-shot ollama-pull service; app waits on it)
docker compose exec app npx prisma migrate deploy  # apply migrations against the compose stack
npm run docs                   # regenerate docs/PRD.docx and docs/USER_MANUAL.docx from their .md sources
node scripts/smoke/redis-smoke.js     # real-Redis smoke test (needs a throwaway redis:7, see file header)
node scripts/smoke/postgres-smoke.js  # real-Postgres smoke test (needs a throwaway postgres:16, see file header)
bash scripts/smoke/nginx-upstream-smoke.sh  # real-nginx test: /api follows a recreated app container (needs Docker)
```

There is no lint script configured.

## Architecture

This is a single Express process (`src/server.js`) that also boots two in-process BullMQ workers — there is no separate worker deployment by default; `startMessageWorker()` and `startReplyWorker()` run in the same Node process as the Admin API. Scale-out happens by running this same entry point in more containers, not by splitting workers into separate services.

**Sessions resume automatically on boot.** `server.js` calls `resumeActiveSessions()` (in `baileysManager.js`) on startup, which finds every `WhatsAppSession` row with status `CONNECTED` or `PENDING_QR` and calls `startSession()` for each. Since Baileys creds live in Redis independently of the in-process socket, a `CONNECTED` session reconnects with no QR scan; a `PENDING_QR` one just gets a fresh QR. Without this, restarting the app (a deploy, a crash, `docker compose restart`) would silently drop every live WhatsApp connection until someone manually re-called `POST /sessions` — this bit us once already in development.

**`connection.update` handler is defensive against deleted session rows.** If a `WhatsAppSession` row is deleted (e.g. its tenant is removed) while that tenant's socket is still live in memory, the handler's `prisma.whatsAppSession.update()` calls used to throw (Prisma `P2025`), and since this fires inside an event listener, the unhandled rejection crashed the whole Node process. Fixed by wrapping the handler in try/catch and switching to `updateMany` (which reports `count: 0` instead of throwing when the row is gone) — a `count === 0` on the `qr` or `close` branches now tears the socket down instead of looping forever. Keep this pattern if you touch that handler again: never let a per-tenant DB write crash the shared process.

**Horizontal scaling gotcha:** `baileysManager.js`'s `activeSockets` Map is in-process memory, not shared state. If you run more than one `app` replica, each tenant's live Baileys socket exists on exactly one instance (whichever handled that tenant's `POST /sessions` call) — `outgoing-replies-queue` jobs picked up by a *different* replica will find no socket via `getSocket(tenantId)` and silently no-op (see step 5 below). Scaling beyond a single instance requires either sticky per-tenant routing to the instance holding the socket, or moving session ownership out of process memory (e.g. a shared registry + inter-instance dispatch) — neither is implemented here.

**Multi-tenancy** is API-key based, not JWT/session based. Every route in `src/routes/api.js` except `POST /tenants` goes through `requireTenant` middleware, which resolves `Tenant` by the `x-api-key` header and attaches it as `req.tenant`. Controllers always scope Prisma queries by `req.tenant.id` — there is no cross-tenant query path, so any new endpoint must follow the same pattern.

**Message flow (the core pipeline to understand before changing behavior):**
1. `src/services/baileysManager.js` holds one Baileys socket per tenant in an in-memory `Map` (`activeSockets`), keyed by `tenantId`. Auth state is NOT stored on disk — it's persisted to Redis via `src/services/redisAuthState.js`, a custom implementation of Baileys' `AuthenticationState` interface (creds as a JSON blob, signal keys as a Redis hash), so sessions survive process restarts without local volumes.
2. Inbound messages are pulled off the `messages.upsert` socket event and enqueued onto `incoming-messages-queue` (`src/queues/messageQueue.js`) — the socket handler itself does no classification or DB writes beyond building the job payload, to avoid blocking the WhatsApp connection.
3. The `incoming-messages-queue` worker runs `src/services/level2Engine.js`: **Step A** checks the tenant's active `CorrectionRule` rows (`prisma.correctionRule.findMany`) for a regex/substring match — a match bypasses the LLM entirely (`source: 'RULE'`). **Step B**, only on no rule match, calls `src/services/ollamaClient.js` (`source: 'LLM'`), which POSTs to `${OLLAMA_BASE_URL}/api/generate` with `format: "json"` and a fixed system prompt, then parses the JSON response.
4. `src/services/replyGenerator.js` (`resolveOutcome`) turns the Level 2 result into one of three `MessageLog.status` values (`AUTO_REPLIED`, `FLAGGED_FOR_REVIEW`, `SKIPPED`) using a confidence threshold (`CONFIDENCE_THRESHOLD = 0.6`) and the rule's `action` enum (`SKIP_REPLY` / `FORCE_GREETING` / `FORCE_CATEGORY`). Every inbound message gets a `MessageLog` row regardless of outcome — this is the audit trail the admin review flow reads from. That includes messages whose job fails every retry (Ollama down, or a request past `OLLAMA_TIMEOUT_MS`, default 300000 ms): the worker's `failed` listener (`logFinalFailure`) writes them as `FLAGGED_FOR_REVIEW` once `attemptsMade` reaches `opts.attempts`, and never throws, because it runs in an event listener. Known gap: BullMQ moves a job that stalls more than `maxStalledCount` times (the app dying mid-job twice) or loses its lock straight to failed *without* a `failed` event, so those messages still get no row — fixing it needs a `QueueEvents` listener, judged not worth it for how rare it is. Worker concurrency comes from `MESSAGE_WORKER_CONCURRENCY` (default 5, 1 on a Raspberry Pi); both settings go through `readIntEnv` in `env.js`, which fails startup on a malformed value instead of guessing.
5. Only `AUTO_REPLIED` outcomes enqueue a job on `outgoing-replies-queue` (`src/queues/replyQueue.js`). That worker looks up the tenant's live socket via `getSocket(tenantId)` from `baileysManager` (a job silently no-ops if the tenant has no active socket — e.g. after a restart before reconnect) and runs the fixed anti-ban sequence: mark-as-read → random 2-5s delay → `composing` presence → length-proportional typing delay (40-70ms/char + Gaussian jitter via Box-Muller) → send → `paused` presence.
6. Pre-classification filtering happens in the `incoming-messages-queue` worker via `messageFilter.shouldSkip()`, before the Level 2 engine even runs. Per-contact rate limiting is one of its gates — it checks for any prior `AUTO_REPLIED` log for that contact — matching `remoteJid` or `remoteJidAlt`, see "Baileys 7" below — within `Tenant.rateLimitMinutes` (renamed from `rateLimitHours` in migration `20260906050000_rate_limit_minutes`, which scaled existing values ×60; default `1440`). Minutes, not hours, so tenants can set sub-hour windows — a prerequisite for the conversational-reply work in the Phase 2 backlog.

**Human-in-the-loop feedback loop:** `POST /api/v1/corrections` (`src/controllers/reviewController.js`) is how a `FLAGGED_FOR_REVIEW` message becomes a permanent `CorrectionRule` for that tenant, closing the loop back into Level 2 Step A for future messages. There is no automatic promotion from LLM output to rule — an admin (human) always creates the rule explicitly via this endpoint.

**Module load order / circular-require note:** `messageQueue.js` requires `replyQueue.js` requires `baileysManager.js`. `baileysManager.js` therefore requires `../queues/messageQueue` *lazily* (inside a function, see `getMessageQueue()`) rather than at top-level, to avoid a circular-require deadlock. Keep this lazy-require pattern if you add more cross-references between queues and `baileysManager.js`.

**Testing:** `tests/level2Engine.test.js` mocks `src/db/prisma` and `src/services/ollamaClient` directly (`jest.mock`) rather than hitting a real database or Ollama instance — no test DB/Redis/Ollama setup is required to run `npm test`. `tests/queues/messageQueue.test.js` tests the incoming-messages worker the same way: it mocks `bullmq`'s `Worker` and pulls the processor function out of `Worker.mock.calls`. Because everything is mocked, a green suite says nothing about real Baileys/Prisma/Redis behavior — dependency upgrades of those need a real-service smoke test: `scripts/smoke/redis-smoke.js` and `scripts/smoke/postgres-smoke.js` run the real code against throwaway `redis:7`/`postgres:16` containers (usage in each file's header — never point them at a real database), and a live WhatsApp session still needs `docker compose`.

**`web/nginx.conf` must send `no-cache` for `index.html` and `immutable` for `/assets/`.** Vite fingerprints asset filenames, so those can cache forever, but `index.html` is the one URL that never changes — with no cache header the browser reuses a stale copy after a deploy and keeps rendering the *previous* release while the server already serves the new one. This looked exactly like "the rebuild didn't work": the new bundle was present and served, and the page still showed old UI. If a UI change appears missing, check the bundle hash the served `index.html` references before assuming the build failed.

**`web/nginx.conf` re-resolves `app` through Docker's DNS (`resolver 127.0.0.11 valid=10s` + `proxy_pass $app_upstream`), never a literal `proxy_pass http://app:3000`.** nginx resolves a literal host once at startup. A deploy recreates `app` without necessarily recreating `web`; `app` then gets a new IP and nginx keeps proxying to the old one. Hit on the Pi on 2026-12-12: the new `tailscale` container took `app`'s old IP, so every `/api` call answered 502 while `/health` on port 3000 was fine. Keep the variable form (with no URI part it passes the request URI unchanged); `scripts/smoke/nginx-upstream-smoke.sh` reproduces the failure against real nginx.

**`.dockerignore` must exclude `node_modules` — the Prisma client depends on it.** The runner stage does `COPY . .` *after* copying the builder stage's freshly generated client to `node_modules/.prisma`. With no `.dockerignore`, that `COPY` drags the host's `node_modules` (including its own stale `.prisma`) straight over the good one, so the container runs a Prisma client that predates your schema changes. The symptom is a rebuild that appears to do nothing: valid requests 500 with `PrismaClientValidationError: Unknown argument \`<newField>\``, while the migration is applied and `\d` shows the column exists. Hit during the `rateLimitHours` → `rateLimitMinutes` rename. Don't delete `.dockerignore` or drop `node_modules` from it.

**Dockerfile requires `openssl` installed explicitly** in all three stages. The original `node:24-slim` (Debian bookworm) image shipped without `libssl.so.1.1`/openssl CLI; without it Prisma couldn't detect the OpenSSL version and defaulted to the wrong engine binary, crashing on boot with `libssl.so.1.1: cannot open shared object file`. The current `node:26-trixie-slim` (Debian 13) has `libssl.so.3` but still no `openssl` CLI, and Prisma 7 works there even without it (verified 2026-12-12) — the installs are kept as a safety margin for Prisma's detection. Don't remove the `apt-get install -y openssl` lines when trimming the image.

**Node version: 26 (Active LTS), everywhere.** Both Dockerfiles use `node:26-trixie-slim` — the Debian codename is spelled out on purpose so a rebuild can't silently move to a new distro (`node:26-slim` is the same image today). `.nvmrc` pins local development to 26 (`nvm use`), and `@types/node` is `^26` in `web/`. Only even-numbered Node releases become LTS; never move production to an odd one (27, 29, …). Next platform step: Node 28 after it becomes LTS (October 2028); Node 26 is supported until April 2029.

**Model capabilities are asked, never assumed.** `ollamaClient.modelCapabilities()` POSTs `/api/show` (10 s timeout) and caches the `capabilities` list per model name for the process; failures answer `[]` and are not cached. `classifyWithOllama` attaches `images` only if the list has `"vision"`, and sends `think: false` only if it has `"thinking"` — the default `qwen3.5:4b` otherwise reasons before answering (124 s a message instead of 6.6 s in testing). Text-only models (e.g. `gemma3:1b`, `llama3.2:3b`) never get images, and `runLevel2Engine` returns `{ source: 'IMAGE_UNREADABLE' }` for a captionless photo on a text-only model — no rule lookup, no AI call — which `resolveOutcome` maps to `FLAGGED_FOR_REVIEW` *before* the `greetingsOnly` check, so the photo is never silently skipped. The default is `qwen3.5:4b`, chosen on 2026-12-12 from a 13-message comparison of six small models (README "Choosing the model" has the table) for its Tamil and Chinese; `gemma3:4b` was the close runner-up, and `gemma3:1b` labelled every message forwarded and never replied.

**The Ollama image is pinned to an exact release (`ollama/ollama:0.40.22`), never `latest`, in both `ollama` and `ollama-pull`** — so a redeploy can't silently change Ollama's version, and the two services can never run different ones. Bump both lines together, deliberately. **Ollama model pull is a one-shot Compose service, not a manual step.** `docker-compose.yml` has an `ollama-pull` service (`depends_on: ollama: condition: service_healthy`, `entrypoint: ["ollama", "pull", "${OLLAMA_MODEL:-gemma3:1b}"]`, `restart: "no"`) that runs once per `up` and exits; `app` depends on it via `condition: service_completed_successfully`. `ollama pull` is idempotent against the `ollama_data` volume, so this is fast after the first run. If you change the model, set `OLLAMA_MODEL` in `.env` before `docker compose up` — don't hardcode a different model name only in `app`'s environment, or `ollama-pull` will pull a different model than the app requests from Ollama.

**Migrations do not run automatically.** The container CMD is just `node src/server.js` — `prisma migrate deploy` must be run manually (`docker compose exec app npx prisma migrate deploy`) after first startup and after adding new migration files. There is no entrypoint script that does this on boot.

## Admin & tenant web portals

The original `x-api-key`-based API (`src/routes/api.js`, `requireTenant` middleware) is completely unchanged and still works for direct/programmatic access. Alongside it there are now two session-based portals, sharing one Express process:

- **Tenant portal** — `src/routes/portal.js`, mounted at `/api/v1/portal`. Login is by `Tenant.loginEmail`/`passwordHash` (new columns), not the API key.
- **Super-admin portal** — `src/routes/admin.js`, mounted at `/api/v1/admin`. `SuperAdmin` (`prisma/schema.prisma`) is a platform-wide account model, not tenant-scoped — it has no `Tenant` relation.
- Both are served to real users via a separate `web` Docker service (nginx + built SPA) on port 8080 that reverse-proxies `/api/*` to the `app` container's port 3000 — see `docker-compose.yml`. The `app` service's port 3000 is untouched and still answers direct curl calls.

**Dual auth, one process.** `express-session` + `connect-redis` (`src/config/session.js`, `createSessionMiddleware()`) backs both portals with cookie sessions stored in the same Redis instance BullMQ already uses. **`connect-redis` is pinned to `^6.1.3`; never v9 or later** — v9 dropped support for the `ioredis` client this codebase already uses everywhere else (queues, `redisAuthState.js`); v9+ only work with the official `redis` package, and v11 is also ESM-only. Introducing a second Redis client library just for sessions wasn't worth it, so the fix was staying on the v6 API (`new (require('connect-redis')(session))({ client, prefix })` — the "wrap `session`" v6 constructor shape). v7 and v8 still support ioredis, so v8 is the only safe bump if one is ever needed: `const { RedisStore } = require('connect-redis')` + `new RedisStore({ client, prefix })`. (This note previously said the cutoff was v10; it is v9.) Don't bump this package without re-checking that constraint.

`src/middleware/requireTenantSession.js` and `src/middleware/requireSuperAdmin.js` read `req.session.tenantId`/`req.session.superAdminId`, load the row from Postgres, and attach `req.tenant`/`req.superAdmin` — the exact same shape the API-key middleware attaches. `requireTenantSession` also re-checks `tenant.status === 'ACTIVE'` on every request (not just at login), so suspending a tenant mid-session immediately locks them out.

**Portal routes reuse the existing api-key controllers — no parallel business logic.** `src/routes/portal.js` mounts `sessionController.createSession/listSessions/getSessionStatus/listMessageLogs` and `reviewController.listCorrections/createCorrection/deleteCorrection` directly, behind `requireTenantSession` instead of `requireTenant`. Both middlewares populate `req.tenant` identically, so these controllers didn't need to change at all. Only auth (`portalAuthController.js`) and session-reconnect are portal-specific code.

**Suspend, never delete.** `Tenant.status` (`ACTIVE` / `SUSPENDED`, set via `PATCH /admin/tenants/:id`) blocks portal login and blocks `requireTenantSession` on an already-logged-in session — but never deletes `MessageLog`/`CorrectionRule`/`WhatsAppSession` rows, and does not touch the tenant's live Baileys socket or API-key access (the original `x-api-key` routes don't check `status`). Suspension is a portal-login gate, not a kill switch — keep it that way rather than reusing this flag for anything destructive.

**Disconnect notification + reconnect.** `baileysManager.js` emails the tenant once (`sendDisconnectAlertEmail`, `src/services/emailService.js`) when a session's connection hits `LOGGED_OUT`, gated by `WhatsAppSession.disconnectNotifiedAt` so a flapping connection doesn't spam — it's cleared back to `null` on a successful reconnect so the *next* disconnect alerts again. `reconnectSession(tenantId, sessionId)` (`baileysManager.js`) flips the existing session row back to `PENDING_QR` and starts a fresh Baileys socket for it, rather than creating a new `WhatsAppSession` row — both `POST /portal/sessions/:sessionId/reconnect` and `POST /admin/tenants/:id/sessions/:sessionId/reconnect` call this same function.

**Email is best-effort, not required infra.** `src/services/emailService.js` is plain SMTP via `nodemailer` (no vendor SDK). If `SMTP_HOST` etc. are unset, it logs a warning and skips sending instead of throwing — password-reset and disconnect-alert code paths never crash because email isn't configured. Don't add a hard dependency on email delivery succeeding.

**Audit log: one row per state-changing action.** `src/services/auditService.js`'s `writeAuditLog({ actorType, actorId, action, targetType, targetId, tenantId, beforeData, afterData })` is called from every admin/portal route that mutates something (tenant create/update/suspend, password resets, corrections, session reconnects, super-admin creation). `beforeData`/`afterData` are partial snapshots of just the changed fields, not full-row dumps — follow that convention (see `adminTenantController.js`'s `updateTenant` for the pattern) rather than logging entire rows.

**First super-admin is a manual, one-time step — never auto-seeded.** `node scripts/create-super-admin.js --email=... --password=... [--name=...]` (`npm run create-admin --`). There's no bootstrap-on-boot logic; running it twice for the same email exits with an error instead of creating a duplicate.

**Frontend (`web/`): Vite + React 19 + TypeScript + Tailwind CSS v4 + react-router-dom v7 + TanStack Query v5.** One SPA build, two route trees (`/portal/*`, `/admin/*`), each with its own auth context (`web/src/lib/authContext.tsx`: `usePortalAuth`/`useAdminAuth`) that polls its own `/me` endpoint to establish logged-in state — there's no shared auth context between the two portals even though they share a codebase and a session cookie mechanism. Reset-password pages (`ResetPasswordForm.tsx`, mounted at `/portal/reset-password` and `/admin/reset-password`) and a "Forgot password?" link (`ForgotPasswordForm.tsx`) on both login pages are wired to the real backend endpoints. **`web/src/index.css` needs BOTH `@import "tailwindcss";` (loads v4's default theme — spacing/radius/font-size scale) AND `@config "../tailwind.config.js";` (layers the custom color palette/dark mode on top)** — v4 does not auto-discover a JS config file the way v3 did, and `@config` alone only loads the *custom* colors, not the default scale utilities (`p-*`, `gap-*`, `text-sm`, `rounded-md`, etc.). Missing either line fails silently with no build error — if the theme ever looks unstyled or default-sized, check both directives are present and check the *compiled* CSS output for the missing utility class, not just that the build exits 0 (this exact "build succeeds, styles don't load" failure happened twice during development).

**Pre-classification filtering lives in `src/services/messageFilter.js`, not inline in the worker.** `shouldSkip(tenant, remoteJid, { mentionsMe, remoteJidAlt })` runs every gate in cost order — structural JID checks first (no DB), then contact policy, then rate limit, then burst limit — and returns a `SkipReason` or null. The worker writes one `SKIPPED` `MessageLog` for whatever it returns, so an ignored message is still auditable. Gates: **broadcast/newsletter** (`status@broadcast`, `@newsletter`) is never answerable and is dropped before any query — these were previously reaching the LLM, burning a classification per WhatsApp Status post; **direct chats** are skipped when `Tenant.replyToDirect` is false; **groups** (`@g.us`) follow `Tenant.groupReplyMode` (`NEVER` / `MENTIONED_ONLY` / `ALWAYS`); **contact filters** (`ContactFilter` rows, `BLOCK` always wins, `ALLOW` matters only under `contactPolicy: ALLOWLIST`); **rate limit** (`rateLimitMinutes`, one reply per contact per window); **burst limit** (`autoReplyBurstLimit`, max auto-replies to one contact per rolling hour). The burst limit exists specifically because the rate limit cannot stop two auto-responders: observed live with two tenants of this app messaging each other, each exchange landing just after the other's window expired, indefinitely. `greetingsOnly` is enforced later, in `replyGenerator.resolveOutcome`, because only the classifier can tell a greeting from a real question.

**`mentionsMe` must be resolved in `baileysManager`, not the worker.** `MENTIONED_ONLY` needs to know whether a message @-mentioned *this* account, and only the live socket knows its own identity (`sock.user`) — the queue worker has no access to it, and the flag cannot be recovered from the stored row later. `mentionDetector.mentionsMe(message, user)` compares stripped identifiers: the socket id carries a device suffix (`6590000001:57@s.whatsapp.net`), mentions arrive without one, and WhatsApp's LID addressing gives the same account a second unrelated id on `@lid` — this codebase sees `@lid` JIDs in practice, so both `user.id` and `user.lid` are matched. `contextInfo.mentionedJid` is read from every message variant (text, image, video, document, audio, sticker), not just `extendedTextMessage`, and a quoted reply to one of our own messages counts as addressing us. The resolved boolean rides the queue job and is persisted on `MessageLog.mentionsMe`.

**The Ollama system prompt is built per tenant by `buildSystemPrompt(tenant, senderName)`, never a module constant.** The original prompt described only the classification task and gave the model no identity, so it answered "what is your name" with its own model name — a real contact received "Hi there! I'm Gemma, a large language model". The prompt now carries `Tenant.assistantName`/`ownerName`/`businessInfo`/`personaInstructions`, an explicit instruction never to disclose the model or that it is an AI, and the sender's name for personalization. When `tenant.greetingsOnly` is true, a last rule limits `suggestedReply` to the matching greeting alone, in a few words ("Wa alaikum salam!", "Thank you!" for a wish), explicitly overriding the persona — even a friendly extra sentence was more than the owner wanted: a sales persona ("confirm a date and location of the expected demo") turned "assalamu alaikum" into a demo pitch and answered "Hi, can we do the demo next week?" with a yes (dev endpoint, 2026-12-12). Unset fields are **omitted, not defaulted to placeholders**, so a half-configured tenant degrades to a generic-but-correct voice rather than saying "You are undefined". `senderName` comes from Baileys' `msg.pushName`, captured in `handleIncomingMessage` and threaded through the queue job → `runLevel2Engine` → `classifyWithOllama`; it is null for broadcasts and some group events, so every consumer must tolerate that.

**One live socket per tenant — this is a hard runtime constraint, not a preference.** `WhatsAppSession` is a one-to-many relation, but the runtime supports exactly one connection per tenant: Baileys auth state lives at `tenant:<id>:auth:creds`/`:keys` (keyed per *tenant*, see `redisAuthState.js`), and `getSocket(tenantId)` — the only lookup `replyQueue.js` has — resolves by tenant. Two sockets for one tenant therefore share one credential set, WhatsApp kicks one, its `close` handler reconnects, which kicks the other, forever. Observed live: **344 reconnect loops in 25 minutes**, with the tenant's real WhatsApp connection never recovering, triggered by clicking "New session" on a tenant that already had one. Three layers now prevent it, and all three should stay: (1) `createSession`/`createTenantSession` return **409** if the tenant has any session in `PENDING_QR`/`CONNECTED`/`DISCONNECTED` (`findBlockingSession`, exported from `sessionController` and reused by the admin controller); (2) `startSession()` ends and replaces any socket already in `activeSockets` for that tenant, and the `close` handler reconnects **only if `activeSockets.get(tenantId) === sock`**, so a superseded socket cannot resurrect itself; (3) `resumeActiveSessions()` dedupes by `tenantId`, resuming only the newest row. The UI hides the New-session button whenever a non-`LOGGED_OUT` session exists and points at Reconnect instead. Real multi-session-per-tenant support would require re-keying auth state and `activeSockets` by `sessionId` and giving `replyQueue` a way to pick a session — a much larger change than it looks.

**`resumeActiveSessions()` resumes `DISCONNECTED` too, not just `CONNECTED`/`PENDING_QR`.** `DISCONNECTED` is transient (a network blip, or the process killed mid-connection) and its Redis creds are intact, so the socket resumes with no QR scan. Only `LOGGED_OUT` is terminal — `clearAuthState()` has wiped its creds, so it genuinely needs a human to re-link. Omitting `DISCONNECTED` meant any session that dropped while the process was down stayed dead until somebody noticed and clicked Reconnect; that is how a tenant stayed offline after a restart even once the reconnect loop was fixed.

**Admin-side onboarding is now end-to-end; session creation exists in two places.** `POST /admin/tenants/:id/sessions` (`adminTenantDataController.createTenantSession`) mirrors `sessionController.createSession` but scopes by `req.params.id` instead of `req.tenant`, so a super-admin can start the QR flow without the tenant ever logging in. It 404s on an unknown tenant rather than creating an orphan session row, and `startSession()` is deliberately fire-and-forget (awaiting it would hold the request open until WhatsApp responds) with its rejection logged. `TenantDetail.tsx` renders the `qrCode` returned by `GET /admin/tenants/:id/sessions` and polls at 3s because Baileys rotates QRs roughly every 20s. Before this, the admin portal could only insert a tenant row: no rate-limit field, no session creation route at all, and the QR came back over the wire but was dropped by the frontend interface. If you add session-lifecycle behavior, change *both* controllers or factor them together — they are intentionally parallel, not one calling the other.

**`Tenant.loginEmail` write path:** `PATCH /admin/tenants/:id` (`updateTenant` in `adminTenantController.js`) accepts `loginEmail` in the request body. Editable from the admin UI on `TenantDetail.tsx`. (An earlier version of this codebase shipped without this — `createTenant`/`updateTenant` silently ignored `loginEmail`, so `send-password-reset` always 400'd on a fresh tenant, and no UI could set it either. Fixed in `fb30e44`/`5645f95`.)

**Async routes are wrapped in a shared error handler** (kept after the Express 5 upgrade, which also forwards async rejections natively — belt and braces). `src/middleware/asyncHandler.js` (`(fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)`) wraps every handler in `src/routes/api.js`, `portal.js`, `admin.js`, and the auth controllers, so a rejected promise (a Prisma error, a bad Prisma unique-constraint hit, etc.) reaches the global error middleware in `src/app.js` as a clean 500 instead of becoming an unhandled promise rejection. `src/server.js` also installs a log-only `process.on('unhandledRejection', ...)` as defense in depth — this previously would have crashed the process (Node's default behavior); now it logs and the process stays up. If you add a new async route anywhere, wrap it in `asyncHandler` — this codebase has now hit the unwrapped-async-rejection bug class twice (once in `baileysManager.js`'s `connection.update`, once across the newer portal/admin routes before this fix).

**Session cookie `secure` flag comes from `SESSION_COOKIE_SECURE`, never from `NODE_ENV`.** The Dockerfile pins `ENV NODE_ENV=production`, so deriving `cookie.secure` from `NODE_ENV` (the original implementation) turned it on for *local* Docker runs too. `express-session` then silently declines to emit a `Secure` cookie over a non-TLS connection — login returned `200 OK` with **no `Set-Cookie` header at all**, so the SPA bounced straight back to the login screen and looked exactly like a wrong password. `src/config/env.js` now exposes `sessionCookieSecure` (`SESSION_COOKIE_SECURE === 'true'`, default false), `createSessionMiddleware(store, { secure })` takes it, and `createApp({ cookieSecure })` can override it for tests. `src/app.js` sets `trust proxy` and `web/nginx.conf` forwards `X-Forwarded-Proto` so the flag works correctly once TLS terminates at the proxy. **`web/nginx.conf` passes an incoming `X-Forwarded-Proto` through (a `map` falling back to `$scheme`), never plain `$scheme`:** in production TLS terminates at a proxy *in front of* the web container (Caddy, a load balancer), so the web container itself only ever sees HTTP — `$scheme` overwrote the outer proxy's `https` with `http`, and with `SESSION_COOKIE_SECURE=true` the app refused to set the login cookie (found while writing the README go-live steps, 2026-12-12; verified with real nginx). The `session cookie emission` block in `tests/server.integration.test.js` guards all three states (no-secure/HTTP, secure/HTTP, secure/forwarded-HTTPS) — the original suite only ever asserted status codes and never inspected `Set-Cookie`, which is why 90 green tests missed this.

**Password-reset/verification links use `APP_BASE_URL`, never `req.headers.origin`.** All three reset-email call sites (`portalAuthController.js`, `adminAuthController.js`, `adminTenantController.js`) build the link from the `APP_BASE_URL` env var (required, set in `.env`/`docker-compose.yml`), not the request's `Origin` header — an attacker-controlled `Origin` header could otherwise redirect a real, valid reset token to an attacker's domain. Don't reintroduce `req.headers.origin` here.

**Server composition lives in `src/app.js`, not `src/server.js`.** `createApp()` builds and returns the configured Express app (middleware, routers, error handler) without starting the listener or the BullMQ workers — this exists so `tests/server.integration.test.js` can boot the *real* composed app and catch route-mounting-order bugs (see below) that a router-only test app can't. `src/server.js` just calls `createApp()`, starts the listener, and starts the workers. If you change route-mounting order or add a new router, update `createApp()`, not `server.js`.

**Route-mount order matters: portal/admin must be mounted before the generic `/api/v1` api-key router.** `src/routes/api.js` has a path-less `router.use(requireTenant)` that matches *every* path reaching that router — including `/portal/login` or `/admin/login` if `apiRoutes` were mounted first, since Express only strips the `/api/v1` prefix before handing the rest of the path to whichever router is checked. `src/app.js` mounts `portalRoutes`/`adminRoutes` (more specific paths) before the generic `apiRoutes`. Getting this order wrong 401s every portal/admin request while all existing tests still pass, because every route-level test mounts its own isolated router rather than the real composed app — `tests/server.integration.test.js` is the one test that actually catches this; keep it passing if you touch mount order.

**Standing documentation requirement:** see "Working agreement" at the top of this file — README, this file, the Postman collection, `docs/PRD.md` and `docs/USER_MANUAL.md` are all updated in the same change as the code.

## Baileys `browser` label is per-tenant, not the library default

`makeWASocket()` in `startSession()` (`src/services/baileysManager.js`) passes
`browser: ['', tenant.name, '']` — a raw 3-tuple, not Baileys' `Browsers.*` helpers.
Without it, Baileys falls back to its own default tuple (`['Ubuntu', 'Chrome',
...]`), which WhatsApp's Linked Devices list and "Finished syncing" notifications
render as **"<browserName> (<platform>)"**, i.e. verbatim "Google Chrome (Ubuntu)"
— indistinguishable from a real browser, and with multiple tenants,
indistinguishable from each other. All three tuple positions are arbitrary
strings WhatsApp doesn't validate, not OS/browser detection — leaving `platform`
and `version` empty collapses the notification to just the tenant's name, no
parenthetical. `startSession()` does one extra `prisma.tenant.findUnique` (name
only) before creating the socket to build this label. Changing it does not force
a re-scan of the QR — Baileys reconnected both existing sessions cleanly on
restart, still `CONNECTED`, no new pairing needed.

## `greetingsOnly` defaults to `true`

Migration `20260913080000_greetings_only_default_true` flipped both the column
default and every existing tenant's value to `true`. This follows the
2026-09-13 incident where a tenant's `groupReplyMode` was left permissive and
the assistant auto-replied broadly in a group chat (confirmed live in
`message_logs`: real `AUTO_REPLIED` rows against `@g.us` JIDs). With
`greetingsOnly` on by default, a new or misconfigured tenant only auto-replies
to greetings/wishes (`isGreetingOrWish`, classified per-message — see
`replyGenerator.resolveOutcome`) and everything else lands in `SKIPPED` for a
human to handle, regardless of `groupReplyMode`/`replyToDirect`/rate-limit
settings. An operator has to explicitly turn this off (admin portal's
`AssistantSettingsCard` on `TenantDetail` — the tenant portal has no settings screen,
see the Phase 2 backlog) to get broader auto-replies — the narrowest-safe
default is now the out-of-the-box behavior, not an opt-in.

## Dev test-message endpoint

`POST /api/v1/dev/test-message` (`src/controllers/devController.js`, mounted in
`src/routes/api.js` behind the same `x-api-key` `requireTenant` gate as every
other API-key route) exists so a tenant can see what the assistant would reply
without a second phone. It runs the exact same three functions the real
pipeline uses — `messageFilter.shouldSkip` → `level2Engine.runLevel2Engine` →
`replyGenerator.resolveOutcome` — against the tenant's real settings (persona,
correction rules, `greetingsOnly`, `groupReplyMode`, etc.) and returns the
result as JSON. It deliberately does **not** write a `MessageLog` row, enqueue
anything, or touch a Baileys socket: `MessageLog.sessionId` is non-nullable, so
persisting a row would need a fake session, and a test call should not count
against `rateLimitMinutes`/`autoReplyBurstLimit` history for that contact. Pass
`remoteJid` ending in `@g.us` to test group behavior, or `mentionsMe: true` to
test `MENTIONED_ONLY`.

## Baileys 7: `@lid` identities and fatal close codes

Upgraded from 6.7.24 to 7.2.1 in December 2026 because Baileys published six
advisories (three high: remote process crashes, unverified Noise handshake
certificates, retry receipts making an account re-send messages it received)
affecting `<=7.0.1`, fixed only in 7.0.2 with **no 6.x backport**. These live
only on the Baileys repo's own advisory page, **not** in the global database
`npm audit` reads — `npm audit` reported Baileys 6.7.24 clean. Check
https://github.com/WhiskeySockets/Baileys/security/advisories by hand when
auditing. Use only `@whiskeysockets/baileys`: dozens of trojanized forks
(`combined-baileys`, `@<scope>/baileys`) were published to npm in late 2026.

**v7 loads fine from CommonJS.** 6.7.24 was already ESM (`"type": "module"`) and
reached us via Node's require(esm); 7.x is the same, with no top-level await,
so `require('@whiskeysockets/baileys').default` still returns `makeWASocket`.
`redisAuthState.js` needed no change: it stores every signal key generically as
`<type>-<id>`, so v7's new key types (`lid-mapping`, `device-list`, `tctoken`,
`message-secret`, …) just work. It does not implement the optional
`listIds`/`clear`, so `message-secret` entries are never pruned and the
`tenant:<id>:auth:keys` hash grows slowly — fine for now, worth adding later.

**A contact can have two JIDs.** WhatsApp may address one direct-chat contact
by phone-number JID (`…@s.whatsapp.net`) or an unrelated `…@lid` JID; v7 puts
the other one on `msg.key.remoteJidAlt` when it knows it. Matching only the
exact `remoteJid` let an identity switch reset a contact's rate/burst history
and slip past a `BLOCK` saved by phone number (and fail an `ALLOW` closed). Now:
`baileysManager` puts `remoteJidAlt` (or `null`) on the queue job;
`messageQueue` passes it to `shouldSkip` and persists it on
`MessageLog.remoteJidAlt` (migration `20261212100000_message_log_remote_jid_alt`,
nullable + indexed); `checkContactPolicy` looks up both JIDs (BLOCK wins over
ALLOW), and `checkRateLimit`/`checkBurstLimit` count a reply if *either* JID
appears in *either* column, so phone-number history from before the upgrade
still applies to a contact now arriving as `@lid`. Replies still go to the
`remoteJid` the message arrived on — Baileys' guidance is not to rewrite LIDs
to phone numbers. If WhatsApp sends no alternate, behavior is the old
exact-match. Groups are unaffected (their limits key on the group JID).

**Fatal close codes stop, never reconnect.** The `connection.update` close
branch treats `forbidden` (403), `connectionReplaced` (440) and
`multideviceMismatch` (411) as fatal — `FATAL_CLOSE_CODES` in
`baileysManager.js`, mirroring Baileys' own `defaultReconnectPolicy` — marking
the session `DISCONNECTED` and sending the disconnect alert email instead of
reconnecting. v7.2 maps `<conflict type="replaced">` (another client took over
these creds — e.g. a second app instance, or `npm run dev` alongside Docker) to
440; reconnecting on it recreates the two-sockets reconnect war described
under "One live socket per tenant", just across processes. `loggedOut` (401)
keeps its own branch because it also clears creds. Everything else (network
drops, 428, 408, 515) still reconnects immediately.

**Back up Redis before any Baileys upgrade** (`redis-cli SAVE` + copy
`dump.rdb`, see README): rolling back after a major version has rewritten
session state is not documented upstream.

## Docker and secrets hardening

- **Both Dockerfiles use `npm ci`, and `package-lock.json` is required** (the old
  `package-lock.json*` glob made it optional). `npm install` in a build can
  resolve a newer version inside a `^` range — exactly how the 2025–2026 npm
  worm waves (chalk/debug, keyv/cacheable "Shai-Hulud", December 2026) reached
  projects that never changed their own manifests. Several transitive packages
  here (`keyv`, `cacheable`, `@cacheable/*` via Baileys) sat one patch below a
  compromised release.
- **Postgres, Redis and Ollama ports bind to `127.0.0.1`.** Published on
  `0.0.0.0` they were reachable from the whole LAN — Postgres with
  `postgres`/`postgres`, Redis with no password while holding every tenant's
  WhatsApp creds and portal sessions. Containers reach each other over the
  Compose network regardless; `app` (3000) and `web` (8080) stay LAN-reachable.
- **`POSTGRES_PASSWORD` and `REDIS_PASSWORD` are required** (`${VAR:?…}` in
  `docker-compose.yml`; compose refuses to start without them). The app's
  `DATABASE_URL`/`REDIS_URL` are built from the same variables, so they can't
  drift. Redis runs `--requirepass`; its healthcheck authenticates through
  `REDISCLI_AUTH` and greps for `PONG`, because `redis-cli ping` can exit 0 on a
  `NOAUTH` error. No code change was needed: every Redis client is created by
  `createRedisConnection()` from `REDIS_URL`, and ioredis reads the password
  from `redis://:<pw>@host`. Passwords must be URL-safe (`openssl rand -hex 32`).
- **Gotcha: `POSTGRES_PASSWORD` only applies when the volume is first
  initialised.** Changing it on an existing volume does nothing until you
  `ALTER USER postgres WITH PASSWORD …` inside the container (command in
  README "Security notes" and in a comment in `docker-compose.yml`) — otherwise
  the app fails to authenticate with the new value.
- **Local `.env` is the user's to edit**, never Claude's without asking. dotenv
  does not expand `${VARS}`, so for `npm run dev` the passwords must be repeated
  literally inside `DATABASE_URL`/`REDIS_URL` (see `.env.example`).

## Dependency upgrade plan (December 2026)

Researched against this codebase and done one phase at a time, each separately
testable.

**Release cooldown for every upgrade.** Install with `npm install --before=<date ~7
days ago>` and pick explicit versions published before that date, so both the
package and any transitive deps it re-resolves have had a week on the registry.
npm provenance is *not* sufficient on its own: the May 2026 TanStack compromise
published 84 malicious versions through TanStack's real OIDC trusted publisher.
After installing, diff both lockfiles against `HEAD` for entries not resolved
from `registry.npmjs.org`, dependencies pointing at `github:`/git URLs (the May
worm's fingerprint) and newly appearing `hasInstallScript`, and run
`npm audit signatures`. Skip the cooldown only for a security fix.

**Done:**

1. **Baileys 7** — see the Baileys section above.
2. **Low-risk bundle** — pino 10.4, dotenv 18.0, jest 30.5, supertest 7.3,
   React/React DOM 19.3.1, TanStack Query 5.108.4, Tailwind 4.3.5,
   `@vitejs/plugin-react` 6.3.1, oxlint 1.96, autoprefixer 10.7, postcss 8.5.34,
   TypeScript 7.0.2 (native Go `tsc`; no stable JS API, but nothing in `web/`
   needs one; the lockfile carries the `@typescript/typescript-linux-*` binaries
   Docker needs). Cooldown cutoff 2026-12-05, which held back TanStack Query
   5.108.7, postcss 8.5.35, oxlint 1.97 and `@types/node` 24.19.5. Only code
   edit: `require('dotenv').config({ quiet: true })` in `src/config/env.js` —
   dotenv ≥17 prints an "injected env" line on every `config()` call (stderr
   since 18); `tests/config/env.test.js` guards it. `@types/node` stays on
   `^24` to match the then-current `node:24-slim` runtime (moved to 26 with the runtime, see step 6). Baileys pins `pino ^9`, so
   a nested pino 9 copy is expected and harmless. jest 30 still carries 18
   moderate dev-only audit findings (`glob`/`minimatch` inside its reporters —
   the same count jest 29 had); none ship in the production image. jest 30 also
   adds `@parcel/watcher` (via `jest-haste-map`), whose install script only
   compiles from source when no prebuilt binary matches. The three oxlint
   warnings in `web/src/lib/authContext.tsx` predate this bump.
3. **Express 5.3** — the only breaking change hitting this code: Express 5 leaves
   `req.body` `undefined` (Express 4 always set `{}`) when no parser ran — a POST
   with no body or a non-JSON `Content-Type`. 19 handlers destructure `req.body`
   directly, so those requests became 500s. Fixed once in `createApp()` with a
   `req.body ??= {}` middleware right after `express.json()`, restoring the
   Express 4 contract for every route (including future ones) instead of guarding
   each handler; `server.integration.test.js` ("requests without a JSON body")
   guards it — but only against that destructuring crash: the test mocks Prisma to
   return null, and **real Prisma throws on `findUnique({ where: { email: undefined } })`**,
   so a body-less `POST /portal/login`, `/admin/login`, `/portal/forgot-password` or
   `/admin/forgot-password` still answers 500 against a real database (found by
   booting the real server, 2026-12-12; pre-existing — Express 4 behaved the same).
   Fix: validate `email` before the lookup (tracked in README's to-do list).
   **Isolated router tests that build their own `express()` app do not
   get this shim** — if one starts sending body-less requests, add it there too.
   No `*`/`?`/regex route paths, removed methods or `req.query` writes exist, so
   path-to-regexp v8 and the other Express 5 changes are non-issues.
   `asyncHandler` is now redundant (Express 5 forwards rejected promises to the
   error middleware itself) but was kept: it is harmless and its tests document
   the contract.

4. **BullMQ 6.7, then ioredis 6.1** — BullMQ 6 stops bundling ioredis (optional
   peer `>=5`) and removes nothing used here; no code change. ioredis 6 defaults to
   RESP3, which BullMQ had not certified as of 2026-12-11, so
   `createRedisConnection()` passes `protocol: 2` — the exact protocol ioredis 5
   spoke (`tests/config/redis.test.js` guards it; drop it once BullMQ certifies
   RESP3). connect-redis stays on 6 (see above). Verified against a real `redis:7`
   with `scripts/smoke/redis-smoke.js`: queue round trip, `getJobCounts`, session
   store set/get/touch/destroy, Baileys auth state round trip.
5. **Prisma 7.10.1** — **pinned explicitly**: the `prisma` CLI's npm `latest` tag
   is an `8.0.0-rc`, so `npx prisma` / `npm i prisma@latest` would install a
   release candidate. v7 has no built-in query engine: `src/db/prisma.js` passes
   `new PrismaPg({ connectionString: databaseUrl })` (`@prisma/adapter-pg` + `pg`)
   as the client's `adapter` (`tests/db/prisma.test.js`). The datasource URL moved
   out of `schema.prisma` into the root `prisma.config.js` (CommonJS; loads `.env`
   itself because the v7 CLI no longer does; reads `process.env`, not `env()`,
   which throws when `DATABASE_URL` is unset during the Docker `prisma generate`).
   The Dockerfile builder stage copies `prisma.config.js`; the runner gets it via
   `COPY . .`, so `docker compose exec app npx prisma migrate deploy` still works.
   `prisma` is installed in the production image anyway — `@prisma/client` 7
   declares it an optional peer, so `npm ci --omit=dev` keeps it (same as on 5).
   **`effect` override:** the v7 CLI's `@prisma/config` pins `effect@3.20.0`, hit by
   a high-severity ReDoS (GHSA-7589-6fvf-x4pw, fixed 3.22.1). `package.json`
   `overrides` forces `^3.22.1` under `@prisma/config` only; npm's own suggested
   fix was downgrading Prisma to 6.12. `effect` is CLI-only — the app never loads
   it. Remove the override once a Prisma release ships the fixed version.
   Keep the openssl installs (the schema engine still uses them). Verified against
   a real Postgres 16 with `scripts/smoke/postgres-smoke.js` after
   `prisma migrate deploy` of every migration and a drift check
   (`prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma`
   → no difference): either-JID rate limit and BLOCK queries, `remoteJidAlt`
   persistence, `AuditLog` plain-`null` `Json?` writes, `updateMany` count 0, and
   the `P2002`/`P2025` codes the controllers branch on.

6. **Node 26** — runtime moved from Node 24 (Maintenance LTS since 2026-10-20) to
   Node 26 (Active LTS since 2026-10-28); see "Node version" above. No code
   change was needed. Verified inside `node:26-trixie-slim` itself on a RAM disk
   (the Docker VM disk was full): `npm ci`, `prisma generate` with no
   `DATABASE_URL`, `prisma migrate deploy`, `scripts/smoke/postgres-smoke.js` and
   the full Jest suite for the backend; `npm ci` + `tsc -b && vite build` for
   `web/`. The real `src/server.js` also booted on Node 26 against throwaway
   Redis/Postgres (workers started, `/health` OK).

**All six steps are done.** Not verified: a full `docker compose build` and a
live WhatsApp session on the upgraded stack (the Docker VM's disk was full on
2026-12-12, so images could not be built). Do that before deploying.

## Raspberry Pi deployment

`deploy/rpi/docker-compose.override.yml` is the Pi's override, copied into the
deploy directory as `docker-compose.override.yml` by `deploy/rpi/deploy.sh`.
Its values are deliberate: `app`/`web` on `127.0.0.1` only (`!override`, so the
base file's LAN-wide `3000`/`8080` mappings disappear; access is via Tailscale),
web on `WEB_PORT` (default 8090 — 8080 is taken on the owner's Pi), and Ollama
capped at `mem_limit: 4608m` / `cpus: 3` with `OLLAMA_NUM_PARALLEL=1`,
`OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_KEEP_ALIVE=24h` because the Pi also runs
DNS and home automation — an uncapped model can starve or OOM-kill them. Port
numbers come from the `production` GitHub Environment (written to the Pi's `.env`) so a clash never needs a repo change. The
override also adds a `tailscale` service (`tailscale/tailscale:v1.106.4`, pinned):
the portal's own tailnet machine `personal-agent`, serving HTTPS and proxying to
`web:80` per `deploy/rpi/tailscale-serve.json`. It runs with `TS_USERSPACE=true`
on the project network, deliberately not `network_mode: host` — the owner's Pi
already runs another Tailscale on the host network (another Compose project's), and
two kernel-mode tailscaleds would fight over `tailscale0`; changing that one was
rejected because it belongs to another project. `TS_AUTHKEY` (optional secret)
is only for the first login; state lives in the `tailscale_data` volume and
`TS_AUTH_ONCE=true` stops a used one-off key from being retried. Tailscale's
proxy sends `X-Forwarded-Proto: https`, which `web/nginx.conf` passes through,
so the `Secure` session cookie works. The repo
is public: never commit the Pi's address, username, hostname or tailnet name
(use `<pi-hostname>`, `<tailnet>` placeholders).

**CI/CD.** `.github/workflows/ci.yml` (pull requests, and reusable via
`workflow_call`) runs `npm test` and the web build on GitHub-hosted runners;
`ci-cd.yml` (push to `main`, `workflow_dispatch`) calls it, then runs
`deploy/rpi/deploy.sh` on the Pi's self-hosted runner (labels
`[self-hosted, linux, ARM64, personal-agent]`, `concurrency: deploy-pi`). Keep
these rules: no `pull_request` trigger may ever reach the self-hosted runner
(fork code would run on the owner's home network) — but a fork PR can add its own
workflow targeting the runner, so the repo's "require approval for all external
contributors" setting is the real gate (README "CI/CD"); `deploy` runs only for
`refs/heads/main`; `permissions: contents: read`;
actions pinned to full commit SHAs, bumped under the release cooldown. Actions
logs of this public repo are public, so `deploy.sh` never prints `.env`,
`docker compose config`, its deploy path (contains the Pi's username) or app logs
(contacts' numbers and messages) — on a failed health check it prints only
`docker compose ps`. The Pi's settings live in the GitHub Environment
`production` (deployment branches: `main` only; the `deploy` job declares
`environment: production`): secrets for anything secret or personal (passwords,
`APP_BASE_URL` with the tailnet name, SMTP login), variables only for harmless
values, because each step's log lists its variables in this public repo.
`deploy.sh` checks the four required ones (failing by name, before any Docker
command), refuses a value with `'` or a line break, and writes `.env` with
single-quoted values, mode 600, on every deploy (`tests/deploy/deploy.test.js`
runs the real script with stand-in `docker`/`curl`). It rsyncs with `--delete`
but excludes `/.env*` (except `.env.example`) and `docker-compose.override.yml`;
it runs `prisma migrate deploy` before `up -d`, so migrations must stay
backward compatible with the previous release (no rollback). It also refuses
Compose older than 2.24.4 (`!override`), builds with `--pull` so base images get
OS fixes, reads `APP_PORT` tolerating `export`, quotes, comments and CRLF, and
only warns if the final `docker image prune` fails. CI needs no
`prisma generate`: every test mocks Prisma.

## Postman collection

`postman/personal-agent.postman_collection.json` (+ a matching
`.postman_environment.json`) covers every route currently in
`src/routes/api.js`/`portal.js`/`admin.js`, plus a "Planned (Phase 2 backlog)"
folder mirroring the list directly below — one placeholder request per
backlog item, so a developer opening Postman sees both what exists and what's
coming. **Update this collection in the same change whenever a route is
added, renamed, or removed** — same standing rule as README/CLAUDE.md below.
Import instructions are in `README.md`'s "Postman collection" section. `GET /health` uses a separate `{{appUrl}}` variable (port 3000): it sits outside `/api/v1`, and the web container's nginx proxies only `/api/*`. To check the collection against the routes actually mounted, walk the routers' `stack` from `createApp()` and diff against the collection's request URLs (done 2026-12-12: 50 of 50 covered).

## Phase 2 backlog (admin/tenant portal)

Deliberately parked after the final whole-branch review of the portal work — real gaps, not yet built:

- **Horizontal scaling: sticky per-tenant routing (design sketched, not implemented).** See "Horizontal scaling gotcha" above for the constraint — a tenant's Baileys socket lives in exactly one instance's memory, so `outgoing-replies-queue` jobs can land on an instance with no socket for that tenant and silently no-op. Sketch: (1) give each app process a stable instance ID at boot; (2) a Redis-backed ownership registry (`tenant:<id>:ownerInstance`) written by `startSession()`/`resumeActiveSessions()` whenever a socket is created for a tenant, cleared on logout/teardown; (3) replace the single shared `outgoing-replies-queue` with one queue per instance (`outgoing-replies-queue:<instanceId>`) — `messageQueue` looks up the owning instance before enqueueing a reply job and targets that instance's queue specifically, since BullMQ has no native "route to a specific worker" concept. HTTP requests are not the routing problem — only `startSession`/`reconnectSession` touch the live socket, and those just need to record ownership wherever they happen to run. Open questions before implementing: what to do with jobs enqueued while no instance currently owns a tenant (probably the existing no-op/`SKIPPED`-log behavior is fine), and how ownership gets reassigned when the owning instance crashes rather than shutting down cleanly.
- **Conversational replies instead of one-shot auto-replies (the user's next major feature).** Today the pipeline is strictly single-turn: one inbound message → classify → at most one reply, and `rateLimitMinutes` then suppresses every further auto-reply to that contact for the whole window. There is no conversation state anywhere — `MessageLog` rows are independent, nothing is threaded by `remoteJid`, and `ollamaClient.js` sends a fixed system prompt with no history. Making this a real chat means: persisting per-contact conversation history, passing it to the LLM as multi-turn context, and rethinking the rate limiter (which currently exists to *prevent* back-and-forth — a chat needs a different guardrail, e.g. per-conversation turn caps or an idle timeout, not a blanket one-reply-per-window). The `rateLimitHours` → `rateLimitMinutes` change was the first step, enabling sub-hour windows. Treat this as a design/brainstorming task before any implementation — it changes the core pipeline contract in step 3-6 above.
- **No "disconnected sessions" visibility panel for super-admins.** This was an explicit early requirement (super-admin should see which tenants are disconnected via a dashboard section, no separate alert channel needed) and isn't built — `GET /admin/system/health` doesn't surface it, and there's no admin UI for it either.
- **Password reset doesn't invalidate other active sessions.** The original spec called for this, but it needs new infrastructure (a per-user session-ID index in Redis, so "kill every other session for this account" is possible) that doesn't exist anywhere in this codebase yet — not a one-line fix.
- **No audit logging for tenant-actor actions.** `writeAuditLog` is called from every super-admin action, but portal-side mutations (correction rule create/delete via the reused `reviewController`, session reconnect via `POST /portal/sessions/:id/reconnect`) write no audit rows at all — `ActorType.TENANT` exists in the schema/enum but nothing ever writes it.
- **No admin UI for cross-tenant messages/corrections, or for managing super-admin accounts.** The backend endpoints exist (`GET /admin/tenants/:id/messages`, `.../corrections`, `GET/POST /admin/super-admins`) but have no frontend consumer.
- **`GET /admin/system/health` doesn't check Postgres/Redis connectivity**, only BullMQ queue depth and Ollama reachability.
- **No rate limiting on `/portal/login` or `/admin/login`.** Unlimited bcrypt attempts against either login endpoint.
- **Tenants can't edit their own assistant settings.** `AssistantSettingsCard` (persona, `greetingsOnly`, group/direct reply, contact policy, burst limit) is only rendered on the admin `TenantDetail` page, and `src/routes/portal.js` has no settings route — so every persona tweak goes through a super-admin. Needs a `PATCH /portal/settings` (reusing the admin field whitelist, minus `status`/`loginEmail`/`rateLimitMinutes` unless decided otherwise) plus the card on `PortalDashboard`. Also: the corrections card can't set a custom `forcedReply` (FORCE_GREETING always sends "Thank you for your message!") and there is no review-queue UI for `FLAGGED_FOR_REVIEW` messages.
- **Built-in assistant behaviour + business knowledge (RAG) — design pending (week of 2026-12-14).** Reply quality currently hinges on each tenant's free-text `personaInstructions` (a sales persona turned a salam into a demo pitch). Direction: product-level behaviour via guided options, then per-tenant knowledge so the assistant can answer business questions — which, with `greetingsOnly` on by default, means auto-answering on the owner's behalf for the first time, so the first decision is which question types may be answered without the owner. Pi budget: ~1.5 GB RAM left beside `qwen3.5:4b` (capped at 4.5 GB), so FAQ-in-prompt or Postgres full-text search first; an embedding model needs Ollama's cap raised (~5 GB) and `OLLAMA_MAX_LOADED_MODELS=2`, or qwen reloads from disk per message. Measure reply latency on the Pi first.
- **Minor, lower priority:** duplicate `loginEmail` on `PATCH /admin/tenants/:id` surfaces as a generic 500 rather than a clean 409; `TenantDetail`'s suspend/reactivate mutation doesn't invalidate the tenant-list query key (brief staleness); both `PortalAuthProvider`/`AdminAuthProvider` fire their `/me` check unconditionally on every page load regardless of route.
