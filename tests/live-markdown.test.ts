import { describe, expect, it, vi } from 'vitest';
import { MarkdownView, TFile } from 'obsidian';
import { editorOpening, contentName } from '../src/sheet-naming';
import { stripFrontmatter } from '../src/utils';

import ManuscriptStudioPlugin from '../src/main';

describe('live Markdown handoff', () => {
  it('uses the active Markdown view buffer only for the same file', () => {
    const activeFile = new TFile('Projects/Novel/Chapters/Opening.md');
    const view = {
      file: activeFile,
      getViewData: vi.fn(() => '# Unsaved opening'),
    };
    const plugin = new ManuscriptStudioPlugin({
      workspace: { getActiveViewOfType: vi.fn(() => view) },
    } as never);

    expect(plugin.getLiveMarkdown(activeFile)).toBe('# Unsaved opening');
    expect(plugin.getLiveMarkdown(new TFile('Projects/Novel/Chapters/Other.md'))).toBeUndefined();
  });
});

it('uses the mounted source editor when a sidebar or reading pane has focus, even after deleting all text', () => {
  const file = new TFile('Projects/Book/Chapters/A.md');
  const active = {file,getMode:()=> 'preview',getViewData:()=> 'old preview'};
  const edit = Object.assign(new MarkdownView(), {file,getMode:()=> 'source',getViewData:()=> ''});
  const deferred = Object.assign(new MarkdownView(), {file,getMode:()=> 'source',getViewData:()=> 'old'});
  const stale = Object.assign(new MarkdownView(), {file:new TFile(file.path),getMode:()=> 'source',getViewData:()=> 'replaced'});
  const workspace = {getActiveViewOfType:vi.fn(()=>active),getLeavesOfType:()=>[
    {view:deferred,isDeferred:true},{view:edit}]};
  const plugin = new ManuscriptStudioPlugin({workspace} as never);
  expect(plugin.getLiveMarkdown(file)).toBe('');
  workspace.getActiveViewOfType.mockReturnValue(null as never);
  expect(plugin.getLiveMarkdown(file)).toBe('');
  workspace.getLeavesOfType=()=>[{view:stale},{view:edit}];
  expect(()=>plugin.getLiveMarkdown(file)).toThrow();
});

it('stops at the empty header, keeping the opening and a later horizontal rule', () => {
  const body = '# 开篇\n第一段\n---\n第二段';
  const raw = '---\n---\n' + body;
  const lines=raw.split('\n');
  expect(stripFrontmatter(raw)).toBe(body);
  expect(editorOpening({lineCount:()=>lines.length,getLine:i=>lines[i]!})).toBe('# 开篇');
  expect(contentName(raw,true)).toBe('开篇');
});

it('recognizes a Unicode byte order mark without removing the first indented line', () => {
  expect(stripFrontmatter('\uFEFF---\r\nprivate: hidden\r\n---\r\n    code')).toBe('    code');
});
