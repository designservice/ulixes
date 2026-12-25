import type { TFile, Vault } from 'obsidian';
import type { SheetRecord } from './types';

export type BrowseRequest = (() => boolean) & {
  phone?: boolean;
  // Only supplied for a flat, unfiltered phone All list. Never cache these
  // incomplete rows as full previews or pass them to search/export.
  phoneIndex?: (file: TFile) => SheetRecord | undefined;
  unavailable?: Set<string>;
  pendingProjects?: Set<string>;
  pendingExternal?: Set<string>;
};

// Tag only vault I/O failures. Sorting, parsing and path validation errors
// must remain visible even in a partial Library view.
export class SheetReadError extends Error {
  constructor(readonly original: unknown) {
    super(original instanceof Error ? original.message : String(original));
  }
}

export async function readSheetText(vault: Vault, file: TFile): Promise<string> {
  try {
    return await vault.cachedRead(file);
  } catch (error) {
    throw new SheetReadError(error);
  }
}

type Revision = { file: TFile; mtime: number; size: number };
type Entry = Revision & { sheet: SheetRecord };
type Pending = Revision & { result: Promise<SheetRecord> };

function matches(entry: Revision, file: TFile): boolean {
  return entry.file === file && entry.mtime === file.stat.mtime && entry.size === file.stat.size;
}

// For browsing only. Vault and MetadataCache events invalidate entries even when
// an import preserves both dates and byte length. Never cache live editor text.
export class SheetReadCache {
  private readonly ready = new Map<string, Entry>();
  private readonly pending = new Map<string, Pending>();
  private characters = 0;

  constructor(private readonly maxItems = 768, private readonly maxCharacters = 4_000_000) {}

  cachedTitle(file: TFile): string | undefined {
    const hit = this.ready.get(file.path);
    return hit && matches(hit, file) && hit.sheet.hasPreviewText !== false ? hit.sheet.title : undefined;
  }

  private evict(path: string): void {
    const old = this.ready.get(path);
    if (!old) return;
    this.characters -= old.sheet.sourceMarkdown?.length ?? 0;
    this.ready.delete(path);
  }

  invalidate(path: string, subtree = false): void {
    this.evict(path);
    this.pending.delete(path);
    if (!subtree) return;
    const prefix = path + '/';
    for (const key of this.ready.keys()) if (key.startsWith(prefix)) this.evict(key);
    for (const key of this.pending.keys()) if (key.startsWith(prefix)) this.pending.delete(key);
  }

  // Consume hits before admitting misses. A sequential scan larger than
  // either cache budget would otherwise evict every hit just before it is
  // used. Restore traversal order for stable ties in the caller's sort.
  async list<T>(files: TFile[], load: (file: TFile) => Promise<T | null>, current?: BrowseRequest,
    indexed?: (file: TFile) => T | undefined): Promise<T[]> {
    if (current && !current()) return [];
    const hits: number[] = [];
    const misses: number[] = [];
    const rows = new Array<T | null>(files.length);
    let lastYield = performance.now();
    for (let i = 0; i < files.length; i++) {
      if (indexed && i % 512 === 0 && performance.now() - lastYield >= 8) {
        await new Promise<void>(resolve => window.setTimeout(resolve, 0));
        if (current && !current()) return [];
        lastYield = performance.now();
      }
      const file = files[i]!;
      const entry = this.ready.get(file.path);
      if (entry && matches(entry, file)) hits.push(i);
      else {
        const row = indexed?.(file);
        if (row === undefined) misses.push(i);
        else rows[i] = row;
      }
    }
    const order = hits.concat(misses);
    const concurrency = 12;
    const read = async (index: number) => {
      const file = files[index]!;
      try {
        rows[index] = await load(file);
      } catch (error) {
        // Only browsing tolerates partial results. Export, order changes
        // and other non-view operations require a complete snapshot.
        if (!current || !(error instanceof SheetReadError)) throw error;
        current.unavailable?.add(file.path);
        rows[index] = null;
      }
    };
    if (current?.phone && misses.length > concurrency) {
      // Refill a free slot as soon as its read finishes. One slow cloud file
      // must not idle all the other slots. Finish consuming hits first.
      let stopped = false;
      let pause: Promise<void> | undefined;
      const run = async (indices: number[]) => {
        let next = 0;
        const worker = async () => {
          while (!stopped && next < indices.length && current()) {
            if (!pause && performance.now() - lastYield >= 8) {
              pause = new Promise<void>(resolve => window.setTimeout(resolve, 0)).then(() => {
                lastYield = performance.now();
                pause = undefined;
              });
            }
            if (pause) { await pause; continue; }
            try { await read(indices[next++]!); }
            catch (error) { stopped = true; throw error; }
          }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, indices.length) }, worker));
      };
      if (hits.length) await run(hits);
      await run(misses);
    } else {
      for (let i = 0; i < order.length; i += concurrency) {
        if (current && !current()) return [];
        await Promise.all(order.slice(i, i + concurrency).map(read));
        // Avoid a timer per warm batch, but let navigation interrupt cold scans.
        if (i + concurrency < order.length && performance.now() - lastYield >= 8) {
          await new Promise<void>(resolve => window.setTimeout(resolve, 0));
          lastYield = performance.now();
        }
      }
    }
    if (current && !current()) return [];
    return rows.filter((row): row is T => row !== null);
  }

  async read(file: TFile, load: () => Promise<SheetRecord>, protect?: (victim: TFile) => boolean): Promise<SheetRecord> {
    const { path, stat: { mtime, size } } = file;
    const hit = this.ready.get(path);
    if (hit && matches(hit, file)) {
      this.ready.delete(path);
      this.ready.set(path, hit);
      return hit.sheet;
    }
    this.evict(path);
    const current = this.pending.get(path);
    if (current && matches(current, file)) return current.result;
    const request = { file, mtime, size, result: load() };
    this.pending.set(path, request);
    try {
      const sheet = await request.result;
      const length = sheet.sourceMarkdown?.length ?? 0;
      if (this.pending.get(path) === request && file.path === path && file.stat.mtime === mtime
        && file.stat.size === size && length <= this.maxCharacters && this.maxItems > 0) {
        while (this.ready.size && (this.ready.size >= this.maxItems || this.characters + length > this.maxCharacters)) {
          const [oldest, victim] = this.ready.entries().next().value!;
          // All scans Projects one at a time. Do not evict another Project's
          // warm rows just before its turn. This miss can still be displayed.
          if (protect?.(victim.file)) return sheet;
          this.evict(oldest);
        }
        this.characters += length;
        this.ready.set(path, { file, mtime, size, sheet });
      }
      return sheet;
    } finally {
      if (this.pending.get(path) === request) this.pending.delete(path);
    }
  }
}
