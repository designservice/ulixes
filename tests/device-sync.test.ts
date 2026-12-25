import { EditorState, Text, Transaction } from '@codemirror/state';
import { MarkdownView, TFile, type App } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Plugin from '../src/main';
import { incomingDocument, SheetHistory, type HistoryStore, type Version } from '../src/sheet-history';
import { NotesRepository } from '../src/notes/notes-repository';
import { WritingRepository } from '../src/repository';
import { DEFAULT_SETTINGS } from '../src/types';
import { PROP_GOAL, PROP_ID } from '../src/constants';
import { propertiesOf } from '../src/sheet-model';

// Two independent local replicas. Delivery is explicit: no file system, cloud
// service, real Obsidian registry or shared history. Only synthetic Markdown.
vi.mock('obsidian', async original => ({
  ...await original<typeof import('obsidian')>(),
  getFrontMatterInfo(text: string) {
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
    return { exists: !!match, frontmatter: match?.[1], contentStart: match?.[0].length ?? 0 };
  },
  parseYaml(text: string) {
    return Object.fromEntries(text.split(/\r?\n/).map(line => {
      const i = line.indexOf(':');
      return [line.slice(0,i), JSON.parse(line.slice(i+1))];
    }));
  },
}));

const base = { [PROP_ID]: 'demo-a', [PROP_GOAL]: 100 };
function sheet(body: string, props: Record<string, unknown> = base) {
  return '---\n' + Object.entries(props).map(([k,v]) => k + ': ' + JSON.stringify(v)).join('\n') + '\n---\n' + body;
}

function device(path = 'Notes/demo.md') {
  const file = new TFile(path);
  let disk = sheet('起始');
  let unavailable = false;
  let beforeWrite = () => {};
  let doc = Text.of(disk.split('\n'));
  let cached = propertiesOf(disk);
  Object.assign(file.stat, {ctime:10,mtime:20,size:disk.length});
  const files = [file];
  const editor = { cm: {state:{doc}}, getValue: vi.fn(() => doc.toString()) };
  const view = Object.assign(new MarkdownView(), {file, editor, getViewData: () => doc.toString()});
  const prefs = new Map<string, unknown>();
  const events = new Map<string, Function>();
  const on = (event: string, handler: Function) => events.set(event, handler);
  const rows = new Map<string, Version[]>();
  const otherIds = new Map<TFile,string>();
  const store: HistoryStore = {
    list: async key => structuredClone(rows.get(key) ?? []),
    change: async (key, update) => {
      const next = update(structuredClone(rows.get(key) ?? []));
      rows.set(key, structuredClone(next));
      return next;
    },
    usage: async () => ({bytes:0, sheets:rows.size, versions:[...rows.values()].flat().length}),
    scan: async visit => { for (const [k,v] of rows) visit(k, structuredClone(v)); },
    clear: async () => { rows.clear(); },
  };
  const vault = {
    on, getMarkdownFiles: () => files, getAbstractFileByPath: (p:string) => files.find(f => f.path === p) ?? null,
    read: vi.fn(async () => { if (unavailable) throw new Error('offline'); return disk; }),
    process: vi.fn(async (_f:TFile, transform:(text:string)=>string) => {
      beforeWrite();
      disk = transform(disk);
      return disk;
    }),
  };
  const app = {
    saveLocalStorage: prefs.set.bind(prefs), loadLocalStorage: prefs.get.bind(prefs), vault,
    workspace: { on, getActiveFile: () => file, getLeavesOfType: () => [{view}] },
    metadataCache: {on, getFileCache: (target:TFile) => ({frontmatter:otherIds.has(target) ? {[PROP_ID]:otherIds.get(target)} : cached})},
    fileManager: { processFrontMatter: async (_f:TFile, change:(p:Record<string,unknown>)=>void) => {
      beforeWrite();
      const props = propertiesOf(disk)!;
      change(props);
      disk = sheet(disk.split('\n---\n')[1]!, props);
    }},
  } as unknown as App;
  const history = new SheetHistory(app, () => true, (_,en) => en, vi.fn(), store);
  const notes = new NotesRepository(app, () => 'Notes');
  const projects = new WritingRepository(app, () => DEFAULT_SETTINGS);
  const plugin = new Plugin(app) as any;
  Object.assign(plugin, { history, notesRepository:notes, repository:projects, isOdysseyWritingFile:()=>true,
    isOdysseyFile:()=>false, scheduleStatusUpdate:vi.fn() });
  plugin.registerWorkspaceEvents();
  function display(raw:string) { editor.cm.state.doc = doc = Text.of(raw.split('\n')); }
  function receive(raw:string, staleIndex = false) {
    disk = raw;
    display(raw);
    if (!staleIndex) cached = propertiesOf(raw);
    // Deliberately keep object, mtime and size stable, even across replacements.
    events.get('modify')!(file);
  }
  function sync(raw:string, remote = false) {
    const state = EditorState.create({doc:doc.toString(), extensions:[incomingDocument]});
    const tx = state.update({changes:{from:0,to:state.doc.length,insert:raw},
      annotations:remote ? Transaction.remote.of(true) : Transaction.userEvent.of('set')});
    receive(raw);
    events.get('editor-change')!({cm:{state:tx.state}}, {file});
  }
  function edit(raw:string) {
    display(raw);
    events.get('editor-change')!(editor, {file});
    receive(raw);
  }
  return {
    plugin, events, file, files, store, history, notes, projects, vault, edit, receive, sync, display, editor, rows, otherIds,
    read: () => disk, offline: (flag:boolean) => { unavailable = flag; },
    intercept: (fn:()=>void) => { beforeWrite = fn; },
    versions: () => [...rows.values()].flat().map(row => row.body),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', {setTimeout,clearTimeout});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('two-device sync delivery', () => {
  it.each([true,false])('keeps both offline edits recoverable when the phone wins = %s', async phoneWins => {
    const mac = device(), phone = device();
    for (const d of [mac, phone]) d.history.setAutomatic(true);
    mac.edit(sheet('甲端'));
    phone.edit(sheet('乙端'));
    const winner = phoneWins ? phone : mac;
    const loser = phoneWins ? mac : phone;
    loser.receive(winner.read());
    loser.receive(winner.read()); // a repeated sync event is not a new edit
    for (const d of [mac, phone]) d.history.flush(false);
    await vi.waitFor(() => expect(mac.history.status(mac.file) + phone.history.status(phone.file)).toBe(''));
    expect(mac.versions()).toEqual(['甲端']);
    expect(phone.versions()).toEqual(['乙端']);
    expect(loser.read()).toBe(sheet(phoneWins ? '乙端' : '甲端'));
    for (const d of [mac,phone]) {
      expect(d.vault.process).not.toHaveBeenCalled();
      expect(d.editor.getValue).not.toHaveBeenCalled();
      const snap = await d.history.snapshot(d.file);
      const version = (await d.history.list(snap))[0]!;
      expect(await d.history.contentForCopy(d.file, snap, version.id)).toBe(sheet(d === mac ? '甲端' : '乙端'));
    }
  });

  it('rejects a late synced duplicate before a history transaction commits',async()=>{
    const d=device();
    const change=d.store.change.bind(d.store);
    d.store.change=async(key,update)=>{
      const duplicate=new TFile('Notes/demo copy.md');
      d.files.push(duplicate);
      d.otherIds.set(duplicate,base[PROP_ID]);
      return change(key,update);
    };
    await expect(d.history.save(d.file,'manual')).rejects.toThrow(/Duplicate sheet ID/);
    expect(d.versions()).toEqual([]);
    expect(d.vault.process).not.toHaveBeenCalled();
    expect(d.read()).toBe(sheet('起始'));
  });

  it('checks 20,000 other sheet identities without opening those manuscripts', async () => {
    const d = device();
    for (let i=0; i<20_000; i++) {
      const other = new TFile('Notes/Generated/'+i+'.md');
      d.files.push(other);
      d.otherIds.set(other,'other-'+i);
    }
    d.history.setAutomatic(true);
    d.edit(sheet('本地'));
    d.receive(sheet('远端'));
    d.history.flush(false);
    await vi.waitFor(() => expect(d.versions()).toEqual(['本地']));
    expect(d.vault.read).toHaveBeenCalledExactlyOnceWith(d.file);
    expect(d.read()).toBe(sheet('远端'));
    d.otherIds.set(d.files.at(-1)!,base[PROP_ID]);
    await expect(d.history.snapshot(d.file)).rejects.toThrow(/Duplicate sheet ID/);
  });

  it('does not attribute a pending edit to a new ID at the same path', async () => {
    const d = device();
    d.history.setAutomatic(true);
    d.edit(sheet('甲端'));
    d.receive(sheet('乙端', {...base, [PROP_ID]:'demo-b'}),true);
    d.history.flush(false);
    await vi.waitFor(() => expect(d.history.failed(d.file) || !d.history.status(d.file)).toBe(true));
    expect(d.rows.has('id:demo-b')).toBe(false);
    expect(d.vault.process).not.toHaveBeenCalled();
  });

  it('retries a cloud placeholder without confusing a later synced body for the local edit', async () => {
    const d = device();
    d.history.setAutomatic(true);
    d.edit(sheet('甲端'));
    d.offline(true);
    d.history.flush(false);
    await vi.waitFor(() => expect(d.history.failed(d.file)).toBe(true));
    d.receive(sheet('乙端'));
    d.offline(false);
    d.history.flush(true);
    await vi.waitFor(() => expect(d.history.status(d.file)).toBe(''));
    expect(d.versions()).toEqual(['甲端']);
    expect(d.read()).toBe(sheet('乙端'));
  });

  it('does not record passive sync, disabled history, or an unloaded session', async () => {
    const d = device();
    d.edit(sheet('甲端'));
    d.history.setAutomatic(true);
    d.receive(sheet('乙端'));
    d.history.flush(true);
    d.edit(sheet('丙端'));
    d.history.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(d.versions()).toEqual([]);
    expect(d.vault.read).not.toHaveBeenCalled();
  });

  it('stops restore if a conflict copy appears after the preview and before commit', async () => {
    const d = device();
    const [old] = await d.history.save(d.file,'manual');
    d.receive(sheet('新版'));
    const snapshot = await d.history.snapshot(d.file);
    d.intercept(() => d.files.push(new TFile('Notes/demo (conflict).md')));
    await expect(d.history.restore(d.file, snapshot, old!.id)).rejects.toThrow();
    expect(d.read()).toBe(sheet('新版'));
    expect(d.versions()).toContain('新版');
  });

  it('preserves a late same-size edit and the rollback copy during restore', async () => {
    const mac = device(), phone = device();
    const [old] = await mac.history.save(mac.file,'manual');
    mac.receive(sheet('甲端'));
    phone.edit(sheet('乙端'));
    const snap = await mac.history.snapshot(mac.file);
    mac.intercept(() => mac.receive(phone.read()));
    await expect(mac.history.restore(mac.file,snap,old!.id)).rejects.toThrow();
    expect(mac.read()).toBe(phone.read());
    expect(mac.versions()).toEqual(['甲端','起始']);
  });

  it('keeps the goal changed while a dialog was open, even when the index caught up', async () => {
    const d = device();
    d.receive(sheet('乙端', { ...base, [PROP_GOAL]:200 }));
    await expect(d.notes.updateGoal(d.file,300,100)).rejects.toThrow();
    expect(propertiesOf(d.read())?.[PROP_GOAL]).toBe(200);
  });

  it('preserves unrelated synced metadata and body when the edited goal is still current', async () => {
    const d = device();
    d.receive(sheet('乙端', { ...base, other:'keep' }));
    await d.notes.updateGoal(d.file,300,100);
    expect(d.read()).toBe(sheet('乙端',{ ...base, [PROP_GOAL]:300, other:'keep' }));
  });

  it('blocks writes when another tab has an unsaved draft', async () => {
    const d = device();
    d.display(sheet('未保存'));
    await expect(d.notes.updateGoal(d.file,300,100)).rejects.toThrow();
    expect(d.read()).toBe(sheet('起始'));
  });

  it.each(['Notes/demo.md','Projects/Book/Chapters/demo.md','Projects/Book/_project.md'])(
    'rejects a stale goal update in the write queue for %s', async path => {
      const d = device(path);
      const remote = sheet('乙端',{...base,[PROP_GOAL]:200});
      d.intercept(() => d.receive(remote,true));
      const update = path.startsWith('Notes') ? d.notes.updateGoal(d.file,300)
        : path.endsWith('/_project.md') ? d.projects.updateProjectGoal(d.file,300)
        : d.projects.updateSheet(d.file,{goalWords:300});
      await expect(update).rejects.toThrow();
      expect(d.read()).toBe(remote);
    });
});

it('retains the unsaved local version if a synced sheet is immediately restored',async()=>{
  const d=device();
  const [old]=await d.history.save(d.file,'manual');
  d.history.setAutomatic(true);
  d.edit(sheet('甲端待留存'));
  d.receive(sheet('乙端已同步'));
  const current=await d.history.snapshot(d.file);
  await d.history.restore(d.file,current,old!.id);
  expect(d.read()).toBe(sheet('起始'));
  expect(d.versions()).toContain('乙端已同步');
  expect(d.versions()).toContain('甲端待留存');
});

it.each(['missing','damaged','quota'])('stops before restore if the pending local backup is %s',async mode=>{
  const d=device();
  const [old]=await d.history.save(d.file,'manual');
  d.history.setAutomatic(true);
  d.edit(sheet('只在本机'));
  d.receive(sheet('只在远端'));
  const current=await d.history.snapshot(d.file);
  const list=d.store.list.bind(d.store);
  d.store.list=async key=>{
    const rows=await list(key);
    if (mode==='missing') return rows.filter(row=>row.body!=='只在本机');
    if (mode==='damaged') for (const row of rows) if (row.body==='只在本机') row.digest='damaged';
    return rows;
  };
  if (mode==='quota') d.store.change=async()=>{throw new Error('out of space');};
  await expect(d.history.restore(d.file,current,old!.id)).rejects.toThrow();
  expect(d.vault.process).not.toHaveBeenCalled();
  expect(d.read()).toBe(sheet('只在远端'));
  expect(d.history.status(d.file)).toContain('pending');
});

it.each(['', '本机带有中文和表情 📝', '第一行\n\n第二行\n'])('keeps the exact pending text across a restore for %j',async body=>{
  const d=device();
  const [old]=await d.history.save(d.file,'manual');
  d.history.setAutomatic(true);
  d.edit(sheet(body));
  d.receive(sheet('远端'));
  const current=await d.history.snapshot(d.file);
  await d.history.restore(d.file,current,old!.id);
  expect(d.versions()).toEqual(['远端',body,'起始']);
  expect(d.history.status(d.file)).toBe('');
  expect(d.read()).toBe(sheet('起始'));
});

it('does not spend a second rollback slot if the local and synced bodies agree',async()=>{
  const d=device();
  const [old]=await d.history.save(d.file,'manual');
  d.history.setAutomatic(true);
  d.edit(sheet('相同的内容'));
  const current=await d.history.snapshot(d.file);
  await d.history.restore(d.file,current,old!.id);
  expect(d.versions()).toEqual(['相同的内容','起始']);
});

it('does not attach a pending edit from a different identity during restore',async()=>{
  const d=device();
  const [old]=await d.history.save(d.file,'manual');
  d.history.setAutomatic(true);
  d.edit(sheet('不属于这篇',{[PROP_ID]:'other'}));
  d.receive(sheet('远端'));
  const current=await d.history.snapshot(d.file);
  await expect(d.history.restore(d.file,current,old!.id)).rejects.toThrow();
  expect(d.read()).toBe(sheet('远端'));
  expect(d.vault.process).not.toHaveBeenCalled();
  expect(d.versions()).not.toContain('不属于这篇');
});

// Vary the same-size sync delivery at each asynchronous restore boundary.
// Every run starts from an independent in-memory device.
it.each(['preview','history','commit','after'])('preserves the winner when sync arrives at %s',async stage=>{
  for(const staleIndex of [false,true]) for(const deliveries of [1,2,3]) for(const local of ['本地','']) {
    const d=device();
    const [old]=await d.history.save(d.file,'manual');
    d.history.setAutomatic(true);
    d.edit(sheet(local));
    d.receive(sheet('远端'),staleIndex);
    const snap=await d.history.snapshot(d.file);
    const deliver=()=>{for(let i=0;i<deliveries;i++) d.receive(sheet('新稿'),staleIndex);};
    if(stage==='preview') deliver();
    if(stage==='history') {
      const change=d.store.change.bind(d.store);
      d.store.change=async (key,update)=>{deliver();return change(key,update);};
    }
    if(stage==='commit') d.intercept(deliver);
    if(stage==='after') {
      const process=d.vault.process.getMockImplementation()!;
      d.vault.process.mockImplementation(async(file,transform)=>{
        const result=await process(file,transform);
        deliver();
        return result;
      });
    }
    await expect(d.history.restore(d.file,snap,old!.id)).rejects.toThrow();
    expect(d.read()).toBe(sheet('新稿'));
    if(stage==='commit'||stage==='after') expect(d.versions()).toEqual(['远端',local,'起始']);
    else expect(d.history.status(d.file)).toContain('pending');
    d.history.dispose();
  }
});

it.each([true,false])('separates host editor reloads from typing (remote flag %s)',async remote=>{
  const d=device();
  d.history.setAutomatic(true);
  d.sync(sheet('同步初稿'),remote);
  expect(d.history.status(d.file)).toBe('');
  d.edit(sheet('本机修改'));
  d.sync(sheet('另一端'),remote);
  d.history.flush(true);
  d.edit(sheet('继续写作'));
  d.history.flush(true);
  await vi.waitFor(()=>expect(d.history.status(d.file)).toBe(''));
  expect(d.versions()).toEqual(['继续写作','本机修改']);
  expect(d.read()).toBe(sheet('继续写作'));
  expect(d.vault.process).not.toHaveBeenCalled();
});

it('retains a displaced draft even within a previous automatic interval',async()=>{
  const d=device();
  d.history.setAutomatic(true);
  d.edit(sheet('先前'));
  d.history.flush(true);
  await vi.waitFor(()=>expect(d.versions()).toEqual(['先前']));
  d.edit(sheet('本机'));
  d.sync(sheet('同步'));
  d.history.flush(true);
  await vi.waitFor(()=>expect(d.versions()).toEqual(['本机','先前']));
  expect(d.read()).toBe(sheet('同步'));
});

it('verifies displaced local text and current text before restore after resumed typing',async()=>{
  const d=device();
  const [old]=await d.history.save(d.file,'manual');
  d.history.setAutomatic(true);
  d.edit(sheet('旧本机'));
  d.sync(sheet('同步到达'));
  d.edit(sheet('新本机'));
  await d.history.restore(d.file,await d.history.snapshot(d.file),old!.id);
  expect(d.versions()).toEqual(['新本机','旧本机','起始']);
  expect(d.read()).toBe(sheet('起始'));
});

it('does not force an extra version when only metadata was delivered',async()=>{
  const d=device();
  d.history.setAutomatic(true);
  d.edit(sheet('正文'));
  d.sync(sheet('正文',{...base,[PROP_GOAL]:201}));
  d.edit(sheet('正文续',{...base,[PROP_GOAL]:201}));
  d.history.flush(true);
  await vi.waitFor(()=>expect(d.versions()).toEqual(['正文续']));
});

it('protects an interrupted IME revision from the same view without replaying it', async () => {
  const d = device();
  d.history.setAutomatic(true);
  d.plugin.editorComposition = { file: d.file, source: d.editor };
  d.edit(sheet('中文输入中'));
  const tx = EditorState.create({doc:sheet('中文输入中'), extensions:[incomingDocument]}).update({
    changes: { from: 0, to: sheet('中文输入中').length, insert: sheet('同步') },
    annotations: Transaction.remote.of(true),
  });
  d.receive(sheet('同步'));
  d.editor.cm.state = tx.state;
  d.events.get('editor-change')!(d.editor, {file:d.file});
  await vi.waitFor(() => expect(d.versions()).toEqual(['中文输入中']));
  expect(d.plugin.editorComposition).toBeUndefined();
  expect(d.read()).toBe(sheet('同步'));
  expect(d.vault.process).not.toHaveBeenCalled();
});
