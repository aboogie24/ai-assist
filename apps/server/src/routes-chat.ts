import { ALLOWANCE_LIMITS, ChatInput, STEP_UP_TEXT, type ChatEvent } from '@ai-assist/core';
import { decide, describeProviderError, inForce, pickKind, readerFor, settle, stepUp, type ChatTurn, type ImagePart, type StreamResult, type TaskClass, type TaskKind, type ToolAnswer } from '@ai-assist/router';
import { and, asc, desc, eq, gt, inArray, isNull, sql as dsql } from 'drizzle-orm';
import { errandBlock, OFFER_TEXT, stepText } from './errands.ts';
import { OFFER_TEXT as ROUTINE_OFFER, type RoutineAsk } from './routines.ts';
import type { FastifyInstance } from 'fastify';
import { standingFor, type Standing } from './allowances.ts';
import { actionsPrompt, claimsCard, extractProposals, NO_CARD_NOTE, proposalNote, withoutProposal, type ActionKind, type ActionPayload } from './actions.ts';
import { itemsBlock, namedPlaces, ROSTER_LIMIT, rosterBlock, searchTerms, SourceError } from './connectors.ts';
import { guessKind, isAboutOwner, standingAllowance, topicsNamed, WEEK_INSTRUCTIONS } from './atlas.ts';
import { actions, connectors, conversations, entities, errands, factHistory, facts, items, messages, routines, users } from './db/schema.ts';
import { isTimezone } from './proactive.ts';
import { createFileStore, fileBlock, imageBudget, MAX_PROMPT_FILE_TEXT, pickImages, picturesBlock } from './files.ts';
import { HttpError, type Ctx, type ReplySpeech } from './http.ts';
import { classifySystem, Classification, EXTRACT_SYSTEM, Extraction, extractionPrompt, redact, relevance, selectFacts, tokens } from './memory.ts';
import { persona, inferenceBlock, memoryBlock, sourcesBlock } from './persona.ts';
import { addEntity, entityScope } from './routes-atlas.ts';
import { closeInMeaning } from './routes-embed.ts';
import { fuse } from './embed.ts';
import { blindTerms } from './atrest.ts';
import { filesByIds } from './routes-stream.ts';
import { activeFacts, applyExtraction, inferencesFor, logCall, monthSpendUsd, toMessages } from './store.ts';
import { forcedSkillBlock } from './skills.ts';
import { handover, HANDOVER_SYSTEM, joinText, joinWeb, PLAN_SYSTEM, planBlock, reasonOf, STEP_UP_TOOL, whyStepUp, withHandover, type MadeCall } from './stepup.ts';
import { blockedDomains, hasUrl, readWebAsk, webBlock, webIdleBlock, webTurn, withoutWebAsk } from './web.ts';

const HISTORY_LIMIT = 40;
/** How many notes and cards can go with one ordinary message, and with a brief. */
const ITEM_LIMIT = 8;
const BRIEF_DUE_LIMIT = 30;
const BRIEF_RECENT_LIMIT = 10;

export function chatRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;
  const fileStore = createFileStore(env.filesDir);

  app.get('/conversations', async (req) => {
    const user = await ctx.requireUser(req);
    const rows = await db.select().from(conversations).where(eq(conversations.userId, user.id)).orderBy(desc(conversations.updatedAt)).limit(200);
    return rows.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt.toISOString() }));
  });

  app.get<{ Params: { id: string } }>('/conversations/:id/messages', async (req) => {
    const user = await ctx.requireUser(req);
    const [conv] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, req.params.id), eq(conversations.userId, user.id)))
      .limit(1);
    if (!conv) throw new HttpError(404, 'not_found', 'No such conversation.');
    const rows = await db.select().from(messages).where(eq(messages.conversationId, conv.id)).orderBy(asc(messages.createdAt));
    return toMessages(db, user.id, rows);
  });

  app.post('/chat', async (req, reply) => {
    const user = await ctx.requireUser(req);
    const input = ChatInput.parse(req.body);
    const provider = ctx.provider;
    if (!provider) {
      throw new HttpError(503, 'no_model', 'No model is connected yet. Add ANTHROPIC_API_KEY to .env and restart the server.');
    }

    // ----- an errand: the server's own runner asking for the answer to a message the owner already sent -----
    // The runner hands over each run exactly once, so a client that names an errand here gets nothing.
    const run = input.errand ? (ctx.errands?.claim(input.errand, user.id) ?? null) : null;
    if (input.errand && !run) throw new HttpError(403, 'not_allowed', 'Only the server itself starts an errand this way.');
    // Nobody is there while an errand runs: no standing allowances, and nothing of hers is changed.
    const unattended = Boolean(run);

    // ----- work out the conversation and the message being answered -----
    let conversationId = run ? run.conversationId : input.conversationId;
    let userMessageId: string | null = null;
    const isRetry = Boolean(input.retryOf);

    if (run) {
      // Nothing to store: the message is already in the conversation.
    } else if (input.retryOf) {
      const [target] = await db
        .select({ m: messages })
        .from(messages)
        .innerJoin(conversations, eq(conversations.id, messages.conversationId))
        .where(and(eq(messages.id, input.retryOf), eq(conversations.userId, user.id), eq(messages.role, 'assistant')))
        .limit(1);
      if (!target) throw new HttpError(404, 'not_found', 'That reply no longer exists.');
      conversationId = target.m.conversationId;
      const [last] = await db.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(desc(messages.createdAt)).limit(1);
      if (last?.id !== target.m.id) throw new HttpError(409, 'not_latest', 'Only the latest reply can be regenerated.');
      const [working] = await db.select({ id: errands.id }).from(errands).where(and(eq(errands.messageId, target.m.id), inArray(errands.status, ['queued', 'running']))).limit(1);
      if (working) throw new HttpError(409, 'errand_running', 'I am still working on that one. Stop it first if you want a different answer.');
      // A routine that reply offered and the owner did not save goes with it.
      await db.delete(routines).where(and(eq(routines.messageId, target.m.id), eq(routines.status, 'offered')));
      await db.delete(messages).where(eq(messages.id, target.m.id));
    } else {
      // The filter layer runs before anything is stored or sent to a model.
      const text = redact(input.text!);
      const attached = await filesByIds(db, user.id, input.fileIds ?? []);
      if (attached.length !== (input.fileIds?.length ?? 0)) throw new HttpError(404, 'not_found', 'One of those files no longer exists.');
      if (conversationId) {
        const [conv] = await db
          .select()
          .from(conversations)
          .where(and(eq(conversations.id, conversationId), eq(conversations.userId, user.id)))
          .limit(1);
        if (!conv) throw new HttpError(404, 'not_found', 'No such conversation.');
      } else {
        const title = text.replace(/\s+/g, ' ').slice(0, 60);
        const [conv] = await db.insert(conversations).values({ userId: user.id, title }).returning();
        conversationId = conv!.id;
      }
      const [saved] = await db
        .insert(messages)
        .values({ conversationId, role: 'user', content: text, fileIds: attached.map((f) => f.id) })
        .returning();
      userMessageId = saved!.id;
    }

    // An errand answers the message that asked for it, as the conversation stood then: whatever was said since is not part of it.
    const upTo = run ? dsql`${messages.createdAt} <= (select created_at from messages where id = ${run.requestMessageId})` : undefined;
    const recent = (await db.select().from(messages).where(and(eq(messages.conversationId, conversationId!), upTo)).orderBy(desc(messages.createdAt)).limit(HISTORY_LIMIT)).reverse();
    while (recent[0]?.role === 'assistant') recent.shift();
    const lastUser = recent[recent.length - 1];
    if (!lastUser || lastUser.role !== 'user') throw new HttpError(409, 'nothing_to_answer', 'There is no message to answer.');

    // ----- route: classify, then let the budget have its say -----
    // The owner's own model choices under Me, laid over the server's settings.
    const inUse = inForce(env.models, env.routes, user.modelChoices);
    // A week's review is the kind of thinking the deep model is for; the budget rules still apply.
    const forced = input.taskClass && input.taskClass !== 'auto' ? input.taskClass : input.review ? 'deep' : null;
    const spent = await monthSpendUsd(db, user.id);
    let wanted: TaskClass = forced ?? 'general';
    // ----- the web: is this a question for it? The owner's own choice, or an address in the message, settles it without asking. -----
    const scheduled = Boolean(input.brief || input.review);
    const budgetSpent = env.monthlyBudgetUsd > 0 && spent >= env.monthlyBudgetUsd;
    const pasted = hasUrl(lastUser.content);
    const askWeb = user.webAccess && input.web === undefined && !pasted && !scheduled && !input.allowPrivate;
    let suggested = false;
    let big = false;
    let routine: RoutineAsk | null = null;
    let saidKind: TaskKind | null = null;
    if ((!forced || askWeb) && !budgetSpent) {
      try {
        const quick = inUse.models.quick;
        const result = await provider.json({
          purpose: 'classify',
          model: quick.model,
          effort: quick.effort,
          // Told which outside tools are on, so a question one of them answers is not sent to the web instead.
          system: classifySystem(askWeb && ctx.tools ? await ctx.tools.summary(user.id) : []),
          // A routing decision only needs the opening of a long message.
          prompt: lastUser.content.slice(0, 4000),
          schema: Classification,
        });
        await logCall(db, { userId: user.id, purpose: 'classify', provider: result.provider ?? provider.name, model: result.model, taskClass: 'quick', usage: result.usage });
        if (result.value && !forced) wanted = result.value.taskClass;
        if (result.value && askWeb) suggested = result.value.web;
        big = Boolean(result.value?.big);
        saidKind = result.value?.kind ?? null;
        routine = result.value?.routine ?? null;
      } catch (err) {
        req.log.warn({ err }, 'classification failed; using the general model');
      }
    }
    const decision = decide({ wanted, forced: Boolean(forced), spentUsd: spent, monthlyBudgetUsd: env.monthlyBudgetUsd });
    // An errand: the deep model writes the plan and the general one works through it, where the budget allows deep work at all.
    const planned = Boolean(run) && !forced && decide({ wanted: 'deep', forced: false, spentUsd: spent, monthlyBudgetUsd: env.monthlyBudgetUsd }).taskClass === 'deep';
    const startClass: TaskClass = planned && decision.taskClass === 'deep' ? 'general' : decision.taskClass;
    const choice = inUse.models[startClass];
    // The class one up from where this reply starts, if it may be handed there part-way. See stepup.ts.
    const higher = stepUp({ from: startClass, forced: Boolean(forced), already: false, spentUsd: spent, monthlyBudgetUsd: env.monthlyBudgetUsd });
    const web = webTurn({ enabled: user.webAccess, asked: input.web, suggested, hasUrl: pasted, allowPrivate: Boolean(input.allowPrivate), scheduled, budgetSpent });
    run?.began(web.on);

    // ----- something to do on a schedule: offer to keep it as a routine -----
    // Decided from the owner's own words alone, and it saves nothing: the reply is fixed text with a card, and the
    // routine exists only once they press Save. The same exclusions as an offered errand.
    const offerable = !run && !isRetry && !input.direct && !scheduled && !input.allowPrivate && !input.speak && !input.entityId && lastUser.fileIds.length === 0;
    if (routine && ctx.errands && offerable) {
      const [offered] = await db.insert(messages).values({ conversationId: conversationId!, role: 'assistant', content: ROUTINE_OFFER }).returning();
      await db.insert(routines).values({
        userId: user.id,
        text: redact(routine.task.trim().replace(/^./, (c) => c.toUpperCase())),
        cadence: routine.cadence,
        weekday: routine.cadence === 'weekly' ? (routine.weekday ?? 1) : null,
        at: routine.at,
        // Their own choice about the web if they made one, else what the router thought this needs.
        web: input.web ?? (askWeb ? suggested : null),
        status: 'offered',
        messageId: offered!.id,
      });
      await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId!));
      const events: ChatEvent[] = [
        { type: 'meta', conversationId: conversationId!, userMessageId, taskClass: startClass, model: choice.model, withheldPrivate: 0, withheldTopics: [], notice: null, web: false },
        { type: 'delta', text: ROUTINE_OFFER },
        { type: 'done', message: (await toMessages(db, user.id, [offered!]))[0]!, costUsd: 0 },
      ];
      reply.hijack();
      reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' });
      for (const event of events) reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      reply.raw.end();
      return;
    }

    // ----- a big job: offer to work on it in the background instead of answering thinly now -----
    // Decided from the owner's own words alone, before any page or tool has been read, and it starts nothing:
    // the reply is fixed text with a card. Not for a spoken question or one they released private notes for. Files that came with the question go with the errand.
    if (big && ctx.errands && !run && !isRetry && !input.direct && !scheduled && !input.allowPrivate && !input.speak && !input.entityId) {
      const [offered] = await db.insert(messages).values({ conversationId: conversationId!, role: 'assistant', content: OFFER_TEXT }).returning();
      await ctx.errands.offer({ userId: user.id, conversationId: conversationId!, requestMessageId: lastUser.id, messageId: offered!.id, webAsked: input.web ?? null });
      await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId!));
      const events: ChatEvent[] = [
        { type: 'meta', conversationId: conversationId!, userMessageId, taskClass: startClass, model: choice.model, withheldPrivate: 0, withheldTopics: [], notice: null, web: false },
        { type: 'delta', text: OFFER_TEXT },
        { type: 'done', message: (await toMessages(db, user.id, [offered!]))[0]!, costUsd: 0 },
      ];
      reply.hijack();
      reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' });
      for (const event of events) reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      reply.raw.end();
      return;
    }

    // ----- memory: choose what she is told, holding back private facts unless approved -----
    const all = await activeFacts(db, user.id);
    const recentText = recent.slice(-3).map((m) => m.content).join('\n');
    // Standing allowances: private things that name a person or topic the owner allowed for good pass the gate
    // without being asked for. Matched here against the text as it is now, not against stored links, so a memory
    // learned a minute ago is covered. Not in a scheduled reply or one that reads the web: nothing private goes there.
    const loadTopics = () => db.select({ id: entities.id, name: entities.name, aliases: entities.aliases, alwaysAllow: entities.alwaysAllow }).from(entities).where(and(eq(entities.userId, user.id), eq(entities.hidden, false)));
    let topics = await loadTopics();
    const standing = standingAllowance(topics, !scheduled && !web.on && !unattended);
    const once = Boolean(input.allowPrivate);
    const factText = (f: { subject: string; text: string }) => `${f.subject}\n${f.text}`;
    const itemText = (i: { title: string; place: string; text?: string }) => `${i.title}\n${i.place}\n${i.text ?? ''}`;
    const mayFact = (f: { sensitivity: string; subject: string; text: string }) => f.sensitivity === 'normal' || once || standing(factText(f));
    const mayItem = (i: { sensitivity: string; title: string; place: string; text?: string }) => i.sensitivity === 'normal' || once || standing(itemText(i));
    const openFacts = new Set(all.filter((f) => f.sensitivity === 'private' && standing(factText(f))).map((f) => f.id));
    // Search by meaning, when it is set up: what is close to this message among normal memories and normal items.
    // The message is sent to the embeddings service for this, so not for a scheduled reply nobody typed.
    const meant = ctx.embedder && !scheduled ? await closeInMeaning(db, ctx.embedder, user.id, lastUser.content, ITEM_LIMIT * 2, (err) => req.log.warn({ err }, 'search by meaning failed; using keywords')) : { boost: new Map<string, number>(), itemIds: [] };
    const picked = selectFacts(all, recentText, once, 150, openFacts, meant.boost);
    let sentFacts = picked.send;
    let withheld = picked.withheld;

    // ----- inference: what follows from the memories, worked out here on the server -----
    // A conclusion is private if anything it rests on is private, and is held back or released exactly like a memory.
    // The reasons are searched too, so asking about "grandmother" finds a conclusion built from "mother" and "children".
    const worked = await inferencesFor(db, user.id, user.name, all);
    const conclusions = selectFacts(
      worked.inferred.map((i) => ({ id: i.key, subject: 'You', text: `${i.text} ${i.because.join('. ')}`, sensitivity: i.sensitivity, updatedAt: i.updatedAt, said: i.text, because: i.because })),
      recentText,
      Boolean(input.allowPrivate),
      12,
    );
    const sentConclusions = conclusions.send;
    const heldConclusions = conclusions.withheld.length;

    // ----- Atlas: a conversation scoped to one person, project or topic puts what mentions it first -----
    const scope = input.entityId ? await entityScope(db, user.id, input.entityId) : null;
    if (input.entityId && !scope) throw new HttpError(404, 'not_found', 'That is no longer on the map.');
    if (scope) {
      const about = all.filter((f) => scope.factIds.has(f.id));
      const first = about.filter(mayFact);
      const ids = new Set(first.map((f) => f.id));
      sentFacts = [...first, ...sentFacts.filter((f) => !ids.has(f.id))].slice(0, 150);
      const held = new Set(withheld.map((f) => f.id));
      withheld = [...withheld, ...about.filter((f) => !mayFact(f) && !held.has(f.id))];
    }
    const privateFactsSent = sentFacts.filter((f) => f.sensitivity === 'private').length;

    // ----- connected sources: notes and cards that match the message, under the same privacy gate -----
    const itemCols = { i: items, source: connectors.name };
    const fromItems = () => db.select(itemCols).from(items).innerJoin(connectors, eq(connectors.id, items.connectorId));
    let found: { i: typeof items.$inferSelect; source: string }[] = [];
    if (input.review) {
      // A review looks both ways: what changed or arrived in the last week, and what is on the calendar or due in the next.
      const changed = await fromItems()
        .where(and(eq(items.userId, user.id), dsql`${items.sourceUpdatedAt} > now() - interval '7 days'`, dsql`${items.kind} <> 'event'`))
        .orderBy(desc(items.sourceUpdatedAt))
        .limit(25);
      const ahead = await fromItems()
        .where(and(eq(items.userId, user.id), eq(items.done, false), dsql`${items.dueAt} < now() + interval '7 days'`, dsql`${items.dueAt} > now() - interval '30 days'`, dsql`(${items.kind} <> 'event' or ${items.dueAt} > now() - interval '7 days')`))
        .orderBy(asc(items.dueAt))
        .limit(BRIEF_DUE_LIMIT);
      const seen = new Set(ahead.map((r) => r.i.id));
      found = [...ahead, ...changed.filter((r) => !seen.has(r.i.id))];
    } else if (input.brief) {
      // A brief is built from what is due (or overdue) in the next week and what changed in the last three days.
      const due = await fromItems()
        .where(and(eq(items.userId, user.id), eq(items.done, false), dsql`${items.dueAt} < now() + interval '7 days'`, dsql`${items.dueAt} > now() - interval '30 days'`, dsql`(${items.kind} <> 'event' or ${items.dueAt} > now() - interval '2 hours')`))
        .orderBy(asc(items.dueAt))
        .limit(BRIEF_DUE_LIMIT);
      const lately = await fromItems()
        .where(and(eq(items.userId, user.id), dsql`${items.sourceUpdatedAt} > now() - interval '3 days'`))
        .orderBy(desc(items.sourceUpdatedAt))
        .limit(BRIEF_RECENT_LIMIT);
      const seen = new Set(due.map((r) => r.i.id));
      found = [...due, ...lately.filter((r) => !seen.has(r.i.id))];
    } else {
      const terms = searchTerms(tokens(recent.slice(-2).filter((m) => m.role === 'user').map((m) => m.content).join('\n')));
      if (terms) {
        const doc = dsql`to_tsvector('english', ${items.title} || ' ' || ${items.text})`;
        const query = dsql`to_tsquery('english', ${terms})`;
        found = await fromItems()
          .where(and(eq(items.userId, user.id), eq(items.sensitivity, 'normal'), dsql`${doc} @@ ${query}`))
          .orderBy(dsql`ts_rank(${doc}, ${query}) desc`, desc(items.sourceUpdatedAt))
          .limit(ITEM_LIMIT * 3);
      }
      // Private items are stored encrypted, so the database cannot search their text. It can say which ones hold
      // any of the words asked about (a keyed-hash index); those are decrypted here and ranked by shared words.
      const asked = tokens(recent.slice(-2).filter((m) => m.role === 'user').map((m) => m.content).join('\n'));
      const hashes = blindTerms([...asked].slice(0, 24).join(' '));
      if (hashes.length) {
        const hidden = await fromItems()
          .where(and(eq(items.userId, user.id), eq(items.sensitivity, 'private'), dsql`${items.terms} && ARRAY[${dsql.join(hashes.map((h) => dsql`${h}`), dsql`, `)}]::text[]`))
          .orderBy(desc(items.sourceUpdatedAt))
          .limit(200);
        const ranked = hidden
          .map((r) => ({ r, score: relevance(asked, { subject: r.i.title, text: r.i.text }) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score || b.r.i.sourceUpdatedAt.getTime() - a.r.i.sourceUpdatedAt.getTime())
          .slice(0, ITEM_LIMIT * 3)
          .map((x) => x.r);
        const byId = new Map([...found, ...ranked].map((r) => [r.i.id, r]));
        found = fuse(found.map((r) => r.i.id), ranked.map((r) => r.i.id)).map((id) => byId.get(id)!);
      }
      // Items close in meaning, mixed in with the keyword hits. Only normal items have a vector, and the check is
      // repeated here in case one was re-tagged in the last minute.
      if (meant.itemIds.length) {
        const close = await fromItems().where(and(eq(items.userId, user.id), inArray(items.id, meant.itemIds), eq(items.sensitivity, 'normal')));
        const byId = new Map([...found, ...close].map((r) => [r.i.id, r]));
        found = fuse(found.map((r) => r.i.id), meant.itemIds.filter((id) => byId.has(id))).map((id) => byId.get(id)!);
      }
    }
    if (scope && scope.itemIds.size) {
      const about = await fromItems()
        .where(and(eq(items.userId, user.id), inArray(items.id, [...scope.itemIds].slice(0, 500))))
        .orderBy(desc(items.sourceUpdatedAt))
        .limit(ITEM_LIMIT);
      const seen = new Set(about.map((r) => r.i.id));
      found = [...about, ...found.filter((r) => !seen.has(r.i.id))];
    }
    const wide = Boolean(input.brief || input.review);
    const allowed = found.filter((r) => mayItem(r.i)).slice(0, wide ? BRIEF_DUE_LIMIT + BRIEF_RECENT_LIMIT : scope ? ITEM_LIMIT + 4 : ITEM_LIMIT);
    const heldItems = found.filter((r) => !mayItem(r.i));
    const withheldItems = heldItems.length;
    const withheldTotal = withheld.length + withheldItems + heldConclusions;
    const privateSent = privateFactsSent + allowed.filter((r) => r.i.sensitivity === 'private').length + sentConclusions.filter((c) => c.sensitivity === 'private').length;
    const { block: sourceBlock } = itemsBlock(allowed.map((r) => ({ ...r.i, source: r.source })));
    const connected = (await db.select({ name: connectors.name }).from(connectors).where(eq(connectors.userId, user.id))).map((c) => c.name);

    // ----- a Trello list named in the message: every card on it by title, so "all the cards on Done" means all of them -----
    let roster = '';
    let rosterCount = 0;
    let rosterHeld = 0;
    let rosterPrivate = 0;
    if (!scheduled) {
      const places = (await db.selectDistinct({ place: items.place }).from(items).where(and(eq(items.userId, user.id), eq(items.kind, 'card')))).map((p) => p.place);
      const named = namedPlaces(lastUser.content, places);
      if (named.length) {
        const onThem = await db
          .select({ title: items.title, place: items.place, dueAt: items.dueAt, done: items.done, sensitivity: items.sensitivity })
          .from(items)
          .where(and(eq(items.userId, user.id), eq(items.kind, 'card'), inArray(items.place, named)))
          .orderBy(asc(items.place))
          .limit(500);
        // Sorted here, not in the query: a private card's title is stored encrypted.
        onThem.sort((a, b) => a.place.localeCompare(b.place) || a.title.localeCompare(b.title));
        // The same gate as everything else: a private card is held back, and counted so the owner is told.
        // Only a card's title and list are read here, so a standing allowance covers it when one of those names the topic.
        const cards = onThem.filter(mayItem);
        rosterHeld = onThem.length - cards.length;
        rosterPrivate = cards.filter((c) => c.sensitivity === 'private').length;
        rosterCount = Math.min(cards.length, ROSTER_LIMIT);
        roster = rosterBlock(cards.slice(0, ROSTER_LIMIT), cards.length > ROSTER_LIMIT);
      }
    }

    // ----- weekly review: what memory learned or changed, and what was talked about. Private memories only with approval. -----
    let weekBlock = '';
    let weekPrivateHeld = 0;
    if (input.review) {
      const since = new Date(Date.now() - 7 * 86_400_000);
      const changes = await db
        .select({ change: factHistory.change, at: factHistory.createdAt, text: facts.text, subject: facts.subject, sensitivity: facts.sensitivity })
        .from(factHistory)
        .innerJoin(facts, eq(facts.id, factHistory.factId))
        .where(and(eq(facts.userId, user.id), isNull(facts.deletedAt), gt(factHistory.createdAt, since)))
        .orderBy(desc(factHistory.createdAt))
        .limit(80);
      const shown = changes.filter(mayFact);
      weekPrivateHeld = changes.length - shown.length;
      const threads = await db.select({ title: conversations.title, at: conversations.updatedAt }).from(conversations).where(and(eq(conversations.userId, user.id), gt(conversations.updatedAt, since))).orderBy(desc(conversations.updatedAt)).limit(30);
      weekBlock = [
        WEEK_INSTRUCTIONS,
        '',
        'Memory changes in the last seven days:',
        ...(shown.length ? shown.map((c) => `- ${c.at.toISOString().slice(0, 10)} ${c.change}: ${c.subject === 'You' ? '' : `[${c.subject}] `}${c.text}`) : ['(none)']),
        '',
        'What they talked to you about (how each conversation opened):',
        ...(threads.length ? threads.map((t) => `- ${t.at.toISOString().slice(0, 10)} ${t.title}`) : ['(nothing)']),
      ].join('\n');
    }
    const withheldAll = withheldTotal + weekPrivateHeld + rosterHeld;
    // Who and what the held-back ones name, so the owner can allow one of them for good. Shown to the owner only.
    // Someone a held-back memory is about may not be on the map yet (it is only filled in when the Atlas is opened).
    if (!scheduled) {
      let added = false;
      for (const subject of new Set(withheld.map((f) => f.subject))) if (!isAboutOwner(subject) && (await addEntity(db, user.id, subject, guessKind(subject), 'memory'))) added = true;
      if (added) topics = await loadTopics();
    }
    const withheldTopics = scheduled ? [] : topicsNamed(topics.filter((t) => !t.alwaysAllow), [...withheld.map(factText), ...heldItems.map((r) => itemText(r.i))]);

    // ----- actions: what she may propose to do, and what time it is where the owner is -----
    // The device's zone is trusted for telling the time unless the owner chose one themselves under Me.
    let zone = user.timezone;
    if (input.timezone && isTimezone(input.timezone) && !user.proactive && input.timezone !== user.timezone) {
      zone = input.timezone;
      await db.update(users).set({ timezone: zone }).where(eq(users.id, user.id));
    }
    // A brief or review is not a request to do anything, and the scheduled ones have no owner at the keyboard.
    // Nor does a reply that can read the web get to propose anything: a page must never be able to talk her into an action.
    const can = !scheduled && !web.on && ctx.writer ? await ctx.writer.allowed(user.id) : null;
    // Standing permissions count only while the owner is there: never in an errand, a scheduled reply or one that reads the web.
    const grants = !scheduled && !web.on && !unattended && ctx.doer ? await ctx.doer.standing(user.id) : new Map<string, string>();
    const grantOf = (kind: ActionKind, standing: Standing | null) => (standing ? grants.get(`${kind}|${standing.scope}`) : undefined);
    const localNow = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());

    const raw = reply.raw;
    let opened = false;
    // Set below when the question was spoken: everything that reaches the screen is also read aloud.
    let aloud: ReplySpeech | null = null;
    const send = (event: ChatEvent) => {
      if (opened && !raw.writableEnded) raw.write(`data: ${JSON.stringify(event)}\n\n`);
      if (event.type === 'delta') aloud?.push(event.text);
      if (run && (event.type === 'web' || event.type === 'tool')) run.step(stepText(event));
    };

    // Outside tools: not in a scheduled reply (nobody is there to confirm) and not in one that reads the web
    // (a page must not be able to steer a tool).
    const outside = !scheduled && !web.on && ctx.tools ? await ctx.tools.forReply(user.id, { privateIncluded: once || privateSent + rosterPrivate > 0, onStep: (step) => send({ type: 'tool', ...step }), noAsk: new Set([...grants.keys()].filter((k) => k.startsWith('use_tool|tool:')).map((k) => k.slice('use_tool|tool:'.length))), ...(run ? { maxCalls: env.errandToolCalls } : {}) }) : null;

    // Skills: the owner's own instructions, loaded on demand. Offered in every kind of reply, including ones that
    // read the web and scheduled ones, because loading one only reads text the owner wrote.
    // Saving one is different: it changes how she behaves from then on, so it is left out of a reply that reads
    // the web (a page must not be able to plant a skill) and of scheduled ones, and it always goes through a card.
    const skillSet = ctx.skills ? await ctx.skills.forReply(user.id, run ? lastUser.content : (input.text ?? ''), { canSave: !scheduled && !web.on && !unattended, onStep: (name) => send({ type: 'tool', server: 'skill', tool: name, asks: false }) }) : null;
    // Her own task list. She sees it in every reply; she changes it only when the owner is there and no page is
    // being read (a page must not be able to plant a task or tick one off).
    const taskSet = ctx.tasks
      ? await ctx.tasks.forReply(user.id, { zone, canChange: !scheduled && !web.on && !unattended, privateOk: once, inHistory: new Set(recent.map((m) => m.id)), messageId: lastUser?.id ?? null, remindersOn: user.proactive, kind: input.brief ? 'brief' : input.review ? 'review' : undefined, onStep: (tool) => send({ type: 'tool', server: 'tasks', tool, asks: false }) })
      : null;
    // Their own board, on the same terms as the task list.
    const boardSet = ctx.board
      ? await ctx.board.forReply(user.id, { zone, canChange: !scheduled && !web.on && !unattended, privateOk: once, inHistory: new Set(recent.map((m) => m.id)), messageId: lastUser?.id ?? null, onStep: (tool) => send({ type: 'tool', server: 'board', tool, asks: false }) })
      : null;
    const ownTools = [...(outside?.tools ?? []), ...(skillSet?.tools ?? []), ...(taskSet?.tools ?? []), ...(boardSet?.tools ?? [])];
    const onOwnTool = async (call: { name: string; input: unknown }) =>
      (await taskSet?.onTool(call)) ?? (await boardSet?.onTool(call)) ?? (await skillSet?.onTool(call)) ?? (outside ? outside.onTool(call) : { text: 'There is no such tool.', isError: true });

    const system = [
      persona({ mission: user.mission, about: user.aboutOwner, style: user.workStyle }),
      memoryBlock({ facts: sentFacts, withheldPrivate: withheldAll, ownerName: user.name, now: new Date(), local: `${localNow} (${zone})` }),
      inferenceBlock(sentConclusions.map((c) => ({ text: c.said, because: c.because }))),
      scope?.me
        ? 'This conversation is about them: what they have told you about themselves comes first in your memory.'
        : scope ? `This conversation is about ${scope.name} (a ${scope.kind} on their map). What they have told you about it comes first in your memory, and their notes, cards, events and mail that mention it are below.` : '',
      weekBlock,
      sourcesBlock({ connected, block: sourceBlock, count: allowed.length, brief: Boolean(input.brief), review: Boolean(input.review) }),
      roster,
      can ? actionsPrompt({ allowed: can.kinds, now: localNow, timezone: zone, boards: can.boards, more: can.more, standing: grants.size > 0 }) : '',
      web.on ? webBlock({ maxUses: run ? env.errandWebUses : env.webMaxUses, privateHeld: withheldAll > 0 }) : webIdleBlock({ enabled: user.webAccess, scheduled }),
      outside?.prompt ?? '',
      skillSet?.prompt ?? '',
      taskSet?.prompt ?? '',
      boardSet?.prompt ?? '',
      skillSet?.forced ? forcedSkillBlock(skillSet.forced.skill) : '',
      run ? errandBlock({ web: web.on, maxMinutes: env.errandMaxMinutes }) : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    // ----- files: the text of anything attached goes in front of the message it came with, newest first for the budget -----
    // Images (PNG, JPEG, GIF, WebP) go as pictures beside that text. Unlike file text, a picture has not been
    // through `redact` and cannot be: it reaches the model provider exactly as the owner attached it.
    const attachedIds = [...new Set(recent.flatMap((m) => m.fileIds))];
    const attachedRows = new Map((await filesByIds(db, user.id, attachedIds)).map((f) => [f.id, f]));
    const fileText = new Map<string, string>();
    const fileImages = new Map<string, ImagePart[]>();
    let fileBudget = MAX_PROMPT_FILE_TEXT;
    const imagesLeft = imageBudget();
    for (const m of [...recent].reverse()) {
      const rows = m.fileIds.map((id) => attachedRows.get(id)).filter((f) => f !== undefined);
      if (rows.length === 0) continue;
      const { images, notes: imageNotes } = await pickImages(rows, imagesLeft, fileStore.read);
      const { block, used } = fileBlock(rows, fileBudget, imageNotes);
      fileBudget -= used;
      fileText.set(m.id, block);
      if (images.length) fileImages.set(m.id, images);
    }
    // She is told in her instructions that pictures are in front of her: see picturesBlock for why that is needed.
    const picturesSent = [...fileImages.values()].reduce((n, list) => n + list.length, 0);
    // ----- the kind of work, and so which model: private things first, then pictures, then what the router made of the message -----
    // Decided here, once it is known what this reply carries. With no models set for kinds this changes nothing.
    const kind = pickKind({ said: saidKind, pictures: picturesSent > 0, private: once || privateSent + rosterPrivate > 0 });
    const working = settle(inUse, env.models, kind, startClass, { web: web.on });
    // Private work that has models of its own steps up only to another of them: a reply sent to a model chosen
    // for private things is never handed to one that was not.
    const upClass = higher && !(kind === 'private' && inUse.routes.private && !inUse.routes.private[higher]) ? higher : null;
    const systemForReply = [system, picturesBlock(picturesSent, fileImages.get(recent[recent.length - 1]?.id ?? '')?.length ?? 0)].filter(Boolean).join('\n\n');
    // What became of anything she proposed earlier in this conversation, so she does not propose it twice or claim it was done.
    const earlier = recent.length ? await db.select().from(actions).where(inArray(actions.messageId, recent.map((m) => m.id))) : [];
    const notes = new Map<string, string>();
    for (const a of earlier) notes.set(a.messageId, [notes.get(a.messageId), proposalNote(a.kind, a.payload as ActionPayload, a.status, a.result)].filter(Boolean).join('\n'));
    const modelMessages: ChatTurn[] = recent.map((m) => {
      const text = [fileText.get(m.id), m.content, notes.get(m.id)].filter(Boolean).join('\n\n');
      const images = fileImages.get(m.id);
      // Pictures first, then the words about them: the order the API's guidance asks for.
      return { role: m.role, content: images ? [...images, { type: 'text', text }] : text };
    });

    // ----- from here on the response is a stream -----
    reply.hijack();
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    });
    opened = true;
    const abort = new AbortController();
    raw.on('close', () => {
      if (!raw.writableFinished) abort.abort();
    });
    // The owner stopped the errand, or its time is up.
    if (run?.signal.aborted) abort.abort();
    run?.signal.addEventListener('abort', () => abort.abort());
    if (input.speak && !scheduled && ctx.aloud) aloud = await ctx.aloud.forReply(user, (part) => send({ type: 'speech', ...part }), abort.signal);

    send({
      type: 'meta',
      conversationId: conversationId!,
      userMessageId,
      taskClass: startClass,
      model: working.model,
      withheldPrivate: withheldAll,
      withheldTopics,
      notice: [decision.reason, web.note].filter(Boolean).join(' ') || null,
      web: web.on,
    });

    try {
      // ----- an errand's plan: written by the deep model, with no tools, before the work starts -----
      let plan = '';
      let earlierCost = 0;
      if (planned && run) {
        run.step('Planning the work');
        try {
          const deep = settle(inUse, env.models, kind, 'deep', { web: web.on });
          const written = await provider.stream({ model: deep.model, effort: deep.effort, system: `${systemForReply}\n\n${PLAN_SYSTEM}`, messages: modelMessages, signal: abort.signal, onText: () => {} });
          earlierCost += await logCall(db, { userId: user.id, purpose: 'chat', provider: written.provider ?? provider.name, model: written.model, taskClass: 'deep', kind, usage: written.usage, factIds: sentFacts.map((f) => f.id), privateSent, itemsSent: allowed.length + rosterCount });
          if (!written.refused) plan = planBlock(written.text);
        } catch (err) {
          if (abort.signal.aborted) throw err;
          req.log.warn({ err }, 'planning the errand failed; working without a plan');
        }
      }
      const systemForWork = [systemForReply, plan].filter(Boolean).join('\n\n');

      // The proposal block, if she writes one, is held back from the screen and turned into a card below.
      const onText = withoutProposal(withoutWebAsk((text) => send({ type: 'delta', text })));
      const webPart = web.on ? { web: { maxUses: run ? env.errandWebUses : env.webMaxUses, blockedDomains: blockedDomains(env.webBlockedDomains) }, onWeb: (step: { kind: 'search' | 'fetch'; text: string }) => send({ type: 'web', ...step }) } : {};
      const roundsPart = run ? { maxToolRounds: env.errandToolCalls } : {};
      // While a hand-up is possible she has one more tool, which asks for it, and every other call is noted for the handover.
      const asked: { reason: string | null } = { reason: null };
      const calls: MadeCall[] = [];
      const onFirstTool = async (call: { name: string; input: unknown }): Promise<ToolAnswer> => {
        if (call.name === STEP_UP_TOOL.name) {
          asked.reason = reasonOf(call.input);
          return { text: 'Handed to the stronger model.', stop: true };
        }
        const answer = await onOwnTool(call);
        calls.push({ name: call.name, input: call.input, text: answer.text, ...(answer.isError ? { isError: true } : {}) });
        return answer;
      };
      const first = await provider.stream({
        model: working.model,
        effort: working.effort,
        system: systemForWork,
        messages: modelMessages,
        signal: abort.signal,
        onText,
        ...webPart,
        ...(upClass ? { tools: [...ownTools, STEP_UP_TOOL], onTool: onFirstTool } : ownTools.length ? { tools: ownTools, onTool: onOwnTool } : {}),
        ...roundsPart,
      });

      // ----- stepping up: she asked for the stronger model, or the reply was cut off or ran out of tool calls -----
      let result: StreamResult = first;
      let taskClass: TaskClass = startClass;
      let lastWeb = first.web;
      const why = upClass && !abort.signal.aborted ? whyStepUp(first, asked.reason, Boolean(run)) : null;
      if (upClass && why) {
        earlierCost += await logCall(db, { userId: user.id, purpose: 'chat', provider: first.provider ?? provider.name, model: first.model, taskClass: startClass, kind, usage: first.usage, factIds: sentFacts.map((f) => f.id), privateSent, itemsSent: allowed.length + rosterCount, web: first.web && first.web.searches + first.web.fetches > 0 ? first.web : undefined });
        run?.step(STEP_UP_TEXT);
        const stronger = settle(inUse, env.models, kind, upClass, { web: web.on });
        send({ type: 'stepup', taskClass: upClass, model: stronger.model });
        // The two halves are one reply on the screen: a break between them if anything has been shown.
        if (first.text.trim()) onText('\n\n');
        const second = await provider.stream({
          model: stronger.model,
          effort: stronger.effort,
          system: `${systemForWork}\n\n${HANDOVER_SYSTEM}`,
          messages: withHandover(modelMessages, handover({ reason: why, said: first.text, calls })),
          signal: abort.signal,
          onText,
          ...webPart,
          ...(ownTools.length ? { tools: ownTools, onTool: onOwnTool } : {}),
          ...roundsPart,
        });
        result = { ...second, text: joinText(first.text, second.text), web: joinWeb(first.web, second.web) };
        taskClass = upClass;
        lastWeb = second.web;
      }
      const usedWeb = result.web && result.web.searches + result.web.fetches > 0 ? result.web : null;

      const read = extractProposals(result.text, new Set<ActionKind>(can?.kinds ?? []));
      // She ended with the marker: this one should have used the web. The owner gets a button to search it, where that can work.
      const webAsk = readWebAsk(read.text);
      const webWanted = webAsk.asked && !web.on && user.webAccess && !scheduled && !run && !budgetSpent;
      let content = webAsk.text;
      // Every action this reply puts in front of the owner, each with where it would go.
      const placed: { kind: ActionKind; payload: ActionPayload; target: string; targetId: string | null; standing: Standing | null }[] = [];
      const problems: string[] = read.problem ? [read.problem] : [];
      // A change she asked an outside tool for, or a skill she wants saved, becomes the reply's card, in the same place as any other action.
      const toolAsk = outside?.proposed() ?? null;
      const skillAsk = skillSet?.proposed() ?? null;
      if (toolAsk) placed.push({ kind: 'use_tool', payload: toolAsk, target: `${toolAsk.server} · ${toolAsk.tool}`, targetId: null, standing: standingFor('use_tool', toolAsk, '', null, { destructive: outside!.proposedDestructive() }) });
      else if (skillAsk) placed.push({ kind: 'save_skill', payload: skillAsk, target: (await ctx.skills!.exists(user.id, skillAsk.name)) ? `/${skillAsk.name} (replaces the skill you have)` : `/${skillAsk.name} (new)`, targetId: null, standing: null });
      if (placed.length && (read.proposals.length || (toolAsk && skillAsk))) problems.push('I proposed different kinds of things at once, so I have kept only the first. Ask me for the rest next.');
      if (!placed.length && ctx.writer) {
        const seen = new Set<string>();
        for (const p of read.proposals) {
          try {
            const where = await ctx.writer.place(user.id, p.kind, p.payload);
            // Two proposals that come to the very same change on the same thing are one card.
            const key = `${p.kind}|${where.targetId ?? where.target}|${JSON.stringify(p.payload)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            placed.push({ ...p, ...where, standing: standingFor(p.kind, p.payload, where.target, where.targetId) });
          } catch (err) {
            problems.push(err instanceof SourceError ? err.message : 'I could not work out where that would go.');
          }
        }
      }
      const place = placed.length > 0;
      // The ones a standing permission covers are done as soon as the reply is saved, a few at most; the rest wait on their cards.
      const unasked = new Map<number, string>();
      placed.forEach((p, i) => {
        const grant = grantOf(p.kind, p.standing);
        if (grant && unasked.size < ALLOWANCE_LIMITS.perReply) unasked.set(i, grant);
      });
      const problem = problems.length ? [...new Set(problems)].join(' ') : null;
      if (place && !content.trim() && unasked.size === placed.length) content = 'Doing that now. You said I need not ask for this.';
      else if (place && !content.trim()) content = placed.length > 1 ? `Here are the ${placed.length} things I would do. Nothing happens until you confirm.` : 'Here is what I would do. Nothing happens until you confirm it.';
      if (problem) {
        const note = `${content.trim() ? '\n\n' : ''}(${place ? 'I could not set all of that up' : 'I could not set that up as an action'}: ${problem})`;
        content += note;
        send({ type: 'delta', text: note });
      }
      // She said there is a card to confirm, and there is none: say so, so the owner is not left looking for it.
      if (!place && !problem && claimsCard(content)) {
        const note = `\n\n${NO_CARD_NOTE}`;
        content += note;
        send({ type: 'delta', text: note });
      }
      if (!content.trim()) {
        content = result.refused ? "I can't help with that one." : webWanted ? 'I did not search the web for this one.' : 'I came up empty on that. Try asking again.';
        send({ type: 'delta', text: content });
      }

      aloud?.end();
      const [saved] = await db
        .insert(messages)
        .values({ conversationId: conversationId!, role: 'assistant', content, model: result.model, taskClass, steppedFrom: taskClass === startClass ? null : startClass, withheldPrivate: withheldAll, withheldTopics, web: usedWeb ? { searches: usedWeb.searches, fetches: usedWeb.fetches, sources: usedWeb.sources } : null, webWanted })
        .returning();
      await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId!));
      // Stamped a millisecond apart so the cards keep the order she wrote them in.
      const stamp = Date.now();
      const made = place
        ? await db
            .insert(actions)
            .values(placed.map((p, i) => ({ userId: user.id, messageId: saved!.id, kind: p.kind, payload: p.payload as Record<string, unknown>, target: p.target, targetId: p.targetId, scope: p.standing?.scope ?? null, scopeLabel: p.standing?.label ?? null, createdAt: new Date(stamp + i) })))
            .returning()
        : [];
      // One at a time and in her order. One that fails says so on its card and does not stop the rest.
      for (const [i, allowanceId] of unasked) {
        const row = made.find((m) => m.createdAt.getTime() === stamp + i);
        if (row && ctx.doer) await ctx.doer.run(user, row, { allowanceId });
      }
      const toolLog = [...(outside?.log() ?? []), ...(skillSet?.used() ?? []).map((name) => ({ server: 'skill', tool: name, ran: true })), ...(taskSet?.used() ?? []).map((name) => ({ server: 'tasks', tool: name, ran: true })), ...(boardSet?.used() ?? []).map((name) => ({ server: 'board', tool: name, ran: true }))];
      const cost = await logCall(db, {
        userId: user.id,
        purpose: 'chat',
        provider: result.provider ?? provider.name,
        model: result.model,
        taskClass,
        kind,
        usage: result.usage,
        factIds: sentFacts.map((f) => f.id),
        privateSent,
        itemsSent: allowed.length + rosterCount,
        // The first half's web use is already in the ledger with its own call.
        web: lastWeb && lastWeb.searches + lastWeb.fetches > 0 ? lastWeb : undefined,
        tools: toolLog.length ? toolLog : undefined,
      });
      send({ type: 'done', message: (await toMessages(db, user.id, [saved!]))[0]!, costUsd: cost + earlierCost });

      // ----- after the reply: see whether anything she was told should be remembered -----
      const overBudget = env.monthlyBudgetUsd > 0 && spent >= env.monthlyBudgetUsd * 1.05;
      if (!isRetry && !result.refused && !overBudget) {
        try {
          // What a local model answered is read by a local model; what carried private things, by Claude at the least.
          const quick = readerFor(inUse, env.models, kind, result.model);
          // The extractor is a cloud model too, so it only ever sees normal facts.
          const visible = all.filter((f) => f.sensitivity === 'normal').slice(0, 300);
          // A reply that used a server the owner marked private holds what it returned (bank figures, say). The
          // extractor does not see it, and whatever the owner's own words lead to is kept private.
          const guarded = outside?.privateUsed() ?? false;
          const extracted = await provider.json({
            purpose: 'extract',
            model: quick.model,
            effort: quick.effort,
            system: EXTRACT_SYSTEM,
            prompt: extractionPrompt({ ownerMessage: lastUser.content, assistantReply: guarded ? '(not shown: this reply drew on a source the owner marked private)' : usedWeb ? '(not shown: this reply drew on web pages)' : content, existing: visible, today: new Date().toDateString() }),
            schema: Extraction,
          });
          await logCall(db, {
            userId: user.id,
            purpose: 'extract',
            provider: extracted.provider ?? provider.name,
            model: extracted.model,
            taskClass: 'quick',
            usage: extracted.usage,
            factIds: visible.map((f) => f.id),
          });
          if (extracted.value?.changes.length) {
            const changes = await applyExtraction(db, { userId: user.id, sourceMessageId: lastUser.id, changes: extracted.value.changes, visible, all, forcePrivate: guarded });
            if (changes.length) send({ type: 'memory', changes });
          }
        } catch (err) {
          req.log.warn({ err }, 'memory extraction failed');
        }
      }
    } catch (err) {
      if (!abort.signal.aborted) {
        req.log.error({ err }, 'chat failed');
        send({ type: 'error', message: describeProviderError(err) });
      }
    } finally {
      raw.end();
    }
  });
}
