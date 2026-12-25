import Plugin from '../src/main';
import { describe, expect, it, vi } from 'vitest';
import { TFile, WorkspaceLeaf } from 'obsidian';
import { WriterLibraryView } from '../src/views/library-view';
import { parseSearch } from '../src/sheet-search';

function harness() {
  const view = new WriterLibraryView(new WorkspaceLeaf(), { settings: {} } as never) as any;
  const row = { documentType: 'markdown', id: 'a', file: new TFile('Notes/夏天/车站.md'),
    title: '第一 章', excerpt: '旅行', sheet: { keywords: ['取材', 'Rail'], hasExplicitTitle: true,
      sourceMarkdown: '沿途'.repeat(300) + '站台的灯 **Train Light**' + '远去'.repeat(100) } };
  const search = (term: string) => { view.searchTerm = term; return view.filteredDocuments([row]).length; };
  return { view, row, search };
}

describe('search within the current library list', () => {
  it('combines Chinese phrases, exact tags, negatives and full-width text', () => {
    const { search, row } = harness();
    expect(search('标题：“第一 章” 路径:夏天 #ＲＡＩＬ -#废稿 正文:站台')).toBe(1);
    expect(search('车站 标签:取材 -关键词:rail')).toBe(0);
    expect(search('关键字:Rail')).toBe(1);
    expect(search('关键词:Rail')).toBe(1);
    Object.assign(row.sheet, { favorite: true });
    expect(search('状态:最爱')).toBe(1);
    expect(search('状态:收藏')).toBe(1);
    expect(search('title:"第一 章" path:Notes tag:RAIL -body:站台')).toBe(0);
    expect(search('旅行 "Train Light" -稿')).toBe(1);
    expect(search('train "Light Train"')).toBe(0);
    expect(search('train #rai')).toBe(0);
    expect(search('-#取材')).toBe(0);
  });
  it('does not mistake a filename or opening sentence for a title', () => {
    const { search, row } = harness();
    row.sheet.hasExplicitTitle = false;
    expect(search('title:第一')).toBe(0);
    expect(search('车站 第一')).toBe(1);
    expect(search('body:车站')).toBe(0);
    expect(search('path:车站')).toBe(1);
  });
  it('keeps existing scopes and filters and clears a contextual snippet on a new search', () => {
    const { view, search, row } = harness();
    expect(search('站台')).toBe(1);
    expect(view.snippets.get(row)).toContain('站台的灯 **Train Light**');
    expect(view.snippets.get(row).length).toBeLessThan(120);
    expect(search('第一')).toBe(1);
    expect(view.snippets.size).toBe(0);
    view.searchScope = 'strong';
    expect(search('站台')).toBe(0);
    expect(search('train body:站台')).toBe(1);
    view.keywordFilter = 'other';
    expect(search('train')).toBe(0);
  });
  it('tolerates unfinished input and lets quoted text escape operators', () => {
    expect(parseSearch(' ""   ')).toEqual([]);
    expect(parseSearch('"#电影" "-Old" "path:Draft" "open phrase').map(t => t.value))
      .toEqual(['#电影', '-old', 'path:draft', 'open phrase']);
    expect(parseSearch('## - #').every(t => !t.field && !t.exclude)).toBe(true);
  });
  it('steps through the rendered order without wrapping, skipping native rows', () => {
    const { view, row } = harness();
    const other = { ...row, id: 'b', file: new TFile('Notes/B.md') };
    view.currentVisibleDocuments = [other, { documentType: 'base', file: new TFile('x.base') }, row];
    const resolve = vi.fn(path => path === row.file.path ? row.file : other.file);
    view.app = { vault: { getAbstractFileByPath: resolve } };
    view.openVisibleDocument = vi.fn();
    expect(view.stepSheet(row.file, -1, true)).toBe(true);
    expect(view.openVisibleDocument).not.toHaveBeenCalled();
    expect(view.stepSheet(row.file, -1, false)).toBe(true);
    expect(view.openVisibleDocument).toHaveBeenCalledWith(other.file);
    expect(view.stepSheet(other.file, 1, false)).toBe(true);
    expect(view.stepSheet(row.file, 1, false)).toBe(false);
    expect(view.stepSheet(new TFile('Notes/B.md'), 1, false)).toBe(false);
    resolve.mockReturnValue(new TFile('Notes/B.md'));
    expect(view.stepSheet(row.file, -1, false)).toBe(false);
    view.unavailableSheets = 1;
    expect(view.stepSheet(other.file, 1, false)).toBe(false);
    expect(view.openVisibleDocument).toHaveBeenCalledTimes(2);
  });
});


describe('desktop commands and mobile sheet eligibility', () => {
  const make = () => {
    const { row, view } = harness();
    const commands = new Map();
    const plugin = new Plugin({ workspace: {
      getLeavesOfType: () => [{ view }], getActiveFile: () => row.file,
    } } as never, {} as never) as any;
    Object.assign(plugin, {
      addCommand: (cmd: any) => commands.set(cmd.id, cmd.checkCallback),
      settings: { language: 'en', notesFolder: 'Notes' }, history: {}, lock: { isLocked: () => false },
      notesRepository: { trashPath: 'Notes/Trash', listExternalRoots: () => [{ path: 'External' }],
        externalRootFor: (path: string) => path.startsWith('External/') ? {path:'External'} : null },
      repository: { rootPath: 'Projects',
        findProjectRoot: (f: TFile) => f.path.startsWith('Projects/') ? 'Projects/A' : null,
        isArchivedProjectRoot: () => false },
      showSheetHistory: vi.fn(),
    });
    plugin.registerCommands();
    return { commands, plugin, row, view };
  };
  it('checks without opening, dispatches to the active sheet and respects the library lock', () => {
    const { plugin, commands, row, view } = make();
    view.stepSheet = vi.fn(() => true);
    expect(commands.get('sheet-history')(true)).toBe(true);
    expect(plugin.showSheetHistory).not.toHaveBeenCalled();
    commands.get('sheet-history')(false);
    expect(plugin.showSheetHistory).toHaveBeenCalledWith(row.file);
    commands.get('next-sheet')(false);
    expect(view.stepSheet).toHaveBeenCalledWith(row.file, 1, false);
    commands.get('previous-sheet')(true);
    expect(view.stepSheet).toHaveBeenCalledWith(row.file, -1, true);
    plugin.lock.isLocked = () => true;
    expect(commands.get('sheet-history')(true)).toBe(false);
    expect(commands.get('next-sheet')(true)).toBe(false);
  });
  it('protects archived projects, trash, templates and internal files', () => {
    const { plugin } = make();
    for (const path of ['External/Draft.md', 'Projects/A/Chapter.md', 'Notes/Draft.md']) {
      expect(plugin.canUseHistory(new TFile(path))).toBe(true);
    }
    for (const path of ['Projects/A/_project.md', 'Projects/A/Extras/Templates/T.md',
      'Notes/Trash/Old.md', 'Notes/_migration/old.md', 'Projects/A/Extras/Trash/A.md',
      'Notes/A.canvas', 'Outside/A.md']) expect(plugin.canUseHistory(new TFile(path)), path).toBe(false);
    plugin.repository.isArchivedProjectRoot = () => true;
    expect(plugin.canUseHistory(new TFile('Projects/A/Chapter.md'))).toBe(false);
  });
});

it('refreshes labels when a rename or tag edit mutates the current search row in place', () => {
  const {row,search} = harness();
  expect(search('车站 第一 旅行 Rail')).toBe(1);
  row.file.basename = '公园';
  row.title = '第二章';
  row.excerpt = '散步';
  row.sheet.keywords[1] = 'Night';
  for (const old of ['车站','第一','旅行','Rail']) expect(search(old)).toBe(0);
  expect(search('公园 第二 散步 night')).toBe(1);
});
