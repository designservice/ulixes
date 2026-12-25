import { afterEach, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { MarkdownView, TFile, WorkspaceLeaf } from 'obsidian';
import { SearchReveal, searchHighlight } from '../src/search-reveal';
import { searchHit, literalHit } from '../src/sheet-search';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const hit = (source: string, query: string, scope = 'anywhere') => searchHit(source, { query, scope });
it('maps normalized search back to real Unicode offsets without splitting the match', () => {
  const text = '🗒ﬃ 旅行 ＡＢＣ cafe\u0301';
  expect(hit(text, '旅行')?.from).toBe(text.indexOf('旅'));
  expect(hit(text, 'abc')?.text).toBe('ＡＢＣ');
  expect(hit(text, 'café')?.text).toBe('cafe\u0301');
  expect(hit(text, 'ffi')?.text).toBe('ﬃ');
  expect(literalHit(text, '')).toBeNull();
});
it('respects fields and skips frontmatter even when the query appears there first', () => {
  const raw = '---\r\nkey: 采访\r\n---\r\n# 段落\r\n采访记录\r\n## 采访\r\n**采访**';
  expect(hit(raw, '#人物 -废稿 正文：采访', 'keywords')).toMatchObject({ line: 4, text: '采访' });
  expect(hit(raw, '采访', 'heading-2')?.line).toBe(5);
  expect(hit(raw, '采访', 'strong')?.line).toBe(6);
  expect(hit(raw, '标题:段落')?.line).toBe(3);
  expect(hit(raw, '采访', 'title')).toBeNull();
  expect(hit(raw, 'key')).toBeNull();
  for (const query of ['#采访','路径:采访','is:done','-段落']) expect(hit(raw, query)).toBeNull();
});
function mounted() {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  const cm = {
    state: EditorState.create({ doc: 'a\n中文搜索', extensions: [searchHighlight] }),
    dom: { isConnected: true },
    dispatch(spec: any) { this.state = this.state.update(spec).state; },
  };
  const file = new TFile('Notes/one.md');
  const view = Object.assign(new MarkdownView(), { file, editor: { cm }, getMode: () => 'source' });
  const leaf = Object.assign(new WorkspaceLeaf(), { view });
  const nav = new SearchReveal();
  return { cm, nav, show: (current = true) => nav.show(leaf as never, file, { query: '搜索', scope: 'anywhere' }, () => current) };
}
it('highlights exactly the hit for four seconds without changing selection or content', () => {
  const { cm, show } = mounted();
  const before = cm.state;
  expect(show()).toBe(true);
  const mark = cm.state.field(searchHighlight).iter();
  expect([mark.from, mark.to]).toEqual([4,6]);
  expect(cm.state.selection.eq(before.selection)).toBe(true);
  expect(cm.state.doc.eq(before.doc)).toBe(true);
  vi.advanceTimersByTime(4000);
  expect(cm.state.field(searchHighlight).size).toBe(0);
});
it('cancels on edit or superseded navigation', () => {
  const { cm, nav, show } = mounted();
  expect(show(false)).toBe(false);
  expect(show()).toBe(true);
  cm.dispatch({ changes: { from: 0, insert: '编辑' } });
  expect(cm.state.field(searchHighlight).size).toBe(0);
  expect(show()).toBe(true);
  nav.cancel();
  expect(cm.state.field(searchHighlight).size).toBe(0);
});
it('skips empty YAML without consuming body text before a horizontal rule', () => {
  expect(hit('---\n---\n采访\n---\n正文','采访')?.line).toBe(2);
});
