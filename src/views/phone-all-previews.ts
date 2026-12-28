import { type App, TFile, TFolder, type Vault } from 'obsidian';
import { stamp } from '../removal-plan';
import { documentFromSheet, sheetFields } from '../repository';
import type { LibraryDocumentRecord, SheetRecord } from '../types';
import { PhoneSheetMetrics } from './phone-sheet-metrics';

// Only the All preview threshold matters. Count the live index lazily,
// without allocating an array of every Markdown file or reading any body.
export function needsPhonePreviews(vault: Vault): boolean {
  const root = vault.getRoot?.();
  if (!root) return false;
  const folders = [root];
  let found = 0;
  while (folders.length) {
    for (const entry of folders.pop()!.children) {
      if (entry instanceof TFolder) folders.push(entry);
      else if (entry instanceof TFile && entry.extension === 'md' && ++found === 240) return true;
    }
  }
  return false;
}

type Revision = { path: string; stamp: string; cache: object };

// A single All snapshot. Only lightweight sort keys survive offscreen. Real
// bodies stay in the repositories' bounded caches and in mounted buttons.
export class PhoneAllPreviews {
  private readonly deferred = new WeakMap<SheetRecord, Revision>();
  private readonly first = new Map<LibraryDocumentRecord, LibraryDocumentRecord>();
  private readonly waiting: Array<() => void> = [];
  private busy = 0;

  constructor(private readonly app: App, private readonly current: () => boolean,
    private readonly load: (file: TFile) => Promise<SheetRecord | null>) {}

  index = (file: TFile): SheetRecord | undefined => {
    const cache = this.app.metadataCache.getFileCache(file);
    const heading = cache?.headings?.[0];
    const sections = cache?.sections;
    if (!cache || !sections || !heading || heading.level !== 1) return;
    // A later heading, Setext heading or inline Markdown can differ from
    // the first display line. Never substitute the filename for a sort key.
    const yaml = sections[0]?.type === 'yaml';
    const first = sections[yaml ? 1 : 0];
    const { start, end } = heading.position;
    if (first?.type !== 'heading' || first.position.start.offset !== start.offset
      || (yaml && !cache.frontmatter) || start.line !== (yaml ? sections[0]!.position.end.line + 1 : 0)
      || start.col !== 0 || end.line !== start.line || end.col !== heading.heading.length + 2
      || !heading.heading || /[*_\x60~[\]<>\\#]|\s\s|^(?:[-+]|\d+[.)])\s|^\s|\s$/u.test(heading.heading)) return;
    const record: SheetRecord = {
      ...sheetFields(file, cache.frontmatter ?? {}),
      title: heading.heading, hasExplicitTitle: true, hasPreviewText: true, excerpt: '',
      get words(): number { throw new Error('Word count requires a complete preview'); },
    };
    this.deferred.set(record, { path: file.path, stamp: stamp(file), cache });
    return record;
  };

  ready(doc: LibraryDocumentRecord): LibraryDocumentRecord | undefined {
    return !doc.sheet || !this.deferred.has(doc.sheet) ? doc : this.first.get(doc);
  }

  // Use the existing phone window and include the restored position. Wait
  // for its exact excerpts before the transition, even on a cold vault.
  async prime(rows: LibraryDocumentRecord[], scrollTop: number, active: number): Promise<void> {
    const batch = new Set(rows.slice(0, rows.length < 240 ? rows.length : 24));
    const saved = Math.min(rows.length - 1, Math.floor(scrollTop / PhoneSheetMetrics.estimate));
    for (const index of [saved, active]) {
      if (index > 0) for (const row of rows.slice(Math.max(0, index - 16), index + 25)) batch.add(row);
    }
    await Promise.all([...batch].map(async doc => {
      if (this.ready(doc)) return;
      const full = await this.read(doc, this.current);
      if (full) this.first.set(doc, full);
    }));
  }

  async read(doc: LibraryDocumentRecord, wanted: () => boolean): Promise<LibraryDocumentRecord | undefined> {
    const rev = doc.sheet && this.deferred.get(doc.sheet);
    if (!rev) return doc;
    // Hand the same slot directly to the next waiter. Rapid flings drop
    // detached rows before starting I/O, including after a long cloud read.
    if (this.busy >= 12) await new Promise<void>(resolve => this.waiting.push(resolve));
    else this.busy++;
    try {
      if (!this.current() || !wanted()) return;
      const file = doc.file;
      const valid = () => file.path === rev.path && stamp(file) === rev.stamp
        && this.app.vault.getAbstractFileByPath(rev.path) === file
        && this.app.metadataCache.getFileCache(file) === rev.cache;
      if (!valid()) throw new PreviewChanged();
      const sheet = await this.load(file);
      if (!this.current() || !wanted()) return;
      if (!valid() || !sheet || sheet.file !== file || sheet.title !== doc.title || sheet.id !== doc.id
        || !sheet.hasExplicitTitle || sheet.kind !== doc.sheet?.kind) throw new PreviewChanged();
      return documentFromSheet(sheet);
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.busy--;
    }
  }
}

export class PreviewChanged extends Error {}
