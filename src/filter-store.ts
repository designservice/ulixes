import type { DataAdapter } from 'obsidian';
import type { SmartFolder } from './library-shortcuts';
import { sheetId } from './sheet-model';

// One small record per filter. Independent filters never overwrite each other.
// A deletion marker prevents a second device upgrading from reviving an old rule.
import { filterDirectory as FILTER_DIRECTORY } from './storage-profile';
export { FILTER_DIRECTORY };
const pathFor = (id: string) => FILTER_DIRECTORY + '/' + id + '.json';
type Entry = { version: 1; id: string; rule: SmartFolder | null };
export class FilterStore {
  private queue = Promise.resolve();
  private entries = new Map<string, Entry>();
  private paused = false;
  private stamps = new Map<string, string>();
  constructor(private disk: DataAdapter, private valid: (rule: SmartFolder) => boolean,
    private allowed: () => boolean, private warn: () => void) {}

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => {}, () => {});
    return result;
  }

  private async read(id: string): Promise<Entry> {
    const entry = JSON.parse(await this.disk.read(pathFor(id))) as Entry;
    if (!entry || entry.version !== 1 || entry.id !== id ||
      (entry.rule !== null && (!this.valid(entry.rule) || entry.rule.id !== id))) throw new Error('Invalid filter');
    return entry;
  }

  private async write(id: string, rule: SmartFolder | null, expected?: SmartFolder): Promise<void> {
    if (!this.allowed() || !sheetId(id) || (rule && (rule.id !== id || !this.valid(rule)))) throw new Error('Invalid filter');
    if (!await this.disk.exists(FILTER_DIRECTORY)) await this.disk.mkdir(FILTER_DIRECTORY);
    const exists = await this.disk.exists(pathFor(id));
    if (exists !== !!expected || (exists && JSON.stringify((await this.read(id)).rule) !== JSON.stringify(expected))) {
      throw new Error('Filter changed');
    }
    if (!this.allowed()) throw new Error('Library unavailable');
    const entry: Entry = {version:1, id, rule};
    const content = JSON.stringify(entry);
    await this.disk.write(pathFor(id), content);
    this.stamps.delete(id);
    // In particular, retire a device-local legacy rule only after read-back.
    if (await this.disk.read(pathFor(id)) !== content) throw new Error('Filter write could not be verified');
    this.entries.set(id, entry);
  }

  change(rule: SmartFolder | null, expected?: SmartFolder): Promise<void> {
    return this.serial(() => this.write(rule?.id ?? expected?.id ?? '', rule, expected));
  }

  move(transform: (rule: SmartFolder) => SmartFolder): Promise<void> {
    // Apply consecutive renames to the most recent successful write, even
    // when a second rename arrives before the first file write completes.
    return this.serial(async () => {
      let failed = false;
      for (const rule of this.list([])) {
        const next = transform(rule);
        if (next === rule || !this.valid(next)) continue;
        try { await this.write(rule.id, next, rule); }
        catch { failed = true; }
      }
      if (failed) this.warn();
    });
  }

  list(local: SmartFolder[]): SmartFolder[] {
    const result = local.filter(r => !this.entries.has(r.id));
    for (const entry of this.entries.values()) if (entry.rule) result.push(entry.rule);
    return result;
  }

  refresh(local: SmartFolder[], migrated: (ids: Set<string>) => void, force: boolean): Promise<boolean> {
    return this.serial(async () => {
      if (!this.allowed()) return false;
      const before = JSON.stringify(this.list(local));
      let failed = false;
      const ids = new Set<string>();
      try {
        if (await this.disk.exists(FILTER_DIRECTORY)) {
          const { files } = await this.disk.list(FILTER_DIRECTORY);
          for (const path of files.sort()) {
            if (!this.allowed()) return false;
            const id = sheetId(path.slice(FILTER_DIRECTORY.length + 1, -5));
            if (!id || pathFor(id) !== path) continue;
            ids.add(id);
            try {
              // Foreground/launch always reread. On periodic checks avoid
              // downloading unchanged iCloud files, including deletion markers.
              const stat = await this.disk.stat?.(path);
              const stamp = stat && stat.mtime + '/' + stat.size;
              if (!force && stamp && this.stamps.get(id) === stamp) continue;
              this.entries.set(id, await this.read(id));
              if (stamp) this.stamps.set(id, stamp);
            }
            catch { failed = true; } // Preserve last good data, never overwrite unreadable files.
          }
        }
        for (const rule of local) {
          if (ids.has(rule.id) || this.entries.has(rule.id) || !this.allowed()) continue;
          try { await this.write(rule.id, rule); }
          catch { failed = true; }
        }
        migrated(new Set(this.entries.keys()));
      } catch { failed = true; }
      if (failed && !this.paused && this.allowed()) this.warn();
      this.paused = failed;
      return JSON.stringify(this.list(local)) !== before;
    });
  }
}
