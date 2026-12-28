import { localKey } from './storage-profile';
import { isObjectRecord } from './record';
import { type App, TFile } from 'obsidian';
import { hasDivergingBuffer, processFrontMatterPreservingDates } from './metadata';
import { PROP_ID, PROP_PINNED } from './constants';
import { createWriterId, isWithinPath } from './utils';
import { FilterStore } from './filter-store';
import { validCondition, type FilterOptions } from './filters';
import { sheetId } from './sheet-model';

export const searchScopes = [
  'anywhere', 'title', 'keywords', 'headings', 'heading-1', 'heading-2', 'heading-3',
  'heading-4', 'heading-5', 'heading-6', 'divider', 'strong', 'emphasis', 'highlight',
  'quote', 'dashed-list', 'numbered-list', 'link', 'image', 'footnote', 'equation',
  'table', 'annotation', 'comment', 'code',
] as const;
export type SearchScope = typeof searchScopes[number];
export type SmartFolder = FilterOptions & {
  id: string; name: string; project: string | null; group: string; projectWide: boolean;
  query: string; scope: SearchScope; keyword: string | null; filter: 'all' | 'favorite' | 'material';
};
type Ref = { path: string; id: string | null; created: number; time: number };
type State = { recent: Ref[]; folders: SmartFolder[] };
const validPath = (p: unknown): p is string => typeof p === 'string' && !!p
  && !p.includes('\\') && !p.startsWith('/') && !p.split('/').some(part => !part || part === '..' || part === '.');
const validRef = (r: Ref) => r && validPath(r.path) && (r.id === null || !!sheetId(r.id))
  && Number.isFinite(r.created) && Number.isFinite(r.time);
export const validFolder = (r: SmartFolder): boolean => !!r && !!sheetId(r.id) && typeof r.name === 'string' && !!r.name.trim()
  && (r.notesOnly === undefined || (typeof r.notesOnly === 'boolean' && (!r.notesOnly || r.project === null)))
  && (r.match === undefined || r.match === 'all' || r.match === 'any')
  && (r.icon === undefined || (typeof r.icon === 'string' && /^[a-zA-Z0-9_-]{1,90}$/.test(r.icon)))
  && (r.color === undefined || (typeof r.color === 'string' && /^#[0-9a-f]{6}$/i.test(r.color)))
  && (r.conditions === undefined || (Array.isArray(r.conditions) && r.conditions.length > 0
    && r.conditions.every(c => validCondition(c, searchScopes))))
  && validPath(r.group) && (r.project === null || (validPath(r.project) && isWithinPath(r.group, r.project)))
  && typeof r.projectWide === 'boolean' && (!r.projectWide || r.group === r.project) && typeof r.query === 'string' && searchScopes.includes(r.scope)
  && (r.keyword === null || typeof r.keyword === 'string') && ['all','favorite','material'].includes(r.filter);

// Vault-specific local storage. Reading a sheet must not modify its mtime,
// sync personal reading history, or write the contents of the search field.
export class LibraryShortcuts {
  private state: State = { recent: [], folders: [] };
  private saving = new WeakSet<TFile>();
  private pendingIndex = new WeakMap<TFile, boolean>();
  private warned = false;
  private missingIds = new Set<string>();
  private needsRecovery = true;
  private waitingForIndex?: string;

  constructor(private app: App, private eligible: (file: TFile) => boolean, private warn: () => void) {
    try {
      const saved: unknown = app.loadLocalStorage(localKey('shortcuts-v1'));
      if (!isObjectRecord(saved)) return;
      if (Array.isArray(saved?.recent)) this.state.recent = (saved.recent as unknown[]).filter((v): v is Ref => isObjectRecord(v) && validRef(v as Ref)).slice(0, 50);
      if (Array.isArray(saved?.folders)) this.state.folders = (saved.folders as unknown[]).filter((v): v is SmartFolder => isObjectRecord(v) && validFolder(v as SmartFolder));
    } catch { this.warnOnce(); }
  }

  private warnOnce(): void { if (!this.warned) this.warn(); this.warned = true; }
  private commit(change: Partial<State>): void {
    this.state = { ...this.state, ...change };
    try { this.app.saveLocalStorage(localKey('shortcuts-v1'), this.state); this.warned = false; }
    catch { this.warnOnce(); }
  }
  private id(file: TFile): string | null {
    return sheetId(this.app.metadataCache.getFileCache(file)?.frontmatter?.[PROP_ID]);
  }
  private ref(file: TFile): Ref {
    return { path: file.path, id: this.id(file), created: file.stat.ctime, time: Date.now() };
  }
  private matches(ref: Ref, file: TFile): boolean {
    const id = this.id(file);
    return ref.id ? ref.id === id : file.stat.ctime === ref.created;
  }
  // Sync can deliver a rename as deletion + creation, in either order.
  // Retain references with an identity until the metadata index settles.
  removed(path: string): void {
    this.needsRecovery = true;
    const keep = (ref: Ref) => !!ref.id || !isWithinPath(ref.path, path);
    const recent = this.state.recent.filter(keep);
    if (recent.length !== this.state.recent.length) {
      this.commit({ recent });
    }
  }

  // A permanently deleted recent sheet must not cause a vault-wide scan
  // every time another sheet is edited. Retry for structural changes or
  // when an indexed file supplies one of the missing identities.
  indexChanged(file?: TFile): void {
    if (file) this.pendingIndex.delete(file);
    if (!file) this.needsRecovery = true;
    else if (this.missingIds.size && this.missingIds.has(this.id(file) ?? '')) this.needsRecovery = true;
  }

  recoverIfNeeded(): boolean {
    if (!this.needsRecovery) return false;
    try {
      // One unresolved file is enough to veto a relink. Recheck that path
      // before scanning again, never reuse a previous ID match.
      const pending = this.waitingForIndex && this.app.vault.getAbstractFileByPath(this.waitingForIndex);
      if (pending instanceof TFile && pending.extension === 'md'
        && !this.app.metadataCache.getFileCache(pending)) return false;
      return this.recoverMoved();
    }
    catch { this.needsRecovery = true; return false; }
  }

  // Never scan from a row render. Most refreshes need only path lookups.
  // Rebind solely when a writer-id resolves to exactly one available sheet.
  recoverMoved(): boolean {
    this.waitingForIndex = undefined;
    const missing = new Set<string>();
    for (const ref of this.state.recent) {
      if (!ref.id) continue;
      const file = this.app.vault.getAbstractFileByPath(ref.path);
      if (!(file instanceof TFile) || !this.matches(ref, file)) missing.add(ref.id);
    }
    this.missingIds = missing;
    this.needsRecovery = false;
    if (!missing.size) return false;
    const matches = new Map<string, TFile | null>();
    for (const file of this.app.vault.getMarkdownFiles()) {
      const cached = this.app.metadataCache.getFileCache(file);
      if (!cached) {
        this.needsRecovery = true;
        this.waitingForIndex = file.path;
        return false; // An unindexed copy may share this id.
      }
      const id = sheetId(cached.frontmatter?.[PROP_ID]);
      if (id && missing.has(id)) matches.set(id, matches.has(id) ? null : file);
    }
    let changed = false;
    const repair = (refs: Ref[]): Ref[] => {
      const seen = new Set<string>();
      const result: Ref[] = [];
      for (const ref of refs) {
        const id = ref.id;
        const file = id && matches.get(id);
        if (!id || !file || !this.eligible(file)) {
          result.push(ref);
          continue;
        }
        if (seen.has(id)) { changed = true; continue; }
        seen.add(id);
        missing.delete(id);
        if (ref.path !== file.path) changed = true;
        result.push({ ...ref, path: file.path, created: file.stat.ctime });
      }
      return result;
    };
    const recent = repair(this.state.recent);
    if (changed) this.commit({ recent });
    return changed;
  }

  remember(file: TFile): boolean {
    const first = this.state.recent[0];
    if (first?.path === file.path && Date.now() - first.time < 1000 && this.matches(first, file)) return false;
    if (!this.eligible(file) || this.app.vault.getAbstractFileByPath(file.path) !== file) return false;
    const ref = this.ref(file);
    this.commit({ recent: [ref, ...this.state.recent.filter(r => r.path !== ref.path)].slice(0, 50) });
    return true;
  }
  opened(limit = 50): { file: TFile; time: number }[] {
    const result: { file: TFile; time: number }[] = [];
    for (const ref of this.state.recent) {
      const file = this.app.vault.getAbstractFileByPath(ref.path);
      if (file instanceof TFile && this.matches(ref, file) && this.eligible(file)) {
        result.push({ file, time: ref.time });
        if (result.length >= limit) break;
      }
    }
    return result;
  }
  clearRecent(): void { this.commit({ recent: [] }); }
  private sharedPin(file: TFile): unknown {
    return this.pendingIndex.get(file) ?? this.app.metadataCache.getFileCache(file)?.frontmatter?.[PROP_PINNED];
  }
  isPinned(file: TFile): boolean {
    const value = this.sharedPin(file);
    return value === true || value === 'true';
  }

  async setPin(file: TFile, desired: boolean): Promise<void> {
    const { path, stat: { mtime, size } } = file;
    const available = () => file.path === path && this.app.vault.getAbstractFileByPath(path) === file
      && this.eligible(file) && file.stat.mtime === mtime && file.stat.size === size;
    const expected = this.sharedPin(file);
    if (this.saving.has(file) || !available()
      || (expected !== undefined && typeof expected !== 'boolean' && expected !== 'true' && expected !== 'false')) {
      throw new Error('Pin unavailable');
    }
    const id = this.id(file);
    this.saving.add(file);
    try {
      const raw = await this.app.vault.read(file);
      const verify = () => {
        if (!available() || hasDivergingBuffer(this.app, file, raw)) throw new Error('Sheet changed');
      };
      verify();
      await processFrontMatterPreservingDates(this.app, file, properties => {
        verify();
        // The metadata index may still show yesterday's pin. Check the actual
        // file in the write queue before committing the change.
        if (properties[PROP_PINNED] !== expected || sheetId(properties[PROP_ID]) !== id) {
          throw new Error('Pin changed');
        }
        properties[PROP_PINNED] = desired;
      });
      if (this.app.metadataCache.getFileCache(file)?.frontmatter?.[PROP_PINNED] !== desired) {
        this.pendingIndex.set(file, desired);
      }
    } finally {
      this.saving.delete(file);
    }
  }
  private shared?: FilterStore;
  enableFilters(allowed: () => boolean, warn: () => void): void {
    this.shared = new FilterStore(this.app.vault.adapter, validFolder, allowed, warn);
  }
  async refreshFilters(force = true): Promise<boolean> {
    return this.shared?.refresh(this.state.folders, ids => {
      const remaining = this.state.folders.filter(r => !ids.has(r.id));
      if (remaining.length !== this.state.folders.length) this.commit({folders: remaining});
    },force) ?? false;
  }
  async changeFilter(rule: SmartFolder | null, expected?: SmartFolder): Promise<void> {
    if (!this.shared) throw new Error('Filter storage unavailable');
    await this.shared.change(rule, expected);
  }
  folders(project: string | null): SmartFolder[] {
    return (this.shared?.list(this.state.folders) ?? this.state.folders).filter(r => r.project === project);
  }
  save(rule: Omit<SmartFolder, 'id'>): SmartFolder {
    const folder = { ...rule, id: createWriterId(), name: rule.name.trim() };
    if (!validFolder(folder)) throw new Error('Invalid smart folder');
    this.commit({ folders: [...this.state.folders, folder] });
    return folder;
  }
  rename(id: string, name: string): void {
    if (name.trim()) this.commit({ folders: this.state.folders.map(r => r.id === id ? { ...r, name: name.trim() } : r) });
  }
  remove(id: string): void { this.commit({ folders: this.state.folders.filter(r => r.id !== id) }); }

  // A rename can refer to a single note or to the parent of an entire project.
  move(oldPath: string, destination?: string): void {
    this.needsRecovery = true;
    const affected = (p: string) => p === oldPath || p.startsWith(oldPath + '/');
    const moved = (p: string) => destination && affected(p) ? destination + p.slice(oldPath.length) : p;
    let changed = false;
    const update = (refs: Ref[]) => refs.flatMap(ref => {
      if (!affected(ref.path)) return [ref];
      changed = true;
      return destination ? [{ ...ref, path: moved(ref.path) }] : [];
    });
    const recent = update(this.state.recent);
    if (this.shared && destination) {
      void this.shared.move(rule => affected(rule.group)
        ? {...rule, group:moved(rule.group), project:rule.project && moved(rule.project)} : rule);
    }
    const folders = this.state.folders.map(r => {
      if (!destination || !affected(r.group)) return r;
      const updated = { ...r, group: moved(r.group), project: r.project && moved(r.project) };
      if (!validFolder(updated)) return r;
      changed = true;
      return updated;
    });
    if (changed) this.commit({ recent, folders });
  }
}
