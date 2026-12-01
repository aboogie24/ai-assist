// Reads the light formatting she writes in a reply (tables, lists, bold, links) into a small tree that the web
// and phone apps each draw in their own way. It never produces HTML, so nothing in a reply can run as markup.

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'bold'; children: Inline[] }
  | { t: 'em'; children: Inline[] }
  | { t: 'code'; text: string }
  | { t: 'link'; href: string; children: Inline[] };

export type Align = 'left' | 'right' | 'center';
export type ListItem = { depth: number; inlines: Inline[] };

export type Block =
  | { t: 'p'; inlines: Inline[] }
  | { t: 'h'; level: 1 | 2 | 3; inlines: Inline[] }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: 'code'; text: string }
  | { t: 'quote'; inlines: Inline[] }
  | { t: 'rule' };

/** Only these may be opened from a reply. Anything else stays as plain text. */
const SAFE_LINK = /^(https?:\/\/|mailto:)/i;
const BARE_LINK = /^https?:\/\/[^\s<>]+/;

const text = (s: string): Inline => ({ t: 'text', text: s });

/** Joins neighbouring pieces of plain text. */
function tidy(inlines: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const i of inlines) {
    const last = out[out.length - 1];
    if (i.t === 'text' && last?.t === 'text') last.text += i.text;
    else if (i.t !== 'text' || i.text) out.push(i);
  }
  return out;
}

/** Where a run opened by `mark` at `from` closes: the mark again, with a non-space before it. -1 if it never does. */
function closing(s: string, mark: string, from: number): number {
  for (let i = s.indexOf(mark, from + mark.length + 1); i !== -1; i = s.indexOf(mark, i + 1)) {
    if (/\s/.test(s[i - 1]!)) continue;
    // A single star must not be half of a double one.
    if (mark === '*' && (s[i + 1] === '*' || s[i - 1] === '*')) continue;
    // Nor end inside a word or number: "2*3 and 4*5" is arithmetic.
    if (mark === '*' && /[\p{L}\p{N}]/u.test(s[i + 1] ?? '')) continue;
    return i;
  }
  return -1;
}

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let plain = '';
  const flush = () => {
    if (plain) out.push(text(plain));
    plain = '';
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    const next = s[i + 1];
    if (c === '\\' && next && /[\\`*_[\]()|#>~-]/.test(next)) {
      plain += next;
      i += 2;
      continue;
    }
    if (c === '`') {
      const end = s.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        out.push({ t: 'code', text: s.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (c === '*' && next !== undefined && !/\s/.test(next)) {
      const mark = next === '*' ? '**' : '*';
      const after = s[i + mark.length];
      const inWord = mark === '*' && i > 0 && /[\p{L}\p{N}]/u.test(s[i - 1]!);
      const end = !inWord && after !== undefined && !/\s/.test(after) ? closing(s, mark, i) : -1;
      if (end !== -1) {
        flush();
        out.push({ t: mark === '**' ? 'bold' : 'em', children: parseInline(s.slice(i + mark.length, end)) });
        i = end + mark.length;
        continue;
      }
    }
    if (c === '[') {
      const m = /^\[([^\]\n]+)\]\(([^)\s]+)\)/.exec(s.slice(i));
      if (m) {
        flush();
        const label = parseInline(m[1]!);
        if (SAFE_LINK.test(m[2]!)) out.push({ t: 'link', href: m[2]!, children: label });
        else out.push(...label);
        i += m[0].length;
        continue;
      }
    }
    if (c === 'h' && (i === 0 || /[\s(]/.test(s[i - 1]!))) {
      const m = BARE_LINK.exec(s.slice(i));
      if (m) {
        // A full stop or bracket right after an address belongs to the sentence, not the address.
        const href = m[0].replace(/[.,;:!?)\]]+$/, '');
        flush();
        out.push({ t: 'link', href, children: [text(href)] });
        i += href.length;
        continue;
      }
    }
    plain += c;
    i += 1;
  }
  flush();
  return tidy(out);
}

/** The cells of one table line. Null when the line is not a table row. */
function cells(line: string): string[] | null {
  if (!line.includes('|')) return null;
  const parts = line.trim().split(/(?<!\\)\|/);
  if (parts[0]!.trim() === '') parts.shift();
  if (parts.length && parts[parts.length - 1]!.trim() === '') parts.pop();
  return parts.length ? parts.map((p) => p.trim().replace(/\\\|/g, '|')) : null;
}

/** The line under a table's heading, such as `|---|:--:|--:|`. Null when the line is anything else. */
function alignments(line: string): Align[] | null {
  const parts = cells(line);
  if (!parts || !parts.every((p) => /^:?-+:?$/.test(p))) return null;
  return parts.map((p) => (p.startsWith(':') && p.endsWith(':') ? 'center' : p.endsWith(':') ? 'right' : 'left'));
}

const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const FENCE = /^ {0,3}(```|~~~)/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;

const startsBlock = (line: string, after: string | undefined) =>
  HEADING.test(line) || BULLET.test(line) || NUMBERED.test(line) || FENCE.test(line) || RULE.test(line) || QUOTE.test(line) || (cells(line) !== null && after !== undefined && alignments(after) !== null);

/** A reply as blocks. Text with no formatting comes back as plain paragraphs, with its line breaks kept. */
export function parseReply(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      i += 1;
      // An unclosed block runs to the end: a reply still being written shows its code as code.
      while (i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!)) body.push(lines[i++]!);
      i += 1;
      blocks.push({ t: 'code', text: body.join('\n') });
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ t: 'rule' });
      i += 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ t: 'h', level: Math.min(heading[1]!.length, 3) as 1 | 2 | 3, inlines: parseInline(heading[2]!) });
      i += 1;
      continue;
    }
    const head = cells(line);
    const align = head && lines[i + 1] !== undefined ? alignments(lines[i + 1]!) : null;
    if (head && align) {
      const width = head.length;
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim()) {
        const row = cells(lines[i]!);
        if (!row) break;
        // Every row is made as wide as the heading, so a short or long row cannot break the grid.
        rows.push(Array.from({ length: width }, (_, n) => parseInline(row[n] ?? '')));
        i += 1;
      }
      blocks.push({ t: 'table', align: Array.from({ length: width }, (_, n) => align[n] ?? 'left'), head: head.map(parseInline), rows });
      continue;
    }
    if (BULLET.test(line) || NUMBERED.test(line)) {
      const ordered = NUMBERED.test(line);
      const start = ordered ? Number(NUMBERED.exec(line)![2]) : 1;
      const items: { indent: number; text: string }[] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        const b = BULLET.exec(cur);
        const n = b ? null : NUMBERED.exec(cur);
        if (b) items.push({ indent: b[1]!.length, text: b[2]! });
        else if (n) items.push({ indent: n[1]!.length, text: n[3]! });
        else if (cur.trim() && /^\s+/.test(cur) && items.length) items[items.length - 1]!.text += `\n${cur.trim()}`;
        else break;
        i += 1;
      }
      const base = Math.min(...items.map((it) => it.indent));
      blocks.push({ t: 'list', ordered, start, items: items.map((it) => ({ depth: Math.min(Math.floor((it.indent - base) / 2), 3), inlines: parseInline(it.text) })) });
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) body.push(QUOTE.exec(lines[i++]!)![1]!);
      blocks.push({ t: 'quote', inlines: parseInline(body.join('\n')) });
      continue;
    }
    const para: string[] = [line];
    i += 1;
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!, lines[i + 1])) para.push(lines[i++]!);
    blocks.push({ t: 'p', inlines: parseInline(para.join('\n')) });
  }
  return blocks;
}

/** The words of a run of inlines with the formatting dropped. */
export function inlineText(inlines: Inline[]): string {
  return inlines.map((i) => (i.t === 'text' || i.t === 'code' ? i.text : inlineText(i.children))).join('');
}
