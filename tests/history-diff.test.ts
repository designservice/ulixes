import { describe, expect, it } from 'vitest';
import { historyDiff, historyHighlight } from '../src/history-diff';

function verify(before: string[], after: string[]) {
  const patch = historyDiff(before.join('\n'), after.join('\n'));
  const result = before.slice();
  for (const part of patch.slice().reverse()) {
    expect(result.splice(part.oldLine - 1, part.before.length, ...part.after)).toEqual(part.before);
  }
  expect(result).toEqual(after);
  return patch;
}

describe('paragraph changes from a history version to the current draft', () => {
  it('keeps line numbers and separates added, removed and changed paragraphs', () => {
    const changes = verify(['开场', '一', '删去', '二', '旧稿', '三'], ['新增', '开场', '一', '二', '改稿', '三']);
    expect(changes).toEqual([
      { oldLine: 1, newLine: 1, before: [], after: ['新增'] },
      { oldLine: 3, newLine: 4, before: ['删去'], after: [] },
      { oldLine: 5, newLine: 5, before: ['旧稿'], after: ['改稿'] },
    ]);
  });
  it('preserves blanks, literals, repeated lines, emoji and trailing newlines', () => {
    verify([], ['😀', '', 'end']);
    verify(['old'], []);
    verify(['a', 'a', '', '<b>text</b>', '中文', ''], ['a', 'b', 'a', '', '<script>', '中文']);
    expect(historyDiff('a\r\nb', 'a\nb')).toEqual([]);
    expect(historyDiff('abc', 'abc')).toEqual([]);
  });
  it('bounds large comparisons and recovers separated edits far apart', () => {
    const text = Array.from({ length: 20000 }, (_, i) => '段落' + i);
    const next = text.slice();
    next.splice(4, 1, 'first');
    next.splice(19995, 2, 'last');
    expect(verify(text, next)).toHaveLength(2);
  });
});

describe('history highlight spans', () => {
  it('marks only the changed part of the title', () => {
    expect(historyHighlight('第一次写作测试','第二次写作测试')).toEqual({
      prefix:'第', removed:'一', added:'二', suffix:'次写作测试',
    });
  });
  it('keeps composed characters intact', () => {
    expect(historyHighlight('A👨‍👦B','A👨‍👧B').removed).toBe('👨‍👦');
  });
  it('retains the full text for insertions, deletions, repeated and long lines', () => {
    for (const [a,b] of [['AB','ABC'],['ABC','AB'],['AAA','AAAA'],['a'.repeat(5000),'b'],['<i>', '<b>']] as const) {
      const h=historyHighlight(a,b);
      expect(h.prefix+h.removed+h.suffix).toBe(a);
      expect(h.prefix+h.added+h.suffix).toBe(b);
    }
  });
});
