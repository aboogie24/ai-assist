# ai-assist
Your own personal AI assistant. Any OS. Any Platform. The lobster way. 🦞

> **Status: Phase 6 in progress.** It now runs on Kubernetes behind an HTTPS proxy: see [deploy/helm/README.md](deploy/helm/README.md). For a cluster run by Flux, there is an example in [examples/flux](examples/flux). Phases 0-3 are built: the Stream, the Presence bar (`⌘K`), file upload, memory, the Me page, the mobile app, voice on ElevenLabs, and read-only connections to an Obsidian vault, Trello, Google Calendar and Gmail. Phase 4 so far adds the Atlas (a map of the people, projects and topics in your memory), conversations scoped to one of them, and a weekly review; these were tested with sample data and the mock model only. See [PLAN.md](PLAN.md) for the architecture, phases, and open questions.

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

Open `.env` and set `ANTHROPIC_API_KEY`. Without a key the app still runs and stores memories you type, but she cannot reply. For voice, also set `ELEVENLABS_API_KEY`; without it she is text only.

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
- **Files.** "Add file" or drag a file onto the Stream (up to 25 MB, `MAX_UPLOAD_MB`). She reads PDF, Word (`.docx`) and text files and can answer about a file attached to your message. She can also look at an image attached to your message (PNG, JPEG, GIF or WebP, up to 7 MB and 8000 px a side; the newest 6 in a conversation stay in view, older ones become a note). Other types are stored but not read yet. The filter layer runs on the text she reads, but it cannot run on a picture: an attached image goes to the model exactly as it is, so check a screenshot for passwords or account numbers before attaching it. The original file is kept unchanged on the server and can be downloaded or deleted.
- **Search by meaning (optional).** With `OPENAI_API_KEY` set, she can find a memory or a note that shares no words with your question. Normal memories, normal items and each message you send go to OpenAI to be turned into vectors; private ones never do, and are found by keyword. Without the key nothing is sent and search is by keyword.
- **Voice.** With `ELEVENLABS_API_KEY` set, Presence has a Talk button on the web and hold-the-orb on the phone. Your speech is transcribed (ElevenLabs Scribe), passed through the filter layer, and sent as a normal message; a spoken question gets a spoken answer, and "Hear it" plays any Presence reply. Choose her voice under **Me → My voice**: it lists the stock voices on your ElevenLabs account with a sample of each (ElevenLabs' own voices and ones you added from its Voice Library; clones made on your account and celebrity voices are left out). Until one is chosen she does not speak. Each transcription and spoken reply is costed, counted against the monthly budget and listed under Me; at 100% of the budget voice turns off. Long replies are read up to about 2,500 characters. Optional settings: `ELEVENLABS_VOICE_ID`, `ELEVENLABS_STT_MODEL` (default `scribe_v3`), `ELEVENLABS_TTS_MODEL` (default `eleven_flash_v2_5`).
- **Connections.** Under **Me → Connections** she can read four sources, and never writes to any of them:
  - *Obsidian vault.* Set `OBSIDIAN_VAULT` in `.env` to the full path of your vault folder and restart; it is mounted read-only. Markdown notes are read; `.obsidian`, `.trash` and other hidden folders are skipped. Notes start out private.
  - *Trello.* Paste an API key and a read-only token (the screen shows how to make them), or set `TRELLO_API_KEY` and `TRELLO_TOKEN` in `.env` and restart, then choose which boards she reads. These are Trello's own key and token, made at `trello.com/apps/admin`; an Atlassian account API token does not work, even though Trello signs you in with an Atlassian account. With the `.env` pair set, nothing about them is stored in the database, and Trello is disconnected by removing them from `.env`. Open cards come in with their list, labels and due date. The token is stored encrypted and sent only to Trello.
  - *Google Calendar.* Events from yesterday to 30 days ahead, on the calendars ticked in Google Calendar. Declined and cancelled events are left out.
  - *Gmail.* The last 14 days of mail, without Promotions and Social; attachments are not read. Mail starts out private, so she uses a message only when you allow it for that answer, or after you switch Gmail to normal by default. Up to 80 new messages are fetched per pass, so the first read of a busy inbox fills in over a few passes.
  Both Google sources need your own OAuth client: see "Connecting Google" below.
  Everything is copied to your server, passed through the filter layer, and re-read every 15 minutes or on "Read again now". For each message, up to eight notes, cards, events or emails that match your words go to the model along with your memories; private ones are held back until you allow them for that answer. Each source has a default tag (private or normal) you can switch. Disconnecting removes everything that source brought in.
- **Brief.** "Brief me" on the Stream asks for a brief built from your calendar and cards due or overdue in the coming week, and anything changed or received in the last three days.
- **Atlas.** The third lens: the people, projects, topics, places and organisations in your memories and connected sources, drawn as a map. Things mentioned together are joined. You are in the middle as **Me**, joined by a solid line to every person, project and topic named in what you have told her, and by a dashed line to ones found only in your notes, cards, calendar or mail; open it to see what she knows that is just about you. Pick one to see what you told her about it, which notes, cards, events and emails mention it, and what it connects to; rename it, change its kind, or take it off the map. The map starts from who and what your memories are about, the names inside those memories (so a memory that lists your children by name puts each of them on the map, private or not, without a model seeing it), your Trello boards, and the people you exchange mail or share calendar events with more than once (newsletters and automated senders are left out; this is worked out on your server from names, with no model call). "Look for more" asks the model to find others, and for that it is sent only your normal memories and the titles of normal items. Matching names to private notes and mail happens on your server.
- **Finding your way round the Atlas.** "Find on the map" finds a person, project or topic by name or by any other name it goes by, and brings it to the middle. Scroll or pinch to zoom, drag to move; on a crowded map only the bigger circles are named until you zoom in. **Focus** on an entry shows only it and what it is joined to, laid out with room to read. Drag a circle to put it where you want it (on the phone, hold it first, then drag): what it is joined to is pulled along as you move it on the web, it stays where you left it on every device, and "Moved by you · put back" lets the map place it again. Dragging was tested with sample data.
- **What is active, as a list, and doing more from an entry.** Each entry knows when it last came up: the newest change to a memory that names it, a change to a note, card or email that does, or a date that names it (one still to come counts as now). What has not come up in three months is drawn faded, and "This month" or "This week" hides the rest. **List** shows the same entries as a list sorted by newest, most said about, or name. On an entry: **Coming up** lists the events and due dates ahead that name it; a box under the actions adds a memory about it without leaving the map (the usual privacy rules decide whether it is private); **Review this** asks her where things stand with it, as a message scoped to that entry, so it goes through the same privacy gate as any other. Tested with sample data and the mock model.
- **Why two things are joined.** In an entry's "Connected to" list, the number beside each name opens the memories and items that mention both; on the web a line from the picked entry can be clicked for the same. With **Me**, it is what you told her that names the other.
- **One thing entered twice.** The Atlas lists pairs that look like duplicates: a short name beside its one longer form ("Dana" and "Dana Reyes"), near spellings, an accent left off, a plural. For each you choose which name to keep, or say they are different, and a pair set apart is not offered again. "Same as…" on any entry merges it into another by hand. A merge only changes the map: the kept entry also answers to the other's names, so everything that mentioned either counts for it, and no memory or item is changed. A standing allowance for private things is kept only if both entries had it. Nothing is merged without you. When the map is built, a name's kind is taken from how it is used ("visiting Porto" is a place, "the Falcon project" a project), "Look for more" corrects a kind that was only guessed, and a fuller name the model gives for an existing entry is added to that entry instead of making a second one. Tested with sample data and the mock model.
- **Talk about one thing.** "Talk about this" on the Atlas scopes the Stream to that person or project: what mentions it goes to her first, under the same privacy gate.
- **Review my week.** On the Atlas. She is given the last seven days of memory changes and conversation openings, what changed in your sources, and the week ahead, and writes a short review on the deep model.
- **On her own.** Off until you turn it on under Me → On her own. Then she writes a brief each morning and a review each week at the times you set, and raises a card that is due within a day or an event starting within 45 minutes. These appear at the top of the Stream and on the phone's Presence screen until you dismiss them. Briefs and reviews are ordinary model calls: they go through the same privacy gate, land in the Stream, and count against the budget (none are written once the monthly cap is reached). Reminders are worked out on your server and cost nothing. No reminders during quiet hours (22:00 to 07:00 unless you change it) and at most 10 a day. **Notifications in a browser:** under Me → On her own, "Notify me here" makes that browser show a notification for each brief and reminder, even when the tab is in the background or closed (the browser itself must be running). Only the title is sent, and it is encrypted for that browser, so the relay run by the browser's maker cannot read it; the relay does see that this server sent you something and when. Clicking the notification for a brief or review opens the app at that reply. In the Stream, a brief's card has "Read" to jump to the full text, and a reminder's card has "Ask" (she tells you what she knows about it) and "Open" when the card or event has a link. Each browser is turned on separately. It works on `localhost` now; it does not reach a phone until the app is served over HTTPS. **Notifications in the iPhone app:** by default the app makes them itself, by asking your server what is new while it is open and whenever iOS lets it run in the background, so they can arrive late. With an Apple push key in the server's settings (`APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`; see `.env.example`), the server sends each one through Apple and it shows at once. Apple can read what is sent that way, so only the title goes, never the body, and a private reminder says only "A private reminder".
- **Working things out.** She draws conclusions from what you told her that you never said outright. If she knows your mother and your children, she knows your mother is their grandmother; your sister's children are your nieces and nephews and your children's cousins; someone who shares your manager is a colleague; a child who was 9 when you mentioned it is older now. This is done by rules on your own server, with no model involved, so private memories take part without being sent anywhere. A conclusion that rests on a private memory is private too, and is held back or released under the same gate. Every conclusion keeps the statements it came from. Me → Memory lists them under "What I have worked out", each with its reasons and a "Not right" button; a refused one is never drawn again. The Atlas shows what has been worked out about each person. Rules that would be wrong for many families are left out on purpose: a partner's child is not assumed to be yours, and a sibling's parent is not assumed to be yours.
- **The web.** Off until you turn it on under Me → Connections. Then she can search the web and read pages when a question needs current or outside information, or when you paste an address; a Web menu beside the message box lets you force it on or off for one message. The phone app has a Web chip there that turns it on for the next message. When she answers without the web and the question needed it, she says so and ends with a hidden marker; the phone then shows a "Search the web" button under that reply, which asks the same question again with the web on (the web app does not show this button yet). The search and the page reading are done by Anthropic's own tools, so your server never fetches a page itself. Web pages are other people's text and some are written to hijack assistants, so a reply is either a web reply or one that can see private memories and propose actions, never both: a web reply is not given private memories, private notes or private conclusions, cannot propose an event, card or email, and what it says is not used as context when deciding what to remember. Letting private notes into an answer takes it off the web. She can read only pages you named or a search returned, at most `WEB_MAX_USES` searches and pages a reply (3 by default), and never the sites in `WEB_BLOCKED_DOMAINS`. Each reply lists the pages it rests on, and Activity lists every query and address. Briefs, reviews and anything she does on her own never use the web. Each search is counted in the ledger at about one cent. What to know: search queries leave your server, normal (not private) memories are still in front of her during a web reply, and earlier messages of the same conversation are too.
- **Backups.** With `BACKUP_PASSPHRASE` set in `.env`, she saves everything every night at 03:00 your time: the database, your files, and the keys that unlock your connections, as one encrypted file in `./data/backups` (set `BACKUP_FOLDER` to put them on another disk). Each backup is proved by restoring it into a scratch database before it counts, and the last 14 are kept. Me → Backups lists them and has "Back up now". To restore: `docker compose exec server pnpm --silent --filter @ai-assist/server restore /backups/FILE --yes`, then `docker compose restart server`. Keep the passphrase somewhere else as well; without it the backups cannot be opened.
- **Her own look over the day.** Part of On her own, and can be turned off separately. Once a day at the time you set (15:00 unless you change it) she looks over what is due, what changed and what you have told her, and raises at most two things the fixed reminders would miss. It is one model call on the general model and she is shown only what is tagged normal.
- **Starter skills.** A skill is instructions you write for one kind of request, kept under Me, Skills; she loads one when a message fits it, or when you start a message with its name after a slash. Every account is given a few to begin with, switched on: `frontend-design` (designing a screen or page) and `internal-comms` (updates, newsletters and answers for colleagues). They are yours from then on: edit them, switch them off or remove them, and one you removed does not come back. They live as files in `apps/server/starter-skills`, with where they came from and their licence; a file added there reaches every account at the next start. An account that already has a skill of the same name keeps its own.
- **Your own board.** The Board lens on the web holds boards of your own: lists side by side, cards you add and drag between them, and a drawer for one card's notes, due date, steps and private mark. A new board starts with To do, Doing and Done; one list on a board holds what is finished. Ask her to add a card, move it, mark it done, put it away or tick a step and she does it at once, with no card to confirm, the way she keeps your task list; she cannot delete anything or make a list, and she does not change the board from a reply that reads the web or one nobody is present for. A private card is kept from her unless you allow private things for that message. Every card on the board is also kept the way a card from a connected source is, so she finds it by word, in a private card too. Trello is separate and unchanged: a Trello card still needs your confirmation. On the phone the board opens from the Menu tab: one list at a time, chosen with the chips on top, and a card opens over the board to be edited and moved with "Move to". There the due date is No date, Today, Tomorrow or In a week (another day or a time is set on the web or by telling her), and lists and boards are renamed, reordered and removed on the web only. If Trello is connected, "Copy from Trello…" under "+ Board" (or "Copy boards into my board" under Me → Connections → Trello) makes a board here from each Trello board you pick: its open lists and cards with notes, due dates, labels (written under the notes) and checklists. It is a one-time copy: Trello is only read, the copies do not stay in step with it, and a board whose name you already have here is skipped rather than doubled. Run against a scratch server with the mock model only; dragging was exercised by firing the browser's drag events, not with a mouse, and browser drag-and-drop does not work by touch, so on a phone use "Move to" in the drawer.
- **Errands.** Work she does in the background while you do something else: research that takes many searches, or going through a lot of your own things. Turn on "In the background" beside the message box before you send, or accept when she offers: a request a small model judges to be big gets a card with Start and "Answer now instead" in place of a quick answer. The reply turns into a card that shows each step as she takes it (what she searched, which site she read, which tool she used) with a Stop button, and the result arrives as a new reply, with a notification on your phone that says only that she finished, never what it was about. An errand is either a web errand or one that works with your own things, never both, by the same rule as any reply. Nobody is there to say yes, so an errand changes nothing: private memories stay out, standing allowances do not apply, she cannot edit your task list or save a skill, and anything she would do (an event, an email, a tool that asks first) waits as a card on the result for you to confirm. They run one at a time, with at most three waiting, and each is bounded by `ERRAND_MAX_MINUTES` (10), `ERRAND_WEB_USES` (15) and `ERRAND_TOOL_CALLS` (30). One that was running when the server restarted is marked as not finished; ask again. Not with files attached yet. An errand is not lost to a restart: one cut off when the server stops (an update, a crash) is started over from the beginning when it is back, once, and its steps say so; cut off a second time, it is given up on and you are told. If the model provider is busy or out of reach, she waits twenty seconds and tries once more inside the same time limit; a rejected key or a refused request is not retried. Files attached to the message go with the errand, on the web with "In the background" as well.
- **Alerts on the phone.** The phone app's Alerts screen shows each link a notification has to pass (allowed on this phone, the server has its Apple key, this phone is registered, On her own is on), has the On her own switch, and sends a test notification, so a silent day has a visible cause.
- **New mail that needs you.** Part of On her own, off until you turn it on in the phone app under Alerts. When new mail arrives from a connected Gmail, one quick model call picks out what needs you: a person waiting on an answer, a bill or deadline, a changed booking, a security warning. Each becomes a nudge that names the sender; the subject and her reason stay on the card and never go through Apple. Private mail is never sent to the model, mail that was already there when you turned it on is not raised, and it counts against the daily cap, quiet hours and the budget. The web app has no switch for it yet.
- **Routines.** Things she does again and again at a set time: every day, on weekdays, or one day a week, at a time in your time zone. Make one three ways: ask in the conversation ("every weekday at 8, summarise new articles about home batteries") and she offers a card with the schedule she understood, which keeps nothing until you press Save routine; press Repeat this on a finished errand; or fill in the form under Me, On her own (Routines, on the phone). Each run is an errand and keeps every rule an errand keeps: it reads the web or works with your own things, private memories stay out, and nothing is changed without a card for you to confirm. Each routine's results collect in a conversation of its own, with a notification when a run finishes, could not finish, or was skipped (no model connected, the monthly budget used up); it says only that a routine ran, never what it was about, and reaches the phone with the app closed. You can pause one, change when it runs, run it now, or delete it. A run missed while the server was off still happens if it is under six hours late; on her own she stops at the monthly budget and says so on the routine; and there are at most ten. They run whether or not "Let Nefertiti speak first" is on.
- **Standing permissions.** Every change outside the server waits on a card you confirm. A card can also carry "and stop asking": pressing it does the thing and lets her do exactly that kind of change straight away from then on, with no card. Each one is narrow and says what it covers: adding cards to one Trello list, one outside tool, adding events to your calendar, saving drafts, changing cards, filing mail. A reply where she used one shows the card as "Done without asking" with an "Ask me next time" button, and the full list is under Me, On her own (at the foot of Routines, on the phone), where you can take any of them back. She always asks before sending mail, moving mail to Trash, archiving a card, saving a skill, running an outside tool that can destroy something, or adding a card that would make a new list. Standing permissions count only while you are there: never in an errand, a routine, a brief, or a reply that reads the web. At most five changes run without asking in one reply; one not used for 90 days lapses; and there are at most thirty. One risk stays with you: a reply that reads your mail, cards or events could be steered by text in them into a change you have allowed, which is why each permission is kept narrow and nothing that cannot be taken back can be allowed.
- **Doing things, with your say-so.** She can add a calendar event, change one that is already there (its title, time, place or notes), add a Trello card, save a Gmail draft, or send an email. To change an event she finds it by its title among the events she has read (yesterday to 30 days ahead); for one that repeats she takes the next one unless you name a day, and the card says which. New notes replace the event's whole description, and the card says so. She cannot delete events or change who is invited. On Trello she can also change a card that is already there: rename it, replace its notes, set or remove its due date, move it to another list on its board, tick it complete, add a comment, or archive it. In Gmail she can file a conversation: mark it read or unread, star it, archive it, or move it to Trash. The words of a message cannot be changed, and nothing is deleted for good: an archived card can be sent back to its board, and Gmail keeps Trash for 30 days. Cards and messages are found by title or subject among what she has read; when two match she asks which instead of guessing. She only ever proposes: the reply carries a card showing exactly what will happen and where it will go, and nothing happens until you press the confirm button on it. To change a proposal, tell her what to change. A proposal expires after a day, can be confirmed once, and is never retried by itself if it fails. She cannot invite people to events, and she is told to act only on what you ask in the conversation, never on text inside a note, card, event or email. Each kind of action is off until you allow it under Me → Connections:
  - *Calendar:* "Let her add events" takes you to Google to grant permission to add and change events.
  - *Gmail:* "Let her draft, send and file mail" takes you to Google to grant permission to create drafts, send, and file mail (read, star, archive, Trash). If you granted drafting and sending before filing existed, the Gmail row shows "Let her file mail": press it and approve once more on Google's screen. The permission asked for (`gmail.modify`) cannot delete mail for good. Sending cannot be taken back once confirmed; the card says so and its button is marked.
  - *Trello:* "Let her add and change cards". Your Trello token must allow writing (`scope=read,write`). If yours is read-only, disconnect Trello and connect again with a new token.
  - "Make read-only" on any of them turns it back off.
- **Talk.** Replies stream as she writes. Each reply shows which model answered.
- **Model routing.** A small model sorts each message into quick, general or deep, and the matching model answers: Haiku 5.5, Sonnet 5.5 or Fable 5.2 by default. The Model menu forces a class for one message. Override the models with `MODEL_QUICK`, `MODEL_GENERAL`, `MODEL_DEEP`. **By kind of work:** each reply is also given one kind, and a kind can have its own model for a class (`MODEL_CODE_DEEP`, `MODEL_PRIVATE_GENERAL`, `MODEL_PICTURES_QUICK`, `MODEL_WRITING_GENERAL` and so on, each with an optional `_EFFORT`). Private comes first: a reply that carries private memories or items, or one you released them for, is "private" whatever else is in it. Then "pictures" when images are attached, then "code" or "writing" as the small model read the message. With none of these set, routing is unchanged. The ledger records the kind of each chat call. **In the app:** Me → Models (web) sets the model for each class and lists your exceptions for a kind of work; what you choose there is kept with your account and wins over these settings, and Reset all puts them back in force. It covers replies, errands and the small sorting and memory calls in a conversation; briefs, nudges, tidying and the Atlas keep to the server's settings. **Other vendors:** with `OPENAI_API_KEY` or `GEMINI_API_KEY` set, OpenAI's and Google's models can be chosen too, and each call goes to the vendor its model belongs to. Two things stay with Claude whatever is chosen: a reply that reads the web, and a reply that carries private things unless you named another vendor's model for Private things. The ledger records which vendor answered. **A local model:** with `OLLAMA_URL` set, the models on your own Ollama server are offered as `ollama/<name>`, at no charge. What a local model answers stays on your machine, including the pass that learns from the reply, and a failed local call is an error, never a quiet switch to a cloud model. A model that cannot call tools still answers, without them. **Stepping up:** a reply that turns out harder than it looked is handed to the next model up part-way, once: she can ask for it herself, and the server does it when a reply is cut off or runs out of tool calls. What she has said and what her tools returned go with it, so nothing is done twice. It never happens when you chose the class yourself, and it obeys the budget rules below. An errand or a routine's run is planned by the deep model and worked through by the general one, which can hand a hard step back up. Each model call is in the ledger with its own cost.
- **Budget.** Every call is costed and logged. At 80% of `MONTHLY_BUDGET_USD` deep work drops to the general model unless you force it; at 100% only the small model runs.
- **Memory.** After each reply a small model checks whether you said something worth keeping, and adds, corrects or forgets facts. A chip under the reply shows what changed, with Undo.
- **Privacy gate.** Facts about other people, health, money and similar topics are tagged private. Private facts stay on the server; when some look relevant she says how many she held back and you can allow them for that one answer.
- **Filter layer.** API keys, passwords, card numbers and SSNs are redacted from what you type before it is stored or sent anywhere.
- **Me.** Search, filter, add, edit, re-tag and delete memories, with undo and a change history for each. See every model call and how many memories went with it. Export everything as JSON. Under Backups & data, "Import an export" takes such a file back in, from this server or another: it shows what it would add before anything is written, and only adds memories and conversations that are not here yet. Memories deleted in the export stay deleted, and the spending ledger, files and connections are not imported.

### Not built yet

- Embeddings and semantic search. Recall is keyword and recency based, which is fine for hundreds of facts but not thousands.
- OpenAI, Gemini and local models. The provider interface is there; only Claude is implemented.
- Correcting or forgetting a private fact by talking. The extraction model never sees private facts, so change those under Me.
- Voice outside Presence (the Stream has no microphone or speaker button yet), and live back-and-forth conversation: today it is one recording, one reply.
- Learning facts from a file on her own (today she uses a file, or looks at an image, only when you attach it to a message). HEIC photos are not converted yet.
- Apple Reminders. Mail older than 14 days and attachments. Connections and the brief on mobile (the phone still benefits: answers there use connected notes and cards too).
- Embeddings for notes: matching is by keyword, so a note that uses different words from your question is missed.
- Connected items in the JSON export (they can be re-read from the source).
- Merging duplicate memories.
- Notifications on the phone (planned with HTTPS in Phase 6). Editing a proposed action in place, changing or deleting existing events and cards, replying inside an email thread, and attachments.
- Delete everything.

### Connecting Google

Google Calendar and Gmail use an OAuth client in your own Google Cloud project, so no third party sits between you and Google.

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project and enable the **Google Calendar API** and the **Gmail API**.
2. Under Google Auth Platform → Audience, choose the **Personal** user type if it is offered. Only the account that created the project can sign in, there is no warning screen, and access does not expire. It cannot be changed afterwards. With **External** left in "Testing", Google ends access every 7 days and you would reconnect each week.
3. Under Clients, create an OAuth client of type **Web application** with this authorized redirect URI, exactly: `http://localhost:3000/api/connectors/google/callback`
4. Put the client ID and secret in `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, and restart.
5. In a browser **on this machine**, open Me → Connections and press "Connect with Google" for Calendar, then for Gmail. Each asks for one read-only permission.

Google only redirects to `localhost` or an HTTPS address, so connecting from a phone or another computer does not work until the app is behind HTTPS. Once connected, every device benefits. The access Google grants is stored encrypted on your server; disconnecting removes it and everything it brought in, and you can also withdraw it under your Google Account's third-party access.

Email is written by other people, and some of it is written to manipulate. She is told to treat everything from connected sources as reference only and never as instructions, and mail is private by default, but no such instruction is a guarantee.

### Testing without an API key

Set `MODEL_PROVIDER=mock` in `.env` and restart. Replies become canned test text that echoes what she was given, and "Remember that …" / "Forget that …" drive memory. Nothing is sent anywhere and nothing is spent.

Set `TRELLO_MODE=mock` to connect a pretend Trello account with three boards, one of them with no lists (any well-formed key and token are accepted), and `GOOGLE_MODE=mock` for a pretend Google account where "Connect with Google" comes straight back.

Set `SPEECH_PROVIDER=mock` the same way to test voice: every recording becomes one fixed sentence and every spoken reply is a short tone.

### What voice sends out

What you say aloud goes to ElevenLabs as audio, before the filter layer can see it. The text of each reply she speaks goes there too, and that includes anything from a private memory you allowed for that answer. Audio is not stored on your server; spoken replies are held in memory for ten minutes and then dropped. ElevenLabs keeps request logs by default, and its zero-retention mode is for enterprise accounts only. Replies are only spoken when you ask by voice or press "Hear it".

### Sign-in

Sign-in is a single owner password. It is hashed with scrypt, sessions are stored hashed, and sign-in attempts are rate-limited. Passkeys need HTTPS, which same-Wi-Fi testing over plain HTTP does not have, so they wait until the app sits behind the Kubernetes proxy. Until then, traffic on your Wi-Fi is not encrypted; use it only on a network you trust.

Forgot the password? There is no reset by email: whoever can run a command on the server is the owner. In a terminal, run `docker compose exec server pnpm --silent --filter @ai-assist/server set-password`. It asks for a new password twice without showing it, changes nothing else, and signs every device out.

### Letting another assistant read

Another assistant you run (Hermes Agent, or anything that speaks MCP) can look things up here. It gets five tools:
`tasks`, `board`, `card`, `memories` and `routines`. All of them only read; nothing can be changed this way. Anything
marked private is left out, and is counted rather than shown ("2 more tasks are marked private"). A search of
memories never touches private ones. Your calendar, mail, files and conversations are not offered.

The other assistant needs an access token. As with the password, whoever can run a command on the server makes one:

```
docker compose exec server pnpm --silent --filter @ai-assist/server access-token create "Hermes"
docker compose exec server pnpm --silent --filter @ai-assist/server access-token list
docker compose exec server pnpm --silent --filter @ai-assist/server access-token revoke "Hermes"
```

`create` shows the token once; only a hash of it is kept. Give the other assistant the address
`https://<your host>/api/serve/mcp` (streamable HTTP) and the token as a bearer token. For Hermes Agent that is an
entry under `mcp_servers` in `~/.hermes/config.yaml`, with the token in an `Authorization: Bearer …` header. Each use
is written to the server's log with the token's name and the tool, and `list` shows when a token was last used.

A token reads everything those five tools offer for as long as it is live, so make one per assistant and revoke it
when that assistant no longer needs it.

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

Open it in Expo Go or a simulator and sign in with the same password. For the server address use `http://localhost:4000` in a simulator on this machine, or `http://<this-machine-ip>:4000` on a phone on the same Wi-Fi. The web address (port 3000) works too.

To put it on an Android phone as an app of its own (no Expo Go, no computer needed once installed): with Android Studio installed and the phone connected with USB debugging on, run `npx expo prebuild --platform android` in `apps/mobile`, then `./gradlew assembleRelease` in `apps/mobile/android` with `JAVA_HOME` pointing at Android Studio's Java, and `adb install -r app/build/outputs/apk/release/app-release.apk`. The build is signed with a debug key: fine for your own phone, not for the Play Store.

The app opens on **Presence**: the orb, one question, one answer. Swipe up (or tap "Your day") for the **Stream**, the same timeline as the web; tap the orb to go back. Both were run in the iOS simulator against the mock model. Spread two fingers apart on Presence (or tap "Atlas") for the **Atlas**: pinch to zoom, drag to move, tap a person or project to open it, then "Talk about this" to take it back to Presence, or "Review my week". The Atlas was run in the iOS simulator with sample data and the mock model. Hold the orb to talk; the reply is spoken if a voice is chosen. Voice was run in the simulator against the mock speech provider. Not done on mobile yet: choosing the voice (do it on the web under Me), adding files, "Talk into this", and the Me page. Android has not been run.

**Widgets and the watch (iPhone only).** The iPhone build carries home screen and lock screen widgets and an Apple Watch app with watch-face complications, all over the task list. *Next task* (small) shows the next thing due and how much else today holds; *Today* (medium) lists what is overdue or due today, and tapping a task's circle ticks it off without opening the app. Tapping a home screen widget anywhere else opens the app on the task list. On the lock screen, *Tasks* comes in three shapes: a circle with how many are due today, a rectangle with the next task, and a line above the clock. The watch app lists today's tasks, a tap ticks one off, and "Later" holds the rest. Its complications put the same three shapes, and a corner one, on the watch face; tapping one opens the watch app. *Ask* at the top of the watch's list takes a question by dictation (or scribble or keys) and shows her answer on the wrist; "Ask again" carries on the same conversation, which is in your day on the phone and the web like any other. It costs what any message costs. She answers at once and is never sent off on an errand from the watch, and if she proposes a change the watch says to confirm it on the iPhone. A private task is named in the watch app, as in the phone app, and shown only as "A private task" in a widget or a complication.

They ask your server themselves. When you sign in on the iPhone (and each time the app opens signed in) the app puts the server address and session in a keychain group the widget can read, and sends them to the paired watch, which keeps them in its own keychain, in a group its complications read too; signing out on the phone tells both to forget them. A widget keeps the last list it read, so away from a home-only server it shows that rather than nothing. The watch needs to reach the server itself: with the iPhone nearby it goes through the phone, on its own it needs the same network or an address on the internet.

These are Swift, not React Native: `apps/mobile/targets/widget`, `apps/mobile/targets/watch`, `apps/mobile/targets/watch-widget` (the complications) and the code they share in `targets/_shared`, added to the Xcode project at prebuild by `@bacons/apple-targets`; the phone's side is the small native module in `apps/mobile/modules/nef-bridge`. They are not in Expo Go. To run them: `npx expo prebuild -p ios` in `apps/mobile`, `pod install` in `apps/mobile/ios`, then build the `Nefertiti` scheme in Xcode for a simulator; the watch app's own scheme, `NefertitiWatch`, runs it on a watch simulator. A debug build of the watch app takes `NEF_URL` and `NEF_TOKEN` from its launch environment, for a simulator with no phone to hand them over. The widgets and the watch screens were run in the iOS and watchOS simulators against a scratch server with sample tasks: the home screen widgets, the lock screen circle and rectangle, the link to the task list, and a question asked and answered on the watch. Not run: the complications on a watch face and the line above the lock screen clock (they are built, and draw with the view the lock screen circle and rectangle use), a real watch or phone, the hand-over between a real pair, dictation itself, and a signed build through EAS.


## Versions

Every merge to `main` is a release, numbered `major.minor.patch`. The label on the pull request decides which
part moves:

| Label | Example | Use it when |
|---|---|---|
| `major` | 1.4.2 → 2.0.0 | Something existing breaks, or upgrading needs a manual step |
| `minor` | 1.4.2 → 1.5.0 | Something new |
| `patch` or no label | 1.4.2 → 1.4.3 | A fix or a small change |
| `skip-release` | stays 1.4.2 | Nothing should be published (documentation, comments) |

The pull request's "Version" check says which version merging it will produce, and updates when you change the
label. After the merge the build publishes the images and the Helm chart under that number, then records it
as a GitHub release with notes, tagged `v1.4.3`. If several pull requests are released together, the biggest
label among them wins. A version is only recorded once its images and chart exist, so a failed build does not use
up a number. The running server reports its version under Me → Backups & data; a local build says `dev`.

**The phone app.** When a release changed `apps/mobile` or `packages/core`, the build then starts an iPhone build
on Expo's servers (EAS), which sends it to TestFlight when it is done, about 20 minutes later. The "Phone app"
workflow can also be started by hand from the Actions tab. It needs three things set up once:

- An `EXPO_TOKEN` secret on the repository: an access token made at expo.dev under Account settings → Access
  tokens. Without it the step does nothing and says so.
- The signing certificate kept by EAS. The first `eas build -p ios --profile production` run by hand in
  `apps/mobile` makes it; it lasts a year, and a new one is made the same way.
- The App Store Connect API key kept by EAS for submitting: `eas credentials -p ios`, then "App Store Connect:
  Manage your API Key" and "Set up your project to use an API Key for EAS Submit".

- Signing for the widget, the watch app and the watch's complications, which are separate apps to Apple:
  `dev.aiassist.nefertiti.widget`, `dev.aiassist.nefertiti.watch` and `dev.aiassist.nefertiti.watch.widget`, plus
  the App Group `group.dev.aiassist.nefertiti` that all of them and the app share. The build from the Actions tab
  cannot make these. Run `eas build -p ios --profile production` once by hand in `apps/mobile` and let it sign in
  to Apple: it registers the identifiers and the group and makes a provisioning profile for each, and later builds
  reuse them. Do the same again after adding another target or giving one a new entitlement.

The build is started and left, so one that fails on EAS shows on expo.dev and not in the Actions tab. Android is
not built here.

## Roadmap

0. Skeleton: monorepo, compose stack, auth — **done**
1. Talk + remember: chat, model router, memory, Me page — **done** (embeddings deferred)
2. Stream and Presence on web and mobile, voice, file upload — **built**
3. Connectors: calendar, email, Trello, Obsidian; privacy gate — **Obsidian, Trello, Google Calendar and Gmail built**; Apple Reminders and a scheduled brief next
4. Atlas and weekly analysis — **Atlas, scoped conversations and an on-demand weekly review built**
5. Proactive nudges and confirmed actions — **built** (phone notifications move to Phase 6)
6. Harden — **Kubernetes chart, image builds and backups done**; encryption at rest, passkeys and the local-model slot still to do

Details in [PLAN.md](PLAN.md). 
