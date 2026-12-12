# WhatsApp Assistant — Product Requirements Document

Version 1.4 · 12 December 2026 · Status: living document. It describes what is built today and what comes next.

> **How this document is maintained:** `docs/PRD.md` is the source; `docs/PRD.docx` is generated from it with `npm run docs`. Every change that adds, removes or changes product behaviour updates this document in the same change:
>
> - the requirement;
> - the "Status" column;
> - a new line in the Change log (section 12).
>
> Engineering detail lives in `CLAUDE.md`, and the to-do list in `README.md`.

## 1. Document control

| Item | Value |
|---|---|
| Product | personal-agent: WhatsApp Assistant (multi-tenant) |
| Document owner | Product owner of the personal-agent repository |
| Current release | v1: single-turn auto-replies with tenant and admin portals |
| Related documents | `README.md` (setup, go-live, to-do list) · `CLAUDE.md` (engineering design) · `docs/USER_MANUAL.docx` (end users) · `postman/` (API collection) |

## 2. Problem and opportunity

Small business owners and busy individuals receive a steady stream of WhatsApp messages. Many need no real thought ("Hi", "Good morning", "Happy Hari Raya"), but leaving them unanswered feels rude. Answering them by hand takes time throughout the day.

Generic chatbots are a poor fit for three reasons:

- they reply to everything, including messages that need a human;
- they announce themselves as AI;
- they need the WhatsApp Business API, with its approval process and per-conversation costs.

**Opportunity:** a self-hosted assistant that links to an existing WhatsApp number like WhatsApp Web does. It answers only what it can answer confidently, speaks in the owner's voice, and leaves everything else, clearly logged, for the owner.

## 3. Goals and non-goals

### Goals

1. Save owners time by answering routine messages (greetings and well-wishes first) automatically and naturally.
2. **Never embarrass the owner.** When unsure, stay silent and flag the message. Never reveal it is an AI or name the underlying model. Never spam a contact or a group.
3. Serve many businesses (tenants) from one installation, with strict separation between them.
4. Let a non-technical owner see and steer what the assistant does, with an administrator handling setup.
5. Keep all data and the AI model on infrastructure the operator controls. No third-party AI service.

### Non-goals (for now)

- Full multi-turn conversations. Planned; see section 10.
- Use of the official WhatsApp Business API.
- Sending marketing or broadcast messages. The assistant only ever replies.
- Running more than one application instance. See the constraints in section 8.

## 4. Users

| Persona | Who | Needs |
|---|---|---|
| **Business owner (tenant)** | Owns the WhatsApp number being answered; not technical | Link WhatsApp once; trust that the assistant behaves; see what it did; block people; set fixed answers |
| **Platform administrator (super-admin)** | Runs the service for all tenants | Onboard tenants end to end; tune each assistant; reset passwords; suspend access; see system health and an audit trail |
| **Contact** | Anyone who messages a tenant's number | A prompt, polite, human-sounding reply, or none at all. Never a wrong or robotic one |
| **Integrator (developer)** | Builds on the service programmatically | A documented, API-key-authenticated REST API (`postman/` collection) and a way to test replies without a phone |

## 5. How it works (product view)

1. The tenant links their WhatsApp number by scanning a QR code. The link survives restarts with no re-scan.
2. Each incoming message passes **safety gates**:
   - not a status post or newsletter;
   - chat type allowed;
   - contact not blocked or not allow-listed;
   - not replied to recently;
   - under the hourly cap.
   Messages that fail a gate are logged as SKIPPED.
3. The tenant's **correction rules** are checked next. A match decides the outcome without the AI.
4. Otherwise the local AI model classifies the message and drafts a reply in the tenant's persona, with a confidence score.
5. The outcome is one of three:
   - **AUTO_REPLIED**: confident, and allowed by settings;
   - **FLAGGED_FOR_REVIEW**: unsure, or a rule says so;
   - **SKIPPED**: deliberately ignored.
6. Auto-replies are sent with human-like timing: read receipt, a pause, "typing...", then the reply.

## 6. Functional requirements

Status key: **Done**, shipped and tested · **Partial**, shipped with a known gap · **Planned**, see section 10.

### 6.1 WhatsApp connection

| ID | Requirement | Status |
|---|---|---|
| FR-1 | A tenant or administrator can start a connection and get a QR code that refreshes until scanned | Done |
| FR-2 | Connections resume automatically after an application restart, with no re-scan | Done |
| FR-3 | A temporary disconnection reconnects automatically. A permanent one (logged out, replaced, banned) stops and alerts the tenant by email, once per incident | Done |
| FR-4 | Exactly one live connection per tenant. Creating a second is refused, and the UI offers Reconnect instead | Done |
| FR-5 | The linked device appears in the phone's Linked Devices list under the tenant's business name | Done |

### 6.2 Reply decision and safety

| ID | Requirement | Status |
|---|---|---|
| FR-10 | WhatsApp Status posts and newsletters are never answered or sent to the AI | Done |
| FR-11 | Per-tenant switch for replying to direct chats | Done |
| FR-12 | Per-tenant group mode: never, only when @-mentioned (or replied to), or always. Default: never | Done |
| FR-13 | "Greetings only" mode, on by default: only greetings and well-wishes are auto-answered, and the answer is a greeting back (or a thank-you for a wish) and nothing more, whatever the persona's extra instructions say | Done |
| FR-14 | Rate limit: at most one auto-reply per contact per configurable window, in minutes. Default 1440 | Done |
| FR-15 | Burst limit: maximum auto-replies per contact per rolling hour, which stops auto-responder loops | Done |
| FR-16 | Contact rules: BLOCK always wins; ALLOW applies under an allow-list policy | Done |
| FR-17 | A contact is recognised under both of its WhatsApp identities (phone-number ID and private "LID" ID) for limits and contact rules | Done |
| FR-18 | Replies below a confidence threshold (0.6) are never sent; they are flagged for review | Done |
| FR-19 | Every inbound message produces exactly one log entry with its outcome, including skipped ones | Done |
| FR-19a | A photo without a caption is flagged for review, without calling the AI, when the configured model can't read images (the default model can't) | Done |

### 6.3 Assistant voice

| ID | Requirement | Status |
|---|---|---|
| FR-20 | Per-tenant persona: assistant name, owner name, business description, extra instructions | Done |
| FR-21 | The assistant never discloses that it is an AI or names its model | Done |
| FR-22 | Replies may use the sender's WhatsApp display name | Done |
| FR-23 | Unset persona fields are left out, never shown as placeholders | Done |
| FR-24 | Owners can edit their own persona and reply settings in the Tenant Portal | **Planned**: today only an administrator can |

### 6.4 Correction rules (human in the loop)

| ID | Requirement | Status |
|---|---|---|
| FR-30 | Owners and administrators can add and delete rules (pattern and action: skip, fixed reply, flag for review) | Done |
| FR-31 | Rules are evaluated before the AI and override it | Done |
| FR-32 | A custom fixed-reply text per rule from the portal UI | **Partial**: the API supports it; the UI always sends "Thank you for your message!" |
| FR-33 | A review queue to act on flagged messages, including creating a rule from one | **Partial**: the API exists; the UI only lists messages |

### 6.5 Tenant Portal

| ID | Requirement | Status |
|---|---|---|
| FR-40 | Email and password login; forgot-password and reset by email | Done |
| FR-41 | View and manage the WhatsApp session (QR, status, reconnect) | Done |
| FR-42 | View recent messages with outcome, language and reply | Done |
| FR-43 | Manage correction rules and contact rules | Done |
| FR-44 | Change password while logged in | Done (API); no UI screen yet |
| FR-45 | View whole conversations, not just single messages | Planned |

### 6.6 Admin Portal

| ID | Requirement | Status |
|---|---|---|
| FR-50 | Create tenants; set login email; send password-reset email | Done |
| FR-51 | Edit every tenant setting (persona, reply settings, rate limit, burst limit, policy) | Done |
| FR-52 | Start, view and reconnect a tenant's WhatsApp session, including the QR | Done |
| FR-53 | Suspend and reactivate a tenant's portal login. Never deletes data; does not stop replies | Done |
| FR-54 | Audit log of every administrator change, with before and after values | Done |
| FR-55 | System health: queue backlog and AI engine reachability | Done; database checks Planned |
| FR-56 | Panel of disconnected sessions across all tenants | Planned |
| FR-57 | Manage super-admin accounts and cross-tenant messages from the UI | Planned: the API exists |

### 6.7 Integration API

| ID | Requirement | Status |
|---|---|---|
| FR-60 | API-key REST API for sessions, messages and correction rules | Done |
| FR-61 | Test endpoint: run a message through the real decision pipeline and see the outcome, without WhatsApp and without logging | Done |
| FR-62 | Postman collection covering every route, kept in sync with the code | Done |

## 7. Non-functional requirements

| Area | Requirement |
|---|---|
| **Tenant isolation** | Every query is scoped to the authenticated tenant. There is no cross-tenant path outside the super-admin portal |
| **Privacy** | Messages and the AI model stay on the operator's server. No message content goes to third-party AI services |
| **Security** | Passwords hashed (bcrypt). Session cookies are Secure over HTTPS. Reset links are built only from the configured public address. Databases are password-protected and never exposed to the network. Dependencies are installed from the lockfile with a one-week release cooldown and signature checks |
| **Reliability** | A failure handling one tenant's events must never crash the shared process. Restarts resume all connections. Message processing retries with backoff |
| **Human-likeness** | Replies are sent with a read receipt, a 2–5 s pause, and a typing indicator proportional to reply length |
| **Auditability** | Every inbound message and every admin change is recorded |
| **Operability** | One-command start (Docker Compose). The AI model downloads automatically. The go-live checklist and troubleshooting are in `README.md` |
| **Quality** | Every behaviour change is test-driven: a failing automated test first, then the code. Real-service smoke tests run after infrastructure upgrades |

## 8. Constraints, assumptions and risks

| Type | Item | Mitigation / note |
|---|---|---|
| Risk | **Unofficial WhatsApp client.** The service uses Baileys, a reverse-engineered WhatsApp Web client, not the official Business API. This is against WhatsApp's terms of service, and numbers can be restricted or banned | Go live on a spare number, not one the business can't afford to lose (decided 2026-12-12); keep conservative defaults (greetings only, rate limits, human-like timing); make tenants aware |
| Risk | AI answers can be wrong; small local models sometimes reply in the wrong language or invent details | Confidence threshold, greetings-only default, correction rules, full message log. The default model (`qwen3.5:4b`) was chosen by comparing six models on the same messages |
| Risk | Two auto-responders replying to each other | Burst limit (FR-15) |
| Constraint | **Single application instance.** Each tenant's connection lives in one process's memory | Run exactly one `app` container. Scale-out design is sketched in `CLAUDE.md` |
| Constraint | Runs on a single server with at least 8 GB RAM; the default `qwen3.5:4b` model takes ~3.7 GB. A Raspberry Pi 4 8 GB works but replies slowly | A GPU is optional and speeds up replies |
| Assumption | Each tenant has one WhatsApp number | One connection per tenant (FR-4) |
| Assumption | SMTP is available for reset and alert emails | Email is best-effort; the system works without it, but without password resets |

## 9. Success measures (proposed)

| Measure | Target |
|---|---|
| Share of greetings answered automatically | ≥ 90% |
| Wrong or embarrassing auto-replies reported by owners | 0 per month |
| Flagged messages a tenant leaves unanswered for more than 24 h | Trending down |
| Time to onboard a tenant (create to connected) | < 10 minutes |
| Unplanned session disconnections needing a re-scan | < 1 per tenant per month |
| Cross-tenant data exposure incidents | 0 |

## 10. Roadmap

Ordered by priority. The working checklist is the **To-do list** in `README.md`.

| Priority | Item | Why |
|---|---|---|
| P0 (before go-live) | Rate limiting on the login endpoints | Unlimited password guessing once public |
| P0 (before go-live) | End-to-end test of the upgraded stack in Docker with a live WhatsApp session | Platform upgrades are verified by tests and real database smoke tests, not yet as a full deployment |
| P1 | Conversational (multi-turn) replies with history | The biggest product step. Needs a new guardrail model in place of the one-reply-per-window rate limit |
| P1 | Tenant self-service settings (FR-24) and a review queue UI (FR-33) | Owners depend on an administrator for routine tuning |
| P1 | Disconnected-sessions panel for administrators (FR-56) | Spot dead connections before owners complain |
| P2 | Audit logging of tenant actions | Today only administrator actions are audited |
| P2 | Password reset signs out other sessions | Security hygiene |
| P2 | Admin UI for super-admin accounts and cross-tenant messages (FR-57) | The API exists |
| P3 | Move to the official WhatsApp Business Platform (Cloud API, coexistence) | Removes the ban risk. Costs: group chats are not supported, a public webhook is required, and Meta approval as a Tech Provider or a paid provider is needed. Parked 2026-12-12: going live on a spare number instead |
| P3 | Horizontal scaling (sticky per-tenant routing) | Only needed beyond one server's capacity |

## 11. Open questions

1. Should a suspended tenant's assistant also stop replying, or stay portal-only (today's design)?
2. Should owners be told every time a message is flagged (an email digest?), or only see it in the portal?
3. For conversational replies: how long should a conversation stay open, and what caps the number of turns?
4. Is a per-tenant monthly usage report needed for billing?

## 12. Change log

| Version | Date | Change |
|---|---|---|
| 1.0 | 2026-12-12 | First PRD, capturing v1 as built. In this release: security hardening; WhatsApp library 7 upgrade (fixes six advisories, recognises contacts under both IDs); platform upgrades (Express 5, BullMQ 6, ioredis 6, Prisma 7); HTTPS proxy header fix for production logins; go-live checklist and user manual |
| 1.1 | 2026-12-12 | Decision: stay on Baileys, using a spare number, rather than move to the official WhatsApp API now; official API added to the roadmap as P3 |
| 1.2 | 2026-12-12 | Default AI model is now the smaller `gemma3:1b` (fits a Raspberry Pi). It cannot read photos, so captionless photos are flagged for review (FR-19a) |
| 1.3 | 2026-12-12 | Default AI model set to `qwen3.5:4b` after comparing six small models on the same 13 messages: right on every reply/skip decision and the only one to answer Tamil in Tamil (`gemma3:1b` never auto-replied). FR-19a still applies to anyone who picks a text-only model |
| 1.4 | 2026-12-12 | FR-13 tightened: in greetings-only mode the reply is a greeting back only. A sales-style persona had turned greetings into demo pitches and said yes to a demo request |
