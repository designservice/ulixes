import type { App, Plugin, TFile } from 'obsidian';
import { PROP_ID } from './constants';
import { sheetId } from './sheet-model';

type Lookup =
  | { kind: 'read' | 'check'; id: string; expected?: TFile }
  | { kind: 'relink' }
  | { kind: 'export'; ids: ReadonlySet<string>; legacy?: (file: TFile) => void };

// A complete metadata pass can answer reads for several open sheets. File
// events end that reuse window, including edits with identical size and mtime.
// No bodies, negative lookups, or partial results are reused.
export class SheetOwners {
  private watching = false;
  private indexed?: ReadonlyMap<string, TFile | null>;

  constructor(private readonly app: App) {}

  mount(plugin: Plugin): void {
    const { vault, metadataCache } = this.app;
    if (!vault.on || !metadataCache.on || !plugin.registerEvent) return;
    const invalidate = () => this.clear();
    plugin.registerEvent(vault.on('create', invalidate));
    plugin.registerEvent(vault.on('modify', invalidate));
    plugin.registerEvent(vault.on('rename', invalidate));
    plugin.registerEvent(vault.on('delete', invalidate));
    plugin.registerEvent(metadataCache.on('changed', invalidate));
    plugin.registerEvent(metadataCache.on('deleted', invalidate));
    plugin.registerEvent(metadataCache.on('resolve', invalidate));
    plugin.registerEvent(metadataCache.on('resolved', invalidate));
    this.watching = true;
  }

  clear(): void { this.indexed = undefined; }

  // Undefined means not indexed yet. Null means conflicting ownership.
  ownerOf(id: string, reuse: boolean, expected?: TFile): TFile | null | undefined {
    const file = reuse && this.indexed?.get(id);
    if (file && this.app.vault.getAbstractFileByPath(file.path) === file
      && this.app.metadataCache.getFileCache(file)?.frontmatter?.[PROP_ID] === id) return file;
    return this.scan({ kind: reuse ? 'read' : 'check', id, expected }).owners.get(id);
  }

  forRecovery(missing: ReadonlySet<string>) {
    const { owners, pending } = this.scan({ kind: 'relink' });
    const matches = new Map<string, TFile>();
    for (const id of missing) {
      const owner = owners.get(id);
      if (owner) matches.set(id, owner);
    }
    return { matches, pending };
  }

  // Export must refresh even a warm index. Keep only the requested IDs.
  // Legacy records can use the same pass, including files with no frontmatter.
  forExport(ids: ReadonlySet<string>, legacy?: (file: TFile) => void) {
    return this.scan({ kind: 'export', ids, legacy }).owners;
  }

  private scan(query: Lookup) {
    this.clear();
    const owners = new Map<string, TFile | null>();
    const pending: string[] = [];
    const target = 'id' in query ? query.id : undefined;
    const expected = 'expected' in query ? query.expected : undefined;
    // A save only needs the guarded ID. Do not build a full index per keystroke.
    const single = query.kind === 'check' || (!this.watching && target !== undefined);
    const selection = query.kind === 'export' ? query : undefined;
    let ambiguous = 0;
    // Copies can arrive before notifications, anywhere in the vault. Always
    // start fresh for writes, relinks and exports. Only reads can reuse a pass.
    for (const file of this.app.vault.getMarkdownFiles()) {
      const metadata = this.app.metadataCache.getFileCache(file);
      if (!metadata) {
        if (query.kind === 'relink' || !pending.length) pending.push(file.path);
        selection?.legacy?.(file);
        continue;
      }
      if (query.kind === 'relink' && pending.length) continue;
      const raw: unknown = metadata.frontmatter?.[PROP_ID];
      const id = single ? (raw === target ? target : null) : sheetId(raw);
      if (!id) {
        selection?.legacy?.(file);
        continue;
      }
      if (selection && !selection.ids.has(id)) continue;
      // A single foreign match already rules out this file. Never reuse
      // this incomplete pass for another lookup, even on an immediate retry.
      if (expected && id === target && file !== expected) {
        owners.set(id, null);
        return { owners, pending };
      }
      if (!owners.has(id)) {
        owners.set(id, file);
      } else if (owners.get(id) !== null) {
        owners.set(id, null);
        ambiguous++;
        // No later file can disambiguate a duplicate. Do not cache a partial pass.
        if (id === target || (selection && !selection.legacy && ambiguous === selection.ids.size)) {
          return { owners, pending };
        }
      }
    }
    if (this.watching && !pending.length) this.indexed = owners;
    return { owners, pending };
  }
}
