import { importValue } from './import-properties';
import { localKey } from './storage-profile';
import { isObjectRecord } from './record';
import { type App, type Editor, type TAbstractFile, TFile } from 'obsidian';
import { PROP_ATTACHMENTS, PROP_ID, PROP_IMPORT_HASH, PROP_SOURCE_ID, PROJECT_FILE } from './constants';
import { hasDivergingBuffer as dirty, processFrontMatterPreservingDates } from './metadata';
import { SHEET_NAMING, BODY_HASH, propertiesOf, sheetId, type Properties } from './sheet-model';
import { dirname, isSheetHeading, joinPath, sanitizeName, stripFrontmatter, timestampForPath } from './utils';

export function temporaryName(date = new Date()): string {
  return timestampForPath(date).replace(/-(\d{6})$/, ' $1');
}

const temporary = /^\d{4}-\d\d-\d\d \d{6}(?: \d+)?\.md$/u;
export const legacyName = /^(?:未命名稿片|Untitled)(?: [1-9]\d*)?\.md$/iu;

export function localSheetId(properties: Properties | null): string | null {
  if (!properties || BODY_HASH in properties || Object.keys(properties).some(key => /^(?:ulysses|ulixes)-/iu.test(key))) return null;
  return sheetId(properties[PROP_ID]);
}

function importedId(props: Properties | null): string | null {
  if (!props || ![importValue(props, PROP_IMPORT_HASH), importValue(props, PROP_SOURCE_ID)].some(value =>
    typeof value === 'string' && value.trim())) return null;
  return sheetId(props[PROP_ID]);
}

type ImportSession = {
  filename: string;
  edited: boolean;
  expectedTitle?: string | null;
  opening?: string;
  waitUntil?: number;
  baseline: Promise<{ id: string; title: string | null; prior: unknown } | null>;
};

function plainText(line: string): string {
  return line
    .replace(/^(?:>\s*)+/u, '')
    .replace(/^#{1,6}\s+/, '').replace(/\s+#+$/, '')
    .replace(/^(?:[-+*]|\d+[.)])\s+(?:\[[ xX-]\]\s+)?/, '')
    .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\((?:<[^>]*>|[^()]|\([^()]*\))*\)/gu, '')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/gu, (_, path: string, label?: string) =>
      /\.[a-z0-9]{1,8}(?:#.*)?$/i.test(path) ? '' : label ?? path)
    .replace(/\[([^\]]*)\]\(((?:<[^>]*>|[^()]|\([^()]*\))*)\)/gu, (_, label: string, url: string) =>
      !/^https?:/iu.test(url) && /\.[a-z0-9]{1,8}(?:[>#?\s]|$)/iu.test(url) ? '' : label)
    .replace(/<[^>]*>|https?:\/\/\S+/gu, '')
    .replace(/[*~`=#[\]^|]/gu, ' ').replace(/(^|\s)_+([^_]+)_+(?=$|\s)/gu, '$1$2')
    .replace(/\s+/gu, ' ').trim();
}

function cleanName(raw: string, limit: number): string | null {
  const text = plainText(raw.trim());
  // 56 code points fit within a 255-byte filename even for four-byte characters.
  const name = sanitizeName(Array.from(text).slice(0, limit).join(''), '')
    .replace(/\.md$/iu, '').replace(/[. ]+$/u, '').trim();
  if (!name || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name)
    || /^_project$/iu.test(name) || legacyName.test(name + '.md')) return null;
  return name;
}

function withoutComments(text: string): string {
  return text.replace(/<!--[\s\S]*?(?:-->|$)|%%[\s\S]*?(?:%%|$)/gu, '');
}

// Capture the opening H1 synchronously while the editor still belongs to
// this file. Reading a full buffer on each keystroke is expensive on phones.
export function editorOpening(editor: Pick<Editor, 'lineCount' | 'getLine'>): string {
  const length = editor.lineCount();
  let inProperties = false;
  for (let i = 0; i < length; i++) {
    let line = editor.getLine(i);
    if (i === 0) {
      line = line.replace(/^\uFEFF/u, '');
      inProperties = /^---\s*$/u.test(line);
    }
    if (inProperties) {
      if (i > 0 && /^(?:---|\.\.\.)[ \t]*$/u.test(line)) inProperties = false;
      continue;
    }
    if (/\S/u.test(line)) return isSheetHeading(line) ? line : '';
  }
  return '';
}

/** Never promote a later section, including after a comment, image or code block. */
export function contentName(markdown: string, headingOnly = false): string | null {
  const body = stripFrontmatter(markdown.replace(/^\uFEFF/u, ''));
  const first = body.match(/^[^\S\r\n]*\S[^\r\n]*/mu)?.[0];
  if (first && isSheetHeading(first)) {
    const title = cleanName(withoutComments(first), 56);
    if (title) return title;
  }
  if (headingOnly) return null;
  for (const raw of withoutComments(body).split(/\r?\n/u)) {
    if (/^\s*(?:```|~~~|(?:[-*_]\s*){3,}$)/u.test(raw)) continue;
    const name = cleanName(raw, 30);
    if (name) return name;
  }
  return null;
}

export const nameKey = (path: string) => path.normalize('NFC').toLocaleLowerCase('en-US');

export function destination(app: App, file: TFile, name: string, reserved = new Set<string>()): string {
  const parent = dirname(file.path);
  const existing = new Set(file.parent?.children.filter(child => child !== file).map(child => nameKey(child.path)));
  for (let n = 1; ; n++) {
    const path = joinPath(parent, name + (n === 1 ? '' : ' ' + n) + '.md');
    const key = nameKey(path);
    const occupant = app.vault.getAbstractFileByPath(path);
    if (existing.has(key) || reserved.has(key) || (occupant && occupant !== file)) continue;
    reserved.add(key);
    return path;
  }
}

export { dirty };

// A local guard is not a portable opt-out. Never publish a manual decision
// based on a rename notification or a timeout alone.
type Guard = { id: string; prior?: string; completed?: string };


// null = awaiting initial content, '' = attachment-only, otherwise the last
// generated stem before collision numbering. Never infer ownership from a title.
type TrackedName = { id: string; base: string | null };
type PortableName = TrackedName & { filename: string };

// A single scalar travels with the Markdown, including the actual numbered filename.
// Never treat the stored filename as a path or use it as a rename target.
function encode(state: PortableName): string {
  return JSON.stringify([1, state.id, state.filename, state.base]);
}

function decode(value: unknown, id: string): PortableName | null {
  if (typeof value !== 'string' || value.length > 2048 || value === 'manual') return null;
  try {
    const row: unknown = JSON.parse(value);
    if (!Array.isArray(row) || row.length !== 4 || row[0] !== 1 || row[1] !== id) return null;
    const [, , filename, base] = row as unknown[];
    if (typeof filename !== 'string' || !filename.endsWith('.md') || /[\\/]/u.test(filename)
      || (base !== null && typeof base !== 'string') || (base === null && !temporary.test(filename))) return null;
    return { id, filename, base };
  } catch { return null; }
}

const sameName = (a: string, b: string) => a.normalize('NFC') === b.normalize('NFC');
const stale = new Error('Sheet changed while saving its naming state');

export class SheetNamer {
  // Only legacy 1.4.11/12 entries belong in tracked. Portable state always wins.
  private readonly tracked = new Map<string, TrackedName>();
  private readonly guards = new Map<string, Guard>();
  private readonly editedHere = new WeakSet<TFile>();
  private readonly renaming = new WeakMap<TFile, { from: string; to: string }>();
  private readonly changedName = new WeakMap<TFile, string>();
  private readonly imports = new WeakMap<TFile, ImportSession>();
  private readonly departed = new WeakSet<TFile>();
  private readonly timers = new Map<TFile, number>();
  private active: TFile | null = null;
  private closed = false;

  constructor(
    private readonly app: App,
    private readonly failed: () => void,
    private readonly inLibrary: (file: TFile) => boolean = () => true,
    private readonly followImports: (file: TFile) => boolean = () => false,
  ) {
    try {
      const pending: unknown = app.loadLocalStorage(localKey('rename-guards-v1'));
      if (Array.isArray(pending)) {
        for (const pair of pending) {
          if (!Array.isArray(pair)) continue;
          const [path, guard] = pair as unknown[];
          if (!isObjectRecord(guard) || typeof guard.id !== 'string') continue;
          if (typeof path !== 'string' || !path.endsWith('.md') || !sheetId(guard?.id)) continue;
          if (guard.prior !== undefined && !decode(guard.prior, guard.id)) continue;
          if (guard.completed !== undefined && !decode(guard.completed, guard.id)) continue;
          this.guards.set(path, {id:guard.id, prior:guard.prior as string | undefined, completed:guard.completed as string | undefined});
        }
      }
      const saved: unknown = app.loadLocalStorage(localKey('pending-sheet-names-v1'));
      if (Array.isArray(saved)) {
        for (const pair of saved) {
          if (!Array.isArray(pair) || typeof pair[0] !== 'string') continue;
          const [path, value] = pair as unknown[];
          if (typeof path !== 'string' || (typeof value !== 'string' && !isObjectRecord(value))) continue;
          // 1.4.11 stored just the ID while the timestamp was pending.
          const id = sheetId(typeof value === 'string' ? value : value?.id);
          if (!id) continue;
          if (typeof value === 'string' && temporary.test(path.split('/').pop()!)) {
            this.tracked.set(path, { id, base: null });
          } else if (isObjectRecord(value) && typeof value.base === 'string' && path.endsWith('.md')) {
            this.tracked.set(path, { id, base: value.base });
          }
        }
      }
    } catch { /* A device without local preferences still names new sheets this session. */ }
  }

  private guard(path: string, value?: Guard): void {
    if (value) this.guards.set(path, value);
    else if (!this.guards.delete(path)) return;
    try { this.app.saveLocalStorage(localKey('rename-guards-v1'), [...this.guards]); }
    catch { /* The in-memory guard remains effective for this session. */ }
  }

  private persist(): void {
    try {
      this.app.saveLocalStorage(localKey('pending-sheet-names-v1'), Array.from(this.tracked, ([path, state]) =>
        [path, state.base === null ? state.id : state]));
    } catch { /* session only */ }
  }

  // Let Obsidian merge only the naming field into the latest file, without
  // restoring a stale body, resetting other properties or advancing sheet dates.
  private async write(file: TFile, path: string, id: string, prior: unknown, value: string): Promise<boolean> {
    if (prior === value) return true;
    try {
      await processFrontMatterPreservingDates(this.app, file, props => {
        if (this.closed || file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file
          || (localSheetId(props) ?? (this.importEnabled(file) ? importedId(props) : null)) !== id
          || props[SHEET_NAMING] !== prior) throw stale;
        props[SHEET_NAMING] = value;
      });
      return true;
    } catch (error) {
      if (error !== stale) throw error;
      return false;
    }
  }

  async created(file: TFile): Promise<void> {
    if (!temporary.test(file.name)) return;
    const path = file.path;
    try {
      const props = propertiesOf(await this.app.vault.read(file));
      const id = localSheetId(props);
      if (id && props && !(SHEET_NAMING in props)) {
        await this.write(file, path, id, undefined, encode({ id, filename: file.name, base: null }));
      }
    } catch { this.failed(); }
  }

  forget(path: string): void {
    for (const key of this.guards.keys()) {
      if (key === path || key.startsWith(path + '/')) this.guard(key);
    }
    let changed = false;
    for (const key of this.tracked.keys()) {
      if (key === path || key.startsWith(path + '/')) {
        this.tracked.delete(key);
        changed = true;
      }
    }
    if (changed) this.persist();
  }

  private eligible(file: TFile): boolean {
    return file.extension === 'md' && this.inLibrary(file)
      && !/(?:^|\/)(?:_?trash|archive|_migration|_assets)\//iu.test(file.path);
  }

  renamed(file: TAbstractFile, oldPath: string): void {
    if (this.closed || oldPath === file.path) return;
    if (!(file instanceof TFile)) {
      for (const [path, entry] of [...this.guards]) {
        if (path.startsWith(oldPath + '/')) {
          this.guard(path);
          this.guard(file.path + path.slice(oldPath.length), entry);
        }
      }
      const moved = [...this.tracked].filter(([path]) => path.startsWith(oldPath + '/'));
      if (!moved.length) return;
      for (const [path, state] of moved) {
        this.tracked.delete(path);
        this.tracked.set(file.path + path.slice(oldPath.length), state);
      }
      this.persist();
      return;
    }
    const prior = oldPath.split('/').pop()!;
    const guard = this.guards.get(oldPath);
    if (guard) {
      this.guard(oldPath);
      if (sameName(file.name, prior)) this.guard(file.path, guard);
      else if (!guard.completed && guard.prior) {
        const original = decode(guard.prior, guard.id);
        if (original) this.changedName.set(file, original.filename);
      }
    }
    const legacy = this.tracked.get(oldPath);
    if (legacy) {
      this.tracked.delete(oldPath);
      if (sameName(file.name, prior)) this.tracked.set(file.path, legacy);
      this.persist();
    }
    const own = this.renaming.get(file);
    if (sameName(file.name, prior) || (own?.from === oldPath && own.to === file.path) || !this.eligible(file)) return;

    // A remote automatic rename can reach the vault before its new frontmatter.
    // Suspend immediately, but wait for both halves before marking a manual change.
    if (!this.changedName.has(file)) this.changedName.set(file, prior);
    this.editedHere.delete(file);
    // On the first rename of an import there may be no stored filename yet.
    // Remember its identity locally even if the user closes before the timer.
    if (this.importEnabled(file)) {
      const path = file.path;
      void this.app.vault.cachedRead(file).then(text => {
        if (this.closed || file.path !== path || !this.changedName.has(file)) return;
        const props = propertiesOf(text);
        const id = importedId(props);
        if (id && props && !(SHEET_NAMING in props)) this.guard(path, { id });
      }).catch(() => { /* The normal read in finish will retry. */ });
    }
    this.departed.delete(file);
    this.schedule(file);
  }

  private importEnabled(file: TFile): boolean {
    return this.followImports(file) && file.name !== PROJECT_FILE && this.eligible(file)
      && !/(?:^|\/)(?:templates|_exports|_ulixes import|_odyssey import|\.[^/]+)\//iu.test(file.path);
  }

  // Capture the starting H1 before editing. Never use an imported filename as
  // evidence of a title, or adopt a different title just because a file opened.
  refreshImportSession(): void {
    const file = this.active;
    if (!file) return;
    this.imports.delete(file);
    if (!this.importEnabled(file)) return;
    const baseline = this.app.vault.cachedRead(file).then(text => {
      const props = propertiesOf(text);
      const id = importedId(props);
      if (!props || !id || props[SHEET_NAMING] === 'manual') return null;
      return { id, title: contentName(text, true), prior: props[SHEET_NAMING] };
    }).catch(() => null);
    const session: ImportSession = { filename: file.name, edited: false, baseline };
    this.imports.set(file, session);
    void baseline.then(imported => {
      // A local sheet or a manual filename needs no live H1 tracking.
      if (!imported && this.imports.get(file) === session) this.imports.delete(file);
    });
  }

  edited(file: TFile, readEditor?: () => string): void {
    if (this.active !== file) return;
    this.editedHere.add(file);
    const session = this.imports.get(file);
    if (session) {
      session.edited = true;
      // The view may be gone by the time the delayed vault write arrives.
      const opening = readEditor?.();
      if (opening !== session.opening) {
        session.opening = opening;
        session.expectedTitle = opening === undefined ? undefined : contentName(opening, true);
      }
    }
  }

  focus(file: TFile | null): void {
    if (file === this.active) return;
    const previous = this.active;
    this.active = file;
    // Returning during the save delay continues the same edit. Taking a new
    // baseline here would mistake the just-written title for the original.
    if (file) {
      const session = this.imports.get(file);
      if (!this.departed.has(file) || !session?.edited || (!this.timers.has(file)
        && (session.expectedTitle === undefined || Date.now() >= (session.waitUntil ?? 0)))) {
        this.refreshImportSession();
      }
      this.departed.delete(file);
    }
    if (previous && this.eligible(previous)) {
      const session = this.imports.get(previous);
      if (session?.edited) session.waitUntil = Date.now() + (session.expectedTitle === undefined ? 5000 : 30000);
      this.departed.add(previous);
      this.schedule(previous);
    }
  }

  schedule(file: TFile): void {
    const changed = this.changedName.has(file);
    if (this.closed || (!changed && !this.departed.has(file))) return;
    const previous = this.timers.get(file);
    if (previous !== undefined) window.clearTimeout(previous);
    this.timers.set(file, window.setTimeout(() => {
      this.timers.delete(file);
      void this.finish(file).catch(() => this.failed());
    }, changed ? 1800 : 600));
  }

  private async finish(file: TFile): Promise<void> {
    const path = file.path;
    const priorName = this.changedName.get(file);
    const available = () => !this.closed && file.path === path && this.app.vault.getAbstractFileByPath(path) === file
      && !this.timers.has(file) && !this.renaming.has(file) && this.changedName.get(file) === priorName
      && (priorName !== undefined || (this.active !== file && this.departed.has(file)));
    if (!this.eligible(file) || !available()) return;
    const session = this.imports.get(file);
    const baseline = session?.edited ? await session.baseline : null;
    if (!available()) return;
    const text = await this.app.vault.read(file);
    if (!available() || dirty(this.app, file, text)) return;
    const leftEditor = this.departed.has(file) && this.active !== file;
    if (leftEditor && !priorName && baseline && session) {
      const expected = session.expectedTitle;
      const saved = contentName(text, true);
      // A later save re-enters through vault.modify. Never accept a different
      // incoming H1 as the user's edit. Older hosts without a snapshot get a
      // bounded grace period only.
      if (Date.now() >= (session.waitUntil ?? 0)) {
        this.departed.delete(file);
        this.editedHere.delete(file);
        return;
      }
      if (expected === undefined ? saved === baseline.title : expected !== saved) return;
    }
    const locallyEdited = this.editedHere.delete(file);
    this.departed.delete(file);
    this.changedName.delete(file);
    // Never surface a YAML error from visiting an unrelated or incomplete document.
    const allowImport = this.importEnabled(file);
    if (!this.tracked.has(path) && !this.guards.has(path) && !text.includes(SHEET_NAMING) && !allowImport) return;
    let props: Properties | null;
    try { props = propertiesOf(text); } catch { return; }
    const imported = allowImport ? importedId(props) : null;
    const id = imported ?? localSheetId(props);
    if (!id || !props) return;
    const prior = props[SHEET_NAMING];
    const legacy = this.tracked.get(path);
    const guard = this.guards.get(path);
    const matching = guard && guard.id === id && guard.prior === prior ? guard : undefined;
    if (guard && !matching) this.guard(path);
    const recovered = matching?.completed ? decode(matching.completed, id) : null;
    let state = SHEET_NAMING in props ? decode(prior, id)
      : imported ? { id, filename: priorName ?? file.name, base: baseline?.title ?? '' }
      : legacy?.id === id ? { ...legacy, filename: file.name } : null;
    if (legacy && SHEET_NAMING in props) this.forget(path);
    if (recovered && leftEditor && sameName(file.name, recovered.filename)) {
      state = recovered;
    } else if (!state) return;

    const renamedAway = priorName !== undefined && sameName(priorName, state.filename);
    if (!recovered && (renamedAway || matching)) {
      // If a sync later supplies the matching portable state it supersedes the
      // guard. Until then keep the custom filename, including across restarts.
      this.guard(path, { id, prior: prior as string | undefined });
      const undone = renamedAway && sameName(file.name, priorName);
      if (undone || (leftEditor && locallyEdited)) {
        if (await this.write(file, path, id, prior, 'manual')) this.guard(path);
      }
      return;
    }
    // Both metadata-first sync and manual changes while closed may cause a
    // mismatch. Never guess which side is newer, or rename an unexpected file.
    if (!sameName(file.name, state.filename) || !leftEditor) return;

    const name = contentName(text, !!imported || state.base !== null);
    if (recovered && (!name || name === state.base || (imported && baseline?.title === name))) {
      if (await this.write(file, path, id, prior, encode(recovered))) this.guard(path);
      return;
    }
    if (imported && (!name || !session || !baseline || baseline.id !== id || baseline.prior !== prior
      || baseline.title === name || !sameName(session.filename, file.name))) return;
    if (!name || name === state.base) {
      const mediaOnly = !name && state.base === null && (stripFrontmatter(text).trim()
        || (Array.isArray(props[PROP_ATTACHMENTS]) && props[PROP_ATTACHMENTS].length));
      if (mediaOnly || prior === undefined) {
        await this.write(file, path, id, prior, encode({ ...state, base: mediaOnly ? '' : state.base }));
        if (legacy) this.forget(path);
      }
      return;
    }

    // Recheck the complete snapshot after any concurrent edit or sync. Use
    // only the current local folder and never overwrite another sheet.
    if (await this.app.vault.read(file) !== text || this.closed || this.active === file
      || file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file
      || this.changedName.has(file) || this.timers.has(file) || dirty(this.app, file, text)
      || (imported && (!this.importEnabled(file) || this.imports.get(file) !== session))) return;
    const next = destination(this.app, file, name);
    this.renaming.set(file, { from: path, to: next });
    try {
      if (next !== path) await this.app.fileManager.renameFile(file, next);
      if (file.path !== next || this.changedName.has(file)) return;
      const completed = encode({ id, filename: file.name, base: name });
      // Journal before awaiting the second operation, so a reload in the
      // middle of the write is recoverable too. A different prior value or
      // file identity invalidates the entry on the next visit.
      this.guard(next, { id, prior: prior as string | undefined, completed });
      if (await this.write(file, next, id, prior, completed)) this.guard(next);
      if (legacy) this.forget(path);
    } finally {
      this.renaming.delete(file);
    }
  }

  dispose(): void {
    this.closed = true;
    for (const timer of this.timers.values()) window.clearTimeout(timer);
    this.timers.clear();
  }
}
