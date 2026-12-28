import { afterEach, expect, it, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import { NotesRepository } from '../src/notes/notes-repository';
import { WritingRepository, documentFromSheet, sheetFromMarkdown } from '../src/repository';
import { noteVaultChange } from '../src/removal-plan';
import { needsPhonePreviews, PhoneAllPreviews, PreviewChanged } from '../src/views/phone-all-previews';
import { SheetReadError, type BrowseRequest } from '../src/sheet-read-cache';

afterEach(() => vi.unstubAllGlobals());

function fixture(n = 1, path = 'Notes') {
  vi.stubGlobal('window', { setTimeout });
  const folder = new TFolder(path);
  const files = Array.from({length:n}, (_, i) => new TFile(path + '/' + i + '.md'));
  folder.children = files;
  for (const file of files) file.parent = folder;
  const position = {start:{line:0, offset:0, col:0}, end:{line:0, offset:4, col:4}};
  const metadata = {
    sections:[{type:'heading',position}],
    headings:[{heading:'夜雨',level:1,position}],
  };
  const byPath = new Map(files.map(f => [f.path, f]));
  const cachedRead = vi.fn(async () => '# 夜雨\n窗口的灯');
  const app = {
    vault: {cachedRead, getAbstractFileByPath: (key: string) => key === path ? folder : byPath.get(key)},
    metadataCache: {getFileCache: () => metadata},
  } as never;
  const notes = new NotesRepository(app, () => 'Notes');
  const projects = new WritingRepository(app, () => ({} as never));
  const load = (file:TFile) => path === 'Notes' ? notes.getNote(file) : projects.getSheet(file, undefined, true);
  const index = new PhoneAllPreviews(app, () => true, load);
  const request = Object.assign(() => true, {phone:true, phoneIndex:index.index});
  return { app, files, metadata, cachedRead, index, request, notes, projects, byPath };
}

it.each(['Notes','Projects/Book'])('defers offscreen bodies in %s without polluting a subsequent full scan',async path => {
  const {index,request,notes,projects,cachedRead} = fixture(1000,path);
  const list = (current?: BrowseRequest) => path === 'Notes' ? notes.listDocuments(path,true,current)
    : projects.listDocuments(path,true,undefined,current);
  const rows = await list(request);
  expect(rows).toHaveLength(1000);
  expect(cachedRead).not.toHaveBeenCalled();
  await index.prime(rows,0,-1);
  expect(cachedRead).toHaveBeenCalledTimes(24);
  expect(index.ready(rows[0]!)?.excerpt).toBe('窗口的灯');
  expect(index.ready(rows[600]!)).toBeUndefined();
  const distant = await index.read(rows[600]!, () => true);
  expect(distant?.sheet?.sourceMarkdown).toContain('窗口的灯');
  expect(cachedRead).toHaveBeenCalledTimes(25);
  const all = await list(Object.assign(() => true, {phone:true}));
  expect(all.every(d => d.sheet?.sourceMarkdown?.includes('窗口的灯'))).toBe(true);
  expect(cachedRead).toHaveBeenCalledTimes(1000);
});

it('loads the restored window and reveal target, dropping work for rows no longer mounted', async () => {
  const {index,request,notes,cachedRead} = fixture(900);
  const rows = await notes.listDocuments('Notes', true, request);
  await index.prime(rows, 700*108, 499);
  for (const i of [0,499,698,701,716]) expect(index.ready(rows[i]!)?.excerpt).toBe('窗口的灯');
  const reads = cachedRead.mock.calls.length;
  expect(await index.read(rows[800]!, () => false)).toBeUndefined();
  expect(cachedRead).toHaveBeenCalledTimes(reads);
});

it('uses full text for body-led sheets, Setext and ambiguous headings and missing indexes', async () => {
  const {metadata,files,index} = fixture();
  const f = files[0]!;
  metadata.sections[0]!.type = 'paragraph';
  expect(index.index(f)).toBeUndefined();
  metadata.sections[0]!.type = 'heading';
  metadata.headings[0]!.position.end.line++;
  expect(index.index(f)).toBeUndefined();
  metadata.headings[0]!.position.end.line--;
  metadata.headings[0]!.heading = '**';
  expect(index.index(f)).toBeUndefined();
  metadata.headings.length = 0;
  expect(index.index(f)).toBeUndefined();
});

it.each(['modify','replace','rename','wrong title','offline'])('discards a late preview on %s', async reason => {
  const {app,files,byPath} = fixture();
  const f = files[0]!;
  const index = new PhoneAllPreviews(app, () => true, async file => {
    if (reason === 'modify') noteVaultChange(file);
    if (reason === 'replace') byPath.set(file.path,new TFile(file.path));
    if (reason === 'rename') file.path = 'Notes/other.md';
    if (reason === 'offline') throw new SheetReadError('offline');
    return sheetFromMarkdown(file,{},reason === 'wrong title' ? '# changed' : '# 夜雨');
  });
  const doc = documentFromSheet(index.index(f)!);
  await expect(index.read(doc, () => true)).rejects.toBeInstanceOf(reason === 'offline' ? SheetReadError : PreviewChanged);
});

it('caps concurrent reads and abandons queued reads when navigating away',async () => {
  const {app,files} = fixture(300);
  let current = true;
  let release!: () => void;
  const gate = new Promise<void>(resolve => {release=resolve;});
  const load = vi.fn(async (file:TFile) => {
    await gate;
    return sheetFromMarkdown(file, {}, '# 夜雨');
  });
  const index = new PhoneAllPreviews(app, () => current, load);
  const rows = files.map(f => documentFromSheet(index.index(f)!));
  const priming = index.prime(rows,0,-1);
  expect(load).toHaveBeenCalledTimes(12);
  current = false;
  release();
  await priming;
  expect(load).toHaveBeenCalledTimes(12);
  expect(index.ready(rows[0]!)).toBeUndefined();
});

it('checks the phone preview threshold across folders and stops at the 240th Markdown file', () => {
  const root = new TFolder(''), folder = new TFolder('Notes');
  root.children = [folder, new TFile('cover.jpg'), new TFile('index.base'), new TFile('a.md')];
  folder.children = Array.from({length:238}, (_, i) => new TFile('Notes/' + i + '.md'));
  const vault = { getRoot: () => root } as never;
  expect(needsPhonePreviews(vault)).toBe(false);
  const rest = new TFolder('More');
  Object.defineProperty(rest, 'children', { get() { throw new Error('walked past threshold'); } });
  folder.children.push(new TFile('Notes/last.md'), rest);
  expect(needsPhonePreviews(vault)).toBe(true);
  folder.children.pop();
  folder.children.pop();
  expect(needsPhonePreviews(vault)).toBe(false);
});
