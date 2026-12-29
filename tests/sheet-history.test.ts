import { processFrontMatterPreservingDates } from '../src/metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownView, TFile } from 'obsidian';
import { SheetHistory, addVersion, type Version, type HistoryStore } from '../src/sheet-history';
import { firstChange } from '../src/modals/sheet-history-modal';
import { LibraryShortcuts } from '../src/library-shortcuts';

vi.mock('obsidian', async importOriginal => ({
  ...await importOriginal<typeof import('obsidian')>(),
  getFrontMatterInfo(text: string) {
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    return { exists: !!m, frontmatter: m?.[1], contentStart: m?.[0].length ?? 0 };
  },
  parseYaml: (text: string) => ({ 'writer-id': text.match(/writer-id: (.*)/)?.[1] }),
}));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const header = '\uFEFF---\r\nwriter-id: sheet-a\r\ncolor: blue\r\n---\r\n';
function harness() {
  const file = new TFile('Notes/书.md');
  file.stat.ctime = 123;
  const editor = Object.assign(new MarkdownView(), { file, getViewData: () => 'dirty' });
  const data = { raw: header + '前稿', allowed: true, dirty: false, concurrent: '', fail: false,
    duplicate: false, moved: false, files: [file] };
  const prefs = new Map();
  const versions = new Map<string, Version[]>();
  const store: HistoryStore = {
    scan: async visit => { for (const [key, rows] of versions) visit(key, structuredClone(rows)); },
    usage: async () => ({ sheets: versions.size, versions: [...versions.values()].flat().length, bytes: 0 }),
    clear: async () => { versions.clear(); },
    list: async key => structuredClone(versions.get(key) ?? []),
    change: async (key, fn) => {
      if (data.fail) throw new Error('out of space');
      const rows = fn(await store.list(key));
      versions.set(key, structuredClone(rows));
      return rows;
    },
  };
  const app = {
    loadLocalStorage: prefs.get.bind(prefs), saveLocalStorage: prefs.set.bind(prefs),
    metadataCache: { getFileCache: () => ({ frontmatter: { 'writer-id': data.duplicate ? 'sheet-a' : '' } }) },
    workspace: { getLeavesOfType: () => data.dirty ? [{ view: editor }] : [] },
    vault: {
      getAbstractFileByPath: () => data.moved ? null : file,
      getMarkdownFiles: () => data.files,
      read: vi.fn(async () => data.raw),
      process: vi.fn(async (_file, fn) => {
        if (data.concurrent) data.raw = data.concurrent;
        data.raw = fn(data.raw);
      }),
    },
  };
  const notify = vi.fn();
  const create = (when = 0, paused = () => false) => new SheetHistory(app as never, () => data.allowed, (_, en) => en, notify, store, when, paused);
  const history = create();
  async function setup() {
    const [old] = await history.save(file, 'manual', '  Final  ');
    data.raw = header.replace('blue', 'red') + '最新稿';
    const snap = await history.snapshot(file);
    return { old: old!, snap, restore: () => history.restore(file, snap, old!.id) };
  }
  return { history, setup, file, versions, prefs, data, app, notify, create, store };
}

describe('local version history', () => {
  it('saves just the body, follows an ID across renames and supports a full rollback', async () => {
    const { history, setup, file, data, prefs } = harness();
    const { old, snap } = await setup();
    expect(old).toMatchObject({ name: 'Final', body: '前稿' });
    expect(prefs.size).toBe(0);
    file.path = 'Notes/改名.md';
    const current = await history.snapshot(file);
    expect(current.key).toBe(snap.key);
    await history.restore(file, current, old.id);
    expect(data.raw).toBe(header.replace('blue', 'red') + '前稿');
    const [backup] = await history.list(current);
    expect(backup).toMatchObject({ kind: 'before', body: '最新稿' });
    await history.restore(file, await history.snapshot(file), backup!.id);
    expect(data.raw).toBe(snap.raw);
    expect((await history.remove(current, old.id)).some(r => r.id === old.id)).toBe(false);
  });
  it('does not restore over a pending editor change, sync edit, or change of identity', async () => {
    const { setup, data, file, app } = harness();
    const { restore } = await setup();
    data.dirty = true;
    await expect(restore()).rejects.toThrow(/Unsaved/);
    data.dirty = false;
    data.raw = header.replace('sheet-a', 'sheet-b') + '最新稿';
    await expect(restore()).rejects.toThrow();
    file.path = 'Notes/moved.md';
    await expect(restore()).rejects.toThrow();
    expect(app.vault.process).not.toHaveBeenCalled();
  });
  it('checks the latest bytes inside process after making the backup', async () => {
    const { data, setup, app } = harness();
    const { restore } = await setup();
    data.concurrent = header + 'synced';
    await expect(restore()).rejects.toThrow(/synced/);
    expect(app.vault.process).toHaveBeenCalledOnce();
    expect(data.raw).toBe(data.concurrent);
  });
  it('refuses to proceed without a backup, a valid digest or a stored version', async () => {
    const { setup, data, versions, app } = harness();
    const { snap, restore } = await setup();
    data.fail = true;
    await expect(restore()).rejects.toThrow(/space/);
    data.fail = false;
    versions.get(snap.key)![0]!.body = 'damaged';
    await expect(restore()).rejects.toThrow(/damaged/);
    versions.clear();
    await expect(restore()).rejects.toThrow(/Missing/);
    expect(app.vault.process).not.toHaveBeenCalled();
    expect(data.raw).toBe(snap.raw);
  });
  it('rejects duplicate sheet IDs, replaced files and excluded folders', async () => {
    const { history, file, data } = harness();
    data.files.push(new TFile('Notes/Copy.md'));
    data.duplicate = true;
    await expect(history.snapshot(file)).rejects.toThrow(/Duplicate/);
    data.moved = true;
    await expect(history.snapshot(file)).rejects.toThrow();
    data.moved = false;
    data.allowed = false;
    await expect(history.snapshot(file)).rejects.toThrow();
  });
  it('identifies plain text by creation time and path, without writing properties', async () => {
    const { history, data, file } = harness();
    data.raw = 'external';
    const before = await history.snapshot(file);
    await history.save(file, 'manual');
    file.stat.ctime++;
    const after = await history.snapshot(file);
    expect(after.key).not.toBe(before.key);
    expect(await history.list(after)).toEqual([]);
    expect(data.raw).toBe('external');
  });
  it('cannot turn restored text into frontmatter on a plain file', async () => {
    const { history, data, file } = harness();
    data.raw = '---\ncolor: blue\n---\n---\nother: key\n---\nold';
    const [old] = await history.save(file, 'manual');
    data.raw = 'plain';
    await expect(history.restore(file, await history.snapshot(file), old!.id)).rejects.toThrow();
    expect(data.raw).toBe('plain');
  });
  it('limits auto and rollback histories separately and never rotates manual saves', () => {
    let versions: Version[] = [];
    for (let i = 0; i < 90; i++) {
      const v = { id: String(i), body: String(i), kind: ['auto', 'before', 'manual'][i % 3],
        digest: '', name: '', time: i * 300000 } as Version;
      versions = addVersion(versions, v);
      expect(addVersion(versions, { ...v, kind: 'auto' })).toBe(versions);
      expect(addVersion(versions, { ...v, kind: 'auto', body: 'changed', time: v.time + 100 })).toBe(versions);
    }
    expect(['manual', 'before', 'auto'].map(k => versions.filter(v => v.kind === k).length)).toEqual([30, 5, 12]);
  });
  it('opts in per device, debounces, throttles and cancels saves on disable or unload', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const { history, file, versions, create, app, data } = harness();
    history.edited(file);
    expect(vi.getTimerCount()).toBe(0);
    history.setAutomatic(true);
    expect(create().automatic).toBe(true);
    history.edited(file);
    await vi.advanceTimersByTimeAsync(2000);
    history.edited(file);
    await vi.advanceTimersByTimeAsync(2999);
    expect(versions.size).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(versions.size).toBe(1));
    data.raw += 'a';
    history.edited(file);
    await vi.advanceTimersByTimeAsync(5000);
    expect(app.vault.read).toHaveBeenCalledOnce();
    history.setAutomatic(false);
    history.setAutomatic(true);
    history.edited(file);
    history.dispose();
    await vi.advanceTimersByTimeAsync(400000);
    expect(app.vault.read).toHaveBeenCalledOnce();
  });
  it('clears only device history, preserves automatic saving and never edits the vault', async () => {
    const { history, file, setup, versions, data, app, create } = harness();
    const { snap } = await setup();
    history.setAutomatic(true);
    const pending = history.save(file, 'manual').catch(() => null);
    await history.clear();
    await pending;
    expect(versions.size).toBe(0);
    expect(create().automatic).toBe(true);
    expect(data.raw).toBe(snap.raw);
    expect(app.vault.process).not.toHaveBeenCalled();
  });
  it('computes the first changed line, including text appended at the end', () => {
    expect(firstChange('a\nb', 'a\nb')).toBeNull();
    expect(firstChange('a\nb', 'a\nB')).toBe(2);
    expect(firstChange('a\n', 'a\nb')).toBe(2);
  });
});

describe('device history settings', () => {
  it('preserves the 1.5.0 opt-in, works across reloads and never changes synced sheet files', () => {
    const { create, prefs, app } = harness();
    prefs.set('ulixes:auto-history-v1', true);
    const h = create();
    expect([h.automatic, h.minutes, h.limit]).toEqual([true, 5, 12]);
    h.setMinutes(1);
    h.setLimit(30);
    const after = create();
    expect([after.automatic, after.minutes, after.limit]).toEqual([true, 1, 30]);
    const other = harness().history;
    expect([other.automatic, other.minutes, other.limit]).toEqual([false, 5, 12]);
    expect(app.vault.read).not.toHaveBeenCalled();
    expect(app.vault.process).not.toHaveBeenCalled();
  });
  it('rejects invalid settings and keeps the effective values if a write fails', () => {
    const { create, prefs, app } = harness();
    prefs.set('ulixes:history-minutes-v1', -100);
    prefs.set('ulixes:history-limit-v1', '50');
    const h = create();
    expect([h.minutes, h.limit]).toEqual([5, 12]);
    expect(() => h.setMinutes(0)).toThrow();
    expect(() => h.setLimit(Infinity)).toThrow();
    app.saveLocalStorage = vi.fn();
    expect(() => h.setMinutes(15)).toThrow();
    expect(() => h.setLimit(20)).toThrow();
    expect([h.minutes, h.limit]).toEqual([5, 12]);
  });
  it('prunes only auto history on the next actual automatic write for each sheet', async () => {
    const { history, versions, file, data } = harness();
    history.setAutomatic(true);
    history.setLimit(20);
    vi.useFakeTimers();
    for (let i = 0; i < 25; i++) {
      vi.advanceTimersByTime(300000);
      data.raw = header + 'v' + i;
      await history.save(file, 'auto');
    }
    const rows = () => [...versions.values()][0]!;
    expect(rows().length).toBe(20);
    history.setLimit(5);
    expect(rows().length).toBe(20);
    await history.save(file, 'manual', 'pinned');
    await history.save(file, 'before');
    expect(rows().length).toBe(22);
    await history.save(file, 'auto');
    expect(rows().length).toBe(22);
    data.raw += 'new';
    vi.advanceTimersByTime(300000);
    await history.save(file, 'auto');
    expect(rows().map(r => r.kind)).toEqual(['auto', 'before', 'manual', 'auto', 'auto', 'auto', 'auto']);
    expect(rows().find(r => r.name === 'pinned')?.body).toBe('v24');
  });
  it('reschedules a pending edit when the interval changes in either direction', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const { history, data, app, file, versions } = harness();
    history.setAutomatic(true);
    await history.save(file, 'auto');
    data.raw += 'new';
    history.edited(file);
    history.setMinutes(30);
    await vi.advanceTimersByTimeAsync(310000);
    expect(app.vault.read).toHaveBeenCalledTimes(1);
    history.setMinutes(1);
    await vi.advanceTimersByTimeAsync(3000);
    await vi.waitFor(() => expect([...versions.values()][0]).toHaveLength(2));
    expect(app.vault.read).toHaveBeenCalledTimes(2);
  });
  it('retains the only edit after a reload during the previous save interval', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const { history, create, file, data, versions, app } = harness();
    history.setAutomatic(true);
    history.setMinutes(1);
    await history.save(file, 'auto');
    history.dispose();
    const next = create();
    data.raw += ' last edit';
    next.edited(file);
    await vi.advanceTimersByTimeAsync(3000);
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    expect([...versions.values()][0]).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(57000);
    await vi.waitFor(() => expect([...versions.values()][0]).toHaveLength(2));
    expect([...versions.values()][0]![0]!.body).toBe('前稿 last edit');
    expect(app.vault.read).toHaveBeenCalledTimes(3);
  });
});

it('does not resume an in-flight automatic save from a previous opt-in', async () => {
  const { history, file, versions } = harness();
  history.setAutomatic(true);
  const old = history.save(file, 'auto');
  history.setAutomatic(false);
  history.setAutomatic(true);
  expect(await old).toHaveLength(0);
  expect([...versions.values()].flat()).toHaveLength(0);
});

describe('1.5.2 background history and retry lifecycle', () => {
  function timers() {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const h = harness();
    h.history.setAutomatic(true);
    return h;
  }
  it('flushes a fresh edit on hide and coalesces lifecycle events without bypassing the interval', async () => {
    const { history, app, file, versions, data } = timers();
    const events = new Map<string, Function>();
    vi.stubGlobal('document', { hidden: true });
    history.mount({ registerDomEvent: (_target: unknown, type: string, fn: Function) => events.set(type, fn) } as never);
    history.edited(file);
    events.get('visibilitychange')!();
    events.get('pagehide')!();
    events.get('pageshow')!();
    await vi.waitFor(() => expect(history.status(file)).toBe(''));
    expect(app.vault.read).toHaveBeenCalledTimes(1);
    expect(versions.size).toBe(1);
    data.raw += 'one more edit';
    history.edited(file);
    history.flush(false);
    history.flush(true);
    expect(app.vault.read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300000);
    await vi.waitFor(() => expect([...versions.values()][0]).toHaveLength(2));
    expect(app.vault.process).not.toHaveBeenCalled();
  });
  it('rechecks an editor conflict on foreground without storing stale text', async () => {
    const { history, file, data, versions, notify } = timers();
    data.dirty = true;
    history.edited(file);
    history.flush(false);
    await vi.waitFor(() => expect(history.failed(file)).toBe(true));
    expect(versions.size).toBe(0);
    data.dirty = false;
    data.raw = header + 'committed';
    history.flush(true);
    await vi.waitFor(() => expect(history.status(file)).toBe(''));
    expect([...versions.values()][0]![0]!.body).toBe('committed');
    expect(notify).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('backs off, stops after three retries, allows manual recovery and reports a new failure later', async () => {
    const { history, file, data, versions, notify, app } = timers();
    const record = vi.fn();
    const off = history.observe(record);
    data.fail = true;
    history.edited(file);
    for (const [index, ms] of [3000, 5000, 20000, 60000].entries()) {
      await vi.advanceTimersByTimeAsync(ms);
      await vi.waitFor(() => expect(history.failed(file)).toBe(true));
      expect(app.vault.read).toHaveBeenCalledTimes(index + 1);
    }
    expect(history.status(file)).toContain('Check storage');
    expect(history.failureCount).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]?.[0]).toContain('Retry in Version History');
    await vi.advanceTimersByTimeAsync(600000);
    expect(app.vault.read).toHaveBeenCalledTimes(4);
    expect(versions.size).toBe(0);
    off();
    record.mockClear();
    data.fail = false;
    history.retry(file);
    await vi.waitFor(() => expect(versions.size).toBe(1));
    expect(record).not.toHaveBeenCalled();
    expect(history.failureCount).toBe(0);
    data.fail = true;
    data.raw += 'next';
    history.edited(file);
    await vi.advanceTimersByTimeAsync(300000);
    await vi.waitFor(() => expect(history.failed(file)).toBe(true));
    expect(notify).toHaveBeenCalledTimes(1);
    history.setAutomatic(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(history.failureCount).toBe(0);
  });
  it('does not retry queued work after disposal, clearing, or turning off history', async () => {
    for (const action of ['clear', 'off', 'dispose']) {
      const { history, app, file, data, versions } = timers();
      data.fail = true;
      history.edited(file);
      history.flush(false);
      await vi.waitFor(() => expect(history.failureCount).toBe(1));
      data.fail = false;
      if (action === 'clear') await history.clear();
      else if (action === 'off') history.setAutomatic(false);
      else history.dispose();
      history.flush(true);
      await vi.advanceTimersByTimeAsync(900000);
      expect(app.vault.read).toHaveBeenCalledOnce();
      expect(versions.size).toBe(0);
    }
  });
});

describe('1.5.2 copies and portable backups', () => {
  it('uses verified old text and current properties, and never writes the original', async () => {
    const { history, setup, file, data, app } = harness();
    const { snap, old } = await setup();
    const copy = await history.contentForCopy(file, snap, old.id);
    expect(copy).toBe(header.slice(1).replace('blue', 'red') + '前稿');
    expect(data.raw).toBe(snap.raw);
    expect(app.vault.process).not.toHaveBeenCalled();
    data.raw += 'cloud';
    await expect(history.contentForCopy(file, snap, old.id)).rejects.toThrow(/synced/);
  });
  it('round trips saved text only and includes unlinked histories only in a full backup', async () => {
    const { history, setup, file, versions, app } = harness();
    const { snap, old } = await setup();
    versions.set('id:orphan', [old]);
    const one = JSON.parse(await history.backup({ file, expected: snap }));
    expect(one).toMatchObject({ format: 'ulixes-history', version: 1, scope: 'sheet',
      sheets: [{ key: snap.key, path: file.path, versions: [old] }] });
    expect(JSON.stringify(one)).not.toContain('color:');
    const md = await history.exportSheet({ file, expected: snap }, 'Mac');
    expect(md).toContain('前稿');
    expect(md).not.toMatch(/id:orphan|writer-id:|color:|digest/);
    expect(md.match(/^## /gm)).toHaveLength(1);
    const all = JSON.parse(await history.backup());
    expect(all.scope).toBe('vault');
    expect(all.sheets).toHaveLength(2);
    expect(all.sheets[1].key).toBe('id:orphan');
    expect(app.vault.process).not.toHaveBeenCalled();
  });
  it('links a moved sheet in a full export but never guesses between matching IDs across folders', async () => {
    const { history, setup, app, data } = harness();
    const { snap } = await setup();
    const moved = new TFile('Elsewhere/Moved.md');
    data.files = [moved];
    data.duplicate = true; // Indexed metadata now contains the saved ID.
    const linked = JSON.parse(await history.backup());
    expect(linked.sheets).toMatchObject([{ key: snap.key, path: moved.path }]);
    data.files.push(new TFile('Notes/Copy.md'));
    const ambiguous = JSON.parse(await history.backup());
    expect(ambiguous.sheets[0]).not.toHaveProperty('path');
    expect(ambiguous.sheets[0].versions).toEqual(linked.sheets[0].versions);
    expect(app.vault.process).not.toHaveBeenCalled();
  });

  it('skips vault lookups for empty history and rechecks the lock after the store read', async () => {
    const { setup, app, store, create, history } = harness();
    const scans = vi.spyOn(app.vault, 'getMarkdownFiles');
    const lookups = vi.spyOn(app.vault, 'getAbstractFileByPath');
    await expect(history.backup()).rejects.toThrow(/No saved/);
    expect(scans).not.toHaveBeenCalled();
    expect(lookups).not.toHaveBeenCalled();
    await setup();
    scans.mockClear();
    let locked = false;
    const scan = store.scan;
    store.scan = async visit => { await scan(visit); locked = true; };
    await expect(create(0, () => locked).backup()).rejects.toThrow();
    expect(scans).not.toHaveBeenCalled();
  });

  it('locates legacy exports directly, validating creation time, ownership and migration collisions', async () => {
    const { setup, create, versions, app, data } = harness();
    const { old } = await setup();
    const history = create(200);
    const path = 'Ulixes/Work/Example.MD';
    const moved = new TFile(path);
    const original = new TFile('Ulysses/Work/Example.MD');
    original.stat.ctime = moved.stat.ctime = 123;
    versions.clear();
    versions.set('file:123:' + original.path, [old]);
    versions.set('file:123:../invalid.md', [old]);
    versions.set('file:123:Missing.md', [old]);
    const files = new Map([[path, moved]]);
    const find = vi.fn((p: string) => files.get(p) ?? null);
    Object.assign(app.vault, { getAbstractFileByPath: find });
    const scans = vi.spyOn(app.vault, 'getMarkdownFiles');
    app.vault.read.mockClear();
    const exported = async () => JSON.parse(await history.backup()).sheets;
    const rows = await exported();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ path, versions: [old] });
    expect(rows[1]).not.toHaveProperty('path');
    expect(rows[2]).not.toHaveProperty('path');
    expect(find.mock.calls.flat()).toEqual([original.path, path, 'Missing.md']);
    files.set(original.path, original);
    expect((await exported())[0]).not.toHaveProperty('path');
    files.delete(original.path);
    moved.stat.ctime++;
    expect((await exported())[0]).not.toHaveProperty('path');
    moved.stat.ctime--;
    data.duplicate = true;
    expect((await exported())[0]).not.toHaveProperty('path');
    expect(scans).not.toHaveBeenCalled();
    expect(app.vault.read).not.toHaveBeenCalled();
  });

  it('uses one fresh metadata pass for a mixed export, even if a copy arrives during the store read', async () => {
    const { history, setup, versions, app, file, data, store } = harness();
    const { old } = await setup();
    const legacy = new TFile('Archive/Legacy.md');
    legacy.stat.ctime = 123;
    versions.set('file:123:' + legacy.path, [old]);
    versions.set('id:missing', [old]);
    data.files = [file, legacy, ...Array.from({ length: 10000 }, (_, i) => new TFile('Other/' + i + '.md'))];
    const duplicate = new TFile('Elsewhere/Copy.md');
    const scan = store.scan;
    store.scan = async visit => { await scan(visit); data.files.push(duplicate); };
    const metadata = vi.fn((f: TFile) => ({ frontmatter: {
      'writer-id': f === file || f === duplicate ? 'sheet-a' : undefined,
    } }));
    Object.assign(app.metadataCache, { getFileCache: metadata });
    const scans = vi.spyOn(app.vault, 'getMarkdownFiles');
    app.vault.read.mockClear();
    const rows = JSON.parse(await history.backup()).sheets;
    expect(rows).toHaveLength(3);
    expect(rows[0]).not.toHaveProperty('path');
    expect(rows[1]).toMatchObject({ path: legacy.path, versions: [old] });
    expect(rows[2]).not.toHaveProperty('path');
    expect(scans).toHaveBeenCalledOnce();
    expect(metadata).toHaveBeenCalledTimes(data.files.length);
    expect(app.vault.read).not.toHaveBeenCalled();
    expect(app.vault.process).not.toHaveBeenCalled();
  });

  it('keeps malformed ID records in the export without searching every file for an impossible owner', async () => {
    const { history, setup, versions, app } = harness();
    const { old } = await setup();
    versions.clear();
    for (const key of ['id:', 'id:bad/name', 'id:' + 'x'.repeat(129)]) versions.set(key, [old]);
    const scans = vi.spyOn(app.vault, 'getMarkdownFiles');
    const rows = JSON.parse(await history.backup()).sheets;
    expect(rows).toEqual([...versions.keys()].map(key => ({ key, versions: [old] })));
    expect(scans).not.toHaveBeenCalled();
  });

  it('finishes an ID-only export once every requested owner is ambiguous', async () => {
    const { history, setup, versions, app, file, data } = harness();
    const { old } = await setup();
    versions.set('id:sheet-b', [old]);
    data.files = [file, new TFile('Elsewhere/B.md'), new TFile('Elsewhere/B2.md'), new TFile('Elsewhere/A2.md'),
      ...Array.from({length: 10000}, (_, i) => new TFile('Extra/' + i + '.md'))];
    const metadata = vi.fn((f:TFile) => ({frontmatter:{'writer-id': f.name.startsWith('B') ? 'sheet-b' : 'sheet-a'}}));
    Object.assign(app.metadataCache, {getFileCache: metadata});
    app.vault.read.mockClear();
    expect(JSON.parse(await history.backup()).sheets).toEqual([...versions.keys()].map(key => ({ key, versions:[old] })));
    expect(metadata).toHaveBeenCalledTimes(4);
    expect(app.vault.read).not.toHaveBeenCalled();
  });

  it('rejects missing or damaged versions and refuses empty exports', async () => {
    const { history, setup, file, versions } = harness();
    await expect(history.backup()).rejects.toThrow(/No saved/);
    const { snap, old } = await setup();
    versions.get(snap.key)![0]!.body = 'corruption';
    await expect(history.backup()).rejects.toThrow(/damaged/);
    await expect(history.backup({ file, expected: snap })).rejects.toThrow(/damaged/);
    await expect(history.exportSheet({ file, expected: snap }, 'Mac')).rejects.toThrow(/damaged/);
    await expect(history.contentForCopy(file, snap, old.id)).rejects.toThrow(/damaged/);
    await history.remove(snap, old.id);
    await expect(history.contentForCopy(file, snap, old.id)).rejects.toThrow(/Missing/);
  });
});

describe('retention and restore races', () => {
  it('does not postpone automatic history indefinitely during sustained typing', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const {history, file, data, versions} = harness();
    history.setMinutes(1);
    history.setAutomatic(true);
    for (let i = 0; i < 30; i++) {
      data.raw += '字';
      history.edited(file);
      await vi.advanceTimersByTimeAsync(1000);
    }
    // Let the real async digest complete at the first deadline, without
    // advancing another virtual second and superseding its job.
    await vi.waitFor(() => expect([...versions.values()][0]?.[0]?.body).toBe('前稿' + '字'.repeat(30)));
  });
  it('keeps an automatic job scheduled during a failed restore', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const {history, setup, file, app} = harness();
    const {restore} = await setup();
    history.setAutomatic(true);
    app.vault.process.mockImplementationOnce(async () => {
      history.edited(file);
      throw new Error('offline');
    });
    await expect(restore()).rejects.toThrow();
    expect(history.status(file)).toContain('pending');
  });
  it('keeps a pending automatic job if the vault rejects a restore', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const {history, setup, file, app} = harness();
    const {restore} = await setup();
    history.setAutomatic(true);
    history.edited(file);
    app.vault.process.mockRejectedValueOnce(new Error('offline'));
    await expect(restore()).rejects.toThrow();
    expect(history.status(file)).toContain('pending');
  });
  it('requires an independently readable rollback version before writing the original', async () => {
    const {history, setup, app, versions, data} = harness();
    const {snap, restore} = await setup();
    const save = history.save.bind(history);
    vi.spyOn(history,'save').mockImplementationOnce(async (...args) => {
      const rows = await save(...args);
      versions.get(snap.key)![0]!.body = 'corrupt backup';
      return rows;
    });
    await expect(restore()).rejects.toThrow();
    expect(app.vault.process).not.toHaveBeenCalled();
    expect(data.raw).toBe(snap.raw);
  });
  it('does not report success or retry over an immediate synced edit after restore', async () => {
    const {setup, app, data, versions} = harness();
    const {snap, restore} = await setup();
    app.vault.process.mockImplementationOnce(async (_file, fn) => {
      fn(data.raw);
      data.raw = header + 'newer sync';
    });
    await expect(restore()).rejects.toThrow();
    expect(data.raw).toBe(header + 'newer sync');
    expect(app.vault.process).toHaveBeenCalledOnce();
    expect(versions.get(snap.key)![0]!.body).toBe(snap.body);
  });
  it('checks a no-op restore against current disk content', async () => {
    const {file, history, data} = harness();
    const [old] = await history.save(file,'manual');
    const snap = await history.snapshot(file);
    data.raw += ' newer';
    await expect(history.restore(file, snap, old!.id)).rejects.toThrow();
  });
});

it('keeps existing path-based history after the library move without adopting newer files', async () => {
  const { file, data, history, create } = harness();
  file.path = 'Ulysses/Notes/Test.md';
  data.raw = 'before';
  await history.save(file, 'manual');
  file.path = 'Ulixes/Notes/Test.md';
  const moved = create(200);
  expect(await moved.list(await moved.snapshot(file))).toHaveLength(1);
  file.stat.ctime = 300;
  expect((await moved.snapshot(file)).key).toBe('file:300:Ulixes/Notes/Test.md');
});

it('turns off automatic versions when the host removes falsy preferences, without clearing history', async () => {
  const { history, app, prefs, setup, create, versions } = harness();
  app.saveLocalStorage = (key, value) => value ? prefs.set(key,value) : prefs.delete(key);
  await setup();
  history.setAutomatic(true);
  expect(create().automatic).toBe(true);
  history.setAutomatic(false);
  expect(history.automatic).toBe(false);
  expect(create().automatic).toBe(false);
  expect(versions.size).toBe(1);
  history.setAutomatic(true);
  app.saveLocalStorage = vi.fn();
  expect(() => history.setAutomatic(false)).toThrow();
  expect(history.automatic).toBe(true);
});

it('keeps a pending draft through a long device lock without exhausting retries', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window',{setTimeout,clearTimeout});
  const {create,file,data,app,notify}=harness();
  let locked=false;
  const history=create(0,()=>locked);
  history.setAutomatic(true);
  history.edited(file);
  locked=true;
  data.allowed=false;
  history.flush(false);
  await vi.advanceTimersByTimeAsync(120000);
  expect(app.vault.read).not.toHaveBeenCalled();
  expect(history.failureCount).toBe(0);
  expect(notify).not.toHaveBeenCalled();
  locked=false;
  data.allowed=true;
  history.flush(true);
  await vi.waitFor(()=>expect(history.status(file)).toBe(''));
  expect((await history.list(await history.snapshot(file)))[0]?.body).toBe('前稿');
});

it('keeps a verified automatic checkpoint when the same stored text has a broken digest',async()=>{
  const {history,file,versions}=harness();
  history.setAutomatic(true);
  const snap=await history.snapshot(file);
  await history.save(file,'auto');
  versions.get(snap.key)![0]!.digest='damaged';
  const [fresh]=await history.save(file,'auto');
  expect(fresh!.digest).not.toBe('damaged');
  expect(await history.contentForCopy(file,snap,fresh!.id)).toContain('前稿');
});

it('preserves the selected rollback if sync interrupts a restore with all five slots filled',async()=>{
  const {history,file,data}=harness();
  for(let i=0;i<5;i++) {
    data.raw=header+'稿件'+i;
    await history.save(file,'before');
  }
  data.raw=header+'当前稿';
  const snap=await history.snapshot(file);
  const selected=(await history.list(snap))[4]!;
  data.concurrent=header+'同步稿';
  await expect(history.restore(file,snap,selected.id)).rejects.toThrow();
  const rows=await history.list(snap);
  expect(rows).toHaveLength(5);
  expect(rows).toContainEqual(selected);
  expect(rows[0]!.body).toBe('当前稿');
  expect(data.raw).toBe(data.concurrent);
});

it('refuses to restore over a replacement file while an obsolete editor still owns its path',async()=>{
  const {app,file,setup}=harness();
  const {restore,snap}=await setup();
  const stale=Object.assign(new MarkdownView(),{file:new TFile(file.path),getViewData:()=>snap.raw});
  Object.assign(app.workspace,{getLeavesOfType:()=>[{view:stale}]});
  await expect(restore()).rejects.toThrow();
  expect(app.vault.process).not.toHaveBeenCalled();
});

async function unnumbered() {
  const ctx=harness();
  const {app,history,store,file,data,versions}=ctx;
  store.move=async(from,to,rows,guard)=>{
    guard();
    if(data.fail || versions.has(to)) throw Error('interrupted');
    expect(versions.get(from)).toEqual(rows);
    versions.set(to,rows);
    versions.delete(from);
  };
  Object.assign(app,{fileManager:{processFrontMatter:async(_:TFile,update:(p:Record<string,unknown>)=>void)=>{
    const props:Record<string,unknown>={};
    update(props);
    if (props['writer-id'])data.raw=header+data.raw;
  }}});
  data.raw='First';
  const original=await history.snapshot(file);
  await history.save(file,'manual','Alpha',original);
  data.raw='Next';
  const assign=()=>processFrontMatterPreservingDates(app as never,file,props=>{props['writer-id']='sheet-a';},data.raw);
  return {...ctx,original,assign};
}
it('links an earlier draft on first ID assignment and follows a rename', async()=>{
  const {assign,file,history,original,data}=await unnumbered();
  await assign();
  file.path='Notes/Renamed.md';
  expect(data.raw).toBe(header+'Next');
  const now=await history.snapshot(file);
  expect(await history.list(now)).toMatchObject([{name:'Alpha',body:'First'}]);
  expect(await history.list(original)).toEqual([]);
});
it('retries a failed history move after restart without rewriting the sheet', async()=>{
  const {assign,file,history,original,data,create}=await unnumbered();
  data.fail=true;await assign();
  expect(await history.list(original)).toHaveLength(1);
  history.dispose();data.fail=false;
  const next=create();
  expect(await next.list(await next.snapshot(file))).toMatchObject([{name:'Alpha'}]);
  expect(data.raw).toBe(header+'Next');
});
it.each(['ctime','path','body','old build','duplicate','occupied ID'])('keeps history separate after %s',async(kind)=>{
  const {assign,file,history,original,data,versions}=await unnumbered();
  if(kind==='old build') data.raw=header+data.raw;
  else {data.fail=true;await assign();data.fail=false;}
  if(kind==='ctime')file.stat.ctime++;
  if(kind==='path')file.path='Notes/other.md';
  if(kind==='body')data.raw=header+'Different';
  if(kind==='duplicate'){data.files.push(new TFile('Notes/other.md'));data.duplicate=true;}
  if(kind==='occupied ID')versions.set('id:sheet-a',[]);
  if(kind==='duplicate'||kind==='occupied ID')await expect(history.snapshot(file)).rejects.toThrow();
  else {
    const snap=await history.snapshot(file);
    expect(await history.list(snap)).toEqual([]);
    if(kind==='old build')expect(await history.hasEarlierHistory(file,snap)).toBe(true);
  }
  expect(await history.list(original)).toMatchObject([{name:'Alpha',body:'First'}]);
});
it('aborts ID assignment when the local link cannot be recorded',async()=>{
  const {assign,history,app,data,original}=await unnumbered();
  app.saveLocalStorage=()=>{throw Error('quota');};
  await expect(assign()).rejects.toThrow('quota');
  expect(data.raw).toBe('Next');
  expect(await history.list(original)).toHaveLength(1);
});

it.each(['apply','stale','failed','keep'] as const)('reviews only the affected versions and guards decisions (%s)',async mode=>{
  const {history,setup,data,file,create,app}=harness();
  const {old,snap}=await setup();
  const current=(await history.save(file,'manual','Current'))[0]!;
  (history as any).versionsChanged(snap.key,[old.id,current.id,'unrelated']);
  if (mode==='failed') data.fail=true;
  if (mode==='stale') data.concurrent=header+'在别处修改';
  const choose=history.resolveEdits(file,snap,old,current,mode==='keep'?snap.body:'合并后的内容');
  if (mode==='failed'||mode==='stale') {
    await expect(choose).rejects.toThrow();
    expect(create().needsReview(snap.key,old.id)).toBe(true);
    expect(data.raw).toBe(mode==='stale'?data.concurrent:snap.raw);
    return;
  }
  await choose;
  expect(data.raw).toBe(mode==='keep'?snap.raw:snap.prefix+'合并后的内容');
  expect(create().needsReview(snap.key,old.id)).toBe(false);
  expect(create().needsReview(snap.key,'unrelated')).toBe(true);
  if (mode==='keep') expect(app.vault.process).not.toHaveBeenCalled();
  else expect((await history.list(snap)).some(row=>row.kind==='before' && row.body===snap.body)).toBe(true);
});

it('attributes the banner only to the unique other pending draft and never guesses after edits', async () => {
  const {history,setup,file,versions,data}=harness();
  const {old,snap}=await setup();
  const current=(await history.save(file,'manual','Current'))[0]!;
  const phone={...old,conflict:true,origin:'iPhone'};
  const mac={...current,conflict:true,origin:'Mac'};
  versions.set(snap.key,[mac,phone]);
  (history as any).versionsChanged(snap.key,[phone.id,mac.id,'third']);
  expect(await history.pendingOrigin(snap.key,data.raw)).toBe('iPhone');
  expect(await history.pendingOrigin(snap.key,header+old.body)).toBe('Mac');
  expect(await history.pendingOrigin(snap.key,data.raw+'更多')).toBeUndefined();
  versions.set(snap.key,[mac,phone,{...phone,id:'third',body:'其他版本'}]);
  expect(await history.pendingOrigin(snap.key,data.raw)).toBeUndefined();
  history.reviewed(snap.key,[phone.id,'third']);
  expect(await history.pendingOrigin(snap.key,data.raw)).toBeUndefined();
});

describe('history ownership scan budget', () => {
  function mounted() {
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {});
    const h = harness();
    const events = new Map<string, () => void>();
    const scans = vi.spyOn(h.app.vault, 'getMarkdownFiles');
    const ids = new Map<TFile, string | null>([[h.file, 'sheet-a']]);
    const on = (event: string, invalidate: () => void) => events.set(event, invalidate);
    Object.assign(h.app.vault, { on });
    Object.assign(h.app.metadataCache, { on, getFileCache: (f: TFile) => ids.get(f) === null
      ? null : { frontmatter: { 'writer-id': ids.get(f) } } });
    h.history.mount({ registerEvent: vi.fn(), registerDomEvent: vi.fn() } as never);
    const duplicate = () => {
      const copy = new TFile('Other/Copy.md');
      ids.set(copy, 'sheet-a');
      h.data.files.push(copy);
    };
    return { ...h, events, ids, duplicate, scans };
  }

  it('reuses a complete export lookup for the next read, never to authorize a write or a second export', async () => {
    const { history, file, setup, scans, data, duplicate, versions, events } = mounted();
    const { old } = await setup();
    versions.set('id:missing', [old]);
    data.files.push(...Array.from({length: 10000}, (_, i) => new TFile('Other/' + i + '.md')));
    events.get('changed')!();
    scans.mockClear();
    expect(JSON.parse(await history.backup()).sheets[0].path).toBe(file.path);
    await history.snapshot(file);
    expect(scans).toHaveBeenCalledOnce();
    duplicate();
    await expect(history.save(file, 'manual')).rejects.toThrow(/Duplicate/);
    expect(JSON.parse(await history.backup()).sheets[0]).not.toHaveProperty('path');
    await expect(history.snapshot(file)).rejects.toThrow(/Duplicate/);
  });

  it('never publishes a partial export index or reuses a lookup when the vault changes', async () => {
    const { history, setup, file, events, ids, data, scans, duplicate } = mounted();
    await setup();
    const pending = new TFile('Other/Pending.md');
    data.files.push(pending);
    ids.set(pending, null);
    scans.mockClear();
    await history.backup();
    ids.set(pending, 'sheet-a');
    await expect(history.snapshot(file)).rejects.toThrow(/Duplicate/);
    expect(scans).toHaveBeenCalledTimes(2);
    ids.set(pending, 'sheet-b');
    await history.backup();
    duplicate();
    events.get('changed')!();
    await expect(history.snapshot(file)).rejects.toThrow(/Duplicate/);
    expect(scans).toHaveBeenCalledTimes(4);
  });

  it('stops at a foreign owner and discards that incomplete pass before a retry', async () => {
    const { history, file, app, scans, data, ids } = mounted();
    const other = new TFile('Other/Copy.md');
    ids.set(other, 'sheet-a');
    data.files = [other, ...Array.from({length: 10000}, (_, i) => new TFile('Other/' + i + '.md')), file];
    const get = vi.spyOn(app.metadataCache, 'getFileCache');
    await expect(history.snapshot(file)).rejects.toThrow(/Duplicate/);
    expect(get).toHaveBeenCalledOnce();
    ids.set(other, 'sheet-b');
    expect((await history.snapshot(file)).key).toBe('id:sheet-a');
    expect(scans).toHaveBeenCalledTimes(2);
  });

  it('keeps looking for legacy records even after all stable IDs have duplicates', async () => {
    const { history, setup, duplicate, data, versions, scans } = mounted();
    const { old } = await setup();
    duplicate();
    const legacy = new TFile('Other/Older.md');
    legacy.stat.ctime = 100;
    data.files.push(legacy);
    versions.set('file:100:' + legacy.path, [old]);
    scans.mockClear();
    const rows = JSON.parse(await history.backup()).sheets;
    expect(rows[0]).not.toHaveProperty('path');
    expect(rows[1]).toMatchObject({path:legacy.path});
    expect(scans).toHaveBeenCalledOnce();
  });

  it('shares only the identity lookup across consecutive reads, never the contents', async () => {
    const { history, app, file, scans, data } = mounted();
    for (let i = 0; i < 10000; i++) data.files.push(new TFile('Other/' + i + '.md'));
    expect(scans).not.toHaveBeenCalled();
    for (let i = 0; i < 10; i++) {
      data.raw = header + String(i);
      expect((await history.snapshot(file)).body).toBe(String(i));
    }
    expect(scans).toHaveBeenCalledOnce();
    expect(app.vault.read).toHaveBeenCalledTimes(10);
    await history.save(file, 'manual');
    expect(scans).toHaveBeenCalledTimes(2);
  });

  it('shares a complete pass across alternating sheets and discards it on same-size edits', async () => {
    const { history, app, file, scans, data, ids, events } = mounted();
    const second = new TFile('Other/B.md');
    ids.set(second, 'sheet-b');
    data.files.push(second);
    for (let i = 0; i < 9999; i++) {
      const other = new TFile('Elsewhere/' + i + '.md');
      data.files.push(other);
      ids.set(other, 'id-' + i);
    }
    Object.assign(app.vault, { getAbstractFileByPath: (path: string) => path === file.path ? file : second });
    for (let i = 0; i < 40; i++) {
      const active = i % 2 ? second : file;
      data.raw = header.replace('sheet-a', ids.get(active)!) + i;
      expect((await history.snapshot(active)).body).toBe(String(i));
    }
    expect(app.vault.read).toHaveBeenCalledTimes(40);
    expect(scans).toHaveBeenCalledOnce();
    ids.set(data.files.at(-1)!, 'sheet-b');
    events.get('changed')!();
    await expect(history.snapshot(second)).rejects.toThrow(/Duplicate/);
  });

  it('shares a fresh relink pass with history but never relinks from a warm history index', async () => {
    const { history, app, file, scans, data, duplicate } = mounted();
    const links = new LibraryShortcuts(app as never, () => true, vi.fn(), history.owners);
    Object.assign(app.vault, { getAbstractFileByPath: (path: string) => path === file.path ? file : null });
    links.remember(file);
    file.path = 'Notes/Renamed.md';
    expect(links.recoverMoved()).toBe(true);
    await history.snapshot(file);
    expect(scans).toHaveBeenCalledOnce();
    file.path = 'Notes/Changed.md';
    duplicate();
    expect(links.recoverMoved()).toBe(false);
    expect(links.opened()).toHaveLength(0);
    data.files.pop();
    expect(links.recoverMoved()).toBe(true);
    expect(links.opened()[0]?.file).toBe(file);
  });

  it.each(['create', 'rename', 'delete', 'modify', 'changed', 'deleted', 'resolve', 'resolved', 'resume', 'hide'])(
    'discards the previous owner on %s', async event => {
      const { history, file, events, duplicate } = mounted();
      await history.snapshot(file);
      duplicate();
      if (event === 'resume') history.resumeSharing();
      else if (event === 'hide') history.flush(false);
      else events.get(event)!();
      await expect(history.snapshot(file)).rejects.toThrow(/Duplicate/);
    });

  it('retries missing owners and partial metadata, even before a change event', async () => {
    const { history, file, ids, scans, data } = mounted();
    ids.delete(file);
    await history.snapshot(file);
    const copy = new TFile('Other/Copy.md');
    data.files.push(copy);
    ids.set(copy, null);
    ids.set(file, 'sheet-a');
    await history.snapshot(file);
    ids.set(copy, 'sheet-a');
    await expect(history.snapshot(file)).rejects.toThrow(/Duplicate/);
    data.files.pop();
    await history.snapshot(file);
    expect(scans).toHaveBeenCalledTimes(4);
  });

  it('rejects a duplicate arriving inside a queued write before metadata notifications', async () => {
    const { history, file, duplicate, store, versions } = mounted();
    const change = store.change;
    store.change = (key, update) => { duplicate(); return change(key, update); };
    await expect(history.save(file, 'manual')).rejects.toThrow(/Duplicate/);
    expect(versions.size).toBe(0);
    await expect(history.snapshot(file)).rejects.toThrow(/Duplicate/);
  });

  it('keeps the in-process check when restoring despite a delayed duplicate notification', async () => {
    const { setup, app, data, duplicate } = mounted();
    const { restore } = await setup();
    const raw = data.raw;
    app.vault.process.mockImplementationOnce(async (_file, update) => {
      duplicate();
      data.raw = update(data.raw);
    });
    await expect(restore()).rejects.toThrow(/Duplicate/);
    expect(data.raw).toBe(raw);
  });
});
