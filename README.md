# personal-agent

Multi-tenant WhatsApp automation service: Baileys session management, BullMQ
queues for async message processing, a Level 2 human-in-the-loop rule engine,
and Ollama-powered vision/text classification with humanized, anti-ban replies.

## Architecture

- **Admin API** (`src/server.js` + `src/routes/api.js`) — tenant onboarding, QR
  session provisioning, message log review, correction rule management.
- **Session manager** (`src/services/baileysManager.js`) — one Baileys socket
  per tenant, auth state persisted in Redis (`src/services/redisAuthState.js`)
  so sessions survive restarts.
- **`incoming-messages-queue`** (`src/queues/messageQueue.js`) — runs the
  Level 2 engine (`src/services/level2Engine.js`) per message: hard
  `CorrectionRule` match first, Ollama vision/text classification
  (`src/services/ollamaClient.js`) as fallback.
- **`outgoing-replies-queue`** (`src/queues/replyQueue.js`) — read receipt,
  randomized delay, "composing" presence, length-proportional typing delay
  with Gaussian jitter, then send.

## Prerequisites

- Docker + Docker Compose
- ~4-8GB free RAM/VRAM for the Ollama model
- For `npm run dev` / `npm test` outside Docker: Node.js 26 (the version in
  `.nvmrc` — run `nvm use` in the repo), matching the `node:26-trixie-slim`
  images

## Setup

1. Copy env file and set the database passwords:

   ```bash
   cp .env.example .env
   openssl rand -hex 32   # run twice: one for Postgres, one for Redis
   ```

   Put the values in `.env` as `POSTGRES_PASSWORD` and `REDIS_PASSWORD`, and
   repeat them literally inside `DATABASE_URL` / `REDIS_URL` (dotenv does not
   expand `${VARS}`; those two URLs are what `npm run dev` uses).
   `docker compose` refuses to start if either password is missing — there is
   deliberately no `postgres`/`postgres` or password-less Redis fallback. Use
   URL-safe values (hex is), since both are embedded in connection URLs.

2. Start infra + app:

   ```bash
   docker compose up -d --build
   ```

   This also pulls the Ollama model automatically the first time — see
   [How the model gets pulled](#how-the-model-gets-pulled) below. The `app`
   container won't start until that pull finishes, so first boot can take a
   few minutes depending on your connection (~3.3 GB download for the default
   `qwen3.5:4b`).

3. Run database migrations:

   ```bash
   docker compose exec app npx prisma migrate deploy
   ```

   (For local dev without Docker: `npm install && npm run prisma:migrate`.)

4. Confirm everything's up:

   ```bash
   docker compose ps
   curl http://localhost:3000/health
   ```

   `docker compose ps` should show `postgres`, `redis`, `ollama`, and `app` all
   running/healthy; `/health` should return `{"ok":true}`.

## Docker command reference

| Command | When to run it | What it does |
|---|---|---|
| `docker compose up -d --build` | First-time setup, or after any code/Dockerfile change | Builds the app image and (re)starts all 4 containers. Safe to re-run any time — existing volumes are reused, not wiped. |
| `docker compose up -d` | After a `.env`/`docker-compose.yml` config change, no code change | Recreates containers with new config without rebuilding the image. |
| `docker compose ps` | Any time, to check status | Lists containers and their health. |
| `docker compose logs -f app` | While testing, to watch what the pipeline is doing | Tails the app's logs live (`Ctrl+C` to stop tailing — containers keep running). |
| `docker compose exec app npx prisma migrate deploy` | After first startup, and after pulling any new migration files | Applies pending DB migrations. **Not automatic** — nothing runs this on container boot. |
| `docker compose exec ollama ollama pull <model>` | Only if you need to manually re-trigger a pull (e.g. debugging) | The `ollama-pull` service normally handles this automatically on every `up` — see below. |
| `docker compose stop` | Pausing work for the day | Stops all containers, keeps everything (volumes, containers, network) intact. |
| `docker compose start` | Resuming after `stop` | Restarts the same containers where they left off. |
| `docker compose restart app` | App misbehaving but infra is fine | Restarts just the app container, no rebuild. |
| `docker compose down` | Tearing down for the session, or before a `docker-compose.yml` structural change (renamed service, etc.) | Removes containers + network. **Volumes are untouched** — data survives. |

### How the model gets pulled

The official `ollama/ollama` image ships with no models baked in (they're
multi-gigabyte, so bundling one would bloat every pull of the base image).
Instead, `docker-compose.yml` defines a one-shot `ollama-pull` service:

```yaml
ollama-pull:
  image: ollama/ollama:0.40.22
  depends_on:
    ollama:
      condition: service_healthy
  entrypoint: ["ollama", "pull", "${OLLAMA_MODEL:-qwen3.5:4b}"]
  restart: "no"
```

It waits for the `ollama` server to pass its healthcheck, runs `ollama pull`
once, and exits. `app` depends on `ollama-pull` completing successfully
before it starts. The model lands in the `ollama_data` volume, so on every
`docker compose up` after the first, the pull step just verifies the model is
already present and exits in a couple of seconds — it does not re-download.
To use a different model, set `OLLAMA_MODEL` in `.env` before running `up`.

The Ollama image is pinned to an exact release (`0.40.22`), not `latest`, so a
redeploy never silently changes the Ollama version. It appears twice in
`docker-compose.yml` (`ollama` and `ollama-pull`) — upgrade both together,
deliberately.

### ⚠️ Do NOT run these unless you intend to permanently delete all data

```bash
docker compose down -v          # DESTROYS postgres/redis/ollama volumes — all tenants, sessions, message logs, the pulled model
docker volume rm personal-agent_postgres_data   # (or any of the three volumes) — same effect, one volume at a time
docker system prune --volumes   # wipes volumes across your ENTIRE Docker installation, not just this project
```

Only reach for these deliberately (e.g. resetting to a clean slate in dev). There is no confirmation prompt on `-v` — it deletes immediately.

## Data persistence

Postgres, Redis, and the pulled Ollama model are stored in named Docker
volumes (`personal-agent_postgres_data`, `personal-agent_redis_data`,
`personal-agent_ollama_data`), not inside the containers themselves — they
survive `docker compose stop/start`, `restart`, and `up -d --build` (rebuilding
the image does not touch the volumes). WhatsApp session auth state lives in
Redis, and the app automatically reconnects every previously-connected
session on boot (`resumeActiveSessions()` in `src/services/baileysManager.js`)
— so restarting/rebuilding the app does **not** require re-scanning the QR
code; your WhatsApp link reconnects on its own within a few seconds.

These volumes are Docker-managed storage (on Mac/Windows, inside Docker
Desktop's VM) rather than a plain folder in your project — inspect them with
`docker volume ls` / `docker volume inspect <name>` if you need to check they
exist, but you generally won't need to touch them directly.

### Backing up WhatsApp auth state

Redis holds every tenant's WhatsApp credentials. Back it up before upgrading
Baileys (rolling back after a major Baileys upgrade has rewritten session
state is not documented upstream) or doing anything risky to the stack:

```bash
docker compose exec redis redis-cli SAVE && docker compose cp redis:/data/dump.rdb ~/personal-agent-redis-backup-$(date +%F).rdb
```

The file contains live WhatsApp credentials — keep it outside the repo.

## Security notes

- **Postgres, Redis and Ollama are bound to `127.0.0.1`** in
  `docker-compose.yml`, so they are reachable from your machine (for
  `npm run dev`, `psql`, `redis-cli`) but not from other devices on your
  network. The app (`3000`) and web portal (`8080`) stay network-reachable.
  Containers talk to each other over the internal Docker network either way.
- **Both databases require passwords** (see Setup). Redis runs with
  `--requirepass`; its healthcheck authenticates via `REDISCLI_AUTH`.
- **Changing `POSTGRES_PASSWORD` on an existing install does nothing by
  itself** — Postgres only reads it when the volume is first initialised. After
  updating `.env`, also run once:

  ```bash
  docker compose up -d postgres
  docker compose exec postgres sh -c 'psql -U postgres -c "ALTER USER postgres WITH PASSWORD '\''$POSTGRES_PASSWORD'\'';"'
  docker compose up -d
  ```

  Redis needs no extra step: `--requirepass` applies on restart and the data
  (including WhatsApp sessions) is kept.
- **Builds install exactly the lockfile** (`npm ci` in both Dockerfiles), so a
  rebuild cannot pick up a newly published — possibly compromised — version
  within a `^` range. Change dependencies deliberately with `npm install` and
  commit the updated `package-lock.json`.
- **`npm audit` does not see every Baileys advisory.** Baileys publishes some
  advisories only on its own repository
  ([WhiskeySockets/Baileys security advisories](https://github.com/WhiskeySockets/Baileys/security/advisories)),
  which never reach the database `npm audit` reads. Check that page when
  auditing. Only the official `@whiskeysockets/baileys` package is used here —
  many trojanized forks exist on npm under similar names.

## Running tests

```bash
npm install
npm test
```

`tests/level2Engine.test.js` mocks Prisma and the Ollama client to verify that
a matching `CorrectionRule` always bypasses the LLM call.

The Jest suite mocks Postgres, Redis and Ollama, so it needs no running
services — and it cannot catch a dependency upgrade that breaks against the real
thing. After upgrading Prisma, `pg`, BullMQ, ioredis, connect-redis or Baileys,
also run the real-service smoke tests in `scripts/smoke/` against throwaway
containers (exact commands are in each file's header):

- `scripts/smoke/redis-smoke.js` — BullMQ job round trip, the portal session
  store, and WhatsApp auth state against a real `redis:7`.
- `scripts/smoke/postgres-smoke.js` — Prisma through the `pg` adapter after
  `prisma migrate deploy`: contact matching, audit-log writes and the database
  error codes the code relies on, against a real `postgres:16`.
- `scripts/smoke/nginx-upstream-smoke.sh` — the portal's nginx still reaches
  the app after the app container is recreated with a new address. Run it
  after changing `web/nginx.conf`; it starts and removes its own containers.

Never point the first two at a real database: they create test rows.

## Onboarding a tenant

A "tenant" is one onboarded account on this platform — it can represent a
business, or just you personally if you're running this as your own
assistant. `name` is purely a human-readable label with no functional effect;
call it whatever helps you tell tenants apart later.

`rateLimitMinutes` is an anti-spam guardrail: once a contact has received one
auto-reply, the pipeline won't auto-reply to that *same* contact again until
this many minutes have passed (checked in `src/queues/messageQueue.js` before
the message is even classified). It doesn't limit anything else — you can
still send messages manually, and different contacts are rate-limited
independently. The default `1440` (24 hours) means at most one auto-reply per
contact per day; use a smaller number for faster testing or chattier replies.

```bash
curl -X POST http://localhost:3000/api/v1/tenants \
  -H "Content-Type: application/json" \
  -d '{"name": "My Personal Assistant", "rateLimitMinutes": 1440}'
```

Most people should use the admin portal instead of this curl — see
[Onboarding from the admin portal](#onboarding-from-the-admin-portal-recommended).

The response includes an `apiKey` (server-generated — you don't choose it).
Copy that value; it's the `<TENANT_API_KEY>` used as the `x-api-key` header
on every call below. Keep it private — anyone with it can read your message
logs and control your WhatsApp session.

## Creating a WhatsApp session (scan QR)

```bash
curl -X POST http://localhost:3000/api/v1/sessions \
  -H "x-api-key: <TENANT_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"label": "Main Line"}'
```

This returns a `sessionId` immediately with `status: "PENDING_QR"` — the QR
itself takes a few seconds to generate. Poll for it:

```bash
curl http://localhost:3000/api/v1/sessions/<SESSION_ID> \
  -H "x-api-key: <TENANT_API_KEY>"
```

`qrCode` is a `data:image/png;base64,...` string — not something you can scan
from a terminal. The easiest way to view it: save the response and open it as
an HTML page.

```bash
curl -s http://localhost:3000/api/v1/sessions/<SESSION_ID> \
  -H "x-api-key: <TENANT_API_KEY>" \
  | python3 -c "
import json, sys, webbrowser, pathlib
qr = json.load(sys.stdin)['qrCode']
path = pathlib.Path('/tmp/qr.html')
path.write_text(f'<img src=\"{qr}\" style=\"width:300px\">')
webbrowser.open(f'file://{path}')
"
```

That opens the QR straight in your default browser. Scan it with **WhatsApp
→ Settings → Linked Devices → Link a Device**, then keep polling the same
`GET /sessions/<SESSION_ID>` endpoint until `status` becomes `"CONNECTED"` —
that confirms the link succeeded (it stays `"PENDING_QR"` until you scan).

## Testing the pipeline end-to-end

Once the session shows `"CONNECTED"`, send a WhatsApp message to that linked
number from another phone, then check what the pipeline did with it:

```bash
curl "http://localhost:3000/api/v1/messages" -H "x-api-key: <TENANT_API_KEY>"
```

You should see a new `MessageLog` row with `status`, `detectedLanguage`, and
`suggestedReply` populated. If `status` is `AUTO_REPLIED`, the sending phone
should receive a reply after a short "typing..." delay.

## Reviewing message logs

```bash
curl "http://localhost:3000/api/v1/messages?status=FLAGGED_FOR_REVIEW" \
  -H "x-api-key: <TENANT_API_KEY>"
```

The same log is also viewable as a "Recent Messages" table in both the tenant
portal (`/portal`) and the admin portal (`/admin/tenants/<id>`) — no curl
needed if you just want to eyeball recent activity for a tenant.

## Testing replies without a phone (dev endpoint)

Holding a second phone to send yourself test messages gets old fast. `POST
/api/v1/dev/test-message` runs the real filter → Level 2 engine → reply
pipeline for a tenant and returns the result directly — no WhatsApp session,
no queue job, and nothing written to `MessageLog` (so it doesn't touch your
rate-limit or burst-limit history):

```bash
curl -X POST http://localhost:3000/api/v1/dev/test-message \
  -H "x-api-key: <TENANT_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"message": "Good morning!"}'
```

```json
{
  "status": "AUTO_REPLIED",
  "reply": "Morning! Let's finalise the demo date and location. Any slots work for you?",
  "category": null,
  "source": "LLM",
  "classification": { "isGreetingOrWish": true, "confidenceScore": 0.95, "...": "..." }
}
```

Optional body fields: `remoteJid` (defaults to a fake JID — pass one ending in
`@g.us` to test group settings), `senderName`, and `mentionsMe: true` (to test
`MENTIONED_ONLY` group mode). It uses the tenant's real persona, correction
rules, and toggles (including `greetingsOnly`), so what you see here is what a
real contact would get.

## Creating a Level 2 correction rule

When an admin sees a wrong/missing auto-reply in `FLAGGED_FOR_REVIEW` logs:

```bash
curl -X POST http://localhost:3000/api/v1/corrections \
  -H "x-api-key: <TENANT_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{
    "messageLogId": "<LOG_ID>",
    "pattern": "condolences|passed away|rip",
    "isRegex": true,
    "action": "SKIP_REPLY",
    "category": "BEREAVEMENT"
  }'
```

Future messages matching this pattern skip the LLM entirely and apply the
forced action.

## Notes on anti-ban behavior

The outgoing reply worker (`src/queues/replyQueue.js`) simulates human
behavior before every send: mark-as-read, a random 2-5s pause, a "composing"
presence update, then a typing delay proportional to reply length (40-70ms/
char with Gaussian jitter) before the message is actually sent. Per-contact
rate limiting (`Tenant.rateLimitMinutes`) additionally caps auto-replies to one
per contact per configured window.

## Admin & tenant web portals

Alongside the curl/API-key flow above, there's now a browser-based web
portal, served by its own Docker service:

```
http://localhost:8080
```

It's an nginx container (`web` service in `docker-compose.yml`) that serves a
built single-page app and reverse-proxies `/api/*` to the existing `app`
container internally — you don't need to expose port 3000 to use it, though
direct API access on port 3000 still works unchanged. Bring it up the same
way as everything else:

```bash
docker compose up -d --build
```

### Creating the first super-admin

There's no default admin account and none is auto-created on boot. Create
one with the one-time CLI script:

```bash
docker compose exec app node scripts/create-super-admin.js \
  --email=you@example.com --password=<choose-a-password> --name="Your Name"
```

(Or `npm run create-admin -- --email=... --password=...` for a local,
non-Docker setup.) Running it again with an email that already exists exits
with an error rather than creating a duplicate. Log in at
`http://localhost:8080/admin/login`.

### Onboarding from the admin portal (recommended)

This is the full path from "nothing" to "WhatsApp linked and auto-replying",
entirely in the browser. No curl, and no SMTP required.

1. **Log in** as super-admin at `http://localhost:8080/admin/login`.
2. **Create the tenant** at `http://localhost:8080/admin/tenants`. The create
   form is inline at the top of the tenant list and takes a **name** and a
   **rate limit in minutes** (pre-filled with `1440` = 24 hours). There is no
   separate "new tenant" page.
3. **Open the tenant** by clicking its name — `/admin/tenants/<id>`. This page
   shows the tenant's **API key** (the `x-api-key` credential, if you want
   programmatic access) and lets you edit the rate limit.
4. **Link WhatsApp**: click **New session**. A QR code appears within a few
   seconds; scan it from WhatsApp → *Linked devices* → *Link a device*. The
   page polls every 3 seconds, so the QR refreshes on its own as WhatsApp
   rotates it, and the status flips to `CONNECTED` with the phone number once
   linked. If a session later goes `DISCONNECTED` or `LOGGED_OUT`, a
   **Reconnect** button appears and produces a fresh QR in the same place.

   Each tenant supports exactly one WhatsApp connection, so **New session**
   disappears once a session exists — use **Reconnect** on the existing one
   instead. (The API returns 409 if you try anyway.) A second session would
   share the first's WhatsApp credentials and knock it permanently offline.

That's enough for auto-replies to start working. Steps 5-6 are only needed if
the tenant is someone *other than you* and should manage their own rules:

5. Set the tenant's **login email** on the same page and click **Save**.
6. Click **Send password reset** — the tenant gets an emailed link to choose
   their own password, then logs in at `http://localhost:8080/portal/login`.

Note that step 6 needs SMTP configured (see below); with `SMTP_HOST` unset the
email is silently skipped. And `send-password-reset` returns 400
`Tenant has no login email set` if step 5 is skipped — normal validation on a
required field, not a gap in the flow.

### Tuning the assistant: persona and what gets a reply

Both live on the tenant's admin page (`/admin/tenants/<id>`), and the same
controls appear on the tenant portal.

**Assistant persona.** With these blank, the AI has no identity and answers
questions about itself with the underlying model's name (asked "what is your
name", it will happily reply "I'm Gemma, a large language model"). Set:

- **Assistant name** — what it calls itself, e.g. `Aria`
- **Replying on behalf of** — you or your business, e.g. `Alex`
- **About you / your business** — one line of context
- **Extra instructions** — anything else, e.g. "always confirm the event date
  before quoting"

The prompt also instructs it never to disclose that it is an AI, and passes
the sender's WhatsApp display name so replies can address people by name.

**Extra instructions apply to every reply.** A sales or order instruction
("confirm the demo date", "always get items to deliver") once turned a plain
"assalamu alaikum" into a pitch, and a "Hi, can we do the demo next week?" into
an unapproved yes. So while **Only auto-reply to greetings** is on, the prompt
ends with a built-in rule: the reply is only the matching greeting, in a few
words ("Wa alaikum salam!", "Good morning!", "Thank you!" for a wish), with
nothing added, whatever the extra instructions say. A side effect: a greeting
that is also a question ("Hi, how are you?") is usually skipped and left for you. Write extra
instructions for the day you turn greetings-only off, and test them first with
`POST /api/v1/dev/test-message`.

**What gets a reply**, in the order the checks run:

| Gate | Control | Default |
|---|---|---|
| Status posts, newsletters | always ignored | — |
| Direct (1-to-1) messages | **Direct messages** toggle | on |
| Group chats | **Group chats**: never / only when @-mentioned / always | never |
| Blocked contacts | **Contacts** card, `BLOCK` | none |
| Allowlist mode | **Reply policy** = only allow-listed | off |
| One reply per contact per window | **Rate limit (minutes)** | 1440 (24h) |
| Runaway loop guard | **Max auto-replies per contact per hour** | 5 |
| Greetings only | **Only auto-reply to greetings** toggle | **on** |
| Message content | **Correction rules** → `SKIP_REPLY` | none |

Every skipped message still gets a `SKIPPED` `MessageLog` row, so you can see
what was ignored and why in the message list.

**A contact can have two WhatsApp IDs.** WhatsApp may address the same person
by their phone number (`6591234567@s.whatsapp.net`) or by an unrelated
`…@lid` ID. When it tells us both (`remoteJidAlt`, stored on each message log),
contact filters, the rate limit and the loop guard match **either** ID — so a
`BLOCK` saved by phone number still blocks them, and their reply history still
counts. If WhatsApp sends only the `@lid` ID with no phone number attached, a
filter saved by phone number cannot match that message; add the `@lid` ID as
well (it is shown on the message log) if that matters for a contact.

**Group chats** have three modes. `NEVER` (default) logs group messages without
answering. `MENTIONED_ONLY` stays quiet unless someone @-mentions your number —
or replies directly to one of your messages, which WhatsApp also treats as
addressing you. `ALWAYS` answers everything posted in every group, which is
usually too noisy to want.

**On the loop guard:** if you point two instances of this app at each other —
or reply to anyone else running an auto-responder — the rate limit alone will
*not* stop them. Each side simply waits out the window and replies again,
forever. The per-hour burst cap is what actually breaks that cycle. Keep it
set, and be careful about lowering the rate limit to a few minutes for
testing.

**Correction rules** are the content-level control: a regex match on the
incoming text, checked *before* the AI runs. `SKIP_REPLY` ignores the message,
`FORCE_GREETING` sends a fixed reply, `FORCE_CATEGORY` flags it for review.

### Tenant login

Tenants log in at `http://localhost:8080/portal/login` using
`Tenant.loginEmail` / a password — not the `x-api-key` header used by the
curl flow. From their own portal they can create and reconnect WhatsApp
sessions (same QR flow as step 4 above), review flagged messages, and manage
correction rules.

The equivalent API calls, if you'd rather script it: `POST /admin/tenants`
(`name`, `rateLimitMinutes`), `PATCH /admin/tenants/:id` (`loginEmail`,
`rateLimitMinutes`, `status`), `POST /admin/tenants/:id/sessions`,
`POST /admin/tenants/:id/sessions/:sessionId/reconnect`, and
`POST /admin/tenants/:id/send-password-reset`.

### Environment variables for the portals

Set these in `.env` alongside the existing ones:

```bash
SESSION_SECRET="a-long-random-string"   # required — signs portal/admin session cookies

# required — public origin of the web portal. Password-reset links are built from
# this value, never from the request's Origin header (which the caller controls).
APP_BASE_URL="http://localhost:8080"

# Optional — defaults to false. Controls the Secure flag on the session cookie.
# Leave false for plain-HTTP access (including the local Docker stack on
# http://localhost:8080): a Secure cookie is silently dropped over HTTP, so login
# returns 200 while no session is ever created and the portal appears to reject
# valid credentials. Set to true only when the portal is served over HTTPS.
SESSION_COOKIE_SECURE=false

# Optional — email is best-effort; if unset, password-reset and
# disconnect-alert emails are skipped with a warning, nothing crashes.
SMTP_HOST=""
SMTP_PORT=587
SMTP_USER=""
SMTP_PASS=""
EMAIL_FROM="no-reply@yourdomain.com"
```

## Choosing the model

The default is `qwen3.5:4b` (~3.3 GB download, ~3.7 GB in memory). It was picked
on 2026-12-12 by running the same 13 messages (greetings in English, Singlish,
Malay, Tamil and Chinese; two questions; "what's your name?"; "are you a bot?";
a forwarded chain; a photo) through six small models with a real tenant's
settings:

| Model | Right reply/skip decision (12 texts) | Other languages | Memory | Speed* |
|---|---|---|---|---|
| `gemma3:1b` | none: labelled everything forwarded, never replied | poor | 1.2 GB | 2.7 s |
| `qwen2.5:3b` | 11/12 | weak, generic | 2.4 GB | 2.6 s |
| `llama3.2:3b` | 12/12 | Chinese mixed with English (Malay, Tamil, Chinese aren't officially supported) | 2.9 GB | 2.9 s |
| `qwen3.5:2b` | 10/12 | weak | 2.9 GB | 3.9 s |
| `gemma3:4b` | 12/12 | good (Tamil sometimes answered in English) | 3.4 GB | 5.8 s |
| **`qwen3.5:4b`** | **12/12** | **good, the only one to answer Tamil in Tamil; strong Chinese** | **3.7 GB** | **6.6 s** |

\* Average per message on an Apple-silicon Mac in Docker (CPU only); a
Raspberry Pi is several times slower.

- A repeat test (the 12 text messages three times each, real app code) confirmed
  the choice: both got 36/36 reply/skip decisions right; `qwen3.5:4b` answered
  the Tamil greeting in Tamil 3/3 times and Chinese fully in Chinese 2/3, while
  `gemma3:4b` never answered in Tamil (romanised, English or Malay instead) and
  mixed English into every Chinese reply. `gemma3:4b` was steadier in tone and
  invented less.
- `qwen3.5:4b` "thinks" before answering by default (124 s a message instead
  of 6.6 s). The app reads each model's capabilities from Ollama and sends
  `think: false` to any model that lists `thinking`.
- It also invents details a little more readily than `gemma3:4b` (an opening
  time, an office address) — another reason to keep "greetings only" on.
- `gemma3:4b` is the close alternative: slightly less memory and a little
  faster, weaker in Tamil.
- The app asks Ollama what the model can do (`/api/show`). On a text-only
  model a photo's caption is still classified, and a photo with no caption is
  logged **FLAGGED_FOR_REVIEW** without calling the AI. `qwen3.5:4b` reads
  photos, which is slow on a small machine.

To switch, set `OLLAMA_MODEL` in `.env` and run `docker compose up -d` — the
`ollama-pull` service downloads it. Try a model with
`POST /api/v1/dev/test-message` before relying on it.

## To-do list

The single place to look for "what's next". Not built yet — check items off
(or delete them) in the same change that builds them, and add anything new you
decide to park. The "Phase 2 backlog" section of `CLAUDE.md` has full design
detail for each feature item; the product view is in `docs/PRD.docx`.

### Next features

- [ ] Horizontal scaling: sticky per-tenant routing so `outgoing-replies-queue`
      jobs always reach the app instance holding that tenant's live Baileys
      socket (design sketched, not implemented)
- [ ] Conversational replies (multi-turn chat with history) instead of
      one-shot auto-replies
- [ ] "Disconnected sessions" visibility panel for super-admins
- [ ] Password reset invalidates other active sessions for that account
- [ ] Audit logging for tenant-actor actions (portal-side mutations currently
      write no audit rows)
- [ ] Admin UI for cross-tenant messages/corrections and for managing
      super-admin accounts (backend endpoints exist, no frontend yet)
- [ ] `GET /admin/system/health` checks Postgres/Redis connectivity, not just
      queue depth and Ollama reachability
- [ ] Rate limiting on `/portal/login` and `/admin/login`
- [ ] Official WhatsApp Business Platform (Cloud API) with "coexistence"
      (number stays in the WhatsApp Business app) instead of Baileys — parked
      2026-12-12; live on Baileys with a spare number meanwhile. Removes the
      ban risk, but drops group chats, needs a public webhook, and Meta only
      offers coexistence sign-up to approved Tech Providers / Solution
      Partners, so it means either Meta approval or a paid provider
      (360dialog, Twilio, …)
- [ ] Tenant self-service settings: show the assistant persona/reply settings
      card in the tenant portal (today only a super-admin can change them),
      let the corrections card set a custom fixed reply, and add a review
      queue for `FLAGGED_FOR_REVIEW` messages
- [ ] Built-in assistant behaviour + business knowledge (RAG) — to design
      week of 2026-12-14. Today good replies depend on each tenant writing
      good free-text persona instructions; move that behaviour into the
      product (guided options, not free text), then let the assistant answer
      business questions (prices, hours, services) from each tenant's own
      knowledge. Open question first: which questions may it answer alone,
      and which must always wait for the owner. Pi constraint: ~1.5 GB RAM
      free beside qwen3.5:4b, so start with FAQ-in-prompt or Postgres
      keyword search; a separate embedding model only if knowledge outgrows
      them. Measure real reply time on the Pi before deciding
- [ ] Minor: duplicate `loginEmail` on tenant update returns a clean 409
      instead of a generic 500; `TenantDetail`'s suspend/reactivate mutation
      invalidates the tenant-list query; both portals' `/me` check is
      route-gated instead of firing unconditionally on every page load

### Before going live

- [ ] A live WhatsApp session on the upgraded stack (Express 5, BullMQ 6,
      ioredis 6, Prisma 7, Node 26). The full stack was built from scratch and
      run on a laptop on 2026-12-12 (health, migrations, web caching headers,
      replies through the dev test endpoint), but without WhatsApp connected.
- [ ] Rate limiting on the two login endpoints (listed above) — the one
      feature gap that matters most once the portal is on the public internet.
- [ ] Raspberry Pi go-live: the runner, repo settings and the `production`
      GitHub Environment ("CI/CD" and "Running on a Raspberry Pi"), then the go-live runbook in
      `docs/superpowers/plans/2026-12-12-raspberry-pi-deployment.md`, Task 8.

### Maintenance and tech debt

- [ ] Remove the `effect` override in `package.json` once a Prisma 7 release
      ships `effect` >= 3.22.1 (CLI-only ReDoS, GHSA-7589-6fvf-x4pw).
- [ ] Drop `protocol: 2` in `src/config/redis.js` once BullMQ certifies RESP3.
- [ ] Implement the optional `listIds`/`clear` in `src/services/redisAuthState.js`
      so Baileys can prune old `message-secret` keys (the Redis hash grows
      slowly).
- [ ] Login and forgot-password requests with no email (portal and admin)
      return 500 instead of 400/401: the email goes straight into a database
      lookup that rejects `undefined`. Harmless (no data exposed) but noisy in
      logs; validate the field first.
- [ ] Move to Node 28 once it becomes LTS (October 2028). Node 26, used
      now, is supported until April 2029. Never use odd-numbered releases
      (27, 29, ...) in production — they never become LTS.
- [ ] Optional: run `prisma migrate deploy` automatically on container start
      (today it is a manual step, see Setup; on the Pi, `deploy/rpi/deploy.sh`
      runs it on every deploy).

## Going live (production checklist)

Step by step, in order. Each step says how to check it worked — don't move on
until it has. This assumes **one Linux server running the whole Docker Compose
stack**, which is the only layout this app supports today (each tenant's
WhatsApp connection lives in exactly one app process, see "Horizontal scaling"
in `CLAUDE.md` — run exactly **one** `app` container).

### 1. Decide before you start

1. **A dedicated WhatsApp number per tenant**, on a phone that stays charged
   and online for the first pairing. Automated replies can get a number
   banned; don't use anyone's personal number.
2. **A domain name** for the portal (e.g. `assistant.example.com`) and access
   to its DNS settings.
3. **An SMTP account** (any provider: SES, Postmark, Mailgun, Google
   Workspace...) for password-reset and disconnect-alert emails. Optional, but
   without it nobody can reset a forgotten password.
4. **A server**: 4+ vCPU, 8 GB RAM at least (the default `qwen3.5:4b` takes
   ~3.7 GB in memory; 16 GB is comfortable),
   **at least 60 GB disk** (images, the model and Docker build cache add up
   fast — a full disk stops Postgres from starting), Ubuntu 24.04 LTS or
   similar. A GPU is optional and makes replies faster.

### 2. Prepare the server

1. Install Docker Engine and the Compose plugin from docker.com's official
   instructions (not the distro's older `docker.io` package). Check:
   `docker compose version`.
2. Firewall: allow only **22** (SSH), **80** and **443** from the internet.
   **Docker's published ports bypass `ufw`**, so a firewall rule alone does not
   hide ports 3000 and 8080 — step 4 binds them to `127.0.0.1` as well.
3. Point the domain's DNS **A record** at the server's IP. Check:
   `dig +short assistant.example.com` prints the server IP.

### 3. Get the code and configure secrets

1. Clone the repository and check out the exact commit you tested:

   ```bash
   git clone <repo-url> personal-agent && cd personal-agent
   git checkout <tested-commit-or-tag>
   ```

2. Create `.env` and generate every secret fresh for production — **never
   reuse local development values**:

   ```bash
   cp .env.example .env
   chmod 600 .env
   openssl rand -hex 32   # POSTGRES_PASSWORD
   openssl rand -hex 32   # REDIS_PASSWORD
   openssl rand -hex 48   # SESSION_SECRET
   ```

3. Edit `.env`:

   | Variable | Production value |
   |---|---|
   | `POSTGRES_PASSWORD`, `REDIS_PASSWORD` | the generated values |
   | `SESSION_SECRET` | the generated value (changing it later logs everyone out) |
   | `APP_BASE_URL` | `https://assistant.example.com` — password-reset links use it |
   | `SESSION_COOKIE_SECURE` | `true` — only after HTTPS works (step 5) |
   | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | from your SMTP provider |
   | `OLLAMA_MODEL` | leave `qwen3.5:4b` unless you tested another model (see "Choosing the model") |

   `DATABASE_URL` and `REDIS_URL` in `.env` are only used by `npm run dev`;
   Docker Compose builds its own from the passwords above.

### 4. Keep the internal ports off the internet

Create `docker-compose.override.yml` next to `docker-compose.yml` (Compose
loads it automatically; keep it out of git if it differs per server):

```yaml
services:
  app:
    ports: !override
      - "127.0.0.1:3000:3000"
  web:
    ports: !override
      - "127.0.0.1:8080:80"
```

`!override` needs Docker Compose 2.24.4 or later; without it Compose *adds*
these ports to the existing ones instead of replacing them. Check after
step 6: `docker compose ps` shows `127.0.0.1:` in front of 3000 and 8080.

### 5. Put HTTPS in front

The `web` container speaks plain HTTP on 8080; something in front of it must
handle HTTPS. The simplest is [Caddy](https://caddyserver.com) installed on the
server, which gets and renews the certificate by itself. `/etc/caddy/Caddyfile`:

```
assistant.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

`sudo systemctl reload caddy`. A cloud load balancer that terminates TLS works
the same way, as long as it sends `X-Forwarded-Proto: https` (they all do) —
`web/nginx.conf` passes that header through, which is what lets the
`SESSION_COOKIE_SECURE=true` login cookie be set. Check:
`curl -I https://assistant.example.com` returns `200` with a valid
certificate.

### 6. Start the stack

```bash
docker compose up -d --build
docker compose exec app npx prisma migrate deploy
docker compose ps
docker compose exec app node -e "fetch('http://localhost:3000/health').then(r=>r.text()).then(console.log)"
```

The first start downloads the AI model (~3 GB) before the app starts — give
it a few minutes. Check: every service is `running`/`healthy` (`ollama-pull`
shows `exited (0)`, which is correct), migrations print "All migrations have
been successfully applied", and the health check prints `{"ok":true}`.

### 7. Create the first super-admin

```bash
docker compose exec app npm run create-admin -- --email=you@example.com --password='<strong password>' --name="Your Name"
```

Check: log in at `https://assistant.example.com/admin`. If the login page
just reloads, see "Troubleshooting" below.

### 8. Onboard the first tenant

Follow [Onboarding from the admin portal](#onboarding-from-the-admin-portal-recommended):
create the tenant, set its login email, send the password-reset email, set the
persona, then scan the QR code with the tenant's WhatsApp. Check: the session
shows **CONNECTED** and a greeting sent to that number gets a reply (a
non-greeting is skipped on purpose — `greetingsOnly` is on by default).

### 9. Backups (set up on day one, not after the first incident)

Run nightly via `cron`, and copy the files **off the server**:

```bash
# Postgres: tenants, settings, message history, audit log
docker compose exec -T postgres pg_dump -U postgres personal_agent | gzip > backups/pg-$(date +%F).sql.gz
# Redis: every tenant's WhatsApp login (without it, every tenant re-scans the QR)
docker compose exec redis redis-cli SAVE && docker compose cp redis:/data/dump.rdb backups/redis-$(date +%F).rdb
```

Both files contain sensitive data (the Redis one holds live WhatsApp
credentials) — store them encrypted. **Test a restore once** before you rely
on them.

### 10. After go-live

- **Deploying an update:** `git pull`, then `docker compose up -d --build`,
  then `docker compose exec app npx prisma migrate deploy` if the update has
  new migrations. Sessions reconnect by themselves after the restart. Take a
  backup first.
- **Watch:** `docker compose logs -f app` for errors; the super-admin
  **System Health** page for queue backlog and Ollama reachability; disk
  space (`df -h`, `docker system df`).
- **Disk housekeeping:** `docker image prune` after deploys removes old
  unused images. Never run `docker compose down -v` or `docker volume prune` —
  they delete the database and every WhatsApp login.
- **Security:** re-run `npm audit` and check the Baileys advisories page (see
  "Security notes") at least monthly.

### Troubleshooting

| Symptom | Likely cause |
|---|---|
| Login returns OK but you land back on the login page | `SESSION_COOKIE_SECURE=true` but the site isn't reached over HTTPS, or the proxy in front doesn't send `X-Forwarded-Proto: https` |
| Password-reset link points at `localhost` | `APP_BASE_URL` not set to the public `https://` address |
| `postgres` restarts in a loop, log says "No space left on device" | Disk full — free space, don't delete volumes |
| A tenant's session keeps flipping between connected and disconnected | Two copies of the app are using the same WhatsApp login (a second server, or `npm run dev` pointed at production Redis) — stop the extra one |
| No password-reset emails arrive | SMTP variables unset or wrong; the app logs a warning and carries on |

## Running on a Raspberry Pi

The stack runs 24/7 on a Raspberry Pi 4 (8 GB, 64-bit OS) alongside other
self-hosted services, and is deployed by GitHub Actions (see "CI/CD" below).
The step-by-step plan is `docs/superpowers/plans/2026-12-12-raspberry-pi-deployment.md`.

**`deploy/rpi/docker-compose.override.yml`** is copied into the deploy
directory as `docker-compose.override.yml` on every deploy. It:

- publishes `app` and `web` on `127.0.0.1` only (`APP_PORT`, default 3000;
  `WEB_PORT`, default 8090 because 8080 is often taken on a home server);
- caps Ollama at 4.5 GB of memory and 3 of the 4 CPU cores, one request at a
  time, with the model kept loaded for 24 h, so the Pi's other services are
  never starved;
- adds a `tailscale` container: the portal's own machine on your tailnet
  (see "Reaching the portal" below).

**The Pi's settings live in GitHub**, in the repo's **Environment** called
`production` (**Settings → Environments**). Every deploy writes them to `.env`
in the deploy directory (`chmod 600`, never in git), replacing the previous
one. To change a setting, change it there and re-run the deploy. Set the
environment's **Deployment branches and tags** to `main` only, so no other
branch or pull request can ever receive these values.

| Name | Kind | Pi value |
|---|---|---|
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `SESSION_SECRET` | secret | fresh values: `openssl rand -hex 32 \| pbcopy` on a Mac, then paste |
| `APP_BASE_URL` | secret | `https://personal-agent.<tailnet>.ts.net` |
| `TS_AUTHKEY` | secret | a Tailscale auth key, for the first login only (see below) |
| `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | secret | only if email is used |
| `OLLAMA_MODEL` | variable | `qwen3.5:4b` (fall back to `gemma3:4b` if memory is short) |
| `MESSAGE_WORKER_CONCURRENCY` | variable | `1` — the Pi runs one AI request at a time anyway |
| `OLLAMA_TIMEOUT_MS` | variable | `300000` |
| `WEB_PORT`, `APP_PORT` | variable | `8090`, `3000` — change here if either is taken |
| `SESSION_COOKIE_SECURE` | variable | `true` |
| `SMTP_HOST`, `SMTP_PORT` | variable | only if email is used |

**Secret or variable?** Secrets are hidden in every log. Variables are not:
each deploy step's log lists them, and this repo's logs are public. Anything
personal (the tailnet address, an email address) is therefore a secret. The
first four secrets are required; the deploy stops, naming the missing one,
without them. A value can't contain a `'` or a line break. **Changing
`POSTGRES_PASSWORD` later** does nothing to an existing database on its own;
see "Security notes".

**Reaching the portal (Tailscale only, for now).** The Pi override adds a
`tailscale` container that joins your tailnet as its own machine,
`personal-agent`, serves HTTPS and passes requests to the portal
(`deploy/rpi/tailscale-serve.json`). It runs in userspace mode inside this
project's Docker network, so it never clashes with a Tailscale already
running on the Pi, and needs no extra privileges. Once:

1. In the Tailscale admin console, turn on MagicDNS and **HTTPS
   Certificates** (**DNS** page).
2. **Settings → Keys → Generate auth key**: not reusable, not ephemeral. Add
   it to the `production` environment as the secret `TS_AUTHKEY`, and set
   `APP_BASE_URL` to `https://personal-agent.<tailnet>.ts.net`.
3. Deploy. The machine appears in the admin console; open its menu and choose
   **Disable key expiry**, or it drops off the tailnet after 180 days.

The login is kept in the `tailscale_data` volume, so the key is used once
(`TS_AUTH_ONCE`); later deploys don't need it, and a used key does no harm.
The portal is then at `https://personal-agent.<tailnet>.ts.net/portal/login`,
for tailnet devices only. WhatsApp itself needs no inbound access. Publishing
it later on your own domain (e.g. a Cloudflare Tunnel to `127.0.0.1:8090`,
then a new `APP_BASE_URL`) needs the "Before going live" items first.

**Uptime monitoring.** Create an Uptime Kuma **Push** monitor and add a crontab
line for the deploy user that pings it only while the app is healthy:

```bash
* * * * * curl -fsS -m 10 http://127.0.0.1:3000/health >/dev/null && curl -fsS -m 10 "<push-url>" >/dev/null
```

**Check that the memory cap works.** Raspberry Pi OS has long shipped with
Docker's memory limits switched off. Run `docker info`: if it warns
"No memory limit support", the Ollama cap is silently ignored. Add
`cgroup_enable=memory cgroup_memory=1` to the single line in
`/boot/firmware/cmdline.txt` and reboot, then check again.

**Keep backups outside `~/personal-agent`.** Every deploy replaces that folder
with the repo's contents (only `.env` and `docker-compose.override.yml` are
kept), so a database dump left there is deleted.

**Two Compose projects on one Pi.** Each project has its own containers,
network and volumes, and `docker compose` commands only touch the project in
the current directory. What they *do* share:

- **host ports** — set `WEB_PORT`/`APP_PORT` in `.env`; a clash makes the
  deploy fail visibly (Compose has already stopped that service's old
  container, so fix the port and re-run);
- **memory and CPU** — hence the Ollama caps;
- **the SD card** — an SSD helps both;
- **Docker clean-up commands** — they act on everything. **Never run
  `docker volume prune` or `docker system prune --volumes` on the Pi**: a
  stopped project's volumes count as unused and would be deleted.

**One WhatsApp login, one running copy.** Once the Pi is live, never connect
the same number from a laptop — two copies with the same login fight each other.
Test locally with the dev test endpoint instead. The phone of the linked number
must stay online: WhatsApp unlinks devices after ~14 days without it.

## CI/CD

Two workflows in `.github/workflows/`:

| Workflow | When | Runs on | What |
|---|---|---|---|
| `ci.yml` | every pull request (and called by `ci-cd.yml`) | GitHub's own runners | `npm ci && npm test`, then the web build |
| `ci-cd.yml` | every push to `main`, or **Run workflow** | tests on GitHub's runners, deploy on the Pi | the tests above, then `deploy/rpi/deploy.sh` |

**What a deploy does** (`deploy/rpi/deploy.sh`): copies the checked-out code
into `~/personal-agent` on the Pi, writes `.env` there from the `production`
environment, puts the
Pi's override in place, checks Docker Compose is 2.24.4 or later, builds the
images (refreshing their base images for security fixes), starts Postgres and Redis, runs
`prisma migrate deploy`, starts everything, and waits up to 3 minutes for
`/health`.

- **If the build fails**, the running app is left as it was.
- **If the health check fails**, the job fails. Read the logs on the Pi:
  `docker compose logs --tail 100 app` in `~/personal-agent`.
- **Migrations are not rolled back.** Only add migrations that the previous
  release can still run against (add columns, don't rename or drop them).
- **To re-run a deploy**, open the **Actions** tab, then **CI/CD** →
  **Run workflow**, or **Re-run failed jobs** on a failed run. Deploys never
  overlap: a newer push waits for the current one.

**Setting up the runner on the Pi (once):**

1. Create a dedicated user for the runner, with a generic name such as
   `github-runner`, and add it to the `docker` group. Membership of `docker`
   is equivalent to root on the Pi, so this user runs nothing else.
2. In GitHub, open the repo's **Settings → Actions → Runners → New self-hosted
   runner**, and choose **Linux** and **ARM64**. Run the commands it shows,
   as that user. When asked for labels, add `personal-agent`.
3. Install it as a service. `github-runner` has no `sudo`, so do this from
   your own admin account, inside the runner's folder
   (`~github-runner/actions-runner`): `sudo ./svc.sh install github-runner`,
   then `sudo ./svc.sh start`.
4. Create the `production` environment and its values (see "Running on a
   Raspberry Pi").

**Security: the repo is public, and the runner is on a home network.**

- This repo's own workflows send pull requests only to GitHub's runners, and
  deploy only from `main`. Never add `pull_request` to `ci-cd.yml`, or the Pi
  runner to `ci.yml`.
- **That alone does not protect the Pi.** A pull request runs the workflow
  files *in the pull request*, so a stranger's PR can add a workflow that
  targets the Pi's runner. The approval setting below is the only gate:
  never approve a fork PR's workflows without reading its whole diff, and
  never one that changes anything under `.github/`. (GitHub advises against
  self-hosted runners on public repos for this reason; a Pi that pulls its
  own updates would avoid it, at the cost of this simple setup.)
- In the repo's **Settings → Actions → General**, set:
  - **Approval for running fork pull request workflows from contributors**:
    **Require approval for all external contributors** (older wording: "Require
    approval for all outside collaborators");
  - **Workflow permissions**: **Read repository contents and packages
    permissions**.
- Both workflows ask for `contents: read` only, and pin every action to a
  full commit SHA. Bump a pin deliberately, to a release at least a week old.
- Actions logs of a public repo are public. `deploy.sh` never prints `.env`,
  `docker compose config`, the deploy path or the app's logs. But every job
  log shows the runner user's name (in its work-folder path) and the Pi's
  **hostname** ("Machine name"). Hence the generic user name; if the Pi's
  hostname is personal, rename it before registering the runner
  (`sudo hostnamectl set-hostname <generic-name>`, and check that your other
  services don't depend on the old name).

**Once the Pi is live, never link the same WhatsApp number on a laptop.** Two
copies with one login disconnect each other. To try a change locally, use the
dev test endpoint (`POST /api/v1/dev/test-message`, see "Testing replies
without a phone"), which needs no WhatsApp connection.

## Postman collection

`postman/personal-agent.postman_collection.json` covers every route in this
repo — tenant onboarding, the `x-api-key` API, the tenant portal, the
super-admin portal, and the dev test-message endpoint — plus a "Planned
(Phase 2 backlog)" folder of placeholder requests for what's not built yet
(see "Phase 2 backlog" in `CLAUDE.md`).

**To import:**

1. In Postman: **File → Import**, select both
   `postman/personal-agent.postman_collection.json` and
   `postman/personal-agent.postman_environment.json`.
2. Select the **"personal-agent (local)"** environment (top-right environment
   picker) and set its `apiKey` variable to a tenant's `apiKey` (from
   **Create Tenant** or the admin tenant detail page) and `tenantId` to that
   tenant's id.
3. The `baseUrl` variable defaults to `http://localhost:8080/api/v1` (the
   nginx-fronted portal). Change it to `http://localhost:3000/api/v1` to hit
   the `app` container directly. `appUrl` (`http://localhost:3000`) is only
   used by **Health Check**: `/health` sits outside `/api/v1`, and nginx
   proxies only `/api/*`.
4. Folders **"Tenant Portal"** and **"Super Admin"** use cookie-session auth,
   not `x-api-key` — run that folder's **Login** request first in the same
   Postman session; Postman's cookie jar carries the session to every other
   request in the folder automatically.

**Keep it up to date:** whenever you add, rename, or remove a route in
`src/routes/api.js`, `portal.js`, or `admin.js`, update this collection in the
same change — see the standing documentation requirement in `CLAUDE.md`.
