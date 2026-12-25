import { expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import { SheetReadCache } from '../src/sheet-read-cache';
import type { SheetRecord } from '../src/types';

const preview = (text: string) => ({ sourceMarkdown: text }) as SheetRecord;

it('shares concurrent loads, retries failures and rejects stale completions after a folder change', async () => {
  const cache = new SheetReadCache();
  const file = new TFile('Book/Chapters/1.md');
  let release!: (note: SheetRecord) => void;
  const first = vi.fn(() => new Promise<SheetRecord>(resolve => { release = resolve; }));
  const old = Promise.all([cache.read(file, first), cache.read(file, first)]);
  expect(first).toHaveBeenCalledOnce();
  cache.invalidate('Book', true);
  const load = vi.fn(async () => preview('new'));
  load.mockRejectedValueOnce(new Error('offline'));
  await expect(cache.read(file, load)).rejects.toThrow('offline');
  await cache.read(file, load);
  release(preview('old'));
  await old;
  expect(await cache.read(file, load)).toEqual(preview('new'));
  expect(load).toHaveBeenCalledTimes(2);
  await cache.read(new TFile(file.path), load);
  expect(load).toHaveBeenCalledTimes(3);
});

it('limits entries and text, skips oversized previews and evicts least recently read first', async () => {
  const cache = new SheetReadCache(2, 6);
  const [a, b, c] = ['a','b','c'].map(n => new TFile(n + '.md'));
  const load = vi.fn(async () => preview('abc'));
  for (const file of [a,b,a,c,a,b]) await cache.read(file, load);
  expect(load).toHaveBeenCalledTimes(4);
  const huge = vi.fn(async () => preview('oversize'));
  await cache.read(c, huge);
  await cache.read(c, huge);
  expect(huge).toHaveBeenCalledTimes(2);
  const small = new SheetReadCache(100, 5);
  for (const file of [a,b,a]) await small.read(file, load);
  expect(load).toHaveBeenCalledTimes(7);
});

it('does not cache stale content after a move or length change during the read', async () => {
  const cache = new SheetReadCache();
  const file = new TFile('A.md');
  const loader = vi.fn(async () => preview('A'));
  const a = cache.read(file, loader);
  file.stat.size++;
  await a;
  const b = cache.read(file, loader);
  file.path = 'B.md';
  await b;
  file.path = 'A.md';
  await cache.read(file, loader);
  expect(loader).toHaveBeenCalledTimes(3);
});

it('bounds retained previews when browsing thousands of files over a session', async () => {
  const cache = new SheetReadCache();
  const read = async () => preview('x'.repeat(1024));
  for (let i = 0; i < 4000; i++) await cache.read(new TFile('Book/' + i + '.md'), read);
  expect(cache['ready'].size).toBe(768);
  expect(cache['pending'].size).toBe(0);
  cache.invalidate('Book', true);
  expect(cache['ready'].size).toBe(0);
  expect(cache['characters']).toBe(0);
});

it('reuses previews up to the character budget and does not hide non-I/O failures', async () => {
  const cache = new SheetReadCache(100, 6);
  const files = ['a', 'b', 'c'].map(n => new TFile(n + '.md'));
  const read = vi.fn(async () => preview('abc'));
  const run = () => cache.list(files, f => cache.read(f, read), () => true);
  await run();
  await run();
  await run();
  expect(read).toHaveBeenCalledTimes(5);
  expect(cache['characters']).toBe(6);
  await expect(cache.list(files, async () => { throw new Error('parse'); }, () => true)).rejects.toThrow('parse');
});

it('keeps order and bounded reads across 50,000 sheets, cancellation and a same-size sync', async()=>{
  vi.stubGlobal('window',{setTimeout});
  try {
    const cache=new SheetReadCache();
    const files=Array.from({length:50_000},(_,i)=>new TFile('Synthetic/'+i+'.md'));
    const last=files.at(-1)!;
    let active=0,peak=0,reads=0,value='甲';
    const load=(f:TFile)=>cache.read(f,async()=>{
      reads++;
      peak=Math.max(peak,++active);
      await Promise.resolve();
      active--;
      return preview(f===last?value:f.path);
    });
    const first=await cache.list(files,load,()=>true);
    expect(first.length).toBe(files.length);
    expect(peak).toBeLessThanOrEqual(12);
    expect(first.at(-1)!.sourceMarkdown).toBe('甲');
    expect(cache['ready'].size).toBe(768);
    reads=0;
    value='乙';
    cache.invalidate(last.path);
    const second=await cache.list(files,load,()=>true);
    expect(reads).toBe(files.length-767);
    expect(second.every((s,i)=>s.sourceMarkdown===(files[i]===last?'乙':files[i]!.path))).toBe(true);
    cache.invalidate('Synthetic',true);
    reads=0;
    expect(await cache.list(files,load,()=>reads<100)).toEqual([]);
    expect(reads).toBeLessThanOrEqual(111);
    expect(cache['pending'].size).toBe(0);
  } finally {vi.unstubAllGlobals();}
},15000);

it('fills free phone read slots even when one cloud file is delayed, preserving file order', async () => {
  vi.stubGlobal('window', { setTimeout });
  try {
    const cache = new SheetReadCache();
    const files = Array.from({length:48}, (_,i) => new TFile('Phone/' + i + '.md'));
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    let peak = 0, pending = 0, finished = 0;
    const current = Object.assign(() => true, {phone:true});
    const result = cache.list(files, async file => {
      peak = Math.max(peak, ++pending);
      await (file === files[0] ? slow : Promise.resolve());
      pending--;
      finished++;
      return file.path;
    }, current);
    try {
      await vi.waitFor(() => expect(finished).toBe(47));
      expect(peak).toBeLessThanOrEqual(12);
    } finally { release(); }
    expect(await result).toEqual(files.map(file => file.path));
    let live = true;
    const load = vi.fn(async (file: TFile) => file.path);
    const cancelled = cache.list(files, load, Object.assign(() => live, {phone:true}));
    live = false;
    expect(await cancelled).toEqual([]);
    expect(load.mock.calls.length).toBeLessThanOrEqual(12);
  } finally { vi.unstubAllGlobals(); }
});
