import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inlineText, parseInline, parseReply } from '@ai-assist/core';

test('plain text stays a paragraph with its line breaks', () => {
  assert.deepEqual(parseReply('Hello there.\nSecond line.\n\nNew paragraph.'), [
    { t: 'p', inlines: [{ t: 'text', text: 'Hello there.\nSecond line.' }] },
    { t: 'p', inlines: [{ t: 'text', text: 'New paragraph.' }] },
  ]);
  assert.deepEqual(parseReply(''), []);
});

test('a table is read with its heading, alignment and rows', () => {
  const [intro, table, after] = parseReply('Here they are:\n| Price | Airline | Stops |\n|--:|:--|:-:|\n| **$1,941** | Ethiopian | 1 |\n| $2,080 | Ethiopian |\n\nDone.');
  assert.equal(intro!.t, 'p');
  assert.ok(table && table.t === 'table');
  assert.deepEqual(table.align, ['right', 'left', 'center']);
  assert.deepEqual(table.head.map(inlineText), ['Price', 'Airline', 'Stops']);
  assert.deepEqual(table.rows.map((r) => r.map(inlineText)), [['$1,941', 'Ethiopian', '1'], ['$2,080', 'Ethiopian', '']]);
  assert.equal(table.rows[0]![0]![0]!.t, 'bold');
  assert.equal(after!.t, 'p');
});

test('a line with a bar but no rule under it is not a table', () => {
  assert.equal(parseReply('Use a | b to pipe it.')[0]!.t, 'p');
  // A table still arriving: the heading alone is shown as text until its rule line comes.
  assert.equal(parseReply('| Price | Airline |')[0]!.t, 'p');
});

test('lists keep their order, nesting and continued lines', () => {
  const [bullets, numbers] = parseReply('- one\n  - inner\n- two\n  carries on\n\n3. third\n4. fourth');
  assert.ok(bullets && bullets.t === 'list' && !bullets.ordered);
  assert.deepEqual(bullets.items.map((i) => [i.depth, inlineText(i.inlines)]), [[0, 'one'], [1, 'inner'], [0, 'two\ncarries on']]);
  assert.ok(numbers && numbers.t === 'list' && numbers.ordered);
  assert.equal(numbers.start, 3);
});

test('headings, quotes, rules and code blocks', () => {
  const blocks = parseReply('## Plan\n> quoted\n> more\n\n---\n```js\nlet a = *1*;\n```\n##### deep');
  assert.deepEqual(blocks.map((b) => b.t), ['h', 'quote', 'rule', 'code', 'h']);
  assert.deepEqual(blocks[3], { t: 'code', text: 'let a = *1*;' });
  assert.equal(blocks[4]!.t === 'h' && blocks[4]!.level, 3);
  // A code block that has not been closed yet runs to the end.
  assert.deepEqual(parseReply('```\nhalf'), [{ t: 'code', text: 'half' }]);
});

test('bold, emphasis, code and links inside a line', () => {
  assert.deepEqual(parseInline('The **$1,941 round trip** on *Ethiopian*, see `ET501`.'), [
    { t: 'text', text: 'The ' },
    { t: 'bold', children: [{ t: 'text', text: '$1,941 round trip' }] },
    { t: 'text', text: ' on ' },
    { t: 'em', children: [{ t: 'text', text: 'Ethiopian' }] },
    { t: 'text', text: ', see ' },
    { t: 'code', text: 'ET501' },
    { t: 'text', text: '.' },
  ]);
  assert.deepEqual(parseInline('**RDU–HRE:** none'), [{ t: 'bold', children: [{ t: 'text', text: 'RDU–HRE:' }] }, { t: 'text', text: ' none' }]);
});

test('marks that are not formatting are left alone', () => {
  for (const s of ['5 * 3 * 2', 'snake_case_name and __init__', 'a ** b', 'half **open', '2*3 and 4*5', 'cost: $5 `', 'see [1] and (2)']) {
    assert.deepEqual(parseInline(s), [{ t: 'text', text: s }], s);
  }
  assert.deepEqual(parseInline('a \\*star\\*'), [{ t: 'text', text: 'a *star*' }]);
});

test('links: named, bare, and unsafe ones', () => {
  assert.deepEqual(parseInline('[Flights](https://www.google.com/travel/flights?a=1&b=2)'), [
    { t: 'link', href: 'https://www.google.com/travel/flights?a=1&b=2', children: [{ t: 'text', text: 'Flights' }] },
  ]);
  const bare = parseInline('Go to https://example.com/a?b=c. Then stop.');
  assert.deepEqual(bare[1], { t: 'link', href: 'https://example.com/a?b=c', children: [{ t: 'text', text: 'https://example.com/a?b=c' }] });
  assert.deepEqual(bare[2], { t: 'text', text: '. Then stop.' });
  // Nothing but web and mail addresses may be opened.
  for (const s of ['[x](javascript:alert(1))', '[x](data:text/html,hi)', '[x](file:///etc/passwd)']) {
    assert.ok(!JSON.stringify(parseInline(s)).includes('"link"'), s);
  }
});

test('markup in a reply is only ever text', () => {
  const blocks = parseReply('<script>alert(1)</script>\n\n| <img src=x onerror=1> |\n|---|\n| <b>x</b> |');
  const first = blocks[0]!;
  assert.ok(first.t === 'p');
  assert.equal(inlineText(first.inlines), '<script>alert(1)</script>');
  assert.ok(blocks[1]!.t === 'table');
});

test('a reply carrying a kind of card this app does not know is still read', async () => {
  const { Action } = await import('@ai-assist/core');
  const card = { id: 'a', kind: 'from_the_future', payload: { x: 1 }, target: 'somewhere', status: 'proposed', resultUrl: null, error: null, createdAt: '2026-01-01T00:00:00Z' };
  assert.equal(Action.parse(card).kind, 'unknown');
  assert.equal(Action.parse({ ...card, kind: 'save_skill' }).kind, 'save_skill');
  // The rest of the card is still checked: only the kind is forgiven.
  assert.equal(Action.safeParse({ ...card, status: 'weird' }).success, false);
});
