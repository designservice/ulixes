import type { App, Plugin, TFile } from 'obsidian';
import { PROP_ID } from './constants';
import { sheetId } from './sheet-model';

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

  // Undefined means not indexed yet. Null means multiple owners.
  ownerOf(id: string, reuse: boolean): TFile | null | undefined {
    const file = reuse && this.indexed?.get(id);
    if (file && this.app.vault.getAbstractFileByPath(file.path) === file
      && this.app.metadataCache.getFileCache(file)?.frontmatter?.[PROP_ID] === id) return file;
    return this.scan(id, reuse).owners.get(id);
  }

  forRecovery(missing: ReadonlySet<string>) {
    const { owners, pending } = this.scan();
    const matches = new Map<string, TFile>();
    for (const id of missing) {
      const owner = owners.get(id);
      if (owner) matches.set(id, owner);
    }
    return { matches, pending };
  }

  // A write or relink must see copies that arrived before notifications.
  // Include *all* Markdown files, even outside currently visible libraries.
  private scan(target?: string, reuse = true) {
    this.clear();
    const owners = new Map<string, TFile | null>();
    const pending: string[] = [];
    // Commit checks already pay for fresh metadata. Only retain the
    // guarded identity there, without rebuilding a whole map on each save.
    const single = target && (!reuse || !this.watching);
    for (const file of this.app.vault.getMarkdownFiles()) {
      const metadata = this.app.metadataCache.getFileCache(file);
      if (!metadata) {
        if (!target || !pending.length) pending.push(file.path);
        continue;
      }
      if (!target && pending.length) continue;
      const raw: unknown = metadata.frontmatter?.[PROP_ID];
      const id = single ? (raw === target ? target : null) : sheetId(raw);
      if (!id) continue;
      if (owners.has(id)) {
        owners.set(id, null);
        if (id === target) return { owners, pending };
      } else owners.set(id, file);
    }
    if (this.watching && !pending.length) this.indexed = owners;
    return { owners, pending };
  }
}
