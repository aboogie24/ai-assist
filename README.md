# ai-assist
Your own personal AI assistant. Any OS. Any Platform. The lobster way. 🦞

> **Status: Phase 2 in progress.** On the web you have the Stream (your day as a timeline you talk into), the Presence bar (`⌘K`), file upload, memory and the Me page. Voice, the mobile lenses and connectors come next. See [PLAN.md](PLAN.md) for the architecture, phases, and open questions.

## What it is

A self-hosted assistant for day-to-day and work tasks. It runs on your own servers and remembers only what you give it. You use it from a web app and a mobile app.

- **Your data stays on your servers.** Profile, memory, files, and history live in your Postgres. Nothing is stored with a third party.
- **The right model for the job.** Hard problems go to the strongest models (Claude Fable/Opus); routine work goes to mid-size models; tagging and extraction go to small, cheap ones. Claude is primary, with OpenAI and Gemini as alternates and a slot for a local model.
- **Memory you can see.** A "Me" page shows everything it knows about you, where each fact came from, and what was sent to which model. Edit, re-tag, export, or delete any of it.
- **Privacy gate.** Memories tagged `private` are not sent to a cloud model unless you approve that specific use.
- **Sources.** What you tell it, calendar and email, tasks and notes tools, and files you upload.
- **A persona, not a chatbot.** Her name is Nefertiti. She is a smart, intelligent Black woman with her own voice, in text and in speech.
- **Proactive.** A morning brief and nudges through the day.
- **Spend cap.** A monthly API budget the model router enforces.

## How you interact with it

Three views of the same memory:

| Lens | What it is |
|---|---|
| **Stream** | Your day as a living timeline that the assistant annotates. Talk or type into any moment. |
| **Presence** | A voice-first orb. Hold to talk; answers are spoken and shown as cards. |
| **Atlas** | A map of your people, projects, and topics. Zoom in to talk in that context. |

Mobile opens to Presence. Web opens to Stream with a command bar.

## Stack

| Part | Choice |
|---|---|
| Server | Node + TypeScript (Fastify), Postgres + pgvector, pg-boss worker |
| Web | Next.js |
| Mobile | React Native / Expo (iOS and Android) |
| Models | Claude API (primary), OpenAI, Gemini, optional Ollama |
| Deploy | Docker Compose locally, Helm chart for Kubernetes |

## Repository layout

```
apps/server     API server (Fastify, Drizzle, Postgres)
apps/web        Web app (Next.js)
apps/mobile     Mobile app (Expo, iOS and Android)
packages/core   Shared types and API client
packages/router Model providers, routing policy, prices and budget rules
prototypes/     Throwaway design prototypes
compose.yaml    Local stack: Postgres + server + web
Dockerfile      One file, two targets: server and web
```

Planned, not yet present: `packages/ui` and a Helm chart under `deploy/`. Memory logic lives in `apps/server/src/memory.ts` for now rather than its own package.

## Getting started

You need Docker and an Anthropic API key. Then:

```bash
cp .env.example .env
```

Open `.env` and set `ANTHROPIC_API_KEY`. Without a key the app still runs and stores memories you type, but she cannot reply.

```bash
docker compose up --build
```

Open http://localhost:3000. The first visit asks for your name and a password; that claims the server as yours. After that it asks you to sign in.

| Service | Address | Notes |
|---|---|---|
| Web | http://localhost:3000 | Also reachable from other devices on the same Wi-Fi at `http://<this-machine-ip>:3000` |
| API | http://localhost:4000 | `GET /health` reports server and database status. The mobile app talks to this port. |
| Postgres | localhost:5433 | This machine only. User and database `nefertiti`. |

To wipe everything, uploaded files included, and start unclaimed again: `docker compose down -v`.

### What works today

- **Stream.** The web app opens on your day as a timeline: what you said, what she answered, what she remembered or changed, and the files you gave her, grouped by day. Type at the bottom to talk into now, or use "Talk into this" on any moment to ask about it. "New thread" starts a fresh conversation; she picks a thread back up on her own if its last message is under six hours old.
- **Presence.** `⌘K` (or `Ctrl+K`, or the orb) opens a one-question bar from anywhere. What you say there lands on the Stream.
- **Files.** "Add file" or drag a file onto the Stream (up to 25 MB, `MAX_UPLOAD_MB`). She reads PDF, Word (`.docx`) and text files and can answer about a file attached to your message. Images and other types are stored but not read yet. The filter layer runs on the text she reads; the original file is kept unchanged on the server and can be downloaded or deleted.
- **Talk.** Replies stream as she writes. Each reply shows which model answered.
- **Model routing.** A small model sorts each message into quick, general or deep, and the matching model answers: Haiku 5.5, Sonnet 5.5 or Fable 5.2 by default. The Model menu forces a class for one message. Override the models with `MODEL_QUICK`, `MODEL_GENERAL`, `MODEL_DEEP`.
- **Budget.** Every call is costed and logged. At 80% of `MONTHLY_BUDGET_USD` deep work drops to the general model unless you force it; at 100% only the small model runs.
- **Memory.** After each reply a small model checks whether you said something worth keeping, and adds, corrects or forgets facts. A chip under the reply shows what changed, with Undo.
- **Privacy gate.** Facts about other people, health, money and similar topics are tagged private. Private facts stay on the server; when some look relevant she says how many she held back and you can allow them for that one answer.
- **Filter layer.** API keys, passwords, card numbers and SSNs are redacted from what you type before it is stored or sent anywhere.
- **Me.** Search, filter, add, edit, re-tag and delete memories, with undo and a change history for each. See every model call and how many memories went with it. Export everything as JSON.

### Not built yet

- Embeddings and semantic search. Recall is keyword and recency based, which is fine for hundreds of facts but not thousands.
- OpenAI, Gemini and local models. The provider interface is there; only Claude is implemented.
- Correcting or forgetting a private fact by talking. The extraction model never sees private facts, so change those under Me.
- Voice in and out. It needs a speech provider to be chosen first.
- Reading images, and learning facts from a file on her own (today she uses a file only when you attach it to a message).
- Delete everything, the Atlas lens, the mobile chat, and connectors.

### Testing without an API key

Set `MODEL_PROVIDER=mock` in `.env` and restart. Replies become canned test text that echoes what she was given, and "Remember that …" / "Forget that …" drive memory. Nothing is sent anywhere and nothing is spent.

### Sign-in

Sign-in is a single owner password. It is hashed with scrypt, sessions are stored hashed, and sign-in attempts are rate-limited. Passkeys need HTTPS, which same-Wi-Fi testing over plain HTTP does not have, so they wait until the app sits behind the Kubernetes proxy. Until then, traffic on your Wi-Fi is not encrypted; use it only on a network you trust.

### Development without Docker for the apps

```bash
pnpm install
```

```bash
pnpm db
```

```bash
pnpm dev:server
```

```bash
pnpm dev:web
```

`pnpm typecheck` and `pnpm test` cover all packages. After changing `apps/server/src/db/schema.ts`, run `pnpm db:generate` to create a migration; migrations apply when the server starts.

### Mobile

Create the owner in the web app first. Then:

```bash
pnpm dev:mobile
```

Open it in Expo Go or a simulator, enter `http://<this-machine-ip>:4000` as the server address, and sign in with the same password. The mobile app type-checks but has not been run on a device or simulator yet.

## Roadmap

0. Skeleton: monorepo, compose stack, auth — **done**
1. Talk + remember: chat, model router, memory, Me page — **done** (embeddings deferred)
2. Stream and Presence on web and mobile, voice, file upload — **web Stream, Presence bar and file upload done**; voice and mobile to do
3. Connectors: calendar, email, Trello, Obsidian; privacy gate
4. Atlas and weekly analysis
5. Proactive nudges and confirmed actions
6. Hardening: Helm, backups, encryption, local-model slot

Details in [PLAN.md](PLAN.md). 
