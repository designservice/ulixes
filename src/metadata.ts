import { type App, MarkdownView, type TFile } from 'obsidian';
import { PROP_GOAL, PROP_ID, PROP_TYPE, PROP_KIND, PROP_FAVORITE, PROP_ORDER, PROP_SORT_INDEX } from './constants';
import { localized, type OdysseyLanguage } from './i18n';
import { RemovalPlan } from './removal-plan';
import { propertiesOf } from './sheet-model';
import type { SheetPatch } from './types';
import { clampGoal } from './utils';

// Only a local, verified first-ID write can authorize a history transition.
type Transition = {record:(id:string)=>void; finish:()=>Promise<void>};
type Prepare = (file:TFile,raw:string)=>Promise<Transition|undefined>;
const transitions = new WeakMap<App,Prepare>();
export function watchFirstIdentity(app:App,prepare:Prepare) {
  transitions.set(app,prepare);
  return () => { if (transitions.get(app)===prepare) transitions.delete(app); };
}

type FrontmatterUpdater = (properties: Record<string, unknown>) => void;

/**
 * Update sheet-side metadata without making the sheet look newly edited.
 *
 * Ulysses keeps Notes, keywords, goals and attachment membership outside the
 * editor text. Obsidian stores our portable equivalents in frontmatter, whose
 * normal write path advances TFile.mtime. Pass the original dates to the
 * same transaction. A second read + modify can overwrite a newer edit.
 */
export async function processFrontMatterPreservingDates(
  app: App,
  file: TFile,
  updater: FrontmatterUpdater, raw?:string,
): Promise<void> {
  const { ctime, mtime } = file.stat;
  const prepare = transitions.get(app);
  const transition = raw!==undefined && prepare && !propertiesOf(raw.replace(/^\uFEFF/u,''))?.[PROP_ID]
    ? await prepare(file,raw) : undefined;
  if (!transition) return app.fileManager.processFrontMatter(file,updater,{ctime,mtime});
  let assigned=false;
  await app.fileManager.processFrontMatter(file, (properties:Record<string,unknown>)=>{
    const prior = properties[PROP_ID];
    updater(properties);
    const next = properties[PROP_ID];
    if (!prior && typeof next==='string' && next) {
      transition.record(next);
      assigned=true;
    }
  },{ctime,mtime});
  if (assigned) await transition.finish();
}

/** Always apply changes to the latest text inside the vault's write queue. */
export async function modifyPreservingDates(
  app: App,
  file: TFile,
  transform: (current: string) => string,
): Promise<void> {
  const { ctime, mtime } = file.stat;
  await app.vault.process(file, transform, { ctime, mtime });
}

export function hasDivergingBuffer(app: App, file: TFile, text: string): boolean {
  return app.workspace.getLeavesOfType('markdown').some(({ view }) =>
    view instanceof MarkdownView && view.file?.path === file.path && (view.file !== file || view.getViewData() !== text));
}

// Capture before opening a prompt or starting a read. Never submit an old
// manuscript as the payload of a date-only write, even after a second read.
export function dateSnapshot(file: TFile) {
  const { ctime, mtime, size } = file.stat;
  return { path: file.path, ctime, mtime, size };
}

export async function applyDatesIfCurrent(
  app: App, file: TFile, before: ReturnType<typeof dateSnapshot>, content: string,
  options: { ctime?: number; mtime?: number }, allowed: () => boolean = () => true,
): Promise<boolean> {
  const current = () => allowed() && file.path === before.path
    && app.vault.getAbstractFileByPath(before.path) === file
    && file.stat.size === before.size && !hasDivergingBuffer(app, file, content);
  const unchanged = () => current() && file.stat.ctime === before.ctime && file.stat.mtime === before.mtime;
  if (!unchanged() || await app.vault.read(file) !== content || !unchanged()) return false;
  // Some adapters ignore empty appends or date options. Verify, never retry
  // via modify(), which could clobber a synced body queued just before us.
  if (typeof app.vault.append !== 'function') return false;
  const ctime = options.ctime ?? before.ctime, mtime = options.mtime ?? before.mtime;
  await app.vault.append(file, '', { ctime, mtime });
  return current() && await app.vault.read(file) === content && current()
    && Math.abs(file.stat.ctime - ctime) < 1000 && Math.abs(file.stat.mtime - mtime) < 1000;
}

// Only compare the fields the operation owns. An unrelated property added by
// another device stays on the newest object supplied by processFrontMatter.
export async function updateSheetProperties(
  app: App, file: TFile, patch: SheetPatch, expectedGoal: number | undefined,
  language: OdysseyLanguage, update: FrontmatterUpdater,
): Promise<void> {
  const revision = new RemovalPlan([file]);
  const keys = [PROP_ID, PROP_TYPE];
  if (patch.goalWords !== undefined) keys.push(PROP_GOAL);
  if (patch.kind !== undefined) keys.push(PROP_KIND);
  if (patch.favorite !== undefined) keys.push(PROP_FAVORITE);
  if (patch.order !== undefined) keys.push(PROP_ORDER, PROP_SORT_INDEX);
  const cached: Record<string, unknown> | undefined = app.metadataCache.getFileCache(file)?.frontmatter;
  let initial = cached && keys.map(key => cached[key]);
  const raw = await app.vault.read(file);
  if (!initial) {
    const parsed = propertiesOf(raw.replace(/^\uFEFF/u, ''));
    initial = keys.map(key => parsed?.[key]);
  }
  const changed = () => new Error(localized(language, '文件信息已变更，请重新确认。',
    'File properties changed. Please review and try again.'));
  const check = () => {
    try { revision.check(app, file); } catch { throw changed(); }
    if (hasDivergingBuffer(app, file, raw)) throw new Error(localized(language,
      '文稿尚未保存，请稍后重试。', 'The sheet has unsaved changes. Save it and try again.'));
  };
  check();
  await processFrontMatterPreservingDates(app, file, properties => {
    check();
    if (keys.some((key, i) => properties[key] !== initial[i])
      || (expectedGoal !== undefined && clampGoal(properties[PROP_GOAL]) !== expectedGoal)) {
      throw changed();
    }
    update(properties);
  },raw);
}
