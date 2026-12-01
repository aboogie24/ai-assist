import { inlineText, parseReply, type Block, type Inline } from '@ai-assist/core';
import { memo, useMemo, type ReactNode } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View, type TextStyle } from 'react-native';

// The same colours as screens.tsx, repeated here so the two files do not import each other.
const c = { panel2: '#201829', line: '#32273f', text: '#f1e9dd', muted: '#a093ad', gold: '#dba94a', lapis: '#6f8cff' };
const serif = Platform.select({ ios: 'Palatino', default: 'serif' });
const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

function inline(parts: Inline[]): ReactNode[] {
  return parts.map((p, i) => {
    switch (p.t) {
      case 'text':
        return p.text;
      case 'bold':
        return (
          <Text key={i} style={s.bold}>
            {inline(p.children)}
          </Text>
        );
      case 'em':
        return (
          <Text key={i} style={s.em}>
            {inline(p.children)}
          </Text>
        );
      case 'code':
        return (
          <Text key={i} style={s.code}>
            {p.text}
          </Text>
        );
      case 'link':
        // The parser lets through only web and mail addresses.
        return (
          <Text key={i} style={s.link} accessibilityRole="link" onPress={() => void Linking.openURL(p.href)}>
            {inline(p.children)}
          </Text>
        );
    }
  });
}

/** A column is as wide as its longest cell needs, within limits, so short columns stay narrow and long ones wrap. */
function columnWidths(head: Inline[][], rows: Inline[][][]): number[] {
  return head.map((cell, i) => {
    const longest = Math.max(inlineText(cell).length, ...rows.map((r) => inlineText(r[i] ?? []).length));
    return Math.max(64, Math.min(220, longest * 7.5 + 26));
  });
}

function Table({ b }: { b: Extract<Block, { t: 'table' }> }) {
  const widths = useMemo(() => columnWidths(b.head, b.rows), [b]);
  const cell = (inlines: Inline[], i: number, style: TextStyle) => (
    <Text key={i} style={[style, { width: widths[i], textAlign: b.align[i] }]}>
      {inline(inlines)}
    </Text>
  );
  return (
    // Its own sideways scroller, so a wide table does not squeeze its columns.
    <ScrollView horizontal style={s.tableScroll} showsHorizontalScrollIndicator>
      <View style={s.table}>
        <View style={[s.row, s.headRow]}>{b.head.map((h, i) => cell(h, i, s.th))}</View>
        {b.rows.map((row, r) => (
          <View key={r} style={[s.row, r === b.rows.length - 1 ? null : s.rowLine]}>
            {row.map((d, i) => cell(d, i, s.td))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function block(b: Block, key: number, base: TextStyle): ReactNode {
  switch (b.t) {
    case 'p':
      return (
        <Text key={key} style={base}>
          {inline(b.inlines)}
        </Text>
      );
    case 'h':
      return (
        <Text key={key} style={[base, s.heading, b.level === 3 ? s.minor : null]} accessibilityRole="header">
          {inline(b.inlines)}
        </Text>
      );
    case 'list':
      return (
        <View key={key} style={s.list}>
          {b.items.map((item, i) => (
            <View key={i} style={[s.item, { marginLeft: item.depth * 16 }]}>
              <Text style={[base, s.marker]}>{b.ordered ? `${b.start + i}.` : '•'}</Text>
              <Text style={[base, s.itemText]}>{inline(item.inlines)}</Text>
            </View>
          ))}
        </View>
      );
    case 'table':
      return <Table key={key} b={b} />;
    case 'code':
      return (
        <ScrollView key={key} horizontal style={s.pre}>
          <Text style={s.preText}>{b.text}</Text>
        </ScrollView>
      );
    case 'quote':
      return (
        <View key={key} style={s.quote}>
          <Text style={[base, s.quoteText]}>{inline(b.inlines)}</Text>
        </View>
      );
    case 'rule':
      return <View key={key} style={s.rule} />;
  }
}

/** One of her replies, with its tables, lists, bold and links drawn. `style` is the plain text style it sits in. */
export const Formatted = memo(function Formatted({ text, style }: { text: string; style: TextStyle }) {
  const blocks = useMemo(() => parseReply(text), [text]);
  return <View style={s.root}>{blocks.map((b, i) => block(b, i, style))}</View>;
});

const s = StyleSheet.create({
  root: { gap: 10 },
  bold: { fontWeight: '700' },
  em: { fontStyle: 'italic' },
  code: { fontFamily: mono, fontSize: 14, backgroundColor: c.panel2 },
  link: { color: c.lapis, textDecorationLine: 'underline' },
  heading: { fontFamily: serif, fontWeight: '700' },
  minor: { color: c.muted },
  list: { gap: 4 },
  item: { flexDirection: 'row', gap: 8 },
  marker: { color: c.gold, minWidth: 14 },
  itemText: { flex: 1 },
  tableScroll: { flexGrow: 0 },
  table: { borderWidth: 1, borderColor: c.line, borderRadius: 10, overflow: 'hidden' },
  row: { flexDirection: 'row' },
  rowLine: { borderBottomWidth: 1, borderBottomColor: c.line },
  headRow: { backgroundColor: c.panel2, borderBottomWidth: 1, borderBottomColor: c.line },
  th: { color: c.muted, fontSize: 13, fontWeight: '600', paddingVertical: 7, paddingHorizontal: 10 },
  td: { color: c.text, fontSize: 14, lineHeight: 20, paddingVertical: 7, paddingHorizontal: 10 },
  pre: { flexGrow: 0, backgroundColor: c.panel2, borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 10 },
  preText: { color: c.text, fontFamily: mono, fontSize: 13, lineHeight: 19 },
  quote: { borderLeftWidth: 2, borderLeftColor: c.gold, paddingLeft: 12 },
  quoteText: { color: c.muted },
  rule: { height: 1, backgroundColor: c.line },
});
