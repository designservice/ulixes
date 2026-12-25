import { trashDestination, type TrashDestination } from './trash-destination';
import { MarkdownView, type App, type TAbstractFile, TFile, TFolder } from 'obsidian';

// Obsidian mutates TFile in place. A path alone also accepts a synced replacement.
// Observe edits even if a sync provider preserves timestamps and byte length.
const revisions = new WeakMap<TAbstractFile, number>();
// Reloading a view is a revision too. Keep the last independent change
// separately so only a verified echo of our own marker write can be accepted.
const independent = new WeakMap<TAbstractFile, number>();
let lastChange = 0;
// Capture a cheap boundary before references are known. Ignore unrelated edits.
export function changeBoundary(): (entry: TAbstractFile) => boolean {
  const start = lastChange;
  return entry => (revisions.get(entry) ?? 0) > start;
}

export function noteVaultChange(file: TAbstractFile, editorReload = false): void {
  revisions.set(file, ++lastChange);
  if (!editorReload) independent.set(file, lastChange);
}

export function stamp(entry: TAbstractFile): string {
  const version = revisions.get(entry) ?? 0;
  if (!(entry instanceof TFile)) return String(version);
  return version + '/' + diskStamp(entry);
}

function diskStamp(file: TFile): string {
  const { ctime, mtime, size } = file.stat;
  return [ctime, mtime, size].join('/');
}

export class RemovalPlan {
  private readonly markerWrites = new Map<TFile, { version: number | undefined; stat: string; verified?: string }>();
  private readonly originals = new Map<TAbstractFile, {path: string; version: string; children: Set<TAbstractFile>}>();
  readonly postorder: TAbstractFile[] = [];

  private readonly paths = new Set<string>();
  private stillValid?: () => boolean;
  private readonly confirmedBytes = new Map<TFile,string>();
  private readonly checkedEditors = new Map<TFile, string>();
  private readonly roots: readonly TAbstractFile[];

  constructor(roots: readonly TAbstractFile[]) {
    this.roots = [...roots];
    const capture = (entry: TAbstractFile) => {
      const children = new Set(entry instanceof TFolder ? entry.children : []);
      this.paths.add(entry.path);
      this.originals.set(entry, { path: entry.path, version: stamp(entry), children });
      children.forEach(capture);
      this.postorder.push(entry);
    };
    this.roots.forEach(capture);
  }

  // Pin the route before prompting. A later check can reject but must never
  // silently upgrade the original consent to a more destructive action.
  private destination?: TrashDestination;
  captureDestination(app: App): TrashDestination | null {
    const current = trashDestination(app);
    if (!current || (this.destination && current !== this.destination)) return null;
    this.destination = current;
    return current;
  }

  // Count the exact snapshot being confirmed, including files omitted by the list.
  summary(t: (zh: string, en: string) => string): string {
    let docs = 0, folders = 0;
    for (const entry of this.postorder) {
      if (entry instanceof TFolder) folders++;
      else if (entry instanceof TFile && /^(md|base|canvas)$/i.test(entry.extension)) docs++;
    }
    const rest = this.postorder.length - docs - folders;
    const counts: string[] = [];
    const count = (n: number, zh: string, one: string, many: string) => {
      if (n) counts.push(n + ' ' + t(zh, n === 1 ? one : many));
    };
    count(docs, rest ? '份文档' : '个文件', rest ? 'document' : 'file', rest ? 'documents' : 'files');
    count(rest, '个附件或其他文件', 'attachment or other file', 'attachments or other files');
    count(folders, '个文件夹', 'folder', 'folders');
    const last = counts.pop() ?? t('全部内容', 'all items');
    const total = counts.length ? counts.join(t('、', ', ')) + t('和 ', ' and ') + last : last;
    return t(`${total}（含未显示项）`, `${total} (including unlisted items)`);
  }

  // Live native views can flush after a delete. Never delete underneath one.
  private checkNativeEditors(app: App, entry?: TAbstractFile, deep = true): void {
    for (const type of ['bases', 'canvas']) {
      for (const { view } of app.workspace?.getLeavesOfType?.(type) ?? []) {
        const file = (view as { file?: TFile }).file;
        if (!file || !/^(base|canvas)$/i.test(file.extension)) continue;
        if (!this.originals.has(file) && !this.paths.has(file.path)) continue;
        if (!entry || entry.path === file.path || (deep && entry instanceof TFolder && file.path.startsWith(entry.path + '/'))) {
          throw new Error('请先关闭正在编辑的 Base 或 Canvas。 Close open Bases and Canvases before deleting.');
        }
      }
    }
  }

  // The host indexes a newly created Markdown file asynchronously. Moving
  // it before this read completes can make the indexer open a vanished path.
  // Use one bounded wait for the whole selection, never one sleep per file.
  private async awaitIndex(app: App): Promise<void> {
    const cache = app.metadataCache;
    if (!cache?.on || !cache.offref) return;
    const missing = new Set(this.postorder.filter((entry): entry is TFile =>
      entry instanceof TFile && entry.extension.toLowerCase() === 'md' && !cache.getFileCache(entry)));
    if (!missing.size) return;
    await new Promise<void>((resolve, reject) => {
      const ref = cache.on('changed', file => {
        if (missing.delete(file) && !missing.size) finish();
      });
      const timer = window.setTimeout(() => {
        for (const file of missing) if (cache.getFileCache(file)) missing.delete(file);
        finish();
      }, 2500);
      function finish() {
        window.clearTimeout(timer);
        cache.offref(ref);
        if (missing.size) reject(new Error('文稿尚未完成索引，删除已停止。'));
        else resolve();
      }
    });
  }

  // A provider can swap same-length bytes before Obsidian delivers modify.
  // Read the provider, never the metadata cache. Keep only a digest per item.
  private async fingerprint(app: App, file: TFile): Promise<string> {
    this.check(app,file);
    const {vault} = app;
    let digest: ArrayBuffer;
    try {
      const bytes = vault.adapter?.readBinary ? await vault.adapter.readBinary(file.path) : await vault.readBinary(file);
      digest = await crypto.subtle.digest('SHA-256',bytes);
    } catch { throw new Error('删除已停止。'); }
    this.check(app,file);
    return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  }

  // First pass precedes confirmation. A repeated pass can only verify,
  // never advance the confirmed version. Stop before any partial batch.
  async captureContents(app: App, valid: () => boolean): Promise<void> {
    this.stillValid ??= valid;
    for (const entry of this.postorder) {
      if (!(entry instanceof TFile)) continue;
      if (!valid() || this.stillValid?.()===false) throw new Error('删除已停止。');
      const current = await this.fingerprint(app,entry);
      const expected = this.confirmedBytes.get(entry);
      if (expected!==undefined && current!==expected) throw new Error('文件已变更，请重新确认。');
      this.confirmedBytes.set(entry,current);
    }
    if (!valid() || this.stillValid?.()===false) throw new Error('删除已停止。');
  }

  async checkEditors(app: App): Promise<void> {
    await this.awaitIndex(app);
    for (const root of this.roots) this.check(app, root);
    this.checkNativeEditors(app);
    await this.captureContents(app,()=>true);
    for (const { view } of app.workspace?.getLeavesOfType?.('markdown') ?? []) {
      if (!(view instanceof MarkdownView) || !view.file || !this.originals.has(view.file)) continue;
      const file = view.file;
      const disk = this.checkedEditors.get(file) ?? await app.vault.read(file);
      this.checkedEditors.set(file, disk);
      if (view.file !== file || view.getViewData() !== disk) throw new Error('文稿尚未保存，已停止删除。');
    }
  }

  // The workspace can restore a dirty tab between two deletions without an
  // editor-change event. Recheck only the document/subtree about to be removed.
  checkBeforeDelete(app: App, entry: TAbstractFile, deep = true): void {
    this.check(app, entry, deep);
    this.checkNativeEditors(app, entry, deep);
    for (const { view } of app.workspace?.getLeavesOfType?.('markdown') ?? []) {
      if (!(view instanceof MarkdownView) || !view.file) continue;
      if (view.file.path !== entry.path && !(deep && entry instanceof TFolder
        && view.file.path.startsWith(entry.path + '/'))) continue;
      if (!this.checkedEditors.has(view.file) || view.getViewData() !== this.checkedEditors.get(view.file)) {
        throw new Error('文稿已打开或尚未保存，已停止删除。');
      }
    }
  }

  // Hidden or not-yet-indexed children must never be silently deleted with
  // their parent. Check the provider as well as the in-memory folder tree.
  async checkContents(app: App, entry: TAbstractFile, deep = true): Promise<void> {
    if (!(entry instanceof TFolder) || !app.vault.adapter?.list) return;
    this.check(app, entry, deep);
    const listing = await app.vault.adapter.list(entry.path);
    const listed = new Set([...listing.files, ...listing.folders]);
    if (listed.size !== entry.children.length || entry.children.some(child => !listed.has(child.path))) {
      throw new Error('文件夹内容已变更，请重新确认。');
    }
    if (deep) for (const child of entry.children) {
      if (child instanceof TFolder) await this.checkContents(app, child);
    }
  }

  // A late arrival can miss both the vault index and the last list().
  // A recursive handoff would authorize an unbounded set of files. Only
  // hand off the original leaves. Hosts without safe empty-only removal
  // keep the directory skeleton, including the selected external root.
  async removeConfirmedFiles(app: App, authorize: () => Promise<void>, valid: () => boolean): Promise<number> {
    const ensure = () => {
      if (!valid() || this.stillValid?.()===false) throw new Error('删除已停止。');
      if (!this.destination || trashDestination(app) !== this.destination) throw new Error('删除设置已更改，请重新确认。');
    };
    let count = 0;
    try {
      await authorize();
      ensure();
      for (const root of this.roots) await this.checkContents(app, root);
      this.checkRoots(app, this.roots);
      ensure();
      for (const entry of this.postorder) {
        if (!(entry instanceof TFile)) continue;
        if (count) await authorize();
        ensure();
        await this.moveToHostTrash(app, entry, true, valid);
        count++;
      }
      for (const entry of this.postorder) {
        if (!(entry instanceof TFolder)) continue;
        ensure();
        this.check(app, entry, false);
        if (entry.children.some(child => !(child instanceof TFolder) || !this.originals.has(child))) {
          throw new Error('文件夹内容已变更，请重新确认。');
        }
        // The original file set has now been removed. Check for unindexed
        // additions without ever removing a directory, even when empty.
        await this.checkRemainingFolder(app,entry);
      }
      return count;
    } catch (error) {
      if (!count) throw error;
      throw new Error((this.destination === 'none' ? '已永久删除 ' : '已移出 ') + count + ' 个项目；清空在 后续检查时停止');
    }
  }

  private async checkRemainingFolder(app: App, entry: TFolder): Promise<void> {
    if (!app.vault.adapter?.list) return;
    const listing = await app.vault.adapter.list(entry.path);
    const known = new Set(entry.children.map(child => child.path));
    if (listing.files.length || listing.folders.length !== known.size || listing.folders.some(path => !known.has(path))) {
      throw new Error('文件夹内容已变更，请重新确认。');
    }
  }

  // Verify the original path, since Obsidian may change entry.path in place.
  async moveToHostTrash(app: App, entry: TAbstractFile, deep = true, valid = () => true): Promise<void> {
    if (!(entry instanceof TFile)) throw new Error('删除已停止。');
    this.checkBeforeDelete(app, entry, deep);
    const path = entry.path;
    if (!this.destination || trashDestination(app) !== this.destination) throw new Error('删除设置已更改，请重新确认。');
    if (!valid() || this.stillValid?.()===false || !this.confirmedBytes.has(entry)) throw new Error('删除已停止。');
    if (await this.fingerprint(app,entry)!==this.confirmedBytes.get(entry)) {
      throw new Error('文件已变更，请重新确认。');
    }
    // No await between these final guards and the host call.
    if (!valid() || this.stillValid?.()===false) throw new Error('删除已停止。');
    this.checkBeforeDelete(app,entry,deep);
    if (trashDestination(app)!==this.destination) throw new Error('删除设置已更改，请重新确认。');
    const moved: unknown = await app.fileManager.trashFile(entry);
    if (moved === false || app.vault.getAbstractFileByPath(path) === entry) throw new Error('删除已停止。');
  }

  // Our origin stamp is an intentional change, but it never authorizes a
  // new occupant of the path, a moved file, or changes to its siblings.
  afterMetadataWrite(app: App, file: TFile): void {
    const old = this.originals.get(file);
    if (!old || file.path !== old.path || app.vault.getAbstractFileByPath(old.path) !== file) {
      throw new Error('文稿已移动，请重新确认。');
    }
    old.version = stamp(file);
    this.markerWrites.set(file, {version: independent.get(file), stat: diskStamp(file)});
  }

  // Only called after verifying the saved body, identity and trash markers.
  // Never advance a deletion plan, a different file, or a changed disk revision.
  confirmMarkerReadback(app: App, file: TFile, written: string): void {
    const marker = this.markerWrites.get(file);
    if (!marker) return;
    // A group may have several open sheets. Their editor reloads can arrive
    // after verification, while the next member is being processed.
    if (app.workspace?.getLeavesOfType?.('markdown').some(({view}) =>
      view instanceof MarkdownView && view.file === file)) {
      marker.verified = written.replace(/\r\n/g, '\n');
    }
  }

  private matchesReload(app: App, file: TFile): boolean {
    const marker = this.markerWrites.get(file);
    if (marker?.verified === undefined || marker.version !== independent.get(file)
      || marker.stat !== diskStamp(file)) return false;
    let matched = false;
    for (const {view} of app.workspace?.getLeavesOfType?.('markdown') ?? []) {
      if (!(view instanceof MarkdownView) || view.file?.path !== file.path) continue;
      if (view.file !== file || view.getViewData().replace(/\r\n/g, '\n') !== marker.verified) return false;
      matched = true;
    }
    return matched;
  }

  checkRoots(app: App, entries: readonly TAbstractFile[]): void {
    const current = new Set(entries);
    if (current.size !== this.roots.length || this.roots.some(entry => !current.has(entry))) {
      throw new Error('废纸篓内容已变更，请重新确认。');
    }
    this.roots.forEach(entry => this.check(app, entry));
  }

  check(app: App, entry: TAbstractFile, deep = true): void {
    const old = this.originals.get(entry);
    if (!old || entry.path !== old.path || app.vault.getAbstractFileByPath(old.path) !== entry
      || (old.version !== stamp(entry) && !(entry instanceof TFile && this.matchesReload(app, entry)))) throw new Error('文件已变更，请重新确认。');
    if (deep && entry instanceof TFolder) {
      if (entry.children.length !== old.children.size || entry.children.some(child => !old.children.has(child))) {
        throw new Error('文件夹内容已变更，请重新确认。');
      }
      entry.children.forEach(child => this.check(app, child));
    }
  }
}
