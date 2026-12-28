import { insertion, insertionBase, proposeMerge } from './history-merge';
import { historyMarkdown } from './history-export';
import { HistorySync, maxResumeBases } from './history-sync';
import { localKey, storageId } from './storage-profile';
import { isObjectRecord } from './record';
import { StateField, Transaction, type Text } from '@codemirror/state';
import { workspaceDocument, watchPopouts } from './windows';
import { RemovalPlan } from './removal-plan';
import { type App, getFrontMatterInfo, MarkdownView, type Plugin, type TFile } from 'obsidian';
import { PROP_ID } from './constants';
import { hasDivergingBuffer, watchFirstIdentity } from './metadata';
import { propertiesOf, sha256Text, sheetId } from './sheet-model';
import { createWriterId } from './utils';

// Readable during Obsidian's editor-change callback, before update listeners.
// Selection-only transactions retain the origin of the current document.
export const incomingDocument = StateField.define<boolean>({
  create: () => false,
  update: (previous, tx) => tx.docChanged
    ? tx.annotation(Transaction.userEvent) === 'set' || tx.annotation(Transaction.remote) === true
    : previous,
});

// Keep the pre-edit immutable revision for identifying offline branches.
export const editStart = StateField.define<Text | undefined>({
  create: () => undefined,
  update: (previous, tx) => tx.docChanged ? tx.startState.doc : previous,
});

export type VersionKind = 'manual' | 'auto' | 'before';
export type Version = {
  id: string; time: number; kind: VersionKind; name: string; body: string; digest: string;
  conflict?: boolean; base?: string; source?: string; origin?: string;
  resumeBases?: string[];
  // Local evidence only. Never serialize a second manuscript into the shared file.
  original?:string;
  // Only an unpublished, local recovery point may follow the next edit.
  rollingUntil?:number;
  mergeRoot?:string;
  merged?:{peer:string;digest:string};
  // A manual resolution is a normal, recoverable version. Its inputs are
  // immutable ids and digests, never a sheet-wide "clear conflicts" flag.
  resolves?:{id:string;digest:string}[];
  append?: { base:string; length:number; at?:number };
  // A pending legacy copy may be unique. Never auto-prune it.
  transfer?: string; outbox?: { id:string }; shared?:boolean;
};
export type Snapshot = { key: string; raw: string; prefix: string; body: string; path: string };
type Translator = (zh: string, en: string) => string;
export const historyMinutes = [1, 3, 5, 10, 15, 30];
export const historyLimits = [5, 12, 20, 30, 50];
const defaults = { minutes: 5, limit: 12 };
export type HistoryUsage = { bytes: number; versions: number; sheets: number };

function readOption(app: App, key: string, choices: number[], fallback: number): number {
  try {
    const value: unknown = app.loadLocalStorage(key);
    if (typeof value === 'number' && choices.includes(value)) return value;
  } catch { /* Storage may be unavailable on this device. */ }
  return fallback;
}

type Visit = (key: string, rows: Version[]) => void;

export interface HistoryStore {
  scan(visit: Visit, signal?: AbortSignal): Promise<void>;
  usage(signal?: AbortSignal): Promise<HistoryUsage>;
  clear(): Promise<void>;
  list(key: string): Promise<Version[]>;
  change(key: string, update: (versions: Version[]) => Version[]): Promise<Version[]>;
  move?(from:string,to:string,expected:Version[],guard:()=>void):Promise<void>;
}

// The vault-specific preference contains only a random namespace. Keep text
// out of synced settings and outside the small localStorage quota.
export class DeviceHistoryStore implements HistoryStore {
  constructor(private readonly app: App) {}

  private open(): Promise<IDBDatabase> {
    let id: unknown = this.app.loadLocalStorage(localKey('history-id-v1'));
    if (id == null) {
      id = createWriterId();
      this.app.saveLocalStorage(localKey('history-id-v1'), id);
      if (this.app.loadLocalStorage(localKey('history-id-v1')) !== id) throw new Error('History storage unavailable');
    }
    if (typeof id !== 'string' || !sheetId(id)) throw new Error('Invalid history namespace');
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(storageId + '-history-' + id, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('sheets');
      request.onerror = () => reject(request.error ?? new Error('History unavailable'));
      request.onsuccess = () => resolve(request.result);
    });
  }

  // IndexedDB exposes no per-database disk size. Count the serialized data
  // one sheet at a time, without creating a database for a first-time user.
  async usage(signal?: AbortSignal): Promise<HistoryUsage> {
    const total = { bytes: 0, versions: 0, sheets: 0 };
    const encoder = new TextEncoder();
    await this.scan((key, rows) => {
      total.sheets++;
      total.versions += rows.length;
      total.bytes += encoder.encode(key).length + encoder.encode(JSON.stringify(rows)).length;
    }, signal);
    return total;
  }

  async scan(visit: Visit, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || this.app.loadLocalStorage(localKey('history-id-v1')) == null) return;
    const db = await this.open();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('sheets', 'readonly');
        const request = tx.objectStore('sheets').openCursor();
        tx.onabort = () => reject(tx.error ?? new Error('History measurement failed'));
        tx.oncomplete = () => resolve();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor || signal?.aborted) return;
          try {
            const rows: unknown = cursor.value;
            if (typeof cursor.key !== 'string' || !validVersions(rows)) throw new Error('Invalid versions');
            visit(cursor.key, rows);
            cursor.continue();
          } catch { tx.abort(); }
        };
      });
    } finally { db.close(); }
  }

  async clear(): Promise<void> {
    if (this.app.loadLocalStorage(localKey('history-id-v1')) == null) return;
    const db = await this.open();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('sheets', 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('Could not clear version history'));
        tx.objectStore('sheets').clear();
      });
    } finally { db.close(); }
  }

  list(key: string): Promise<Version[]> { return this.read(key); }
  change(key: string, update: (versions: Version[]) => Version[]): Promise<Version[]> {
    return this.read(key, update);
  }

  async move(from:string,to:string,expected:Version[],guard:()=>void):Promise<void> {
    // One transaction for both keys. An abort keeps every original version.
    await this.read(from,rows=>{
      guard();
      if (!rows.length) return rows;
      if (JSON.stringify(expected)!==JSON.stringify(rows)) throw Error('History changed');
      return [];
    },{key:to,guard});
  }

  private async read(key: string, update?: (versions: Version[]) => Version[],
      move?:{key:string;guard:()=>void}): Promise<Version[]> {
    const db = await this.open();
    try {
      return await new Promise<Version[]>((resolve, reject) => {
        // Prefer a durable commit for drafts. Older WebViews only accept two arguments.
        let tx: IDBTransaction;
        if (!update) tx = db.transaction('sheets', 'readonly');
        else {
          try { tx = db.transaction('sheets', 'readwrite', { durability: 'strict' }); }
          catch (error) {
            if (!(error instanceof TypeError)) throw error;
            tx = db.transaction('sheets', 'readwrite');
          }
        }
        const store = tx.objectStore('sheets');
        const request = store.get(key);
        let result: Version[];
        let failure: Error | undefined;
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(failure ?? tx.error ?? new Error('History write aborted'));
        request.onsuccess = () => {
          try {
            const rows: unknown = request.result === undefined ? [] : request.result;
            if (!validVersions(rows)) {
              throw new Error('Unreadable version history');
            }
            result = update ? update(rows) : rows;
            if (update && result !== rows) {
              if (move) {
                const target = store.get(move.key);
                target.onsuccess=()=>{
                  try {
                    move.guard();
                    // The target is a freshly generated identity. Never combine
                    // it with unrelated rows, even when a provider races us.
                    if (target.result!==undefined) throw Error('History identity already in use');
                    store.add(rows,move.key);
                    store.delete(key);
                  } catch { tx.abort(); }
                };
              } else if (result.length) store.put(result, key);
              else store.delete(key);
            }
          } catch (error) {
            failure = error instanceof Error ? error : new Error('History update failed');
            tx.abort();
          }
        };
      });
    } finally { db.close(); }
  }
}

function branchBases(row: Version): string[] {
  const bases = row.base ? [row.base] : [];
  for (const base of row.resumeBases ?? []) {
    if (base !== row.digest && !bases.includes(base)) bases.push(base);
  }
  return bases;
}

// A distinct remote edit of the same base can trigger immediate publication.
// An unrelated import, a normal handoff or identical edits must not trigger it.
function competingEdit(remote: Version, bases:string[], digest:string): boolean {
  return !!remote.origin && remote.kind !== 'before' && remote.digest !== digest &&
    branchBases(remote).some(base=>base!==digest && base!==remote.digest && bases.includes(base));
}

// Preserve conflict protection for locally retained legacy versions with a source.
export function protectBranches(rows: Version[]): Version[] {
  const origins = new Map<string,Version[]>();
  for (const row of rows) {
    if (row.kind === 'before') continue;
    for (const base of branchBases(row)) {
      if (base === row.digest) continue;
      const group = origins.get(base) ?? [];
      group.push(row);
      origins.set(base,group);
    }
  }
  // Count the union of same-source and same-text candidates. A remaining
  // candidate is a different edit from a different device. Avoid a pairwise
  // search through a long run of checkpoints from one offline device.
  type Stats={total:number; digests:Map<string,number>};
  const counts=new Map<string,{sources:Map<string|undefined,Stats>; digests:Map<string,number>}>();
  for (const [base,group] of origins) {
    // Keep small groups allocation-free.
    if(group.length<16)continue;
    const sources=new Map<string|undefined,Stats>();
    const digests=new Map<string,number>();
    for(const item of group){
      const source=sources.get(item.source)??{total:0,digests:new Map<string,number>()};
      source.total++;
      source.digests.set(item.digest,(source.digests.get(item.digest)??0)+1);
      sources.set(item.source,source);
      digests.set(item.digest,(digests.get(item.digest)??0)+1);
    }
    counts.set(base,{sources,digests});
  }
  function divergent(row: Version, base: string): boolean {
    const group=origins.get(base);
    if(!group)return false;
    const stats=counts.get(base);
    const same=stats?.sources.get(row.source);
    return stats
      ? group.length>(same?.total??0)+(stats.digests.get(row.digest)??0)-(same?.digests.get(row.digest)??0)
      : group.some(other=>other.source!==row.source && other.digest!==row.digest);
  }
  return rows.map(row=>!row.conflict && branchBases(row).some(base=>divergent(row,base))
    ? {...row,conflict:true} : row);
}

export function addVersion(versions: Version[], next: Version, policy = defaults): Version[] {
  const last = versions.find(v => !v.origin && !v.conflict);
  if (next.kind === 'auto' && last && !next.conflict) {
    const elapsed = next.time - last.time;
    if (last.body === next.body ? last.digest === next.digest
      : elapsed >= 0 && elapsed < policy.minutes * 60_000) return versions;
  }
  if (!next.conflict && next.kind === 'before' && versions[0] === last && last?.kind === 'before' && last.body === next.body && last.digest === next.digest) return versions;
  // Reducing a limit only prunes when the next version of that kind is added.
  const result = protectBranches([next, ...versions]);
  if (next.kind === 'manual') return result;
  const cap = next.kind === 'auto' ? policy.limit : 5;
  let count = 0;
  return result.filter(v => v.kind !== next.kind || v.origin || v.conflict || ++count <= cap || v.transfer || v.outbox);
}

// Immutable editor revision. Never keep the editor itself: the same view
// may display a different file by the time the interval expires.
const typingPause = 3000;
type LocalEdit = { doc: Text; start?: Text; resumed?: Text[]; editedAt?: number; path: string; ctime: number; checkpoint?: Promise<void>; committed?: boolean };
type AuthorizedDraft = { file: TFile; id: string | null; key: string; row: Version; generation: number; session: number };
type AutoJob = { hiding?:boolean; publish?: boolean; local?: LocalEdit; displaced?: LocalEdit[]; firstEdit: number; timer?: number; running: boolean; failures: number };
const retryDelays = [5000, 20000, 60000];

export class SheetHistory {
  sync?: HistorySync;
  connect(plugin: Plugin): void {
    if (this.sync || this.stopped) return;
    try {
      const sync = this.sync = new HistorySync(this.app,this.store,()=>!this.readable,
        ()=>this.changed(),(key,review,row)=>{
          this.publishLatest(key);
          this.versionsChanged(key,review);
          if (row.resolves) this.verifyDelivery(key);
          // A body reload can protect the local draft first. Link a late
          // counterpart only while that very draft still awaits a decision.
          if (!review?.includes(row.id) && (this.needsReview(key) || this.appendIds.has(key)) && branchBases(row).length) {
            void this.linkPendingPeer(key,row);
          }
          if (this.automatic && row.kind!=='before' && branchBases(row).length) {
            for (const [file,job] of this.pending) void this.checkIncomingEdit(file,job,key,row);
          }
        },protectBranches);
      if (sync.active && this.automatic) {
        this.resumeAppendChecks();
        for (const key of this.reviewIndex().keys()) this.verifyDelivery(key);
      }
      plugin.registerInterval(window.setInterval(() => void sync.sync(),30000));
      const resume=()=>this.resumeSharing();
      plugin.registerDomEvent(window,'online',resume);
      plugin.registerDomEvent(window,'focus',resume);
      plugin.registerDomEvent(window,'pageshow',resume);
      void sync.sync();
    } catch { this.notify(this.t('跨设备同步不可用。本机历史仍保留。','Cross-device sync unavailable. Local versions are kept.')); }
  }

  // The OS may announce connectivity before the cloud files materialize.
  // One short catch-up sequence serves all open sheets, even without a
  // file-open event. A foreground check never supplies text for a write.
  private catchup?: number;
  private catchupUntil=0;
  private resumeUntil=0;
  resumeSharing():void {
    this.lastOwner = undefined;
    if (!this.sync?.active || !this.readable) return;
    if (this.automatic) {
      for (const key of this.rolling.keys()) this.publishLatest(key);
      for (const job of this.pending.values()) if (job.local) job.publish=true;
    }
    this.resumeUntil=Date.now()+13_000;
    this.catchUp();
  }

  private catchUp(request=true):void {
    if (!this.sync?.active || !this.readable) return;
    if (request) this.sync.request();
    this.catchupUntil=Date.now()+13_000;
    if (this.catchup!==undefined) return;
    const tick=(delay:number)=>{
      this.catchup=window.setTimeout(()=>{
        this.catchup=undefined;
        if (!this.sync?.active || !this.readable) return;
        if (Date.now()>this.resumeUntil && !this.settling.size) return;
        this.sync.request();
        const file=this.app.workspace.getActiveFile?.();
        if (file) void this.checkSavedAppend(file);
        for (const key of this.settling.keys()) this.verifyDelivery(key);
        const next=Math.min(delay*2,6000);
        if (Date.now()+next<=this.catchupUntil) tick(next);
      },delay);
    };
    tick(1500);
  }

  private readonly pending = new Map<TFile, AutoJob>();
  // The local history store is durable. Only defer exporting the new head
  // to the append-only shared folder. A restart scans all unshared rows.
  private readonly rolling = new Map<string,{file:TFile;timer:number}>();
  private publishLatest(key:string) {
    const held=this.rolling.get(key);
    if (!held) return;
    window.clearTimeout(held.timer);
    this.rolling.delete(key);
    this.sync?.request(key);
  }

  private deferLatest(key:string,file:TFile,until:number) {
    if (!this.sync?.active || !key.startsWith('id:')) return;
    const previous=this.rolling.get(key);
    if (previous) window.clearTimeout(previous.timer);
    // Keep coalescing successive pauses, but never wait minutes to share
    // the final local checkpoint just because the sheet stays open.
    const delay=Math.min(5000,Math.max(0,until-Date.now()));
    const timer=window.setTimeout(()=>this.publishLatest(key),delay);
    this.rolling.set(key,{file,timer});
  }

  async checkpoint(file:TFile):Promise<void> {
    if (!this.automatic || !this.readable) return;
    const job=this.pending.get(file);
    if (job?.local && !job.failures) {
      job.publish=true;
      if (!job.running) await this.attempt(file,job);
    }
    for (const [key,held] of this.rolling) if (held.file===file) this.publishLatest(key);
  }
  // One permit per immutable editor revision. It cannot authorize a new
  // edit, a vault read, an export or a write to the original sheet.
  private readonly authorized = new WeakMap<LocalEdit, AuthorizedDraft>();
  private readonly observers = new Set<() => void>();
  private restoring = false;
  private clearing = false;
  private generation = 0;
  private autoSession = 0;
  private lastSaved = new WeakMap<TFile, number>();
  private recentAppends = new WeakMap<TFile,{key:string;id:string}>();
  // Only the identity of an explicitly watched local autosave survives
  // restart. Never infer one from the newest row, a timestamp or a path.
  private readonly appendIds = new Map<string,string>();
  private resumeAppendChecks():void {
    try {
      const entries:unknown=this.app.loadLocalStorage(localKey('history-appends-v1'));
      if (Array.isArray(entries)) for (const pair of entries) {
        if (Array.isArray(pair) && typeof pair[0]==='string' && pair[0].startsWith('id:')
          && sheetId(pair[0].slice(3)) && sheetId(pair[1])) this.appendIds.set(pair[0],pair[1] as string);
      }
    } catch { /* Local versions remain available without the index. */ }
  }

  private persistAppendChecks():void {
    try { this.app.saveLocalStorage(localKey('history-appends-v1'),[...this.appendIds]); }
    catch { /* Keep in-session protection even if preferences are full. */ }
  }

  clearAppendChecks():void {
    for (const key of this.settling.keys()) this.finishSettling(key);
    this.recentAppends=new WeakMap();
    this.appendIds.clear();
    this.persistAppendChecks();
  }

  private forgetAppend(key:string,id?:string):void {
    if (id && this.appendIds.get(key)!==id) return;
    if (this.appendIds.delete(key)) this.persistAppendChecks();
  }

  private retireAppend(file:TFile):void {
    if (!this.appendIds.size) return;
    const watch=this.recentAppends.get(file);
    this.recentAppends.delete(file);
    if (watch) this.forgetAppend(watch.key,watch.id);
    else {
      const id=sheetId(this.app.metadataCache.getFileCache(file)?.frontmatter?.[PROP_ID]);
      if (id) this.forgetAppend('id:'+id);
    }
  }

  private readonly stopIdentity:()=>void;
  private policy: typeof defaults;
  get minutes(): number { return this.policy.minutes; }
  get limit(): number { return this.policy.limit; }
  private stopped = false;
  automatic = false;

  constructor(
    private readonly app: App, private readonly allowed: (file: TFile) => boolean,
    private readonly t: Translator, private readonly notify: (message: string) => void,
    private readonly store: HistoryStore = new DeviceHistoryStore(app),
    private readonly migratedAt = 0,
    private readonly paused: () => boolean = () => false,
    newInstallation = false,
  ) {
    this.stopIdentity=watchFirstIdentity(app,(file,raw)=>this.prepareIdentity(file,raw));
    this.policy = {
      minutes: readOption(app, localKey('history-minutes-v1'), historyMinutes, defaults.minutes),
      limit: readOption(app, localKey('history-limit-v1'), historyLimits, defaults.limit),
    };
    try {
      const key = localKey('auto-history-v1');
      const value: unknown = app.loadLocalStorage(key);
      // Old builds removed the key on opt-out. Never infer consent from an
      // absent preference on upgrade or when reinstalling over local data.
      const markers = ['history-device-v1','history-id-v1','history-minutes-v1','history-limit-v1'];
      if (newInstallation && value == null && markers.every(k => app.loadLocalStorage(localKey(k)) == null)) {
        this.persist(key, 'local-default');
        this.automatic = true;
      } else this.automatic = value === true || value === 'local-default';
    } catch { /* Leave automatic history off if local preferences are unavailable. */ }
  }

  private historyKey(id: string | null, ctime: number, path: string): string {
    if (id) return 'id:' + id;
    // Keep the pre-move key only for older sheets without an ID. Never rewrite the store.
    const original = ctime > 0 && ctime <= this.migratedAt ? path.replace(/^Ulixes\//, 'Ulysses/') : path;
    return 'file:' + ctime + ':' + original;
  }

  private check(file: TFile, path: string): void {
    if (this.paused() || this.stopped || this.clearing || path !== file.path || !this.allowed(file)
      || this.app.vault.getAbstractFileByPath(path) !== file) {
      throw new Error(this.t('文稿已移动或不可用，请重新打开。', 'Sheet changed or unavailable. Reopen it.'));
    }
  }

  private transitionKey(id:string) { return localKey('history-link-'+id); }

  private async prepareIdentity(file:TFile,raw:string) {
    if (!this.allowed(file) || !this.store.move || !(file.stat.ctime>0)) return;
    const path=file.path, generation=this.generation;
    const key=this.historyKey(null,file.stat.ctime,path);
    const rows=await this.store.list(key);
    if (!rows.length) return;
    const text=raw.replace(/^\uFEFF/u,'');
    const info=getFrontMatterInfo(text);
    const body=text.slice(info.exists ? info.contentStart : 0);
    // Store only a local proof, never the path or manuscript itself. No
    // inference from filenames if a different device assigned an ID.
    const proof={from:await sha256Text(key),body:await sha256Text(body),first:rows[0]!.id};
    let assigned='';
    return {
      record:(id:string)=>{
        this.check(file,path);
        this.checkUnique(file,id);
        if (!sheetId(id) || generation!==this.generation ||
            this.historyKey(null,file.stat.ctime,path)!==key) throw this.conflict();
        const name=this.transitionKey(id);
        if (this.app.loadLocalStorage(name)!=null) throw this.conflict();
        this.app.saveLocalStorage(name,proof);
        if (JSON.stringify(this.app.loadLocalStorage(name))!==JSON.stringify(proof)) throw this.conflict();
        assigned=id;
      },
      finish:async()=>{
        try {
          const current=await this.snapshot(file);
          if (current.key!=='id:'+assigned) throw this.conflict();
        } catch {
          if (this.readable) this.notify(this.t('原有版本已保留在本机。请重新打开历史版本。','Earlier versions are on this device. Reopen Version History.'));
        }
      },
    };
  }

  private async finishIdentity(file:TFile,id:string,snap:Snapshot) {
    const name=this.transitionKey(id);
    const proof:unknown=this.app.loadLocalStorage(name);
    if (proof==null || !this.store.move) return;
    const revision=new RemovalPlan([file]), generation=this.generation;
    const from=this.historyKey(null,file.stat.ctime,snap.path);
    const guard=()=>{
      this.check(file,snap.path);
      this.checkUnique(file,id);
      revision.check(this.app,file);
      if (generation!==this.generation || from!==this.historyKey(null,file.stat.ctime,file.path)) throw this.conflict();
    };
    if (!isObjectRecord(proof) || proof.from!==await sha256Text(from)
        || proof.body!==await sha256Text(snap.body)) return;
    const rows=await this.store.list(from);
    if (rows.length) {
      if (!rows.some(v=>v.id===proof.first)) return;
      for (const row of rows) await this.verify(row);
      if (await this.app.vault.read(file)!==snap.raw) throw this.conflict();
      guard();
      await this.store.move(from,snap.key,rows,guard);
      this.sync?.request(snap.key);
      this.versionsChanged(snap.key);
    }
    this.app.saveLocalStorage(name,null);
  }

  async hasEarlierHistory(file:TFile,snapshot:Snapshot) {
    if (!snapshot.key.startsWith('id:') || !this.readable || !this.store.move) return false;
    const old=this.historyKey(null,file.stat.ctime,snapshot.path);
    return (await this.store.list(old)).length>0;
  }

  async snapshot(file: TFile): Promise<Snapshot> {
    const path = file.path;
    this.check(file, path);
    const raw = await this.app.vault.read(file);
    this.check(file, path);
    const bom = raw.startsWith('\uFEFF') ? 1 : 0;
    const text = raw.slice(bom);
    const info = getFrontMatterInfo(text);
    const offset = bom + (info.exists ? info.contentStart : 0);
    const id = sheetId(propertiesOf(text)?.[PROP_ID]);
    this.checkUnique(file, id, true);
    if (!id && !(file.stat.ctime > 0)) throw new Error(this.t('无法识别文稿。', 'Cannot identify sheet.'));
    const key = this.historyKey(id, file.stat.ctime, path);
    const result={ key, path, raw, prefix: raw.slice(0, offset), body: raw.slice(offset) };
    if (id && this.store.move) await this.finishIdentity(file,id,result);
    return result;
  }

  // Repeated reads of one sheet can share a positive lookup until the next
  // vault or metadata event. Never remember a miss or a partially indexed
  // vault. Every transaction guard still scans at the point of the write.
  private watchingOwners = false;
  private lastOwner?: { id: string; file: TFile };

  // Undefined means not indexed yet. Null means more than one owner.
  private ownerOf(id: string, reuse: boolean): TFile | null | undefined {
    const { vault, metadataCache } = this.app;
    const cached = this.lastOwner;
    if (reuse && cached?.id === id && vault.getAbstractFileByPath(cached.file.path) === cached.file
      && metadataCache.getFileCache(cached.file)?.frontmatter?.[PROP_ID] === id) return cached.file;
    this.lastOwner = undefined;
    let owner: TFile | undefined;
    let complete = this.watchingOwners;
    for (const candidate of vault.getMarkdownFiles()) {
      const metadata = metadataCache.getFileCache(candidate);
      if (!metadata) complete = false;
      if (metadata?.frontmatter?.[PROP_ID] !== id) continue;
      if (owner) return null;
      owner = candidate;
    }
    if (owner && complete) this.lastOwner = { id, file: owner };
    return owner;
  }

  private checkUnique(file: TFile, id: string | null, reuse = false): void {
    if (!id) return;
    const owner = this.ownerOf(id, reuse);
    if (owner !== undefined && owner !== file) {
      throw new Error(this.t('找到相同文稿标识的文件，已暂停此篇文稿的历史版本。', 'Duplicate sheet ID. History paused for this sheet.'));
    }
  }

  private automaticBody(snap: Snapshot, local?: LocalEdit): string {
    if (!local) return snap.body;
    const raw = local.doc.toString().replace(/^\uFEFF/u, '');
    const info = getFrontMatterInfo(raw);
    const id = sheetId(propertiesOf(raw)?.[PROP_ID]);
    const key = this.historyKey(id, local.ctime, local.path);
    if (key !== snap.key) throw this.conflict();
    const body = raw.slice(info.exists ? info.contentStart : 0);
    // Preserve original line endings when CodeMirror only normalized CRLF.
    // If sync won the race, the local edit belongs in *device history only*.
    return body === snap.body.replace(/\r\n/g, '\n') ? snap.body : body;
  }

  private localBackups(snap: Snapshot, job: AutoJob | undefined, body: string): string[] {
    const edits = new Set(job?.displaced);
    if (job?.local) edits.add(job.local);
    const bodies = new Set(Array.from(edits, edit => this.automaticBody(snap, edit)));
    bodies.delete(body);
    return [...bodies];
  }

  // Notify only after a store commit. A preference refresh or a sync tick
  // with no new versions must not reload the preview or rescan the database.
  private readonly versionObservers = new Set<(key?: string) => void>();
  observeVersions(observer: (key?: string) => void): () => void {
    this.versionObservers.add(observer);
    return () => { this.versionObservers.delete(observer); };
  }
  // Local attention state only. Never scan the draft store while rendering
  // the editor, and never put titles or draft text into preferences.
  private reviews?: Map<string,Set<string>>;
  private reviewIndex(): Map<string,Set<string>> {
    if (this.reviews) return this.reviews;
    const index = this.reviews = new Map<string,Set<string>>();
    try {
      const saved: unknown = this.app.loadLocalStorage(localKey('history-review-v1'));
      if (Array.isArray(saved)) for (const item of saved) {
        if (Array.isArray(item) && typeof item[0]==='string' && item[0].startsWith('id:')
            && Array.isArray(item[1]) && item[1].length && item[1].every(id=>typeof id==='string')) {
          index.set(item[0],new Set(item[1]));
        }
      }
    } catch { /* The protected versions remain available independently. */ }
    return index;
  }
  private persistReviews() {
    try {
      this.app.saveLocalStorage(localKey('history-review-v1'),[...this.reviewIndex()].map(([key,ids])=>[key,[...ids]]));
    } catch { /* Keep the indicator for this session even if preferences are full. */ }
  }
  needsReview(key:string, id?:string): boolean {
    const pending=this.reviewIndex().get(key);
    return id ? !!pending?.has(id) : !!pending?.size;
  }
  // Protect and persist drafts immediately. Only the unsolicited banner
  // and list dot wait for the three-way verdict. Never hide an older alert.
  private readonly settling=new Map<string,number>();
  private readonly unconfirmed=new Set<string>();
  reviewStatus(key:string):'saved'|'conflict'|undefined {
    if (!this.needsReview(key) || this.settling.has(key)) return;
    return this.unconfirmed.has(key)?'saved':'conflict';
  }

  private finishSettling(key:string,timeout=false):void {
    const timer=this.settling.get(key);
    if (timer===undefined && !this.unconfirmed.has(key)) return;
    if (timeout) this.unconfirmed.add(key);
    else this.unconfirmed.delete(key);
    if (timer!==undefined) window.clearTimeout(timer);
    this.settling.delete(key);
    if (this.needsReview(key)) this.versionsChanged(key);
  }

  private beginSettling(key:string, missingPeer:boolean):void {
    if (!this.sync?.active || !this.automatic || !this.readable || this.settling.has(key)) return;
    // Missing evidence must not hide a potentially displaced draft forever.
    this.settling.set(key,window.setTimeout(()=>this.finishSettling(key,true),16_000));
    this.catchUp(missingPeer);
  }

  // Naming a device requires exactly one alternative and an exact match
  // to the editor. An older timestamp is not proof of which draft is open.
  async pendingOrigin(key:string, raw:string):Promise<string|undefined> {
    if (!this.readable || !this.needsReview(key)) return;
    const rows=(await this.store.list(key)).filter(v=>v.conflict && this.needsReview(key,v.id));
    if (rows.length!==2 || !this.readable) return;
    const text=raw.replace(/^\uFEFF/u,'');
    const info=getFrontMatterInfo(text);
    const body=text.slice(info.exists?info.contentStart:0);
    const other=rows.filter(v=>v.body!==body);
    return other.length===1 ? other[0]?.origin : undefined;
  }

  reviewed(key:string, ids:string[]) {
    const pending=this.reviewIndex().get(key);
    if (!pending || !this.readable) return;
    for (const id of ids) { pending.delete(id); this.forgetAppend(key,id); }
    if (!pending.size) {
      this.reviewIndex().delete(key);
      this.finishSettling(key);
    }
    this.persistReviews();
    this.versionsChanged(key);
  }
  private versionsChanged(key?: string, review?: string[]): void {
    if (key?.startsWith('id:') && review?.length) {
      const index=this.reviewIndex();
      if (!index.has(key)) this.beginSettling(key,review.length===1);
      index.set(key,new Set([...(index.get(key)??[]),...review]));
      this.persistReviews();
      if ((index.get(key)?.size??0)>=2 && this.sync?.active && this.automatic && this.readable) {
        // A read-only delivery check cannot supersede the live pair.
        const delivery=this.deliveryTimers.get(key);
        if (delivery!==undefined) window.clearTimeout(delivery);
        this.deliveryTimers.delete(key);
        // Let the save job finish and the editor settle after a vault reload.
        const previous=this.appendTimers.get(key);
        if (previous!==undefined) window.clearTimeout(previous);
        this.appendTimers.set(key,window.setTimeout(()=>{
          this.appendTimers.delete(key);
          void this.mergeBranches(key);
        },400));
      }
    }
    for (const observer of this.versionObservers) {
      try { observer(key); } catch { /* A closed window cannot fail a committed save. */ }
    }
  }

  private readonly appendTimers=new Map<string,number>();

  // Only the local store carries original text. An old checkpoint with
  // the same digest is also sufficient, but a common prefix is not.
  async mergeBase(a:Version,b:Version,rows:Version[]):Promise<string|undefined> {
    const root=a.mergeRoot && a.mergeRoot===b.mergeRoot ? a.mergeRoot : a.base===b.base?a.base:undefined;
    if (!root || a.digest===root || b.digest===root) return;
    await Promise.all([this.verify(a),this.verify(b)]);
    const local=a.origin?b:a;
    const start=local.base===root?local:rows.find(v=>!v.origin && v.base===root && v.conflict);
    const original=start?.original ?? (start && insertionBase(start)) ?? rows.find(v=>v.digest===root)?.body;
    if (typeof original!=='string' || await sha256Text(original)!==root) return;
    return original;
  }

  // Follow actual parent links through successive offline checkpoints. A
  // timestamp cannot establish lineage. A fork or cycle requires review.
  private async tip(first:Version,rows:Version[],seen:Set<string>):Promise<Version|undefined> {
    const children=new Map<string,Version[]>();
    for(const row of rows) {
      if (!row.base || row.kind!=='auto' || row.source!==first.source || !!row.origin!==!!first.origin) continue;
      const group=children.get(row.base)??[];
      group.push(row);children.set(row.base,group);
    }
    let current=first;
    while (!seen.has(current.id)) {
      seen.add(current.id);
      await this.verify(current);
      const next=children.get(current.digest);
      if (!next) return current;
      if (next.length!==1) return;
      current=next[0]!;
    }
    return undefined;
  }

  // History and the manuscript arrive independently. A file event or
  // restart may acknowledge an exact result but can never write a draft.
  private readonly deliveryTimers=new Map<string,number>();
  private verifyDelivery(key:string,attempt=0):void {
    if ((this.reviewIndex().get(key)?.size??0)<2 || this.stopped || attempt>3) return;
    if (this.appendTimers.has(key)) return;
    const previous=this.deliveryTimers.get(key);
    if (previous!==undefined) window.clearTimeout(previous);
    this.deliveryTimers.set(key,window.setTimeout(()=>{
      this.deliveryTimers.delete(key);
      void this.mergeBranches(key,attempt+1);
    },600 * 2**attempt));
  }

  // Only a newly received pair (verification === 0) can trigger a write.
  private async mergeBranches(key:string,verification=0,retry=0):Promise<void> {
    const pending=this.reviewIndex().get(key);
    if (!pending || pending.size<2 || pending.size>3 || !this.readable || this.restoring || !this.automatic || !this.sync?.active) return;
    const ids=[...pending], generation=this.generation, session=this.autoSession;
    // Retain a fresh pair's opportunity to merge during a transient editor
    // reload. Never promote a passive delivery/launch check into a write.
    const defer=()=>{
      if (verification || retry>=3 || this.appendTimers.has(key) || this.reviewIndex().get(key)!==pending) {
        this.verifyDelivery(key,verification);
        return;
      }
      this.appendTimers.set(key,window.setTimeout(()=>{
        this.appendTimers.delete(key);
        if (generation===this.generation && session===this.autoSession && this.reviewIndex().get(key)===pending)
          void this.mergeBranches(key,0,retry+1);
      },600*2**retry));
    };
    try {
      const id = sheetId(key.slice(3));
      const file = id ? this.ownerOf(id, true) : undefined;
      if (file === undefined) { defer();return; }
      if (!file || this.pending.has(file)) return;
      const snap=await this.snapshot(file);
      if (snap.key!==key) return;
      if (hasDivergingBuffer(this.app,file,snap.raw)) {defer();return;}
      const rows=await this.list(snap);
      const pair=rows.filter(v=>ids.includes(v.id) && v.conflict && v.kind==='auto');
      const right=pair.filter(v=>v.origin);
      const firstPeer=right[0];
      const root=firstPeer?.mergeRoot??firstPeer?.base;
      const first=pair.find(v=>!v.origin && (v.mergeRoot??v.base)===root);
      if (!root || !first || !firstPeer?.source || firstPeer.source===first.source || right.length!==1
        || first.digest===firstPeer.digest || pair.length!==ids.length) return;
      const valid=()=>this.readable && this.sync?.active && this.automatic && !this.restoring
        && generation===this.generation && session===this.autoSession && !this.pending.has(file)
        && (!verification || !this.appendTimers.has(key))
        && this.reviewIndex().get(key)===pending && pending.size===ids.length && ids.every(id=>pending.has(id));
      const chain=new Set<string>();
      const local=await this.tip(first,rows,chain),peer=await this.tip(firstPeer,rows,chain);
      if (!local || !peer || rows.find(v=>!v.origin)!==local || !ids.every(id=>chain.has(id)) || !valid()) return;
      const decisions=rows.filter(v=>v.kind==='manual' && v.origin && v.resolves?.length===2 &&
        v.source===peer.source && [local,peer].every(input=>v.resolves?.some(ref=>ref.id===input.id && ref.digest===input.digest)));
      if (decisions.length) {
        // Do not replay an automatic merge while an explicit result is in transit.
        const result=decisions[0]!;
        if (decisions.some(v=>v.digest!==result.digest) || result.body!==snap.body) return;
        await this.verify(result);
        const final=await this.snapshot(file);
        if (valid() && final.key===key && final.body===result.body && !hasDivergingBuffer(this.app,file,final.raw)) {
          this.reviewed(key,ids);
        }
        return;
      }
      const base=await this.mergeBase(first,firstPeer,rows);
      if (base===undefined || !valid()) return;
      if (local!==first || peer!==firstPeer) {
        // Protect the actual heads before considering a write. Preserve all
        // intermediate rows, including the local evidence for the root.
        const next=[local.id,peer.id];
        const updated=await this.store.change(key,current=>{
          if (!valid() || current.length!==rows.length || current.some((v,i)=>v.id!==rows[i]?.id ||
              v.digest!==rows[i]?.digest || v.body!==rows[i]?.body)) return current;
          return current.map(v=>next.includes(v.id)?{...v,conflict:true,mergeRoot:root}:v);
        });
        if (!valid() || updated.filter(v=>next.includes(v.id) && v.conflict && v.mergeRoot===root).length!==2) return;
        this.reviewIndex().delete(key);
        if (verification) {
          this.reviewIndex().set(key,new Set(next));
          this.persistReviews();
          this.versionsChanged(key);
          this.verifyDelivery(key);
        } else this.versionsChanged(key,next);
        return;
      }
      const merged=proposeMerge(base,local.body,peer.body,local.digest>peer.digest)?.map(p=>p.text).join('');
      if (!valid()) return;
      if (merged===undefined) {
        // Only signal a confirmed dispute when its two versions are usable.
        if (snap.body===local.body || snap.body===peer.body) this.finishSettling(key);
        return;
      }
      if (snap.body!==merged) {
        if (verification) return;
        // A later remote checkpoint may arrive after an earlier pair was
        // already merged. Only replace the exact, unchanged previous result.
        const prior=local.merged;
        if (snap.body!==local.body && snap.body!==peer.body &&
            (!prior || prior.peer!==peer.id && !rows.some(v=>v.id===prior.peer && v.source===peer.source && v.digest===peer.base)
            || await sha256Text(snap.body)!==prior.digest)) return;
        const replacement=this.combine(snap,{body:merged});
        const revision=new RemovalPlan([file]);
        // Both originals are independently verified, protected history rows.
        await this.app.vault.process(file,latest=>{
          this.check(file,snap.path);
          revision.check(this.app,file);
          this.checkUnique(file,key.slice(3));
          if (!valid() || latest!==snap.raw || hasDivergingBuffer(this.app,file,latest)) throw this.conflict();
          return replacement;
        });
      }
      const written=await this.snapshot(file);
      if (valid() && written.key===key && written.body===merged) {
        if (verification && hasDivergingBuffer(this.app,file,written.raw)) {this.verifyDelivery(key,verification);return;}
        const digest=await sha256Text(merged);
        const retained=await this.store.change(key,list=>valid()?list.map(v=>v.id===local.id
          ? {...v,merged:{peer:peer.id,digest}}:v):list);
        if (!valid() || !retained.some(v=>v.id===local.id && v.merged?.digest===digest)) return;
        if (verification) {
          const final=await this.snapshot(file);
          if (!valid() || final.key!==key || final.body!==merged || hasDivergingBuffer(this.app,file,final.raw)) return;
        }
        this.reviewed(key,ids);
        this.appendIds.set(key,local.id);
        this.recentAppends.set(file,{key,id:local.id});
        this.persistAppendChecks();
      }
    } catch { /* Leave both originals and their review action intact. */ }
  }

  // An automatic version may cover several writing sessions. Keep a bounded
  // set of fingerprints, never the intermediate texts, in the shared file.
  // A version can arrive before the next scheduled automatic checkpoint.
  // Reuse the guarded save path. Never replace the sheet or reset its timer
  // merely because an incoming history file was observed.
  private async checkIncomingEdit(file:TFile,job:AutoJob,key:string,remote:Version):Promise<void> {
    const local=job.local;
    if (!local || job.running || job.failures || job.displaced?.length || !this.readable) return;
    try {
      const {raw,body}=this.editorParts(local.doc);
      const id=sheetId(propertiesOf(raw)?.[PROP_ID]);
      if (!id || key!=='id:'+id || body===remote.body) return;
      const {base,resumeBases}=await this.ancestry(local,key);
      if (!base || !competingEdit(remote,[base,...resumeBases??[]],await sha256Text(body))) return;
      if (this.pending.get(file)===job && this.sync?.active && this.readable) await this.attempt(file,job);
    } catch { /* Retain the normal scheduled checkpoint if identity cannot be verified. */ }
  }

  private async linkPendingPeer(key:string,remote:Version):Promise<void> {
    try {
      const rows=await this.store.list(key);
      if (!this.readable || !this.sync?.active || !rows.some(v=>v.id===remote.id)) return;
      const local=rows.find(v=>!v.origin);
      const receipt=local?.merged;
      const peer=receipt && rows.find(v=>v.id===receipt.peer);
      if (peer && local && this.appendIds.get(key)===local.id && !this.needsReview(key) &&
          remote.source===peer.source && remote.base===peer.digest && remote.kind==='auto') {
        this.versionsChanged(key,[local.id,peer.id]);
        return;
      }
      const active=rows.filter(v=>v.conflict && this.needsReview(key,v.id));
      if (active.some(v=>v.origin && v.source===remote.source && v.digest===remote.base)) {
        this.versionsChanged(key,active.map(v=>v.id));
      } else if (active.some(v=>!v.origin && competingEdit(remote,branchBases(v),v.digest))
          && rows.some(v=>v.id===remote.id && v.conflict)) this.versionsChanged(key,[remote.id]);
    } catch { /* The local decision stays available if storage becomes unavailable. */ }
  }

  private async ancestry(local: LocalEdit, key: string, edited?:string): Promise<Pick<Version,'base'|'resumeBases'|'append'|'original'>> {
    const result: Pick<Version,'base'|'resumeBases'|'append'|'original'> = {};
    const resumed = new Set<string>();
    for (const doc of [local.start,...(local.resumed ?? [])]) {
      if (!doc) continue;
      try {
        const {raw,body} = this.editorParts(doc);
        const id = sheetId(propertiesOf(raw)?.[PROP_ID]);
        if (this.historyKey(id,local.ctime,local.path) !== key) continue;
        const digest = await sha256Text(body);
        const added=edited && insertion(body,edited);
        if (added && !result.base) {
          result.append={base:digest,length:body.length,at:added.at};
        }
        if (!result.base) {
          result.base=digest;
          if (!added && edited!==undefined && edited!==body && this.sync?.active) result.original=body;
        }
        else if (result.base !== digest) resumed.add(digest);
      } catch { /* A stale or unreadable header cannot establish ancestry. */ }
    }
    if (resumed.size) result.resumeBases = [...resumed];
    return result;
  }
  get readable(): boolean { return !this.paused() && !this.stopped && !this.clearing; }

  list(snapshot: Snapshot): Promise<Version[]> { return this.store.list(snapshot.key); }

  async save(file: TFile, kind: VersionKind, name = '', expected?: Snapshot, restoring?: Version): Promise<Version[]> {
    const generation = this.generation;
    const session = this.autoSession;
    const job = this.pending.get(file);
    if (job?.displaced?.length && kind !== 'manual') {
      await Promise.all(job.displaced.flatMap(edit => edit.checkpoint ? [edit.checkpoint] : []));
      if (kind === 'auto' && job !== this.pending.get(file)) return [];
    }
    const revision = new RemovalPlan([file]);
    const snap = await this.snapshot(file);
    // On pagehide the host may still be about to save the last edit. Allow
    // history only (never a sheet write) if disk is the exact parent and all
    // open editors show precisely the immutable revision we were handed.
    const ahead=kind==='auto' && job?.hiding && !job.displaced?.length && job.local?.start
      && job.local.start.toString()===snap.raw && hasDivergingBuffer(this.app,file,snap.raw)
      ? job.local.doc.toString() : undefined;
    const inconsistent=()=>hasDivergingBuffer(this.app,file,ahead??snap.raw) ||
      (ahead!==undefined && !hasDivergingBuffer(this.app,file,snap.raw));
    if ((expected && (expected.key !== snap.key || expected.raw !== snap.raw || expected.path !== snap.path))
      || inconsistent()) throw this.conflict();
    const body = kind === 'auto' ? this.automaticBody(snap, job?.local) : snap.body;
    const ancestry = kind === 'auto' && job?.local ? await this.ancestry(job.local,snap.key,body) : {};
    const version: Version = { id: createWriterId(), time: Date.now(), kind, ...ancestry,
      conflict:kind === 'auto' && ahead===undefined && body !== snap.body,
      name: name.trim().slice(0, 100), body, digest: await sha256Text(body) };
    // Displaced drafts are permanent and do not consume rollback slots.
    const extras = kind === 'before' || (kind === 'auto' && job?.displaced?.length)
      ? this.localBackups(snap, job, body) : [];

    const backups: Version[] = await Promise.all(extras.map(async text => ({
      id: createWriterId(), time: version.time, kind, conflict:true, body: text, digest: await sha256Text(text),
      name: kind === 'before' ? this.t('恢复前的本机修改', 'Local edits before restore') : '',
    })));
    let review: string[] | undefined;
    const saved = await this.store.change(snap.key, rows => {
      this.check(file, snap.path);
      if (generation !== this.generation) throw this.conflict();
      if (kind === 'auto' && (!this.automatic || session !== this.autoSession || job !== this.pending.get(file))) return rows;
      revision.check(this.app, file);
      // A synced copy can arrive during hashing or while waiting for the store.
      if (snap.key.startsWith('id:')) this.checkUnique(file, snap.key.slice(3));
      if (inconsistent()) throw this.conflict();
      if (backups.length && (!this.automatic || session !== this.autoSession)) throw this.conflict();
      const bases=branchBases(version);
      const peer=kind==='auto' && bases.length
        ? rows.find(row=>competingEdit(row,bases,version.digest)) : undefined;
      // The interval controls permanent history spacing. Never keep a
      // concrete, validated editor revision only in RAM until it elapses.
      const editorSave=kind==='auto' && !!job?.local;
      const policy = editorSave || job?.displaced?.length || peer ? { ...this.policy, minutes: 0 } : this.policy;
      const last=rows.find(v=>!v.origin && !v.conflict);
      if (editorSave && last && !version.conflict && !job.displaced?.length && !peer
          && last.digest!==version.digest && last.time<=version.time) {
        const until=last.rollingUntil ?? last.time+this.minutes*60_000;
        if (version.time<until) {
          if (!job.publish) version.rollingUntil=until;
          // Only collapse a direct continuation. Retain its exact parent
          // so a remote branch still meets the original, not a partial edit.
          if (last.rollingUntil && last.kind==='auto' && last===rows[0] && !last.transfer &&
              !last.outbox && !last.shared && !last.merged && last.base &&
              version.base===last.digest && last.base!==version.digest &&
              !rows.some(v=>v.base===last.digest || v.resumeBases?.includes(last.digest))) {
            const original=last.original ?? insertionBase(last);
            if (original!==undefined || !this.sync?.active) {
              version.base=last.base;
              version.original=original;
              delete version.append;
              const bases=[...(last.resumeBases??[]),last.digest,...(version.resumeBases??[])];
              version.resumeBases=[...new Set(bases)].slice(-maxResumeBases);
              rows=rows.slice(1);
            }
          }
        }
      }
      if (restoring && !rows.some(row => row.id === restoring.id
        && row.digest === restoring.digest && row.body === restoring.body)) throw this.conflict();
      // A checkpoint may also have committed while a restore was being prepared.
      const protectedCopy = (copy: Version) => rows.some(row => row.conflict && !row.origin
        && row.body === copy.body && row.digest === copy.digest);
      const mark = (v: Version) => this.sync?.mark(snap.key,v) ?? v;
      const original = rows;
      for (const backup of backups) if (!protectedCopy(backup)) rows = addVersion(rows, mark(backup), policy);
      const candidate=version.rollingUntil ? version : mark(version);
      const updated = version.conflict && protectedCopy(version) ? rows : addVersion(rows, candidate, policy);
      if (updated.some(v=>v.conflict && (v.id===version.id || backups.some(b=>b.id===v.id)))) {
        const known = new Set(original.filter(v=>v.conflict).map(v=>v.id));
        review = updated.filter(v=>v.conflict && (!known.has(v.id) || v.id===peer?.id)).map(v=>v.id);
      }
      // Never rotate out the very rollback the user selected. A sync can
      // still interrupt the restore after this transaction has committed.
      if (restoring?.kind === 'before' && !updated.some(row => row.id === restoring.id)) {
        const oldest = updated.filter(row => row.kind === 'before' && !row.conflict && !row.origin && !row.transfer && !row.outbox).pop();
        if (!oldest || oldest.id === version.id || backups.some(row => row.id === oldest.id)) throw this.conflict();
        return [...updated.filter(row => row !== oldest), restoring];
      }
      return updated;
    });
    // The fallback after a failed urgent write must meet the same readback
    // standard. A completed request alone cannot retire a pending conflict.
    if (kind === 'auto' && job === this.pending.get(file) && (version.conflict || backups.length)) {
      const committed = await this.store.list(snap.key);
      for (const copy of version.conflict ? [version, ...backups] : backups) {
        if (!committed.some(row => row.conflict && !row.origin && row.body === copy.body
          && row.digest === copy.digest)) throw this.conflict();
      }
    }
    const latest = saved.find(row => row.id === version.id)
      ?? saved.find(row => !row.origin && !row.conflict);
    if (latest && generation === this.generation && !this.stopped) {
      this.lastSaved.set(file, latest.time);
      if (latest.rollingUntil && !latest.conflict && !latest.shared && !latest.outbox) {
        this.deferLatest(snap.key,file,latest.rollingUntil);
        if (job?.publish) this.publishLatest(snap.key);
      } else this.publishLatest(snap.key);
      if (latest.id===version.id && (latest.append || latest.original!==undefined) && !latest.conflict && snap.key.startsWith('id:')
          && this.sync?.active && job===this.pending.get(file)) {
        this.appendIds.set(snap.key,latest.id);
        this.persistAppendChecks();
        this.recentAppends.set(file,{key:snap.key,id:latest.id});
      } else if (kind!=='auto' || latest.id===version.id) {
        this.recentAppends.delete(file);
        this.forgetAppend(snap.key);
      }
      // The first edit after restarting may be inside the previous interval.
      // Keep that edit pending even if no further keystroke arrives.
      if (kind === 'auto' && !version.conflict && this.automatic && session === this.autoSession && latest.body !== body
        && job === this.pending.get(file)) this.schedule(file, job?.local);
    }
    if (saved.some(v=>v.outbox || (v.rollingUntil && v.conflict))) this.sync?.request(snap.key);
    this.versionsChanged(snap.key,review);
    return saved;
  }

  private conflict(): Error {
    return new Error(this.t('正文有未保存或同步中的修改，请保存后重新打开版本历史。',
      'Unsaved or synced changes detected. Save and reopen version history.'));
  }

  async exportSheet(source: { file: TFile; expected: Snapshot }, device: string): Promise<string> {
    const [sheet] = await this.verifiedSheets(source);
    return historyMarkdown(source.file.basename, sheet!.versions, this.t, device);
  }

  async backup(source?: { file: TFile; expected: Snapshot }): Promise<string> {
    const sheets = await this.verifiedSheets(source);
    return JSON.stringify({ format: 'ulixes-history', version: 1,
      exportedAt: new Date().toISOString(), scope: source ? 'sheet' : 'vault', sheets }, null, 2);
  }

  // Read one consistent snapshot of the history store, including versions
  // whose original file is no longer in the vault. Never create a backup on
  // ordinary auto-save or when opening settings.
  private async verifiedSheets(source?: { file: TFile; expected: Snapshot }) {
    const generation = this.generation;
    const guard = () => {
      if (this.paused() || this.stopped || this.clearing || generation !== this.generation) throw this.conflict();
      if (source) this.check(source.file, source.expected.path);
    };
    guard();
    const sheets: { key: string; path?: string; versions: Version[] }[] = [];
    if (source) {
      const { file, expected } = source;
      if ((await this.snapshot(file)).key !== expected.key) throw this.conflict();
      const versions = await this.list(expected);
      if (versions.length) sheets.push({ key: expected.key, path: file.path, versions });
    } else {
      const paths = new Map<string, string | undefined>();
      for (const file of this.app.vault.getMarkdownFiles()) {
        const id = sheetId(this.app.metadataCache.getFileCache(file)?.frontmatter?.[PROP_ID]);
        const key = this.historyKey(id, file.stat.ctime, file.path);
        paths.set(key, paths.has(key) ? undefined : file.path);
      }
      await this.store.scan((key, versions) => {
        if (versions.length) sheets.push({ key, path: paths.get(key), versions });
      });
    }
    if (!sheets.length) throw new Error(this.t('还没有可导出的历史版本。', 'No saved versions to export.'));
    for (const sheet of sheets) {
      for (const entry of sheet.versions) {
        guard();
        await this.verify(entry);
      }
    }
    guard();
    return sheets;
  }

  private async verify(entry?: Version): Promise<Version> {
    if (!entry || typeof entry.body !== 'string' || await sha256Text(entry.body) !== entry.digest) {
      throw new Error(this.t('此版本丢失或已损坏。', 'Missing or damaged version.'));
    }
    return entry;
  }

  async contentForCopy(file: TFile, expected: Snapshot, versionId: string): Promise<string> {
    this.check(file, expected.path);
    const entry = await this.verify((await this.list(expected)).find(v => v.id === versionId));
    const current = await this.snapshot(file);
    if (current.key !== expected.key || current.path !== expected.path || current.raw !== expected.raw
      || hasDivergingBuffer(this.app, file, current.raw)) throw this.conflict();
    return this.combine(current, entry).replace(/^\uFEFF/u, '');
  }

  private combine(expected: Snapshot, entry: Pick<Version,'body'>): string {
    // A body beginning with a thematic break must never become properties.
    const replacement = expected.prefix + entry.body;
    const text = replacement.replace(/^\uFEFF/u, '');
    const info = getFrontMatterInfo(text);
    if (text.slice(info.exists ? info.contentStart : 0) !== entry.body) throw this.conflict();
    return replacement;
  }

  async restore(file: TFile, expected: Snapshot, versionId: string): Promise<void> {
    if (this.restoring || this.clearing) throw this.conflict();
    this.restoring = true;
    try { await this.replaceBody(file, expected, versionId); }
    finally { this.restoring = false; }
  }

  async resolveEdits(file:TFile, expected:Snapshot, other:Version, current:Version|undefined,
    body:string, base?:Version):Promise<void> {
    if (this.restoring || this.clearing || !this.readable) throw this.conflict();
    this.restoring=true;
    try {
      const rows=await this.list(expected);
      const selected=[other,...current?[current]:[]];
      if (!selected.some(v=>this.needsReview(expected.key,v.id)) ||
        (current && current.body!==expected.body)) throw this.conflict();
      for (const v of [...selected,...base?[base]:[]]) {
        const found=await this.verify(rows.find(row=>row.id===v.id));
        if (found.body!==v.body || found.digest!==v.digest) throw this.conflict();
      }
      await this.replaceBody(file,expected,other.id,body);
      if (current && expected.key.startsWith('id:') && this.sync?.active &&
          selected.every(v=>v.kind==='auto' && v.conflict && this.needsReview(expected.key,v.id))) {
        const result:Version={id:createWriterId(),time:Date.now(),kind:'manual',name:'',
          body,digest:await sha256Text(body),resolves:selected.map(({id,digest})=>({id,digest}))};
        try {
          await this.store.change(expected.key,versions=>{
            if (!this.readable || !this.sync?.active || !selected.every(v=>versions.some(row=>
              row.id===v.id && row.digest===v.digest && row.body===v.body))) throw this.conflict();
            return [this.sync.mark(expected.key,result),...versions];
          });
          this.sync.request(expected.key);
        } catch {
          this.notify(this.t('正文已保存，其他设备可能仍需处理冲突。','Sheet saved. Other devices may still need review.'));
        }
      }
      this.reviewed(expected.key,selected.map(row=>row.id));
    } finally { this.restoring=false; }
  }

  private async replaceBody(file: TFile, expected: Snapshot, versionId: string, decision?:string): Promise<void> {
    this.check(file, expected.path);
    const entry = await this.verify((await this.list(expected)).find(v => v.id === versionId));
    const body = decision ?? entry.body;
    if (expected.body === body) {
      const latest = await this.snapshot(file);
      if (latest.key !== expected.key || latest.path !== expected.path || latest.raw !== expected.raw
        || hasDivergingBuffer(this.app, file, latest.raw)) throw this.conflict();
      return;
    }
    const revision = new RemovalPlan([file]);
    const job = this.pending.get(file);
    const replacement = this.combine(expected, {body});
    const saved = await this.save(file, 'before', '', expected, entry);
    // A successful write request alone does not prove we can read the backup.
    const verifiedRows = await this.list(expected);
    const backup = await this.verify(verifiedRows.find(row => row.id === saved[0]?.id));
    for (const text of this.localBackups(expected, job, expected.body)) {
      await this.verify(verifiedRows.find(row => (row.kind === 'before' || (row.conflict && !row.origin)) && row.body === text));
    }
    if (backup.kind !== 'before' || backup.body !== expected.body) throw this.conflict();
    this.check(file, expected.path);
    await this.app.vault.process(file, latest => {
      this.check(file, expected.path);
      revision.check(this.app, file);
      if (expected.key.startsWith('id:')) this.checkUnique(file, expected.key.slice(3));
      if (latest !== expected.raw || hasDivergingBuffer(this.app, file, latest)) throw this.conflict();
      return replacement;
    });
    this.check(file, expected.path);
    const written = await this.app.vault.read(file);
    this.check(file, expected.path);
    if (written !== replacement) throw new Error(this.t(
      '恢复后的正文与预期不符，请检查当前文稿和恢复前版本。',
      'Could not verify the restored text. Check the current sheet and its backup.'));
    // A failed restore or a keystroke during the write must keep its own job.
    if (job && this.pending.get(file) === job) this.cancel(file);
  }

  async remove(snapshot: Snapshot, id: string): Promise<Version[]> {
    const generation = this.generation;
    const guard = () => {
      if (this.paused() || this.restoring || this.clearing || this.stopped || generation !== this.generation) throw this.conflict();
    };
    guard();
    const remaining = await this.store.change(snapshot.key, rows => {
      guard();
      return rows.filter(row => row.id !== id);
    });
    this.forgetAppend(snapshot.key,id);
    if (this.needsReview(snapshot.key,id)) this.reviewed(snapshot.key,[id]);
    else this.versionsChanged(snapshot.key);
    return remaining;
  }

  async clear(): Promise<void> {
    if (this.paused() || this.hasUncommittedConflict() || this.restoring || this.clearing || this.stopped) throw this.conflict();
    this.sync?.lock();
    this.autoSession++;
    this.clearTimers();
    this.clearing = true;
    this.generation++;
    this.lastSaved = new WeakMap();
    try { await this.store.clear(); }
    finally { this.clearing = false; }
    this.clearAppendChecks();
    this.unconfirmed.clear();
    this.reviewIndex().clear();
    this.persistReviews();
    this.versionsChanged();
  }

  usage(signal?: AbortSignal): Promise<HistoryUsage> { return this.store.usage(signal); }

  private persist(key: string, value: number | true | 'off' | 'local-default' | null): void {
    if (this.clearing || this.stopped) throw this.conflict();
    this.app.saveLocalStorage(key, value);
    if ((this.app.loadLocalStorage(key) ?? null) !== value) throw new Error('Cannot save history preference');
  }

  private savePolicy(field: 'minutes' | 'limit' | 'automatic', key: string, value: number | boolean): void {
    if (this.paused() || (field === 'automatic' && !value && this.hasUncommittedConflict())) throw this.conflict();
    this.persist(key, value === false ? 'off' : value);
  }

  setMinutes(minutes: number): void {
    if (!historyMinutes.includes(minutes)) throw new RangeError('Invalid interval');
    this.savePolicy('minutes', localKey('history-minutes-v1'), minutes);
    this.policy.minutes = minutes;
    this.changed();
    for (const [file, job] of this.pending) this.schedule(file, job.local);
  }

  setLimit(limit: number): void {
    if (!historyLimits.includes(limit)) throw new RangeError('Invalid limit');
    this.savePolicy('limit', localKey('history-limit-v1'), limit);
    this.policy.limit = limit;
    this.changed();
  }

  setAutomatic(enabled: boolean): void {
    // A truthy 'off' survives hosts that remove falsy preferences.
    this.savePolicy('automatic', localKey('auto-history-v1'), enabled);
    this.automatic = enabled;
    if (!enabled) {
      for (const key of this.rolling.keys()) this.publishLatest(key);
      this.autoSession++;
      this.clearAppendChecks();
      this.clearTimers();
    }
    this.changed();
  }

  mount(plugin: Plugin): void {
    const { vault, metadataCache } = this.app;
    if (vault.on && metadataCache.on && plugin.registerEvent) {
      const invalidate = () => { this.lastOwner = undefined; };
      plugin.registerEvent(vault.on('create', invalidate));
      plugin.registerEvent(vault.on('modify', invalidate));
      plugin.registerEvent(vault.on('rename', invalidate));
      plugin.registerEvent(vault.on('delete', invalidate));
      plugin.registerEvent(metadataCache.on('changed', invalidate));
      plugin.registerEvent(metadataCache.on('deleted', invalidate));
      plugin.registerEvent(metadataCache.on('resolve', invalidate));
      plugin.registerEvent(metadataCache.on('resolved', invalidate));
      this.watchingOwners = true;
    }
    const main = workspaceDocument(plugin.app?.workspace);
    plugin.registerDomEvent(main, 'visibilitychange', () => this.flush(!main.hidden));
    plugin.registerDomEvent(window, 'pagehide', () => this.flush(false));
    plugin.registerDomEvent(window, 'pageshow', () => this.flush(true));
    if (plugin.app?.workspace) watchPopouts(plugin, (doc, scope) => {
      scope.registerDomEvent(doc, 'visibilitychange', () => this.flush(!doc.hidden));
      if (doc.defaultView) scope.registerDomEvent(doc.defaultView, 'pagehide', () => this.flush(false));
    });
  }

  // Edits within the typing debounce may still be pending. iOS may suspend
  // us during a write, so a second lifecycle event must not start it again.
  flush(foreground: boolean): void {
    this.lastOwner = undefined;
    if (this.stopped || this.paused()) return;
    if (!this.automatic) return;
    for (const [file, job] of this.pending) {
      if (!foreground && job.local) { job.publish=true; job.hiding=true; }
      if (job.running || (job.failures > 0 && !foreground)) continue;
      if (job.failures > retryDelays.length) continue;
      if (!job.local && !job.displaced?.length && this.remaining(file) > 0) continue;
      void this.attempt(file, job);
    }
    if (!foreground) for (const key of this.rolling.keys()) this.publishLatest(key);
  }

  get failureCount(): number {
    let count = 0;
    for (const job of this.pending.values()) if (job.failures) count++;
    return count;
  }

  failed(file: TFile): boolean {
    const job = this.pending.get(file);
    return !!job?.failures && !job.running;
  }

  status(file: TFile): string {
    const job = this.pending.get(file);
    if (!job) return '';
    if (job.running) return this.t('正在保存自动版本…', 'Saving an automatic version…');
    if (job.failures > retryDelays.length) return this.t('自动保存历史版本失败，请检查本机空间后重试。', 'Could not save a history version. Check storage and retry.');
    if (job.failures) return this.t('自动保存历史版本失败，等待重试。', 'Could not save a history version. Retry pending.');
    return this.t('等待保存历史版本。', 'History version pending.');
  }

  observe(fn: () => void): () => void {
    this.observers.add(fn);
    return () => { this.observers.delete(fn); };
  }

  private changed(): void { for (const fn of this.observers) fn(); }

  retry(file?: TFile): void {
    for (const [target, job] of this.pending) {
      if ((file && file !== target) || !job.failures || job.running) continue;
      job.failures = 1;
      void this.attempt(target, job);
    }
  }

  private remaining(file: TFile): number {
    const now = Date.now();
    const last = this.lastSaved.get(file);
    return last !== undefined && last <= now ? Math.max(0, last + this.minutes * 60_000 - now) : 0;
  }

  // A completed autosave leaves the pending queue. If the sheet then
  // arrives ahead of its history, protect that exact append locally. Do
  // not create a synthetic remote version or infer a device from dates.
  async checkSavedAppend(file:TFile,incoming?:Text):Promise<void> {
    if ((!this.appendIds.size && !this.reviewIndex().size) || !this.readable || this.restoring || !this.sync?.active
        || !this.automatic || this.pending.has(file) || !this.allowed(file)) return;
    let watch=this.recentAppends.get(file);
    if (watch) this.verifyDelivery(watch.key);
    if (!watch) {
      // The cache can still be empty on the first incoming editor update.
      let identity=sheetId(this.app.metadataCache.getFileCache(file)?.frontmatter?.[PROP_ID]);
      if (!identity && incoming) {
        try { identity=sheetId(propertiesOf(this.editorParts(incoming).raw)?.[PROP_ID]); }
        catch { return; }
      }
      if (!identity) return;
      const key='id:'+identity;
      this.verifyDelivery(key);
      const id=this.appendIds.get(key);
      if (!id) return;
      watch={key,id};
      this.recentAppends.set(file,watch);
    }
    const {id,key}=watch;
    const active=()=>this.recentAppends.get(file)===watch && this.appendIds.get(key)===id
      && this.readable && !this.restoring
      && this.sync?.active && this.automatic && !this.pending.has(file);
    if (!active()) return;
    try {
      const snap=await this.snapshot(file);
      if (!active()) return;
      if (snap.key!==key) { this.recentAppends.delete(file);return; }
      const records=await this.store.list(key);
      const local=records.find(v=>!v.origin);
      if (local?.id===id && local.merged && active()) {
        const peer=records.find(v=>v.id===local.merged?.peer && v.conflict);
        if (peer && (snap.body===peer.body || snap.body===local.body) &&
            await sha256Text(snap.body)!==local.merged.digest && active()) {
          this.versionsChanged(key,[local.id,peer.id]);
        }
        return;
      }
      if (active() && (local?.id!==id || local.conflict)) { this.retireAppend(file);return; }
      if (!active() || !local?.base || local.conflict || local.origin || local.kind!=='auto') return;
      const incoming=snap.body.replace(/\r\n/g,'\n');
      const saved=local.body.replace(/\r\n/g,'\n');
      if (incoming===saved) return;
      // Once another writer has incorporated the local draft, a subsequent
      // edit is no longer evidence of competing appends to the old base.
      if (saved.length && incoming.startsWith(saved) && incoming.slice(saved.length).trim()) {
        if (active()) this.retireAppend(file);
        return;
      }
      const original=local.original ?? insertionBase(local);
      if (original===undefined || await sha256Text(original)!==local.base || !active()) return;
      const base=original.replace(/\r\n/g,'\n');
      if (local.append) {
        const mine=insertion(base,saved);
        if (incoming===base || (mine && incoming.includes(mine.text.trim()))) return;
        // A different document without any shared lines is not evidence
        // of a competing append. Wait for the matching version record.
        const known=new Set(base.split('\n').filter(Boolean));
        if (incoming && !insertion(base,incoming) && !incoming.split('\n').some(s=>known.has(s))) return;
      }
      // Body-first delivery has no authenticated peer ancestry. A possible
      // loss can raise a review, but this path must never write the file.
      const covered=proposeMerge(base,saved,incoming);
      if (covered && covered.map(part=>part.text).join('')===incoming) return;
      await this.verify(local);
      if (!active() || (await this.snapshot(file)).raw!==snap.raw) return;
      let changed=false;
      await this.store.change(key,rows=>{
        if (!active()) return rows;
        this.check(file,snap.path);
        this.checkUnique(file,key.slice(3));
        const row=rows.find(v=>v.id===id);
        if (!row || row.conflict || row.digest!==local.digest || row.body!==local.body
            || rows.some(v=>v.origin && v.body===snap.body && branchBases(v).includes(local.digest))) return rows;
        changed=true;
        return rows.map(v=>v===row?{...v,conflict:true}:v);
      });
      if (changed && !this.stopped && !this.clearing) {
        this.retireAppend(file);
        this.versionsChanged(key,[id]);
      }
    } catch { /* Never write through an unverified identity. Normal history reconciliation still runs. */ }
  }

  // Only local edits create jobs. Neither navigation nor passive sync can start one.
  edited(file: TFile, doc?: Text, before?: Text): void {
    const previous = this.pending.get(file);
    if (!previous || this.recentAppends.has(file)) this.retireAppend(file);
    const last = previous?.local;
    const editedAt = Date.now();
    const paused = last?.editedAt !== undefined && editedAt-last.editedAt >= typingPause;
    // On reopening after a remote handoff the editor may have a new document.
    // Don't carry over unrelated ancestry. No serialization on keystrokes.
    const continuous = last && !previous?.displaced?.includes(last)
      && (!paused || !before || last.doc.eq(before));
    const start = continuous ? last.start ?? before : before;
    let resumed = continuous ? last.resumed : undefined;
    if (continuous && paused && before && before !== start) {
      resumed = [...(resumed ?? []),before].slice(-maxResumeBases);
    }
    this.schedule(file, doc && { doc, start, resumed, editedAt, path: file.path, ctime: file.stat.ctime });
  }

  // A passive delivery cannot start a job. Protect the pending local text
  // even if typing resumes before the asynchronous checkpoint commits.
  received(file: TFile, incoming: Text): void {
    const job = this.pending.get(file);
    if (!job) {void this.checkSavedAppend(file,incoming);return;}
    if (this.stopped || this.clearing || !this.automatic || !job.local || job.displaced?.includes(job.local)) return;
    const local = job.local;
    const current = this.editorParts(local.doc);
    const remote = this.editorParts(incoming);
    if (current.body === remote.body) return;
    if (job.timer !== undefined) window.clearTimeout(job.timer);
    // Retire an in-flight timer as well. Its completion must never cancel
    // a newly displaced draft or the next edit in this editor.
    const next: AutoJob = { local, displaced: [...(job.displaced ?? []), local],
      running: false, failures: 0, firstEdit: job.firstEdit };
    this.pending.set(file, next);
    local.checkpoint = this.protectLocal(file, local, current, remote.raw).catch(() => {
      // Keep the original immutable edit. Normal foreground retries re-read
      // and validate the sheet if the device store or identity was unavailable.
    });
    this.arm(file, next, 0);
  }

  private editorParts(doc: Text) {
    const raw = doc.toString().replace(/^\uFEFF/u, '');
    const info = getFrontMatterInfo(raw);
    return { raw, body: raw.slice(info.exists ? info.contentStart : 0) };
  }

  private hasUncommittedConflict(): boolean {
    return [...this.pending.values()].some(job => job.displaced?.some(edit => !edit.committed));
  }

  // Run synchronously before the lock is raised. The host may report a
  // remote reload even after the window is already hidden. Authorization
  // is synchronous. The separate device write may finish after suspension.
  preparePause(): void {
    if (this.stopped || this.clearing || !this.automatic || this.paused()) return;
    for (const [file, job] of this.pending) {
      const local = job.local;
      if (!local || job.displaced?.includes(local)) continue;
      this.authorized.delete(local);
      try {
        const current=this.editorParts(local.doc);
        const permit=this.authorize(file,local,current);
        this.authorized.set(local,permit);
        // pagehide can suspend the vault before its normal flush listener.
        // Capture only the exact live revision before the lock goes up.
        if (local.start && !job.displaced?.length && !hasDivergingBuffer(this.app,file,local.doc.toString())
            && this.app.workspace.getLeavesOfType('markdown').some(({view})=>view instanceof MarkdownView && view.file===file)) {
          void this.saveOnPause(permit,job,local).catch(()=>{ /* Retry through the normal foreground queue. */ });
        }
      } catch { /* Unknown identity stays queued for normal foreground validation. */ }
    }
  }

  // An already authorized revision may finish in device history while
  // suspended. No vault lookup, file write or sync is allowed from here.
  private async saveOnPause(permit:AuthorizedDraft,job:AutoJob,local:LocalEdit) {
    const {key,file,row}=permit;
    const valid=()=>this.paused() && this.automatic && !this.stopped && !this.clearing
      && permit.generation===this.generation && permit.session===this.autoSession
      && this.pending.get(file)===job && this.authorized.get(local)===permit
      && file.path===local.path && file.stat.ctime===local.ctime;
    const digest=await sha256Text(row.body);
    if (!valid()) return;
    const ancestry=await this.ancestry(local,key,row.body);
    if (!ancestry.base || !valid()) return;
    const copy={...row,...ancestry,digest,conflict:false};
    const saved=await this.store.change(key,rows=>{
      if (!valid() || !rows[0] || rows[0].digest!==ancestry.base || rows[0].conflict || rows[0].origin ||
          rows.some(v=>competingEdit(v,branchBases(copy),digest))) return rows;
      // Keep all prior versions until an ordinary foreground save.
      return [copy,...rows];
    });
    if (saved[0]?.id!==copy.id || this.pending.get(file)!==job || this.generation!==permit.generation) return;
    this.lastSaved.set(file,copy.time);
    if (copy.outbox && this.sync?.active && this.automatic && permit.session===this.autoSession) {
      this.appendIds.set(key,copy.id);
      this.recentAppends.set(file,{key,id:copy.id});
      this.persistAppendChecks();
    }
    this.cancel(file);
  }

  private authorize(file: TFile, local: LocalEdit, current: { raw: string; body: string }): AuthorizedDraft {
    this.check(file, local.path);
    const id = sheetId(propertiesOf(current.raw)?.[PROP_ID]);
    if (!this.automatic || local.ctime !== file.stat.ctime || (!id && !(local.ctime > 0))) throw this.conflict();
    this.checkUnique(file, id);
    const draft: Version = { id: createWriterId(), time: Date.now(), kind: 'auto', conflict: true,
      name: '', body: current.body, digest: '' };
    const key = this.historyKey(id, local.ctime, local.path);
    return { file, id, key, row:this.sync?.mark(key,draft) ?? draft,
      generation: this.generation, session: this.autoSession };
  }

  private async protectLocal(file: TFile, local: LocalEdit,
    current: { raw: string; body: string }, incoming: string): Promise<void> {
    const permit = this.paused() ? this.authorized.get(local) : this.authorize(file, local, current);
    if (!permit || permit.file !== file || this.stopped || this.clearing || !this.automatic
      || permit.generation !== this.generation || permit.session !== this.autoSession
      || file.path !== local.path || file.stat.ctime !== local.ctime || current.body !== permit.row.body
      || sheetId(propertiesOf(incoming)?.[PROP_ID]) !== permit.id) throw this.conflict();
    const { key, generation, row: marked } = permit;
    const { body } = marked;
    const [digest, ancestry] = await Promise.all([sha256Text(body), this.ancestry(local,key,body)]);
    const copy = { ...marked, digest, ...ancestry };
    const matches = (row: Version) => !!row.conflict && !row.origin && row.body === body && row.digest === digest;
    await this.store.change(key, rows => {
      if (this.clearing || generation !== this.generation) throw this.conflict();
      // Never rotate any existing row when writing a displaced revision.
      return rows.some(matches) ? rows : protectBranches([copy, ...rows]);
    });
    const committed = await this.store.list(key);
    const saved = committed.find(matches);
    if (!saved || generation !== this.generation) throw this.conflict();
    local.committed = true;
    if (saved.outbox) this.sync?.request(key);
    const peers=committed.filter(v=>v.conflict && competingEdit(v,branchBases(saved),saved.digest));
    this.versionsChanged(key,saved.id===copy.id ? [saved.id,...peers.map(v=>v.id)] : undefined);
    const pending = this.pending.get(file);
    if (pending?.local && pending.displaced?.includes(pending.local)
      && pending.displaced.every(edit => edit.committed)) this.cancel(file);
  }

  private schedule(file: TFile, local?: LocalEdit): void {
    if (!this.automatic || this.stopped || this.paused() || !this.allowed(file)) return;
    const previous = this.pending.get(file);
    if (previous?.timer !== undefined) window.clearTimeout(previous.timer);
    // Normal typing waits for a pause. Sustained typing still gets a chance
    // to checkpoint. Only immutable editor revisions can roll forward.
    const now = Date.now();
    const firstEdit = previous && !previous.running && !previous.failures && previous.firstEdit <= now
      ? previous.firstEdit : now;
    const job: AutoJob = { local, displaced: previous?.displaced, firstEdit, running: false, failures: 0 };
    this.pending.set(file, job);
    const debounce = Math.min(typingPause, Math.max(0, firstEdit + 30_000 - now));
    this.arm(file, job, local || job.displaced?.length ? debounce : Math.max(debounce, this.remaining(file)));
    if (!previous || previous.failures || previous.running) this.changed();
  }

  private arm(file: TFile, job: AutoJob, delay: number): void {
    job.timer = window.setTimeout(() => void this.attempt(file, job), delay);
  }

  private async attempt(file: TFile, job: AutoJob): Promise<void> {
    if (this.pending.get(file) !== job || job.running || !this.automatic || this.stopped || this.paused()) return;
    if (job.timer !== undefined) window.clearTimeout(job.timer);
    job.timer = undefined;
    job.running = true;
    this.changed();
    try {
      await this.save(file, 'auto');
      if (this.pending.get(file) !== job) return;
      this.cancel(file);
    } catch {
      if (this.pending.get(file) !== job || !this.automatic || this.stopped) return;
      job.running = false;
      if (this.paused()) { this.changed(); return; }
      const delay = retryDelays[job.failures++];
      if (delay !== undefined) {
        this.arm(file, job, delay);
      } else {
        this.notify(this.t('未能保存版本，请在「历史版本」中重试。',
          'Could not save this version. Retry in Version History.'));
      }
      this.changed();
    }
  }

  private cancel(file: TFile): void {
    const job = this.pending.get(file);
    if (job?.timer !== undefined) window.clearTimeout(job.timer);
    if (this.pending.delete(file)) this.changed();
  }

  private clearTimers(): void {
    this.lastOwner = undefined;
    if (this.catchup!==undefined) window.clearTimeout(this.catchup);
    this.catchup=undefined;
    for (const timer of this.settling.values()) window.clearTimeout(timer);
    this.settling.clear();
    for (const {timer} of this.rolling.values()) window.clearTimeout(timer);
    this.rolling.clear();
    for (const timer of this.appendTimers.values()) window.clearTimeout(timer);
    this.appendTimers.clear();
    for (const timer of this.deliveryTimers.values()) window.clearTimeout(timer);
    this.deliveryTimers.clear();
    this.recentAppends=new WeakMap();
    for (const file of this.pending.keys()) this.cancel(file);
  }
  dispose(): void { this.stopIdentity(); this.stopped = true; this.observers.clear(); this.versionObservers.clear(); this.sync?.dispose(); this.clearTimers(); }
}

function validVersions(rows: unknown): rows is Version[] {
  return Array.isArray(rows) && rows.every((v: unknown) => isObjectRecord(v)
    && typeof v.id === 'string' && !!v.id && typeof v.body === 'string' && typeof v.digest === 'string'
    && typeof v.name === 'string' && Number.isFinite(v.time)
    && (v.kind === 'before' || v.kind === 'auto' || v.kind === 'manual'))
    && new Set(rows.map((v: Version) => v.id)).size === rows.length;
}
