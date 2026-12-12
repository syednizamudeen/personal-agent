# Raspberry Pi Deployment and CI/CD Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the stack 24/7 on the owner's Raspberry Pi 4 (8 GB), deployed by GitHub Actions on every push to `main`, using `qwen3.5:4b`, chosen after testing six models locally (Task 5).

**Architecture:**
- **Code changes, test-first:**
  - the app asks Ollama whether the model reads images, so photos are never sent to a model that can't read them;
  - AI concurrency and timeout become settings;
  - a message whose AI call fails every retry is still logged for review.
- **CI/CD:** a GitHub-hosted job runs the tests, then a deploy job on a **self-hosted runner on the Pi** builds and restarts the stack there.
- **Pi override:** a Pi-only Compose override keeps every port on `127.0.0.1`, takes its port numbers from `.env`, and caps the AI's RAM and CPU so the services already on the Pi are never starved.
- **Access:** the portal is reached through its own Tailscale container (`personal-agent` on the tailnet), added by the Pi override. Changed 2026-12-13: the Pi's existing Tailscale belongs to another Compose project, and the owner chose not to change it.

**Tech Stack:** Node 26, Express 5, BullMQ 6, Prisma 7, Docker Compose 5.8 on Debian 13 arm64, Ollama 0.40.22, GitHub Actions (hosted + self-hosted runner), Tailscale, Uptime Kuma.

**Spec:** No separate spec. The decisions below were agreed in chat on 2026-12-12.

## Privacy rule for this plan and everything it produces

The repository is **public**. Never write into any repo file, workflow, commit or workflow log:
- the Pi's IP address, username, hostname or tailnet name;
- the paths of the owner's other projects;
- phone numbers, names or email addresses.

Use the placeholders `<pi-user>`, `<pi-ip>`, `<pi-hostname>` and `<tailnet>`. Real values live only on the Pi (`.env`, runner config) and in Claude's local memory. The workflow must never print `.env`, `docker compose config` output, or anything else that interpolates secrets.

## Global Constraints

- **Never commit or push.** The owner commits. Tasks end with "leave uncommitted".
- **Test-driven:** each code task starts with a failing test that is run and seen to fail; `npm test` is fully green at the end of every task.
- **Exactly one running copy of the app per WhatsApp login.** Once the Pi is live, the laptop must never connect with the same logins.
- **Go live on a spare number (decided 2026-12-12).** The number linked today is not moved to the Pi: the Pi links a spare number by QR. The official WhatsApp API is parked (README to-do, PRD roadmap P3).
- **Nothing on the Pi changes without the owner's go-ahead** at the moment of execution. Never touch the Pi's existing Compose project or containers.
- **Claude never enters tokens or passwords.** The runner registration token and any `sudo` password are typed by the owner.
- **New defaults:** `OLLAMA_MODEL` defaults to `qwen3.5:4b` everywhere (changed from `gemma3:1b` after Task 5): `env.js`, `docker-compose.yml`, `.env.example`, docs. `MESSAGE_WORKER_CONCURRENCY` defaults to `5`; `OLLAMA_TIMEOUT_MS` defaults to `300000`.
- **No new npm dependencies.** GitHub Actions are pinned by full commit SHA, each with a `# vX.Y.Z` comment.
- **Same-change docs** per CLAUDE.md "Working agreement":
  - README;
  - CLAUDE.md;
  - `docs/PRD.md`;
  - `docs/USER_MANUAL.md`;
  - `.env.example`;
  - then `npm run docs`.

## Review Focus

1. **A photo with no caption, on a text-only model.** Expected: the AI is not called, and the message is logged **FLAGGED_FOR_REVIEW**, even with "greetings only" on. *Task 1 test.*
2. **Ollama's model-info endpoint (`/api/show`) is unreachable or errors.** Expected: images are treated as unsupported (the safe choice), and the text is still classified. *Task 1 test.*
3. **The AI times out on every retry.** Expected: the message is still logged FLAGGED_FOR_REVIEW, and a retry that later succeeds adds no extra row. *Task 4 tests.*
4. **A stranger's pull request tries to run code on the Pi runner.** Expected: nothing runs on the Pi without the owner's approval. The deploy workflow never triggers on `pull_request`, and the repo setting "Require approval for all outside collaborators" is on. *Task 7 check.*
5. **A port in the Pi's `.env` is already taken.** Expected: the deploy job fails visibly (Compose "port is already allocated", then a failed health check), (Compose has already stopped that service's old container). *Task 7, deploy-script check.*

---

### Task 1: Run on a text-only model (photo handling and new default)

**Files:**
- Modify:
  - `src/services/ollamaClient.js`: add `modelSupportsImages`;
  - `src/services/level2Engine.js`: photo-only branch;
  - `src/services/replyGenerator.js`: new outcome branch;
  - `src/config/env.js`: model default.
- Modify: `docker-compose.yml` (two `gemma3:4b` defaults), `.env.example`, `README.md`, `CLAUDE.md`, `docs/PRD.md`, `docs/USER_MANUAL.md`
- Test: `tests/services/ollamaClient.test.js` (new), `tests/level2Engine.test.js`, `tests/services/replyGenerator.test.js` (create it if absent; otherwise add to the existing outcome tests)

**Interfaces:**
- Produces:
  - `modelSupportsImages(): Promise<boolean>` in `ollamaClient.js`. It POSTs `${ollama.baseUrl}/api/show` with `{ model: ollama.model }` and returns `capabilities.includes('vision')`. The result is cached for the process, keyed by model name. Any error or non-OK response gives `false`, which is not cached, so a later call retries.
  - `classifyWithOllama` attaches `images` only when `await modelSupportsImages()` is true.
  - `runLevel2Engine` returns `{ source: 'IMAGE_UNREADABLE' }` when `imageBase64` is set, `text` is empty, and the model can't read images. In that case no rule lookup happens and Ollama is not called.
  - `resolveOutcome` maps `source: 'IMAGE_UNREADABLE'` to `{ status: 'FLAGGED_FOR_REVIEW', reply: null }` before the `greetingsOnly` check.

- [x] **Step 1: Write the failing tests.**
  - `ollamaClient.test.js`, with `fetch` mocked:
    - `modelSupportsImages resolves true when /api/show lists "vision"`;
    - `... false when it does not`;
    - `... false when /api/show fails, and asks again next call`;
    - `classifyWithOllama omits images for a text-only model`: the payload of the `/api/generate` call has no `images` key, and its `prompt` is the caption;
    - `classifyWithOllama sends images for a vision model`.
  - `level2Engine.test.js`: `a photo without a caption on a text-only model is flagged without calling the AI`. Expect `{ source: 'IMAGE_UNREADABLE' }`, and expect `classifyWithOllama` and `correctionRule.findMany` not to be called.
  - Outcome test: `IMAGE_UNREADABLE is flagged for review even when greetingsOnly is on`.
- [x] **Step 2: Run them to verify they fail.** Run `npx jest tests/services/ollamaClient.test.js tests/level2Engine.test.js tests/services/replyGenerator.test.js`. Expected: FAIL.
- [x] **Step 3: Implement** the three functions above, and change the model default to `gemma3:1b` in `env.js`, both `docker-compose.yml` lines and `.env.example`.
- [x] **Step 4: Update the docs.**
  - README:
    - the first-start download is now ~0.8 GB;
    - server sizing;
    - a note that photos aren't understood with `gemma3:1b`, and that `gemma3:4b` is the larger alternative.
  - CLAUDE.md: the Ollama note, plus a paragraph on capability detection.
  - PRD:
    - a new requirement, "photos are flagged when the model can't read them";
    - the risks section;
    - a change log line: "1.1 — default model gemma3:1b; photos no longer understood".
  - USER_MANUAL Part 4: a question, "Why wasn't a photo answered?".
  - Run `npm run docs`.
- [x] **Step 5: Run `npm test`.** Expected: all PASS. Leave uncommitted.

### Task 2: Configurable message-worker concurrency

**Files:**
- Modify: `src/config/env.js` (add `readIntEnv`, export `messageWorkerConcurrency`), `src/queues/messageQueue.js` (the `concurrency: 5` option), `docker-compose.yml` (app environment), `.env.example`
- Test: `tests/config/env.test.js`, `tests/queues/messageQueue.test.js`

**Interfaces:**
- Produces:
  - `readIntEnv(name, defaultValue, { min, max }): number`, exported from `env.js`. Unset or `''` gives the default. A value that is not a whole number in `min..max` throws `Error('Invalid <name>: expected a whole number from <min> to <max>, got "<raw>"')`.
  - `env.messageWorkerConcurrency` from `MESSAGE_WORKER_CONCURRENCY`, default `5`, range `1..20`.

- [x] **Step 1: Write the failing tests.**
  - Default `5` when unset or `''`; `'1'` gives `1`.
  - `it.each(['0','21','abc','2.5','-1'])` throws `/Invalid MESSAGE_WORKER_CONCURRENCY/`. Load `env.js` with `jest.isolateModules`.
  - The worker test: with env mocked as `{ ...jest.requireActual(...), messageWorkerConcurrency: 2 }`, the `Worker` options have `concurrency: 2`.
- [x] **Step 2: Verify they fail.** Run `npx jest tests/config/env.test.js tests/queues/messageQueue.test.js`.
- [x] **Step 3: Implement.** Add the Compose passthrough `MESSAGE_WORKER_CONCURRENCY: ${MESSAGE_WORKER_CONCURRENCY:-5}`, and a `.env.example` line: "How many messages are classified at once; 1 on a Raspberry Pi".
- [x] **Step 4: Run `npm test`.** All PASS. Leave uncommitted.

### Task 3: Ollama request timeout

**Files:** `src/config/env.js`, `src/services/ollamaClient.js` (the `/api/generate` fetch), `docker-compose.yml`, `.env.example`. Tests: `tests/config/env.test.js`, `tests/services/ollamaClient.test.js`.

**Interfaces:**
- Consumes: `readIntEnv` (Task 2).
- Produces: `env.ollama.timeoutMs` from `OLLAMA_TIMEOUT_MS`, default `300000`, range `1000..300000`. The cap exists because Node's `fetch` stops waiting for response headers at 300 s, so a larger value would silently not apply.

- [x] **Step 1: Write the failing tests.**
  - The default is `300000`.
  - `it.each(['999','300001','soon'])` throws `/Invalid OLLAMA_TIMEOUT_MS/`.
  - The `/api/generate` fetch receives an `AbortSignal`.
  - A `TimeoutError` rejection propagates (it is not turned into the parse-failure fallback).
- [x] **Step 2: Verify they fail.**
- [x] **Step 3: Implement** `signal: AbortSignal.timeout(ollama.timeoutMs)`, plus the Compose passthrough and `.env.example` line.
- [x] **Step 4: Run `npm test`.** All PASS. Leave uncommitted.

### Task 4: A message that fails every retry is still logged

**Files:** `src/queues/messageQueue.js`. Test: `tests/queues/messageQueue.test.js`.

**Interfaces:**
- Produces: `startMessageWorker()` still returns the `Worker`, and also registers `worker.on('failed', handler)`.
  - When `job.attemptsMade >= job.opts.attempts`, the handler creates one `messageLog` row with the same field mapping as the SKIPPED row, and `status: 'FLAGGED_FOR_REVIEW'`.
  - It catches and logs its own errors, and never throws, because a crash inside an event listener takes the whole process down.

- [x] **Step 1: Write the failing tests.** Make the `Worker` mock return `{ on: jest.fn() }`.
  - `logs a message for review when its last attempt fails`: with `attemptsMade: 3` and `opts: { attempts: 3 }`, one create call with `status: 'FLAGGED_FOR_REVIEW'`, `rawText: 'hi'`, and both JIDs.
  - `does not log while retries remain`: `attemptsMade: 1` makes no call.
  - `never throws from the failed handler`: when `create` rejects, the handler resolves.
- [x] **Step 2: Verify they fail.**
- [x] **Step 3: Implement.**
- [x] **Step 4: Run `npm test`.** All PASS. Leave uncommitted.

### Task 5: Choose the model by testing locally (done 2026-12-12)

The same 13 messages (greetings in English, Singlish, Malay, Tamil and Chinese; two questions; "what's your name?"; "are you a bot?"; a forwarded chain; a captionless photo) ran through the real pipeline (`shouldSkip` → `runLevel2Engine` → `resolveOutcome`) against the owner's tenant, with nothing sent or saved.

- [x] `gemma3:1b` failed: it labelled every message forwarded, so it never auto-replied, and it admitted being a bot. Ollama reports it `completion` only, confirming Task 1's detection.
- [x] Compared `qwen2.5:3b` (11/12 decisions), `llama3.2:3b` (12/12, weak outside English), `qwen3.5:2b` (10/12), `qwen3.5:4b` (12/12, good, but thinks by default: 124 s a message unless `think: false`), `gemma3:4b` (12/12, good).
- [x] Owner chose **`qwen3.5:4b`** for Tamil and Chinese (~3.7 GB loaded, ~6.6 s a message on the Mac). `ollamaClient` now reads the model's capabilities once and sends `think: false` to thinking models (tested). Default changed in code, compose, `.env.example` and docs; README "Choosing the model" has the table. Runner-up: `gemma3:4b`.
- [ ] Owner: the tenant's persona instructions ("confirm a date and location of the expected demo") make every reply push a demo — edit them in the Admin Portal before go-live.

### Task 6: Pi Compose override

**Files:** create `deploy/rpi/docker-compose.override.yml`; modify `README.md` (new section "Running on a Raspberry Pi"), `CLAUDE.md`.

**Interfaces:**
- Produces an override that, merged with `docker-compose.yml`, gives:
  - `app` published on `127.0.0.1:${APP_PORT:-3000}` (container port 3000);
  - `web` published on `127.0.0.1:${WEB_PORT:-8090}` (container port 80);
  - both with `!override` port lists;
  - `ollama` with `mem_limit: 4608m` (`qwen3.5:4b` takes ~3.7 GB loaded), `cpus: 3`, and environment `OLLAMA_NUM_PARALLEL=1`, `OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_KEEP_ALIVE=24h`.

  Port numbers live in the Pi's `.env`, so the owner never edits this file to resolve a clash.

- [x] **Step 1: Write the file.** Its header comment says:
  - the deploy job copies it into place as `docker-compose.override.yml`;
  - why 8090 (8080 is commonly taken on a home server);
  - why the caps (protect the Pi's other services from the out-of-memory killer and from CPU starvation).
- [x] **Step 2: Verify the merged config.** Use a scratch env file, and **never print the output in CI**:

  ```
  docker compose --env-file <scratch> -f docker-compose.yml -f deploy/rpi/docker-compose.override.yml config
  ```

  Expected:
  - app shows `127.0.0.1` / `3000`, and web shows `127.0.0.1` / `8090`, with no other app or web mappings;
  - with `WEB_PORT=8095` set, web shows `8095`;
  - ollama shows `mem_limit` and `cpus: 3`.
- [x] **Step 3: Write the README section.** It covers:
  - the Pi `.env` keys: `OLLAMA_MODEL=qwen3.5:4b`, `MESSAGE_WORKER_CONCURRENCY=1`, `OLLAMA_TIMEOUT_MS=300000`, `WEB_PORT`, `APP_PORT`, `APP_BASE_URL=https://<pi-hostname>.<tailnet>.ts.net`, `SESSION_COOKIE_SECURE=true`, fresh passwords;
  - Tailscale serve;
  - the Uptime Kuma push heartbeat;
  - "two Compose projects on one Pi": what they share, and never to prune volumes.

  CLAUDE.md: a short note that the override exists and why its values are what they are.
- [x] **Step 4: Run `npm test`.** Leave uncommitted.

### Task 7: GitHub Actions CI/CD with a runner on the Pi

**Files:**
- Create: `.github/workflows/ci-cd.yml`, `deploy/rpi/deploy.sh`
- Modify: `README.md` (section "CI/CD"), `CLAUDE.md`

**Interfaces:**
- `ci-cd.yml`:
  - `on: push: branches: [main]` and `workflow_dispatch`, never `pull_request`. A separate `ci.yml` with `on: pull_request` runs the `test` job only, on GitHub-hosted runners.
  - `permissions: contents: read`.
  - Job `test` (`ubuntu-24.04`): `actions/checkout`; `actions/setup-node` with `node-version-file: .nvmrc` and npm cache; `npm ci && npm test`; `cd web && npm ci && npm run build`.
  - Job `deploy`: `needs: test`, `runs-on: [self-hosted, linux, ARM64, personal-agent]`, `concurrency: { group: deploy-pi, cancel-in-progress: false }`. Steps: checkout, then `bash deploy/rpi/deploy.sh "$GITHUB_WORKSPACE"`.
- `deploy.sh <source-dir>` (`set -euo pipefail`; `DEPLOY_DIR` defaults to `$HOME/personal-agent`):
  1. `rsync -a --delete` source to `DEPLOY_DIR`, excluding `.git`, `.env*`, `docker-compose.override.yml`, `node_modules`, `web/node_modules`, `web/dist`;
  2. copy `deploy/rpi/docker-compose.override.yml` to `docker-compose.override.yml`;
  3. fail with a clear message if `DEPLOY_DIR/.env` is missing;
  4. `docker compose build`;
  5. `docker compose run --rm --no-deps app npx prisma migrate deploy`. This needs Postgres up first: `docker compose up -d postgres redis` before it;
  6. `docker compose up -d --remove-orphans`;
  7. poll `curl -fsS http://127.0.0.1:${APP_PORT:-3000}/health` for up to 180 s, and exit non-zero with the last 50 app log lines if it never answers;
  8. `docker image prune -f` (dangling images only).

  It never echoes `.env` or `compose config`.

- [x] **Step 1: Write `deploy.sh`,** and check it with `bash -n` and `shellcheck` (if installed).
- [x] **Step 2: Write both workflows.** Resolve each action's current release to a commit SHA through the GitHub API, under the one-week cooldown rule.
- [x] **Step 3: Validate.**
  - `actionlint` if available; otherwise parse with Node's `js-yaml` (already a transitive dependency) and check the `on` keys.
  - Check: `deploy` appears only in `ci-cd.yml`, and no workflow with a `pull_request` trigger references `self-hosted`.
  - Grep both files for the privacy placeholders' real values (from Claude's local memory): no hits.
- [x] **Step 4: Write the README "CI/CD" section,** covering:
  - flow: push to main, tests, deploy;
  - how to approve or re-run;
  - the runner's security posture;
  - repo settings to set: Settings → Actions → General → "Require approval for all outside collaborators", and "Read repository contents" permissions;
  - the rule: test locally with the dev test-message endpoint, never with a real WhatsApp login, once the Pi is live.

  CLAUDE.md gets the same in brief.
- [x] **Step 5: Run `npm test`.** Leave uncommitted. Report the full file list and a commit message. **Stop for the owner's go-ahead before Task 8.**

### Task 8: Go live on the Pi (runbook, with the owner)

Operational. Every step that changes the laptop, the Pi or GitHub is announced and done only after the owner says go. Don't continue past a failed check.

- [x] **Step 1: Runner user on the Pi** (done 2026-12-13):
  - user `github-runner` created, in the `docker` group, no `sudo`;
  - `actions/runner` v2.339.0 linux-arm64 unpacked in `~github-runner/actions-runner`, SHA-256 checked against the release notes;
  - Docker memory limits enabled (`cgroup_enable=memory cgroup_memory=1` in `/boot/firmware/cmdline.txt`, backup kept), rebooted, all other containers back;
  - Compose 5.8.1; ports 3000 and 8090 free;
  - hostname: the owner chose to keep it, knowing it appears in public job logs.
- [ ] **Step 2: Repo settings (owner).**
  - cancel any CI/CD run still waiting for a runner (Actions tab), so nothing deploys early;
  - "Require approval for all external contributors" is on (older wording: "all outside collaborators");
  - the default workflow permissions are read-only.
- [ ] **Step 3: GitHub Environment `production` (owner, in GitHub).** Settings → Environments → **New environment** `production`:
  - **Deployment branches and tags** → **Selected branches and tags** → `main` (no other branch or pull request can receive its secrets);
  - optional: **Required reviewers** → the owner, so each deploy waits for approval;
  - **secrets:** `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `SESSION_SECRET` (each from `openssl rand -hex 32 | pbcopy` on the Mac, pasted straight into GitHub, never displayed), `APP_BASE_URL` = `https://<pi-hostname>.<tailnet>.ts.net` (a secret because variables show in public logs), and `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` only if email is used;
  - **variables:** `OLLAMA_MODEL=qwen3.5:4b`, `MESSAGE_WORKER_CONCURRENCY=1`, `OLLAMA_TIMEOUT_MS=300000`, `WEB_PORT=8090`, `APP_PORT=3000`, `SESSION_COOKIE_SECURE=true`, and `SMTP_HOST`, `SMTP_PORT` only if email is used.

  Check: 4 required secrets and 6 variables listed (plus email ones if used).
- [ ] **Step 4: Freeze and back up the laptop.**
  1. `docker compose stop app`;
  2. `docker compose up -d postgres`;
  3. `pg_dump --clean --if-exists` (gzip), so it can be restored over the schema the first deploy creates. Redis is **not** moved: it holds the WhatsApp logins, which must not reach the Pi;
  4. `docker compose down` (**not** `-v`).
  5. (owner) On the phones of the numbers linked today: WhatsApp → **Linked devices** → log out the device named after the tenant.

  Check: the dump is non-empty, nothing is running on the laptop, and the linked devices are gone from the phones.
- [ ] **Step 5: Register the runner and deploy (empty database).**
  1. The owner copies a registration token (Settings → Actions → Runners → **New self-hosted runner**); as `github-runner`: `./config.sh --url https://github.com/<owner>/personal-agent --token <token> --name pi-runner --labels personal-agent --unattended`, then from an admin account in the runner folder `sudo ./svc.sh install github-runner && sudo ./svc.sh start`. Check: the runner shows **Idle**.
  2. **Run workflow** on CI/CD (approve it if reviewers are on). The first deploy builds both images on the Pi and downloads the model (~3 GB), so it can take most of an hour.

  Check:
  - both jobs are green, and `.env` exists in the deploy dir with mode 600;
  - the deploy log shows no secrets and no personal paths;
  - the Pi's other Compose project is untouched (same container list as before).
- [ ] **Step 6: Restore the database on the Pi.**
  1. `scp` the dump to the Pi, **outside** `~github-runner/personal-agent` (every deploy deletes unknown files there; it never goes into the repo either);
  2. as `github-runner`, in the deploy dir: `docker compose stop app`, restore the SQL into `postgres`;
  3. mark every restored session `LOGGED_OUT` (`UPDATE whatsapp_sessions SET status='LOGGED_OUT', "qrCode"=NULL`), so the app doesn't try to resume a login that isn't there;
  4. `docker compose start app`.

  Check:
  - the tenant, correction-rule and contact-filter counts match the laptop, and no session is in `CONNECTED`, `PENDING_QR` or `DISCONNECTED`;
  - `free -h` shows at least 1 GB available with the model loaded (send one dev test message first). If it doesn't, set the `OLLAMA_MODEL` variable to `gemma3:4b` (~0.3 GB less) and re-run the deploy, rather than lowering the cap.
- [ ] **Step 6b: Link the spare number (owner).** The spare number needs WhatsApp (regular or Business app) on a phone that stays switched on and online: WhatsApp logs out linked devices when the phone has been offline for about 14 days. In the portal, **New session**, then scan the QR from the spare number's phone (Linked devices → Link a device).

  Check: the session shows **Connected**, and the phone lists a linked device named after the tenant.
- [ ] **Step 7: Portal over HTTPS (own Tailscale container).**
  1. Done 2026-12-13: the owner enabled MagicDNS and HTTPS certificates. The Pi's existing Tailscale turned out to be another project's container (host network); the owner chose a separate `tailscale` service in the Pi override instead of changing it.
  2. The owner generates an auth key (not reusable, not ephemeral), adds the secret `TS_AUTHKEY`, and sets `APP_BASE_URL` to `https://personal-agent.<tailnet>.ts.net`; then pushes, which deploys.
  3. The owner disables key expiry on the new `personal-agent` machine.
  4. Log in from a tailnet device at `https://personal-agent.<tailnet>.ts.net/portal/login`.

  Check: the login response sets a `Secure` session cookie and lands on the dashboard; a password-reset link uses the same address. If the login bounces back, check `X-Forwarded-Proto` reaches the app through serve and nginx.
- [ ] **Step 8: Monitoring and reboot test.**
  1. The owner creates an Uptime Kuma **Push** monitor; Claude adds a `github-runner` crontab line pinging it after a successful `/health`.
  2. With the owner's go-ahead, `sudo reboot`.

  Check: both Compose projects are back, the runner is Idle again, sessions reconnect with no QR, Kuma is green, and a greeting from another phone gets a reply.
- [ ] **Step 9: Retire the laptop's WhatsApp logins.** With the owner's approval, delete the `tenant:*:auth:*` keys from the **laptop's** Redis (they belong to the number logged out in Step 4), so a local `docker compose up` can never reconnect anything. Local testing from now on uses the dev test-message endpoint.

  Check: `KEYS 'tenant:*:auth:*'` on the laptop is empty. Remind the owner to delete the database dump once satisfied (it contains message history).
