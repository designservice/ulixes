import { isObjectRecord } from './record';
import { type App, TFile, TFolder } from 'obsidian';
import { libraryEntries } from './library-index';
import { PROJECT_FILE } from './constants';
import type { UpgradeResult, UpgradeScope } from './importer/library-upgrade';
import type { WritingRepository } from './repository';
import { propertiesOf, sha256Text } from './sheet-model';
import { contentName, destination, dirty, legacyName, localSheetId, nameKey, temporaryName } from './sheet-naming';
import { dirname, isWithinPath, joinPath } from './utils';

export interface NameChange {
  from: string;
  to: string;
  id: string;
  before: string;
}
export interface NamePlan {
  scope: UpgradeScope;
  changes: NameChange[];
  skipped: string[];
  restoring?: string;
}

const excluded = new Set(['_assets', '_exports', '_migration', '_ulixes import', '_odyssey import', '_canvas', '_bases',
  'trash', '_trash', 'archive', 'templates']);
const backupDir = (scope: UpgradeScope) => joinPath(scope.notes, '_migration', 'sheet-names');
const backupName = /^names-\d{13}-([a-f0-9]{64})\.json$/;

function inLibrary(path: string, scope: UpgradeScope): boolean {
  return [scope.notes, scope.projects].some(root => root && isWithinPath(path, root))
    && !path.includes('\\') && !path.split('/').some(part =>
      !part || part.startsWith('.') || excluded.has(part.toLowerCase()));
}

export function nameBackups(app: App, scope: UpgradeScope): TFile[] {
  const directory = backupDir(scope);
  const folder = app.vault.getAbstractFileByPath(directory);
  if (!(folder instanceof TFolder)) return [];
  return folder.children.filter((file): file is TFile =>
    file instanceof TFile && dirname(file.path) === directory && backupName.test(file.name))
    .sort((a, b) => b.name.localeCompare(a.name));
}

export async function previewNames(app: App, scope: UpgradeScope): Promise<NamePlan> {
  const plan: NamePlan = { scope, changes: [], skipped: [] };
  const reserved = new Set<string>();
  const files: TFile[] = [];
  const skip = (folder: TFolder) => !inLibrary(folder.path, scope);
  for (const file of libraryEntries(app.vault, [scope.notes, scope.projects], skip)) {
    if (file instanceof TFile && legacyName.test(file.name) && inLibrary(file.path, scope)) files.push(file);
  }
  files.sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }));
  for (const file of files) {
    const from = file.path;
    try {
      const before = await app.vault.read(file);
      const id = localSheetId(propertiesOf(before));
      if (id && file.path === from && !dirty(app, file, before)) {
        const name = contentName(before) ?? temporaryName(new Date(file.stat.ctime));
        const to = destination(app, file, name, reserved);
        plan.changes.push({ from, to, id, before });
        continue;
      }
    } catch { /* Exclude syncing or malformed files. */ }
    plan.skipped.push(from);
  }
  return plan;
}

async function readBackup(app: App, scope: UpgradeScope, file: TFile): Promise<NameChange[]> {
  const hash = backupName.exec(file.name)?.[1];
  if (!hash || dirname(file.path) !== backupDir(scope)) throw new Error('Invalid name backup path');
  const raw = await app.vault.read(file);
  if (await sha256Text(raw) !== hash) throw new Error('Name backup checksum mismatch');
  const saved: unknown = JSON.parse(raw);
  if (!isObjectRecord(saved) || !isObjectRecord(saved.scope) || saved.format !== 'odyssey-sheet-names-v1' || !Array.isArray(saved.changes)
    || saved.scope?.notes !== scope.notes || saved.scope?.projects !== scope.projects) {
    throw new Error('Name backup does not match this library');
  }
  const changes: NameChange[] = [];
  for (const row of saved.changes as unknown[]) {
    if (!isObjectRecord(row)) throw new Error('Invalid entry in name backup');
    const {from, to, id, before} = row;
    if (typeof from !== 'string' || typeof to !== 'string' || typeof id !== 'string' || typeof before !== 'string') {
      throw new Error('Invalid entry in name backup');
    }
    if (!inLibrary(from, scope) || !inLibrary(to, scope) || dirname(from) !== dirname(to)
      || !legacyName.test(from.split('/').pop()!) || !to.endsWith('.md')
      || to.split('/').pop() === PROJECT_FILE || !id || localSheetId(propertiesOf(before)) !== id) {
      throw new Error('Invalid entry in name backup');
    }
    changes.push({from,to,id,before});
  }
  return changes;
}

// Rollback only renames. It never replaces a newer draft with backup content.
export async function previewNameRestore(app: App, scope: UpgradeScope, file: TFile): Promise<NamePlan> {
  const saved = await readBackup(app, scope, file);
  const plan: NamePlan = { scope, changes: [], skipped: [], restoring: file.path };
  for (const entry of saved) {
    const source = app.vault.getAbstractFileByPath(entry.to);
    if (!(source instanceof TFile) || app.vault.getAbstractFileByPath(entry.from)) {
      plan.skipped.push(entry.to);
      continue;
    }
    try {
      const before = await app.vault.read(source);
      if (localSheetId(propertiesOf(before)) === entry.id && !dirty(app, source, before)) {
        plan.changes.push({ from: entry.to, to: entry.from, before, id: entry.id });
        continue;
      }
    } catch { /* Leave unavailable files alone. */ }
    plan.skipped.push(entry.to);
  }
  return plan;
}

export async function applyNames(app: App, repository: WritingRepository, plan: NamePlan): Promise<UpgradeResult> {
  const result: UpgradeResult = { applied: [], skipped: [...plan.skipped], backup: plan.restoring ?? '' };
  if (!plan.changes.length) return result;
  const scope = plan.scope;
  if (!plan.restoring) {
    const dir = backupDir(scope);
    await repository.ensureFolder(dir);
    const json = JSON.stringify({ format: 'odyssey-sheet-names-v1', scope, changes: plan.changes });
    result.backup = joinPath(dir, 'names-' + Date.now() + '-' + await sha256Text(json) + '.json');
    const file = await app.vault.create(result.backup, json);
    await readBackup(app, scope, file);
  } else {
    const backup = app.vault.getAbstractFileByPath(plan.restoring);
    if (!(backup instanceof TFile)) throw new Error('Name backup unavailable');
    const originals = await readBackup(app, scope, backup);
    if (!plan.changes.every(c => originals.some(e => e.from === c.to && e.to === c.from && e.id === c.id))) {
      throw new Error('Restore plan no longer matches the backup');
    }
  }
  for (const { from, to, before, id } of plan.changes) {
    try {
      const file = app.vault.getAbstractFileByPath(from);
      if (file instanceof TFile && await app.vault.read(file) === before && file.path === from
        && app.vault.getAbstractFileByPath(from) === file
        && localSheetId(propertiesOf(before)) === id && !dirty(app, file, before)
        && !app.vault.getAbstractFileByPath(to) && !file.parent?.children.some(child => nameKey(child.path) === nameKey(to))) {
        await app.fileManager.renameFile(file, to);
        result.applied.push(to);
        continue;
      }
    } catch { /* The report includes any partial failures. */ }
    result.skipped.push(from);
  }
  return result;
}
