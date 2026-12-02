# ai-assist — Plan

Status: draft v0.1 (2026-11-28). Nothing is built yet; this is the agreed direction and the open questions.

## 1. What we are building

A personal AI assistant that runs on your own servers. All data (profile, memory, files, conversation history) is stored there. Reasoning is done by commercial model APIs, routed by task difficulty and by how sensitive the data is. You reach it from a web app and a mobile app.

### Decisions so far

| Area | Decision |
|---|---|
| Users | Single owner (you). Schema keeps a `user_id` so more accounts can be added later. |
| Models | Commercial APIs: Claude (primary), OpenAI, Gemini. A local-model slot (Ollama) is kept in the provider interface for later. |
| Privacy | Every memory has a sensitivity tag. `normal` may be sent to cloud models. `private` stays on the server unless you approve that specific use. |
| Memory sources | What you tell it, calendar and email, tasks/notes tools, uploaded files. |
| Mobile | React Native / Expo, with both iOS and Android builds from the start. |
| Persona | A Black woman: smart, intelligent, warm and direct. Applies to her writing style and her spoken voice (section 3.6). Her name is **Nefertiti**. |
| Work data | No actual work content. She may hold meeting notes and details, and coworkers' names and facts about them. Anything about a named person is tagged `private` by default. |
| Voice | Cloud speech-to-text and text-to-speech on ElevenLabs, with a filter layer on transcripts (section 3.6). |
| Email | All mail is ingested (read-only). |
| Proactivity | A morning brief plus nudges through the day, at most 10 nudges per day. Quiet hours are 22:00-07:00 (configurable). |
| Embeddings | Cloud embeddings API for `normal` items only. `private` items are indexed by keyword and entity links (section 3.4). |
| Budget | The router enforces a monthly API spend cap of $250. |
| Network | Same Wi-Fi only while testing. Later, the API is exposed through a proxy/ingress on Kubernetes. |
| Tasks and notes | Trello and Apple Reminders are the main tools. Obsidian stays on the list. |
| Stack | TypeScript end to end, one monorepo. Postgres + pgvector. |
| Deploy | Docker Compose for local testing, Helm chart for the Kubernetes clusters. |
| Design | Three lenses on one memory: Stream, Presence, Atlas (section 4). |

## 2. Architecture

```
  Web (Next.js)        Mobile (Expo)
        \                  /
         \   HTTPS + SSE  /
          v              v
        +------------------+
        |    API server    |  auth, chat, memory, profile, approvals
        +------------------+
          |      |       |
          v      v       v
     Model     Memory   Connectors
     router    engine   (calendar, email, tasks, notes, files)
       |         |          |
       v         v          v
  Claude /   Postgres    Job queue + worker
  OpenAI /   + pgvector  (ingest, extract, summarize, nudges)
  Gemini /   + object
  (Ollama)   storage
```

### Monorepo layout

```
apps/
  server/     API + worker (Fastify, Drizzle, pg-boss)
  web/        Next.js
  mobile/     Expo
packages/
  core/       shared types, zod schemas, API client
  router/     model providers + routing policy
  memory/     extraction, retrieval, sensitivity rules
  ui/         design tokens shared by web and mobile
deploy/
  compose/    docker-compose for local
  helm/       chart for k8s
```

Postgres also runs the job queue (pg-boss), so the only stateful services are Postgres and an object store (MinIO or a volume).

## 3. Core systems

### 3.1 Model router

One interface, several providers. Each request carries a task class; the policy maps class to model. The mapping lives in config, not code.

| Task class | Examples | Default |
|---|---|---|
| `deep` | multi-step planning, long document analysis, hard work problems | `claude-fable-5-2` (or `claude-opus-5-5`) |
| `general` | everyday chat, drafting, summarizing a thread | `claude-sonnet-5-5` |
| `quick` | tagging, memory extraction, classification, titles | `claude-haiku-5-5` |
| `private` | anything touching `private` memory without approval | local slot (Ollama) when configured, otherwise blocked pending approval |

- OpenAI and Gemini are alternates per class and fallbacks if a provider is down.
- A cheap classifier (`quick`) picks the class; you can force one per message ("think hard about this").
- Every call is logged locally: model, tokens, cost, which memories were sent.
- A monthly spend cap is enforced. At 80% she warns you and moves `deep` work down to `general` unless you force it; at 100% only `quick` calls run until you raise the cap or the month rolls over.

### 3.2 Memory

Three layers, all in Postgres:

1. **Episodes** — raw record: messages, voice transcripts, ingested events, file chunks. Immutable.
2. **Facts** — extracted statements about you and your world ("prefers morning deep work", "Q1 launch owner is Dana"), each linked to the episodes it came from, with confidence, sensitivity, and last-confirmed date.
3. **Entities** — people, projects, places, topics. Facts and episodes link to entities; this graph is what Atlas draws.

Retrieval is hybrid: vector similarity + keyword + entity links + recency. A nightly job consolidates: merges duplicates, flags contradictions for you to resolve, writes a daily summary.

**Inference (built).** Relationships and ages stated in facts are read by pattern on the server, and a small set of rules (`RULES` in `apps/server/src/infer.ts`) is applied until nothing new follows: grandparents, great-grandparents, siblings, aunts and uncles, cousins, in-laws, a manager's manager, colleagues, and current age from a stated age. Conclusions are computed fresh on each use and never stored; only refusals are. They inherit the sensitivity of the facts they rest on. Adding a rule is one line. Not built: conclusions proposed by the model from normal facts (open-ended, so they would need review before use), and typed edges drawn on the Atlas map.

### 3.3 "Me" — profile and transparency

A page where you can see everything the assistant knows about you:

- Profile: identity, roles, preferences, routines, goals.
- Every fact, with its source, when it was learned, and its sensitivity. Edit, correct, re-tag, or delete.
- Analysis: where your time goes, open commitments, recurring themes, week-over-week patterns.
- Audit log: every model call and which memories left the server.
- Export everything; delete everything.

### 3.4 Privacy gate

Before any cloud call, the context builder checks each memory it wants to include. `private` items are held back and an approval card is shown ("Use your note about X for this answer? Once / Always for this topic / No"). Auto-tagging rules mark health, finance, credentials, and named-person items as `private` by default; you can change any tag.

**Embeddings rule (agreed).** A cloud embeddings API sees the full text of whatever it indexes, so: `normal` items are embedded in the cloud; `private` items are indexed by keyword and entity links only (no embedding) until you approve them or a local embedding model is added.

**Web access (built).** A reply may use Anthropic's server-side web search and web fetch tools when the owner has turned web access on and the message needs it (their choice for the message, an address in it, or the router's judgement, in that order; `webTurn` in `apps/server/src/web.ts`). The gate treats a web reply as its own class: no private facts, items or conclusions, no action proposals, and the extractor does not see the reply. The plain tool versions are used so every search and fetch is a direct call that can be logged; the newer versions filter results in a sandbox, which saves tokens but hides the individual calls. Not built: a self-hosted search for use with a local model, per-site allow lists in the UI, and web use from the phone's settings (the phone follows the server setting and shows the answer without the source list).

### 3.5a Outside tools (MCP)

She is an MCP client: servers are named in the environment (`MCP_SERVERS`, tokens in `MCP_TOKENS`), reached over streamable HTTP from this server, never from the model vendor. Every tool starts off. The owner sets each to "use freely" (only if the server marks it read-only) or "ask me first"; a call to an ask-first tool does not run but becomes a confirm card with the exact inputs, like any other action, and its answer is kept on the card. Tools are left out of replies that read the web and of scheduled ones, and out of a reply that includes private memories unless the owner marked the server as their own. Tool answers are treated as untrusted text, calls per reply are capped (`MCP_MAX_CALLS`), and every call is in the ledger.


### 3.5b Skills

A skill is a set of instructions the owner writes for one kind of request ("plan a trip", "weekly review"), kept under Me → Skills. With every message she is given only each skill's name and its "when to use" line; the instructions are loaded when a message calls for them, either by her (a `load_skill` tool that returns the owner's text and does nothing else) or by the owner starting a message with `/name`. Because loading only reads the owner's own words, skills are available in every kind of reply, including ones that read the web and scheduled ones. A skill cannot loosen the fixed rules. Each use is in the ledger. Up to 30 skills, 8,000 characters each.

### 3.6 Persona and voice

- **Persona.** One system prompt defines who she is: a smart, intelligent Black woman, warm, direct, and good-humoured. It is used with every model so she sounds the same whichever one answers. It has three parts: her character and purpose (fixed), the owner's own words under Me → Nefertiti (her mission, who they are, how to work with them; stored in the database, sent with every message and given to her unprompted look over the day), and the rules on memory, privacy and confirmation (fixed, placed last so the owner's text cannot loosen them).
- **Spoken voice.** Text-to-speech uses a provider's licensed stock voice that fits the persona. No cloning of a real person's voice. We shortlist 3-4 voices and you pick by ear.
- **Speech-to-text.** Audio goes to a cloud transcription API. The audio itself is not stored unless you ask to keep it.
- **Filter layer.** Each transcript passes through a filter before it is stored or used: it redacts credentials and card/ID numbers, and tags health, finance, and named-person content as `private`. The same filter runs on typed input, email, and files.

### 3.5 Connectors

Each connector is a worker job that pulls from a source into Episodes. Read-only first; write actions (send email, create event) come later and always require confirmation.

| Connector | Phase |
|---|---|
| Manual capture (text, voice, share sheet) | 1 |
| File upload (PDF, docs, images) | 2 |
| Google Calendar | 3 |
| Gmail | 3 |
| Trello | 3 |
| Apple Reminders | 3 |
| Obsidian vault | 3 |

Apple Reminders has no server-side API. The iOS app reads reminders on the phone (EventKit) and syncs them to the server, so this connector works only through the iPhone build, not from Android or the server alone. Apple Notes is not a source.

## 4. Design: three lenses, one memory

The same data is shown three ways. You move between them with one gesture; the context you were in follows you.

- **Stream** — your day as a living timeline: events, tasks, notes, memories, and nudges in order. The assistant annotates it ("this meeting conflicts with your focus block"). You can talk or type into any moment of it; there is no separate chat screen.
- **Presence** — a voice-first orb. Hold to talk, release to send. Replies are spoken and appear as glanceable cards. Minimal chrome.
- **Atlas** — people, projects, and topics as a map you can explore. Zoom into a node and the conversation is scoped to it.

| | Opens to | How the others are reached |
|---|---|---|
| Mobile | Presence | swipe up for Stream, pinch out for Atlas |
| Web | Stream, with a command bar (`⌘K`) that doubles as Presence | Atlas as a side canvas that can go full screen |

"Me" is reachable from all three.

Next design step: build clickable prototypes of each lens (web and mobile) before writing production UI.

## 5. Phases

| Phase | Outcome | You can test |
|---|---|---|
| 0. Skeleton (**done**) | Monorepo, compose stack, owner password auth, health checks. Passkeys moved to Phase 6: they need HTTPS, which same-Wi-Fi testing does not have. | `docker compose up`, sign in on web |
| 1. Talk + remember (**done**) | Chat with streaming, model router with budget rules, episode + fact memory, filter layer, privacy gate (allow once), Me page v1. Deferred to later phases: embeddings (built in phase 4), entities as their own table, OpenAI/Gemini providers. "Always allow for this topic" came later: a person or topic on the Atlas can be allowed for good, from the held-back notice or its place on the map, and withdrawn under Me; it never applies to a reply that reads the web or one she writes on her own. | Tell it things, see them appear in Me, ask about them later |
| 2. Design lenses (**built**) | Done: Stream lens and Presence command bar (`⌘K`) on web; Presence and Stream in the mobile app; file upload on web (PDF, Word, text; images are stored but not read yet); voice in and out in Presence on web and mobile, on ElevenLabs (Scribe for speech-to-text, Flash v2.5 for her voice), with the voice chosen under Me. Learning from files: "Find things to remember" on a file reads it once and files what it finds as suggestions under Me → Memory, each with the words it rests on; nothing is remembered until the owner accepts it. Still to do: voice in the Stream, file upload from the phone. | Use it from your phone over Tailscale/VPN |
| 3. Connectors (**in progress**) | Done: Obsidian vault, Trello, Google Calendar and Gmail, read-only, under Me → Connections; items pass the filter layer, are matched to each message by keyword, and sit behind the same privacy gate as memories; an on-demand brief. Sync runs in the server process every 15 minutes (no job queue yet). Gmail reads the last 14 days without Promotions and Social, not all mail yet. Learning from a source: each connection has a "Learn from this" switch, off by default; when on, up to 12 new or changed items a night are read for things worth remembering, and each finding is a suggestion the owner accepts or turns down. A finding must quote words that are really in the item, and is never less private than the item. Still to do: Apple Reminders (needs the iPhone build), older mail and attachments. | Morning brief built from real data |
| 4. Atlas + analysis (**in progress**) | Done: entities as their own table, linked to memories and connected items by name on the server; the Atlas lens on web and in the mobile app (pinch out from Presence to open it, pinch and drag to move around it); conversations scoped to an entity; an on-demand weekly review. The owner is the middle of the map ("Me"), joined to everything on it: a solid line where a memory names it, a dashed one where it is only found in a connected source. Names inside memories, and people seen more than once in mail or on the calendar, are added to the map on the server, without a model. Edges are co-mentions, not typed relationships. A nightly tidy-up of memory: the server finds memories about the same subject that repeat each other, old ones that could be said in fewer words, and pairs that disagree, and files each as a suggestion under Me → Memory; nothing changes until the owner accepts one, and an accepted one can be undone for a day. A model reads only sets of normal memories; a set holding a private one is suggested only when it says the same thing in nearly the same words, which is settled on the server. Search by meaning (OpenAI embeddings, on when `OPENAI_API_KEY` is set): normal memories and normal items each get a vector in Postgres (pgvector), made within a minute of a change; each message is embedded and what is close in meaning is mixed with the keyword hits. Private memories and items are never embedded and stay keyword-only, as agreed in 3.4. Still to do: a daily summary, a local embedding model so private items can be searched by meaning too. | Explore your memory map |
| 5. Proactive (**built**) | A scheduled morning brief and weekly review; reminders for cards coming due and events about to start; her own once-a-day look over the day (one model call, normal items only); quiet hours and a cap of 10 a day; browser notifications by Web Push (title only, encrypted). Write actions with confirmation: add a calendar event, add a Trello card, save a Gmail draft, send an email. She proposes in a reply, the owner sees exactly what will happen and confirms; each kind is off until allowed under Me → Connections. The scheduler runs in the server process once a minute (no job queue yet). Moved to Phase 6: notifications on the phone, which work through Web Push once the app is served over HTTPS. Not built: editing or deleting existing events and cards, replying in a thread, attachments. | It reminds you before you ask, and does what you confirm |
| 6. Harden (**in progress**) | Done: a Helm chart (`deploy/helm/nefertiti`) for the server, web app and Postgres, running as non-root with HTTPS ended at the owner's own proxy; a GitHub workflow that checks every change and publishes the two images and the chart to ghcr.io, each chart pinned to the images from its own commit; a Flux example (`examples/flux`) that follows those charts and rolls back a build that does not come up; a setup code so a stranger cannot claim a fresh server; the sign-in limit believes only the address the proxy added. Nightly encrypted backups of the database and files to a separate volume, each proved by a trial restore into a scratch database, the last 14 kept, with a restore command. Encryption at rest: the text of every memory and its earlier wordings, and the title and text of every private item, are stored encrypted (AES-256-GCM) with a key derived from `SECRETS_KEY`, and decrypted as they are read; private items stay findable through an index of keyed word hashes. Rows from before are encrypted at start, a first-time `SECRETS_KEY` is moved to, and a wrong key stops the server. Not covered: conversations, uploaded files, subjects and Atlas names, vectors. Still to do: copying backups off the storage box, passkeys, the local-model slot, and phone notifications (Web Push works once the app is on HTTPS; it needs trying on a phone). | Runs on the k8s cluster |

## 6. Open questions

1. **Voice.** Provider chosen: ElevenLabs. Still open: pick Nefertiti's voice by ear under Me, and decide whether ElevenLabs' default request logging is acceptable (zero retention is enterprise-only), since spoken replies can carry private memories you allowed. Note: browsers only allow the microphone on `localhost` or HTTPS, so voice from a phone on plain-HTTP Wi-Fi works in the mobile app but not in the phone's browser.
2. **Lens design.** Review the clickable prototype in `prototypes/lenses/` and decide what carries into production UI.
3. **Google.** Built with your own OAuth client (README, "Connecting Google"). Still open: whether to widen Gmail beyond the last 14 days, since the plan says all mail is ingested; that costs storage and sync time and puts more third-party text in front of the model.

Closed: Apple Notes is not a source. Quiet hours are 22:00-07:00.
