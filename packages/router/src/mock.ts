import { estimateImageTokens, turnImages, turnText, type JsonRequest, type JsonResult, type Provider, type StreamRequest, type StreamResult } from './provider.ts';

/**
 * Offline stand-in for a real model, enabled with MODEL_PROVIDER=mock.
 * It lets the whole chat and memory path be tested without an API key or any spend.
 * Replies are canned; it is not a model.
 */
/** Messages the mock has already failed once on. */
const flaked = new Set<string>();

export function createMockProvider(): Provider {
  const usage = (input: string, output: string) => ({
    inputTokens: Math.ceil(input.length / 4),
    outputTokens: Math.ceil(output.length / 4),
  });

  return {
    name: 'mock',

    async stream(req: StreamRequest): Promise<StreamResult> {
      const last = turnText(req.messages[req.messages.length - 1]);
      // Images cannot be read by a canned reply, but it says exactly what arrived, so the image path can be tested.
      const images = req.messages.flatMap((m) => turnImages(m));
      const seen = turnImages(req.messages[req.messages.length - 1]);
      const remembered = req.system
        .split('\n')
        .filter((l) => l.startsWith('- '))
        .map((l) => l.slice(2));
      // "flaky": fails the first time it is asked and works the second, so a retry after a passing failure can be tested.
      if (/\bflaky\b/i.test(last) && !flaked.has(last)) {
        flaked.add(last);
        throw new Error('mock: the provider is busy');
      }
      let text =
        `[mock ${req.model}] You said: "${last}". ` +
        (remembered.length ? `I was given ${remembered.length} memories: ${remembered.join(' | ')}` : 'I was given no memories.');
      // Canned proposals, so the confirm-before-acting path can be tested: "add event: Title at 2026-12-02T15:00",
      // "add card: Title", "draft email to a@b.c: Subject | Body", "send email to a@b.c: Subject | Body".
      const block = (action: unknown) => `I can set that up.\n\n<propose_action>\n${JSON.stringify(action)}\n</propose_action>`;
      // "who are you": reads back what the owner wrote under Me, so the path from that page to her prompt can be tested.
      if (/^who are you\??$/i.test(last)) {
        const own = /In their own words\.[^\n]*\n\n([\s\S]*?)\n\nYour memory:/.exec(req.system);
        text = `[mock ${req.model}] ${own ? own[1]!.replace(/\n+/g, ' / ') : 'Nothing written yet.'}`;
      }
      // "show formatting": a reply with every kind of formatting the apps draw, so their display can be checked.
      else if (/^show formatting$/i.test(last)) {
        text = [
          'The cheapest is **$310 one way** on British Airways. Three options:',
          '',
          '| Price | Airline | Departs | Stops | Duration |',
          '|--:|:--|:--|:-:|--:|',
          '| **$310** | British Airways | 23:20 | Nonstop | 6 hr 50 min |',
          '| $342 | Virgin Atlantic | 18:30 | Nonstop | 7 hr 5 min |',
          '| $298 | Aer Lingus, then British Airways on a separate ticket | 16:45 | 1 | 11 hr 20 min |',
          '',
          '- Baggage is *unknown* on all three.',
          '- Confirm on [Google Flights](https://www.google.com/travel/flights) before you book.',
          '  - The Aer Lingus connection is not protected.',
          '',
          '## Next',
          '',
          '1. Pick a date.',
          '2. Run `search_flights` again, or see https://example.com/fares?from=JFK&to=LHR.',
          '',
          '> 2*3 and snake_case are left alone. <b>So is markup.</b>',
          '',
          '```',
          'JFK-LHR:2027-02-10',
          '```',
        ].join('\n');
      }
      // "use tool: name {json}" calls one of the caller's tools and reads back what it said, so that path can be tested.
      const tool = /^use tool: (\S+)(?: (\{.*\}))?$/i.exec(last);
      if (tool) {
        const known = req.tools?.some((t) => t.name === tool[1]);
        const answer = known && req.onTool ? await req.onTool({ name: tool[1]!, input: tool[2] ? JSON.parse(tool[2]) : {} }) : null;
        text = `[mock ${req.model}] ${answer ? `${answer.isError ? 'Tool refused' : 'Tool said'}: ${answer.text}` : 'I do not have that tool.'}`;
      }
      // "harder" in the message: asks for the stronger model, if that is on offer, after saying a first line.
      // With "save first" it saves a task before asking, so what the handover carries can be checked.
      if (/\bharder\b/i.test(last) && req.onTool && req.tools?.some((t) => t.name === 'think_harder')) {
        const opening = `[mock ${req.model}] This one is harder than it looks.`;
        req.onText(opening);
        if (/\bsave first\b/i.test(last) && req.tools.some((t) => t.name === 'save_task')) await req.onTool({ name: 'save_task', input: { text: 'Check the handover' } });
        const answer = await req.onTool({ name: 'think_harder', input: { reason: 'Mock reason: it needs careful thought.' } });
        if (answer.stop) return { text: opening, model: req.model, usage: usage(req.system + last, opening), refused: false, truncated: false, stopped: true };
      }
      // A reply that was handed up says what it was handed, so the handover can be read on the screen.
      const handed = /<handover>\nWhy it was handed to you: ([^\n]*)/.exec(last);
      // "slowly": the stronger model takes a moment, so the note shown while it takes over can be seen.
      if (handed && !req.web && /\bslowly\b/i.test(last)) await new Promise((resolve) => setTimeout(resolve, 2500));
      if (handed) text = `[mock ${req.model}] Taking over. Reason given: ${handed[1]} Calls carried over: ${(last.match(/<call tool="/g) ?? []).length}.`;
      // "claim a card": says there is a card without making one, as a smaller model sometimes does.
      if (/^claim a card$/i.test(last)) text = 'I have put the skill on a card for you. Press Confirm on the card and it goes live.';
      // "save skill: name | when to use | instructions" calls the save tool, so the card path can be tested.
      const skill = /^save skill: (.+?) \| (.+?) \| ([\s\S]+)$/i.exec(last);
      if (skill) {
        const known = req.tools?.some((t) => t.name === 'save_skill');
        const answer = known && req.onTool ? await req.onTool({ name: 'save_skill', input: { name: skill[1], description: skill[2], body: skill[3] } }) : null;
        text = `[mock ${req.model}] ${answer ? `${answer.isError ? 'Tool refused' : 'Tool said'}: ${answer.text}` : 'I do not have that tool.'}`;
      }
      const event = /^add event: (.+?) at (\S+)$/i.exec(last);
      const cards = /^add cards: (.+?) on (.+?) › (.+)$/i.exec(last);
      const card = /^add card: (.+?)(?: on (.+?) › (.+))?$/i.exec(last);
      const mail = /^(draft|send) email to (\S+): (.+?) \| (.+)$/i.exec(last);
      const change = /^change event: (.+?)(?: on (\d{4}-\d{2}-\d{2}))? \| (notes|title|start|location): (.+)$/i.exec(last);
      // "change card: Title | list: Done", "change card: Title on Work | done: true", "change email: Subject | archive" (or read, unread, star, trash).
      const cardChange = /^change card: (.+?)(?: on (.+?))? \| (title|notes|due|list|done|archive|comment): (.*)$/i.exec(last);
      const mailChange = /^change email: (.+?)(?: from (.+?))? \| (read|unread|star|archive|trash)$/i.exec(last);
      // "archive all cards on Home": one reply proposing every card in the roster she was given, so approving once can be tested.
      const sweep = /^archive all (?:the )?cards (?:on|in) (.+)$/i.exec(last);
      if (sweep) {
        const titles = [...req.system.matchAll(/^- ("(?:[^"\\]|\\.)*")/gm)].map((m) => JSON.parse(m[1]!) as string);
        text = titles.length ? `I would archive these ${titles.length} cards.\n\n<propose_action>\n${JSON.stringify(titles.map((card) => ({ kind: 'update_card', card, archive: true })))}\n</propose_action>` : `[mock ${req.model}] I was shown no cards for that.`;
      } else if (cardChange) {
        const field = cardChange[3]!.toLowerCase();
        text = block({ kind: 'update_card', card: cardChange[1], ...(cardChange[2] ? { board: cardChange[2] } : {}), [field]: field === 'done' || field === 'archive' ? cardChange[4] === 'true' : cardChange[4] });
      } else if (mailChange) {
        const what = mailChange[3]!.toLowerCase();
        text = block({ kind: 'update_email', email: mailChange[1], ...(mailChange[2] ? { from: mailChange[2] } : {}), ...(what === 'unread' ? { read: false } : { [what]: true }) });
      } else if (change) text = block({ kind: 'update_event', event: change[1], ...(change[2] ? { on: change[2] } : {}), [change[3]!.toLowerCase()]: change[4] });
      else if (event) text = block({ kind: 'create_event', title: event[1], start: event[2] });
      else if (cards) text = block(cards[1]!.split(';').map((t) => ({ kind: 'create_card', title: t.trim(), board: cards[2], list: cards[3] })));
      else if (card) text = block({ kind: 'create_card', title: card[1], ...(card[2] ? { board: card[2], list: card[3] } : {}) });
      else if (mail) text = block({ kind: mail[1]!.toLowerCase() === 'send' ? 'send_email' : 'draft_email', to: [mail[2]], subject: mail[3], body: mail[4] });
      else if (/^propose nonsense$/i.test(last)) text = 'Trying.\n\n<propose_action>\n{"kind":"delete_everything"}\n</propose_action>';
      // Canned web use, so the web path can be tested: one pretend search for the message, and a pretend read of any address in it.
      let web: StreamResult['web'];
      if (req.web) {
        const query = last.replace(/\s+/g, ' ').slice(0, 80);
        const urls = (last.match(/https?:\/\/[^\s"<>]+/g) ?? []).slice(0, req.web.maxUses);
        web = { searches: 1, fetches: urls.length, queries: [query], fetched: urls, sources: [{ url: 'https://example.com/mock-result', title: 'Mock search result' }, ...urls.map((url) => ({ url, title: url }))] };
        req.onWeb?.({ kind: 'search', text: query });
        for (const url of urls) req.onWeb?.({ kind: 'fetch', text: url });
        // "slowly": a few more searches, seconds apart, so work that takes a while (an errand) can be watched and stopped.
        if (/\bslowly\b/i.test(last)) {
          for (let i = 2; i <= 6 && !req.signal?.aborted; i++) {
            await new Promise((resolve) => setTimeout(resolve, 2500));
            if (!req.signal?.aborted) req.onWeb?.({ kind: 'search', text: `${query} (${i})` });
          }
          // A real provider throws when it is cut off; so does this.
          if (req.signal?.aborted) throw new Error('The request was aborted.');
        }
        text = `[mock web] ${text}`;
      } else if (/\bneedsweb\b/i.test(last)) {
        // "needsweb": a reply without the web that says it needed it, ending with the marker the server takes out.
        text = 'I did not search the web for this one.\n<<web>>';
      }
      if (seen.length) {
        const list = seen.map((i) => `${i.name ?? 'unnamed'} (${i.mediaType}, ${i.width ?? '?'}x${i.height ?? '?'}, ${Buffer.from(i.data, 'base64').length} bytes)`).join('; ');
        text += ` I received ${seen.length} ${seen.length === 1 ? 'image' : 'images'} with this message: ${list}.`;
      }
      if (images.length > seen.length) text += ` ${images.length - seen.length} earlier ${images.length - seen.length === 1 ? 'image is' : 'images are'} still in view.`;
      for (const word of text.split(/(?<= )/)) {
        if (req.signal?.aborted) break;
        req.onText(word);
      }
      const counted = usage(req.system + last, text);
      counted.inputTokens += images.reduce((n, i) => n + estimateImageTokens(i.width, i.height), 0);
      return { text, model: req.model, usage: { ...counted, webSearches: web?.searches ?? 0 }, refused: false, truncated: false, web };
    },

    async json<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
      let value: unknown;
      if (req.purpose === 'classify') {
        // A connected tool server named in the message stands in for "one of the tools can answer this".
        const toolFits = [...req.system.matchAll(/^([a-z0-9-]+): /gm)].some((m) => new RegExp(`\\b${m[1]}\\b`, 'i').test(req.prompt));
        // "research" or "compare" stands in for a job big enough to offer as an errand.
        value = { taskClass: /think hard|step by step|plan/i.test(req.prompt) ? 'deep' : 'general', web: /\b(latest|news|look up|search|today's|price of|weather|research)\b/i.test(req.prompt) && !toolFits, big: /\b(research|compare)\b/i.test(req.prompt), kind: /\b(code|script|function|bug)\b/i.test(req.prompt) ? 'code' : /\b(draft|rewrite|polish)\b/i.test(req.prompt) ? 'writing' : 'other' };
        // "every weekday/day/<day> at HH:MM, <task>" stands in for a request to do something on a schedule.
        const sched = /^every\s+(weekday|day|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\s+at\s+(\d{1,2}):(\d{2}),?\s+(.+)$/is.exec(req.prompt.trim());
        if (sched) {
          const day = sched[1]!.toLowerCase();
          const weekday = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].indexOf(day);
          (value as Record<string, unknown>).routine = { task: sched[4]!.trim(), cadence: day === 'day' ? 'daily' : day === 'weekday' ? 'weekdays' : 'weekly', weekday: weekday < 0 ? null : weekday, at: `${sched[2]!.padStart(2, '0')}:${sched[3]}` };
        }
      } else if (req.purpose === 'nudge' && req.prompt.startsWith('New mail:')) {
        // Canned: mail whose line says "invoice" or "can you" needs the owner.
        value = { need: [...req.prompt.matchAll(/^- \[(\d+)\] .*\b(?:invoice|can you)\b/gim)].map((m) => ({ n: Number(m[1]), why: 'Mock reason: it asks something of you.' })) };
      } else if (req.purpose === 'nudge') {
        // Canned: one observation, so the daily look-over can be tested.
        const due = (req.prompt.match(/^- \[(?:card|event)\]/gm) ?? []).length;
        value = { nudges: due ? [{ title: `${due} ${due === 1 ? 'thing needs' : 'things need'} you in the next few days`, text: 'Mock observation: nothing has time set aside for it yet.' }] : [] };
      } else if (req.purpose === 'learn') {
        // Canned: each sentence that says someone "is" or "prefers" something becomes a fact, quoted as written.
        // A sentence with "ungrounded" in it is returned with a made-up quote, to test that it is thrown away.
        const found: unknown[] = [];
        for (const m of req.prompt.matchAll(/<source number="(\d+)"[^>]*>\n([\s\S]*?)\n<\/source>/g)) {
          for (const s of (m[2]!.match(/[^.!?\n]+[.!?]/g) ?? []).map((x) => x.trim()).filter((x) => /\b(is|prefers|will)\b/.test(x)).slice(0, 3)) {
            const who = /^([A-Z][a-z]+) (?:is|prefers|will)\b/.exec(s)?.[1];
            found.push({ source: Number(m[1]), text: s, subject: who && !['The', 'This', 'It', 'There'].includes(who) ? who : 'You', sensitivity: 'normal', quote: /ungrounded/.test(s) ? 'words that are not in the document' : s });
          }
        }
        value = { facts: found };
      } else if (req.purpose === 'tidy') {
        // Canned: a group whose lines name different weekdays is a conflict; otherwise merge into its longest line.
        const blocks = req.prompt.split(/^Group (\d+) /m).slice(1);
        const groups: unknown[] = [];
        for (let i = 0; i + 1 < blocks.length; i += 2) {
          const lines = [...blocks[i + 1]!.matchAll(/^- \[[^\]]+\] (.+)$/gm)].map((m) => m[1]!);
          const days = new Set(lines.flatMap((l) => l.match(/\b(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days?\b/gi) ?? []).map((d) => d.toLowerCase()));
          if (days.size > 1) groups.push({ group: Number(blocks[i]), verdict: 'conflict', text: '' });
          else groups.push({ group: Number(blocks[i]), verdict: 'merge', text: [...lines].sort((a, b) => b.length - a.length)[0] ?? '' });
        }
        value = { groups };
      } else if (req.purpose === 'entities') {
        // Canned: any capitalised word that appears at least twice becomes a topic.
        const counts = new Map<string, number>();
        for (const m of req.prompt.matchAll(/\b[A-Z][a-z]{3,}\b/g)) counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
        const skip = new Set(['Facts', 'Titles', 'Return', 'When', 'Where', 'With', 'From']);
        value = { entities: [...counts].filter(([w, n]) => n >= 2 && !skip.has(w)).slice(0, 20).map(([name]) => ({ name, kind: 'topic', aliases: [] })) };
      } else {
        // The extraction prompt carries the owner's message between these markers.
        const said = /<owner_message>\n([\s\S]*?)\n<\/owner_message>/.exec(req.prompt)?.[1] ?? '';
        const changes: unknown[] = [];
        const remember = /remember that (.+?)[.!]?$/im.exec(said);
        if (remember?.[1]) {
          const text = remember[1].trim();
          const person = /^([A-Z][a-z]+) /.exec(text)?.[1];
          changes.push({
            action: 'add',
            text: text.charAt(0).toUpperCase() + text.slice(1),
            subject: person && person !== 'I' ? person : 'You',
            sensitivity: person && person !== 'I' ? 'private' : 'normal',
            targetId: null,
          });
        }
        const forget = /forget (?:that )?(.+?)[.!]?$/im.exec(said);
        if (forget?.[1]) {
          const needle = forget[1].toLowerCase();
          for (const line of req.prompt.split('\n')) {
            const m = /^\[([0-9a-f-]{36})\] \((.*?)\) (.*)$/.exec(line);
            if (m?.[1] && m[3] && m[3].toLowerCase().includes(needle)) {
              changes.push({ action: 'forget', text: m[3], subject: m[2] ?? 'You', sensitivity: 'normal', targetId: m[1] });
            }
          }
        }
        value = { changes };
      }
      const parsed = req.schema.safeParse(value);
      return { value: parsed.success ? parsed.data : null, model: req.model, usage: usage(req.prompt, JSON.stringify(value)) };
    },
  };
}
