import { afterEach, expect, it, vi } from 'vitest';
import { TFile, WorkspaceLeaf } from 'obsidian';
import Plugin from '../src/main';
import { PhoneInspector, WriterDashboardView } from '../src/views/dashboard-view';
import { PROP_ID, PROP_NOTES } from '../src/constants';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function editor() {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  const source = new TFile('Notes/A.md');
  const data = { [PROP_NOTES]: ['first'] };
  const processFrontMatter = vi.fn(async (_file: TFile, update: (fields: typeof data) => void) => update(data));
  const plugin = new Plugin({
    fileManager: { processFrontMatter },
    vault: { getAbstractFileByPath: () => source, cachedRead: async () => '# Writing' },
    workspace: { getActiveFile: () => source },
    metadataCache: { getFileCache: () => ({ frontmatter: data }) },
  } as never);
  plugin.t = (_zh: string, en: string) => en;
  const view = new WriterDashboardView(new WorkspaceLeaf(), plugin);
  const panel = view['panel'] as any;
  await view.setSource(source);
  panel.beginNoteEditing(0);
  const input = view.contentEl.querySelector('.ms-dashboard-note-editor') as any;
  input.value = '未写完';
  input.trigger('input');
  return { source, data, processFrontMatter, plugin, view, panel, input };
}

it('preserves a live IME editor through metadata refresh and transient pane deactivation', async () => {
  const { source, view, input, panel } = await editor();
  await view.setSource(null);
  await view.setSource(source);
  await view.refresh();
  expect(view.contentEl.querySelector('.ms-dashboard-note-editor')).toBe(input);
  expect(panel.noteDraft).toBe('未写完');
  await view.setSource(new TFile('Notes/B.md'));
  expect(panel.noteDraft).toBe('');
  expect(view.contentEl.querySelector('.ms-dashboard-note-editor')).toBeNull();
});

it('keeps the draft after a write error and permits a successful retry', async () => {
  const { panel, processFrontMatter, data } = await editor();
  processFrontMatter.mockRejectedValueOnce(new Error('Offline'));
  await panel.saveNote();
  expect(panel.noteDraft).toBe('未写完');
  expect(panel.editingNoteIndex).toBe(0);
  await panel.saveNote();
  expect(data[PROP_NOTES]).toEqual(['未写完']);
  expect(panel.editingNoteIndex).toBeNull();
});

it('does not overwrite a concurrently edited note or remove the wrong one', async () => {
  const { panel, data, plugin, source, view } = await editor();
  data[PROP_NOTES] = ['second', 'first'];
  await view.refresh();
  await panel.saveNote();
  expect(panel.noteDraft).toBe('未写完');
  expect(await plugin.setWritingFileNotes(source, [], ['first'])).toBe(false);
  expect(data[PROP_NOTES]).toEqual(['second', 'first']);
});

it('preserves text typed during save and uses the saved revision on the next write', async () => {
  const { panel, input, data } = await editor();
  const pending = panel.saveNote();
  input.value = '写完了';
  input.trigger('input');
  await pending;
  expect(data[PROP_NOTES]).toEqual(['未写完']);
  expect(panel.noteDraft).toBe('写完了');
  await panel.saveNote();
  expect(data[PROP_NOTES]).toEqual(['写完了']);
});

it('does not let a delayed save close another sheet’s note editor', async () => {
  const { panel, view, plugin } = await editor();
  let finish!: (saved: boolean) => void;
  vi.spyOn(plugin, 'setWritingFileNotes').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = panel.saveNote();
  await view.setSource(new TFile('Notes/B.md'));
  panel.beginNoteEditing(0);
  panel.noteDraft = 'B';
  finish(true);
  await pending;
  expect(panel.noteDraft).toBe('B');
  expect(panel.editingNoteIndex).toBe(0);
});

it('A7 | returning to A after visiting B should retain the unsaved note draft', async () => {
  const { view, panel, source } = await editor();
  await view.setSource(new TFile('Notes/B.md'));
  await view.setSource(source);
  panel.beginNoteEditing(0);
  expect(panel.noteDraft).toBe('未写完');
});

it('A7 phone | reopening the Inspector should retain a draft dismissed without an explicit cancel', async () => {
  const { plugin, source } = await editor();
  const openPhone = async () => {
    const modal = new PhoneInspector(plugin, () => {});
    for (const el of [modal.titleEl, modal.contentEl]) {
      Object.assign(el, { setText(text: string) { el.textContent = text; } });
    }
    modal.onOpen();
    await modal.display(source, 'notes');
    const panel = modal['panel'] as any;
    panel.beginNoteEditing(0);
    return { modal, panel };
  };
  const { modal } = await openPhone();
  const input = modal.contentEl.querySelector('.ms-dashboard-note-editor') as any;
  input.value = '手机上的草稿';
  input.trigger('input');
  expect(modal['panel']?.['noteDraft']).toBe('手机上的草稿');
  modal.onClose();
  const reopened = await openPhone();
  expect(reopened.panel.noteDraft).toBe('手机上的草稿');
});

it('discards a cancelled draft and never attaches it to a replacement file', async () => {
  const { source, view, panel } = await editor();
  await view.setSource(new TFile(source.path));
  expect(panel.editingNoteIndex).toBeNull();
  await view.setSource(null);
  await vi.advanceTimersByTimeAsync(300);
  await view.setSource(source);
  const controls = view.contentEl.querySelector('.ms-dashboard-note-actions') as any;
  controls.children[0].click();
  await view.refresh();
  panel.beginNoteEditing(0);
  expect(panel.noteDraft).toBe('first');
});

it('keeps the original revision when a draft is reopened after a conflicting edit', async () => {
  const { source, view, panel, data } = await editor();
  await view.setSource(new TFile('Notes/B.md'));
  data[PROP_NOTES] = ['other device'];
  await view.setSource(source);
  await panel.saveNote();
  expect(data[PROP_NOTES]).toEqual(['other device']);
  expect(panel.noteDraft).toBe('未写完');
});

it('shares same-sheet navigation reads, keeps metadata refreshes fresh and defers backlinks to Overview', async () => {
  const { view, source, plugin, panel } = await editor();
  const scan = vi.fn(() => ({}));
  Object.defineProperty(plugin.app.metadataCache, 'resolvedLinks', { get: scan });
  const read = vi.spyOn(plugin.app.vault, 'cachedRead');
  await Promise.all([view.setSource(source), view.setSource(source), view.setSource(source)]);
  expect(read).toHaveBeenCalledOnce();
  await view.refresh();
  expect(read).toHaveBeenCalledTimes(2);
  expect(scan).not.toHaveBeenCalled();
  expect(panel.noteDraft).toBe('未写完');
  view.showTab('overview');
  expect(scan).toHaveBeenCalledOnce();
  view.showTab('notes');
  view.showTab('overview');
  expect(scan).toHaveBeenCalledOnce();
});

// Each open constructs a fresh plugin, view and TFile. Only serialized local
// storage survives a restart, so the session WeakMap cannot satisfy these tests.
function device() {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  const store = new Map<string, string>();
  const data: Record<string, unknown> = { [PROP_NOTES]: ['原附注'], [PROP_ID]: 'sheet-123' };
  const saveLocalStorage = vi.fn((key: string, value: unknown) => {
    if (value === null) store.delete(key);
    else store.set(key, JSON.stringify(value));
  });
  const open = async (path = 'Notes/A.md', created = 10, phone = false) => {
    const file = new TFile(path);
    file.stat.ctime = created;
    const processFrontMatter = vi.fn(async (_file, update) => { update(data); });
    const plugin = new Plugin({
      fileManager: { processFrontMatter },
      vault: { getAbstractFileByPath: () => file, cachedRead: async () => 'private body should not enter local storage' },
      metadataCache: { getFileCache: () => ({ frontmatter: data }) },
      workspace: { getActiveFile: () => file },
      loadLocalStorage: (key: string) => JSON.parse(store.get(key) ?? 'null'),
      saveLocalStorage,
    } as never);
    plugin.t = (_zh: string, en: string) => en;
    const view = phone ? new PhoneInspector(plugin, () => {}) : new WriterDashboardView(new WorkspaceLeaf(), plugin);
    if (view instanceof PhoneInspector) {
      for (const el of [view.titleEl, view.contentEl]) Object.assign(el, { setText: vi.fn() });
      view.onOpen();
      await view.display(file, 'notes');
    } else {
      await view.setSource(file);
      view.showTab('notes');
    }
    const panel = view['panel'] as any;
    const type = (text: string, index = 0) => {
      if (panel.editingNoteIndex === null) panel.beginNoteEditing(index);
      const input = view.contentEl.querySelector('.ms-dashboard-note-editor') as any;
      input.value = text;
      input.trigger('input');
    };
    const cancel = () => (view.contentEl.querySelector('.ms-dashboard-note-actions') as any).children[0].click();
    return { panel, type, view, cancel, processFrontMatter };
  };
  return { store, data, saveLocalStorage, open };
}

it.each([true, false])('restores unsaved text locally across restart and a rename (phone %s)', async phone => {
  const { data, store, open } = device();
  const first = await open('Notes/A.md', 10, phone);
  first.type('第二条未保存\n草稿', 1);
  expect(store.size).toBe(1);
  expect([...store.values()][0]).not.toContain('private body');
  expect(data[PROP_NOTES]).toEqual(['原附注']);
  expect(first.processFrontMatter).not.toHaveBeenCalled();
  await first.view.onClose();
  const second = await open('Notes/New title.md', 11, phone);
  expect(second.panel.noteDraft).toBe('第二条未保存\n草稿');
  expect(second.panel.editingNoteIndex).toBe(1);
  expect(second.processFrontMatter).not.toHaveBeenCalled();
  await second.panel.saveNote();
  expect(data[PROP_NOTES]).toEqual(['原附注', '第二条未保存\n草稿']);
  expect(store.size).toBe(0);
  expect((await open()).panel.editingNoteIndex).toBeNull();
});

it('ignores a different identity at the original path and removes the draft on explicit cancel', async () => {
  const { data, store, open } = device();
  (await open()).type('临时');
  data[PROP_ID] = 'another-sheet';
  expect((await open()).panel.editingNoteIndex).toBeNull();
  data[PROP_ID] = 'sheet-123';
  const restored = await open();
  expect(restored.panel.noteDraft).toBe('临时');
  restored.cancel();
  expect(store.size).toBe(0);
  expect((await open()).panel.editingNoteIndex).toBeNull();
});

it('requires matching path and creation time for external files without an ID', async () => {
  const { data, open } = device();
  delete data[PROP_ID];
  (await open('External/A.md', 100)).type('外部');
  expect((await open('External/B.md', 100)).panel.noteDraft).toBe('');
  expect((await open('External/A.md', 101)).panel.noteDraft).toBe('');
  expect((await open('External/A.md', 100)).panel.noteDraft).toBe('外部');
});

it('keeps conflicts recoverable across restarts and rechecks identity in the write queue', async () => {
  const { data, open, store } = device();
  (await open()).type('本机草稿');
  data[PROP_NOTES] = ['远端更新'];
  const restored = await open();
  await restored.panel.saveNote();
  expect(data[PROP_NOTES]).toEqual(['远端更新']);
  expect((await open()).panel.noteDraft).toBe('本机草稿');
  data[PROP_NOTES] = ['原附注'];
  data[PROP_ID] = 'replacement';
  await restored.panel.saveNote();
  expect(data[PROP_NOTES]).toEqual(['原附注']);
  expect(store.size).toBe(1);
});

it('checkpoints newer typing against the saved revision and retains it on failed save', async () => {
  const { open, data, store } = device();
  const first = await open();
  first.type('已经保存');
  const saving = first.panel.saveNote();
  first.type('保存中继续输入');
  await saving;
  const restored = await open();
  expect(restored.panel.noteDraft).toBe('保存中继续输入');
  restored.processFrontMatter.mockRejectedValueOnce(new Error('offline'));
  await restored.panel.saveNote();
  expect(store.size).toBe(1);
  await (await open()).panel.saveNote();
  expect(data[PROP_NOTES]).toEqual(['保存中继续输入']);
  expect(store.size).toBe(0);
});

it('rejects malformed saved state and still permits explicit save when storage is full', async () => {
  const { open, store, data, saveLocalStorage } = device();
  (await open()).type('草稿');
  const key = [...store.keys()][0]!;
  for (const bad of ['invalid', '{"index":-1,"text":"bad","base":[]}', '{"index":1,"text":"bad","base":[1]}']) {
    store.set(key, bad);
    expect((await open()).panel.editingNoteIndex).toBeNull();
  }
  const current = await open();
  saveLocalStorage.mockImplementationOnce(() => { throw new Error('quota'); });
  current.type('内存中保留');
  expect(current.panel.noteDraft).toBe('内存中保留');
  await current.panel.saveNote();
  expect(data[PROP_NOTES]).toEqual(['内存中保留']);
  expect(store.size).toBe(0);
});

it('cancelling in an older window leaves the more recent draft available after restart', async () => {
  const { open } = device();
  const first = await open();
  first.type('草稿');
  const second = await open();
  second.type('最近的草稿');
  first.cancel();
  expect((await open()).panel.noteDraft).toBe('最近的草稿');
});

it('does not apply an Inspector draft to a synced replacement at the same path', async () => {
  const { plugin, source, data, panel } = await editor();
  vi.spyOn(plugin.app.vault, 'getAbstractFileByPath').mockReturnValue(new TFile(source.path));
  await panel.saveNote();
  expect(data[PROP_NOTES]).toEqual(['first']);
  expect(panel.noteDraft).toBe('未写完');
});

it('releases the phone toolbar before a delayed modal dismissal finishes', async () => {
  const { plugin } = await editor();
  const dismissed = vi.fn();
  const modal = new PhoneInspector(plugin, dismissed);
  modal.close();
  expect(dismissed).toHaveBeenCalledOnce();
  modal.close();
  modal.onClose();
  expect(dismissed).toHaveBeenCalledOnce();
});

it('limits only the inspector transition, even when the host adds it on the second frame', async () => {
  const { plugin } = await editor();
  const modal = new PhoneInspector(plugin, vi.fn());
  const frames: FrameRequestCallback[] = [];
  const updatePlaybackRate = vi.fn();
  const motion = {effect:{getTiming:()=>({duration:413})}, playbackRate:1, updatePlaybackRate};
  Object.assign(modal.containerEl, {isConnected:true, ownerDocument:{defaultView:{
    requestAnimationFrame: (run: FrameRequestCallback) => frames.push(run),
  }}});
  Object.assign(modal.modalEl, {getAnimations: () => []});
  modal.close();
  frames.shift()!(0);
  expect(updatePlaybackRate).not.toHaveBeenCalled();
  Object.assign(modal.modalEl, {getAnimations: () => [motion]});
  frames.shift()!(16);
  expect(updatePlaybackRate).toHaveBeenCalledWith(413 / 160);
  Object.assign(modal.containerEl, {isConnected:false});
  frames.shift()!(32);
  expect(updatePlaybackRate).toHaveBeenCalledOnce();
});
