import { describe, expect, it, vi } from 'vitest';
import { TFile, WorkspaceLeaf, Menu } from 'obsidian';
import { AttachmentRepository, groupMediaImages, redundantUlyssesLines } from '../src/attachments';
import Plugin from '../src/main';
import { WriterDashboardView } from '../src/views/dashboard-view';

function sheetFixture(samePath = false, more = '') {
  const source = new TFile('Notes/First.md');
  const first = new TFile('Assets/photo.png');
  const second = samePath ? first : new TFile('Other/photo.png');
  Object.assign(first.stat, { size: 3 });
  Object.assign(second.stat, { size: 3 });
  const embed = '![](<Assets/photo.png>)';
  const link = '[photo.png](<' + second.path + '>)';
  const text = '海边🙂\n' + embed + '\n\n## Ulysses Attachments\n\n- ' + link + more;
  const ref = (file: TFile, original: string) => {
    const offset = text.indexOf(original);
    return { original, link: file.path, position: { start: { offset }, end: { offset: offset + original.length } } };
  };
  const readBinary = vi.fn(async (_file: TFile) => new Uint8Array([7, 1, 5]).buffer);
  const app = {
    metadataCache: {
      getFileCache: () => ({ embeds: [ref(first, embed)], links: [ref(second, link)] }),
      getFirstLinkpathDest: (path: string) => path === first.path ? first : second,
    },
    vault: { cachedRead: async () => text, readBinary, getResourcePath: (f: TFile) => f.path },
  };
  const records = new AttachmentRepository(app as never).listFor(source);
  return { source, first, second, app, records, text, link, readBinary };
}

describe('Media in imported Ulysses sheets', () => {
  it('groups verified copies without mixing up the originals or their removal ranges', async () => {
    const { app, records, second } = sheetFixture();
    const rows = await groupMediaImages(app as never, records);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.copies![0]!.file).toBe(second);
    expect(rows[0]!.ranges).toHaveLength(1);
    expect(records[0]!.copies).toBeUndefined();
  });
  it('shows one Media card but exposes both paths separately in its menu', async () => {
    const { app, source, first, second } = sheetFixture();
    const plugin = { app, t: (_: string, en: string) => en, openFile: vi.fn() };
    const dashboard = new WriterDashboardView(new WorkspaceLeaf(), plugin as never);
    dashboard.showTab('attachments');
    await dashboard.setSource(source);
    const list = () => dashboard.contentEl.querySelector('.ms-dashboard-attachments')!;
    await vi.waitFor(() => expect(list().children).toHaveLength(1));
    list().children[0]!.trigger('contextmenu');
    const items = Menu.lastShown!.items.filter(x => x !== 'separator');
    expect(items.map(x => x.title)).toEqual(['Open attachment · ' + first.path, 'Open attachment · ' + second.path,
      'Remove from sheet · ' + first.path, 'Remove from sheet · ' + second.path]);
  });
  it('keeps same-name, same-length images distinct if bytes differ or one cannot be read', async () => {
    const { app, records, readBinary } = sheetFixture();
    readBinary.mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer);
    expect(await groupMediaImages(app as never, records)).toHaveLength(2);
    readBinary.mockRejectedValueOnce(new Error('cloud file unavailable'));
    expect(await groupMediaImages(app as never, records)).toHaveLength(2);
  });
  it('skips binary reads for unrelated sizes and same-path references', async () => {
    for (const same of [false, true]) {
      const { app, records, second, readBinary } = sheetFixture(same);
      Object.assign(second.stat, { size: 6 });
      expect(await groupMediaImages(app as never, records)).toHaveLength(same ? 1 : 2);
      expect(readBinary).not.toHaveBeenCalled();
    }
  });
  it('cleans only a generated terminal link to the exact embedded file', () => {
    const { text, records } = sheetFixture(true);
    expect(redundantUlyssesLines(text, records)).toEqual([{ start: text.indexOf('##'), end: text.length }]);
    expect(redundantUlyssesLines('x' + text, records)).toEqual([]);
    expect(redundantUlyssesLines(text.replace('photo.png', 'other.png'), records)).toEqual([]);
    expect(redundantUlyssesLines(text + ' 我的备注', records)).toEqual([]);
    expect(redundantUlyssesLines(text + '\n## Next', records)).toEqual([]);
    const other = sheetFixture();
    expect(redundantUlyssesLines(other.text, other.records)).toEqual([]);
  });
  it('edits only the active sheet in one editor transaction and skips archived projects', () => {
    const { source, app, text } = sheetFixture(true);
    const plugin = new Plugin(app as never) as any;
    const commands = new Map();
    Object.assign(plugin, {
      settings: { notesFolder: 'Notes' },
      t: (zh: string) => zh,
      addCommand: (cmd: any) => commands.set(cmd.id, cmd),
      repository: { rootPath: 'Projects', findProjectRoot: () => null, isArchivedProjectRoot: () => true },
    });
    plugin.registerCommands();
    const run = commands.get('clean-ulysses-duplicate-images').editorCheckCallback;
    const editor = { getValue: () => text, offsetToPos: (n: number) => n, transaction: vi.fn() };
    expect(run(true, editor, { file: source })).toBe(true);
    expect(editor.transaction).not.toHaveBeenCalled();
    run(false, editor, { file: source });
    expect(editor.transaction).toHaveBeenCalledExactlyOnceWith({
      changes: [{ from: text.indexOf('##'), to: text.length, text: '' }],
    });
    plugin.repository.findProjectRoot = () => 'Projects/Archived/Book';
    expect(run(false, editor, { file: source })).toBe(false);
    expect(editor.transaction).toHaveBeenCalledOnce();
  });
  it('retains the heading and any remaining PDF, text and link', () => {
    const { text, records, link } = sheetFixture(true, '\n![[paper.pdf]]\n保留这段\n');
    const [drop] = redundantUlyssesLines(text, records);
    expect(text.slice(0, drop!.start) + text.slice(drop!.end)).toBe(text.replace('- ' + link + '\n', ''));
  });
});
