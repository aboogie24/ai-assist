'use client';

import { parseReply, type Block, type Inline } from '@ai-assist/core';
import { memo, useMemo, type ReactNode } from 'react';

function inline(parts: Inline[]): ReactNode[] {
  return parts.map((p, i) => {
    switch (p.t) {
      case 'text':
        return p.text;
      case 'bold':
        return <strong key={i}>{inline(p.children)}</strong>;
      case 'em':
        return <em key={i}>{inline(p.children)}</em>;
      case 'code':
        return <code key={i}>{p.text}</code>;
      case 'link':
        // The parser lets through only web and mail addresses. A new tab, with no way back into this page.
        return (
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer nofollow">
            {inline(p.children)}
          </a>
        );
    }
  });
}

function block(b: Block, key: number): ReactNode {
  switch (b.t) {
    case 'p':
      return <p key={key}>{inline(b.inlines)}</p>;
    case 'h': {
      const Tag = (['h3', 'h4', 'h5'] as const)[b.level - 1]!;
      return <Tag key={key}>{inline(b.inlines)}</Tag>;
    }
    case 'list': {
      const Tag = b.ordered ? 'ol' : 'ul';
      return (
        <Tag key={key} start={b.ordered && b.start !== 1 ? b.start : undefined}>
          {b.items.map((item, i) => (
            <li key={i} style={item.depth ? { marginLeft: item.depth * 18 } : undefined}>
              {inline(item.inlines)}
            </li>
          ))}
        </Tag>
      );
    }
    case 'table':
      return (
        // Its own scroller, so a wide table moves sideways without pushing the page.
        <div key={key} className="fmt-table" tabIndex={0} role="region" aria-label="Table">
          <table>
            <thead>
              <tr>
                {b.head.map((cell, i) => (
                  <th key={i} scope="col" style={{ textAlign: b.align[i] }}>
                    {inline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, i) => (
                    <td key={i} style={{ textAlign: b.align[i] }}>
                      {inline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'code':
      return (
        <pre key={key}>
          <code>{b.text}</code>
        </pre>
      );
    case 'quote':
      return <blockquote key={key}>{inline(b.inlines)}</blockquote>;
    case 'rule':
      return <hr key={key} />;
  }
}

/** One of her replies, with its tables, lists, bold and links drawn. Drawn as elements, never as HTML from the text. */
export const Formatted = memo(function Formatted({ text }: { text: string }) {
  const blocks = useMemo(() => parseReply(text), [text]);
  return <div className="fmt">{blocks.map(block)}</div>;
});
