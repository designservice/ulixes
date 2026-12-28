import { orderedLibraryMarkdown } from '../library-index';
import { importValue } from '../import-properties';
import { type App, MarkdownView, TFile, TFolder } from 'obsidian';
import { PROP_ATTACHMENTS, PROP_ID, PROP_IMPORT_HASH, PROP_SOURCE_ID, PROJECT_FILE } from '../constants';
import { AttachmentRepository } from '../attachments';
import { mediaPaths, mediaReference, MODEL_VERSION, propertiesOf, sha256Text, sheetId, SHEET_VERSION } from '../sheet-model';
import { dirname, isWithinPath, joinPath, timestampForPath } from '../utils';
import type { WritingRepository } from '../repository';

export interface UpgradeScope { notes: string; projects: string }
export interface SheetChange {
  path: string;
  before: string;
  after: string;
  media: string[];
  removed: number;
}
export interface UpgradePlan {
  scope: UpgradeScope;
  changes: SheetChange[];
  skipped: string[];
  current: number;
}
interface Saved {
  path: string;
  before: string;
  afterHash: string;
  ctime: number;
  mtime: number;
}
interface Snapshot { format: 'odyssey-1.4'; scope: UpgradeScope; entries: Saved[] }
export interface UpgradeResult { backup: string; applied: string[]; skipped: string[] }

const internal = new Set(['_assets', '_exports', '_migration', '_ulixes import', '_odyssey import', 'trash', 'archive', '_trash']);
const folderFor = (scope: UpgradeScope) => joinPath(scope.notes, '_migration', 'odyssey-1.4');
const filename = /^upgrade-\d{4}-\d{2}-\d{2}-\d{6}-[a-f0-9]{64}\.json$/;

function excluded(path: string): boolean {
  return path.includes('\\') || path.split('/').some(part =>
    !part || part.startsWith('.') || internal.has(part.toLowerCase()));
}

function eligible(path: string, scope: UpgradeScope): boolean {
  return path.endsWith('.md') && !excluded(path) && path.slice(path.lastIndexOf('/') + 1) !== PROJECT_FILE
    && [scope.notes, scope.projects].some(root => root && isWithinPath(path, root));
}

function editing(app: App, file: TFile, text: string): boolean {
  return app.workspace.getLeavesOfType('markdown').some(({ view }) =>
    view instanceof MarkdownView && view.file === file && view.getViewData() !== text);
}

// Match only a complete, final converter-generated section. Never infer
// ownership from a basename, a file size or a loose heading in user prose.
function convertTail(app: App, file: TFile, text: string, id: string) {
  const headings = [...text.matchAll(/^## Ulysses Attachments\r?$/gm)];
  if (!headings.length) return { text, media: [] as string[], removed: 0 };
  if (headings.length !== 1) throw new Error('多个附件段落');
  const at = headings[0]!.index;
  const references = new AttachmentRepository(app).listFor(file);
  const tail = text.slice(at).split('\n');
  const media = new Set<string>();
  let offset = at + tail[0]!.length + 1;
  let removed = 0;
  for (const raw of tail.slice(1)) {
    const line = raw.replace(/\r$/, '');
    const pos = offset;
    offset += raw.length + 1;
    if (!line.trim()) continue;
    const bullet = line.startsWith('- [');
    const original = bullet ? line.slice(2) : line;
    if (!(bullet ? /^\[.+\]\(<[^>]+>\)$/.test(original) : /^!\[\[[^\]|]+\]\]$/.test(original))) {
      throw new Error('附件段落中含有其他文字');
    }
    const match = references.find(record => record.ranges.some(r => r.start === pos + (bullet ? 2 : 0)
      && r.original === original && text.slice(r.start, r.end) === original));
    if (!match || app.vault.getAbstractFileByPath(match.file.path) !== match.file || !match.file.path.includes('/_assets/' + id + '/')
      || match.ranges.length !== match.occurrences
      || match.ranges.some(r => !r.original || text.slice(r.start, r.end) !== r.original)) {
      throw new Error('附件路径或索引待核对');
    }
    if (bullet && !original.startsWith('[' + match.file.name.replace(/\]/g, '\\]') + '](')) {
      throw new Error('附件标签已修改');
    }
    if (!bullet && match.kind !== 'pdf') throw new Error('非标准附件');
    if (!match.ranges.some(r => r.end <= at)) media.add(match.file.path);
    removed++;
  }
  if (!removed) throw new Error('空附件段落');
  return { text: text.slice(0, at), media: [...media], removed };
}

// Patch only owned fields. Re-parsing the proposed header also checks that
// user-defined YAML properties (including nested mappings) survive the edit.
function markVersion(text: string, media: string[]): string {
  const props = propertiesOf(text);
  if (!props || props[SHEET_VERSION] != null) throw new Error('属性或版本异常');
  const eol = text.startsWith('---\r\n') ? '\r\n' : '\n';
  if (!text.startsWith('---' + eol)) throw new Error('非标准属性格式');
  const close = text.indexOf(eol + '---', 3 + eol.length);
  if (close < 0) throw new Error('缺少属性结束符');
  let header = text.slice(0, close);
  const paths = [...new Set([...mediaPaths(props[PROP_ATTACHMENTS]), ...media])];
  if (media.length) {
    if (Object.prototype.hasOwnProperty.call(props, PROP_ATTACHMENTS)) {
      const key = /^odyssey-attachments:[^\r\n]*(?:\r?\n[ \t]*-[ \t]+[^\r\n]*)*/m;
      const found = header.match(key);
      if (!found || found[0].includes('#')) throw new Error('附件属性含注释或自定义格式');
      header = header.replace(key, () => PROP_ATTACHMENTS + ': ' + JSON.stringify(paths));
    } else {
      header += eol + PROP_ATTACHMENTS + ': ' + JSON.stringify(paths);
    }
    props[PROP_ATTACHMENTS] = paths;
  }
  header += eol + SHEET_VERSION + ': ' + MODEL_VERSION;
  props[SHEET_VERSION] = MODEL_VERSION;
  const next = header + text.slice(close);
  if (JSON.stringify(propertiesOf(next)) !== JSON.stringify(props)) throw new Error('属性核验未通过');
  return next;
}

export async function previewUpgrade(app: App, scope: UpgradeScope): Promise<UpgradePlan> {
  const plan: UpgradePlan = { scope: { ...scope }, changes: [], skipped: [], current: 0 };
  const files = orderedLibraryMarkdown(app.vault, [scope.notes, scope.projects],
    path => eligible(path, scope), folder => excluded(folder.path));
  for (const file of files) {
    // Obsidian may move or replace a file during an earlier read.
    if (!eligible(file.path, scope) || app.vault.getAbstractFileByPath(file.path) !== file) continue;
    try {
      const before = await app.vault.read(file);
      const props = propertiesOf(before);
      if (!props || !props[PROP_ID]) continue;
      if (props[SHEET_VERSION] === MODEL_VERSION) { plan.current++; continue; }
      const id = sheetId(props[PROP_ID]);
      if (!id || props[SHEET_VERSION] !== undefined) throw new Error('未知 ID 或版本');
      if (editing(app, file, before)) throw new Error('有未保存的编辑');
      const imported = importValue(props, PROP_IMPORT_HASH) || importValue(props, PROP_SOURCE_ID);
      const tail = imported ? convertTail(app, file, before, id) : { text: before, media: [], removed: 0 };
      const after = markVersion(tail.text, tail.media.map(path => mediaReference(dirname(file.path), path)));
      plan.changes.push({ path: file.path, before, after, media: tail.media, removed: tail.removed });
    } catch (error) {
      plan.skipped.push(file.path + ' · ' + String(error));
    }
  }
  return plan;
}

export function listBackups(app: App, scope: UpgradeScope): TFile[] {
  const folder = app.vault.getAbstractFileByPath(folderFor(scope));
  return folder instanceof TFolder ? folder.children.filter((f): f is TFile => f instanceof TFile && filename.test(f.name))
    .sort((a, b) => b.stat.ctime - a.stat.ctime || b.name.localeCompare(a.name)) : [];
}

async function checkedSnapshot(app: App, scope: UpgradeScope, file: TFile): Promise<Snapshot> {
  if (!filename.test(file.name) || file.path !== joinPath(folderFor(scope), file.name)) throw new Error('备份路径不正确');
  const text = await app.vault.read(file);
  if (!file.name.endsWith('-' + await sha256Text(text) + '.json')) throw new Error('备份校验失败');
  const data = JSON.parse(text) as Snapshot;
  if (data.format !== 'odyssey-1.4' || data.scope.notes !== scope.notes || data.scope.projects !== scope.projects
    || !Array.isArray(data.entries) || data.entries.some(e => !eligible(e.path, scope)
      || typeof e.before !== 'string' || !Number.isFinite(e.ctime) || !Number.isFinite(e.mtime)
      || !/^[a-f0-9]{64}$/.test(e.afterHash))) throw new Error('备份与文库不匹配');
  return data;
}

async function guardedWrite(app: App, file: TFile, path: string, expected: string, next: string, dates: { ctime: number; mtime: number }): Promise<void> {
  await app.vault.process(file, current => {
    if (file.path !== path || current !== expected || editing(app, file, current)) throw new Error('文稿已变化，已保留新内容');
    return next;
  }, { ctime: dates.ctime, mtime: dates.mtime });
  if (await app.vault.read(file) !== next) throw new Error('写入后内容不一致，请核对备份');
}

export async function applyUpgrade(app: App, repo: WritingRepository, plan: UpgradePlan): Promise<UpgradeResult> {
  if (!plan.changes.length) throw new Error('没有待升级的文稿');
  const snapshot: Snapshot = { format: 'odyssey-1.4', scope: plan.scope, entries: [] };
  const ready = new Map<string, SheetChange>();
  const result: UpgradeResult = { applied: [], skipped: [...plan.skipped], backup: '' };
  for (const change of plan.changes) {
    const file = app.vault.getAbstractFileByPath(change.path);
    if (!(file instanceof TFile) || !eligible(change.path, plan.scope) || editing(app, file, change.before)
      || await app.vault.read(file) !== change.before || change.media.some(p => !(app.vault.getAbstractFileByPath(p) instanceof TFile))) {
      result.skipped.push(change.path + ' · 预览后文稿或附件已变化');
      continue;
    }
    const { ctime, mtime } = file.stat;
    snapshot.entries.push({ path: file.path, before: change.before, ctime, mtime, afterHash: await sha256Text(change.after) });
    ready.set(change.path, change);
  }
  if (!ready.size) return result;
  const folder = folderFor(plan.scope);
  await repo.ensureFolder(folder);
  const json = JSON.stringify(snapshot);
  result.backup = joinPath(folder, 'upgrade-' + timestampForPath() + '-' + await sha256Text(json) + '.json');
  const backup = await app.vault.create(result.backup, json);
  const saved = await checkedSnapshot(app, plan.scope, backup);
  if (JSON.stringify(saved) !== json) throw new Error('备份回读失败，未写入文稿');
  for (const entry of saved.entries) {
    try {
      const file = app.vault.getAbstractFileByPath(entry.path);
      if (!(file instanceof TFile)) throw new Error('文稿已移动');
      const change = ready.get(entry.path)!;
      if (change.removed) {
        const id = sheetId(propertiesOf(entry.before)?.[PROP_ID]);
        if (!id) throw new Error('文稿 ID 已变化');
        const tail = convertTail(app, file, entry.before, id);
        if (markVersion(tail.text, tail.media.map(path => mediaReference(dirname(file.path), path))) !== change.after) throw new Error('附件已变化');
      }
      await guardedWrite(app, file, entry.path, entry.before, change.after, entry);
      result.applied.push(entry.path);
    } catch (error) { result.skipped.push(entry.path + ' · ' + String(error)); }
  }
  return result;
}

export async function rollbackUpgrade(app: App, scope: UpgradeScope, backup: TFile): Promise<UpgradeResult> {
  const saved = await checkedSnapshot(app, scope, backup);
  const result: UpgradeResult = { applied: [], skipped: [], backup: backup.path };
  for (const entry of saved.entries) {
    try {
      const file = app.vault.getAbstractFileByPath(entry.path);
      if (!(file instanceof TFile)) throw new Error('文稿已移动或删除');
      const current = await app.vault.read(file);
      if (current === entry.before) continue;
      if (await sha256Text(current) !== entry.afterHash) throw new Error('升级后有新编辑，已保留');
      await guardedWrite(app, file, entry.path, current, entry.before, entry);
      result.applied.push(entry.path);
    } catch (error) { result.skipped.push(entry.path + ' · ' + String(error)); }
  }
  return result;
}
