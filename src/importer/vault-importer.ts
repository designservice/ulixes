import { scanDetails, importIssue, localizedRow, reportCell, reportName, importReport } from './report';
import { importValue, importString } from '../import-properties';
import { applyDatesIfCurrent, dateSnapshot } from '../metadata';
import { App, getFrontMatterInfo, parseYaml, TFile, TFolder } from 'obsidian';
import type { DataWriteOptions } from 'obsidian';
import {
  ASSETS_FOLDER,
  EXPORTS_FOLDER,
  MIGRATION_FOLDER,
  PROP_FAVORITE,
  PROP_GOAL,
  PROP_IMPORT_HASH,
  PROP_IMPORTED_AT,
  PROP_IMPORT_SOURCE,
  PROP_KIND,
  PROP_ORDER,
  PROP_SORT_INDEX,
  PROP_SOURCE_CONTENT_HASH,
  PROP_SOURCE_CREATED_AT,
  PROP_SOURCE_ID,
  PROP_SOURCE_KEYWORDS,
  PROP_SOURCE_MODIFIED_AT,
  PROP_SOURCE_NOTE,
  PROP_SOURCE_NOTES,
  PROP_SOURCE_PATH,
  PROP_TYPE,
  WRITER_TYPE_SHEET,
} from '../constants';
import { BODY_HASH, attachPaths, bodyFingerprint, mediaReference, newIdentity } from '../sheet-model';
import { decideImport, decisionText, sourceIndex, type SourceIndex } from './source-index';
import { WritingRepository } from '../repository';
import type { ImportRunResult, ImportResultRow, ProjectRecord } from '../types';
import {
  createWriterId,
  dirname,
  joinPath,
  relativePath,
  sanitizeName,
  timestampForPath,
} from '../utils';
import type { ImportAsset, ImportCandidate } from './textbundle';
import { findMissingAssetReferences, rewriteAssetReferences } from './asset-links';

const MAX_IMPORTED_STEM_BYTES = 220;
const utf8Encoder = new TextEncoder();

export type ImportTranslator = (chinese: string, english: string) => string;
const chineseOnly: ImportTranslator = (chinese) => chinese;

interface AssetDestination {
  asset: ImportAsset;
  vaultPath: string;
  reference: string;
}

export interface ImportScanIssues {
  warnings?: string[];
  skipped?: string[];
  unlistedStorages?: import('./ulysses-backup').BackupImportPlan['unlistedStorages'];
  groupMap?: Map<string, string>;
  identities?: SourceIndex;
}

export interface RestoreImportedDatesResult {
  scanned: number;
  restored: number;
  skipped: number;
  unchanged: number;
  failed: number;
}

interface ImportTargetPlan {
  rootPath: string;
  reportTarget: string;
  knownHashes: Set<string>;
  groupMap: Map<string, string>;
  defaultGroupPath: string;
  nextOrder: number;
  t: ImportTranslator;
  expectedRelativeGroup(source: string): string;
  decorateProperties(properties: Record<string, unknown>, candidate: ImportCandidate): void;
}

export async function importCandidatesToProject(
  app: App,
  repository: WritingRepository,
  project: ProjectRecord,
  candidates: ImportCandidate[],
  scanIssues: ImportScanIssues = {},
  t: ImportTranslator = chineseOnly,
): Promise<ImportRunResult> {
  const currentProject = (await repository.listProjects()).find((candidate) => (
    candidate.rootPath === project.rootPath
  ));
  if (!currentProject) {
    throw new Error(t(
      '目标项目已被删除、改名或移出项目文件夹。尚未导入任何文件。',
      'The target project was deleted, renamed, or moved outside the current Projects folder. No files were imported.',
    ));
  }
  if (currentProject.archived) {
    throw new Error(t('不能向已归档的项目导入文稿。','Cannot import sheets into an archived project.'));
  }
  const knownHashes = await repository.getImportedHashes(currentProject.rootPath);
  // The destination project is authoritative at write time. Never trust a
  // preview map here: the user may have switched projects while an async
  // duplicate check was finishing.
  const groupMap = planDestinationGroups(currentProject.rootPath, candidates);
  const existingSheets = await repository.listSheets(currentProject.rootPath, true);
  const nextOrder = existingSheets.reduce((maximum, sheet) => Math.max(maximum, sheet.order), 0) + 1000;
  // Every selected source group is planned above. Keep a neutral fallback for
  // defensive callers instead of assuming a fixed group name such as
  // "Chapters"; native backup imports carry the Ulysses main-group name.
  const defaultGroupPath = joinPath(currentProject.rootPath, 'Content');
  return importCandidatesToTarget(app, repository, candidates, scanIssues, {
    rootPath: currentProject.rootPath,
    reportTarget: t('项目：', 'Project: ') + reportName(currentProject.name, t),
    knownHashes,
    groupMap,
    defaultGroupPath,
    nextOrder,
    t,
    expectedRelativeGroup,
    decorateProperties: (properties, candidate) => {
      properties[PROP_TYPE] = WRITER_TYPE_SHEET;
      properties[PROP_KIND] = candidate.kind;
      properties[PROP_FAVORITE] = candidate.favorite ?? false;
      properties[PROP_GOAL] = candidate.goalWords ?? 0;
    },
  });
}

export async function importCandidatesToNotes(
  app: App,
  repository: WritingRepository,
  notesRoot: string,
  candidates: ImportCandidate[],
  scanIssues: ImportScanIssues = {},
  t: ImportTranslator = chineseOnly,
  other=false,
): Promise<ImportRunResult> {
  const state = await readNotesImportState(app, notesRoot);
  // Recompute from the authoritative Notes destination at write time, just as
  // Project imports do. Preview paths are explanatory, never write authority.
  const groupMap = planNotesDestinationGroups(notesRoot, candidates,other);
  return importCandidatesToTarget(app, repository, candidates, scanIssues, {
    rootPath: notesRoot,
    reportTarget: (other?t('其他文件夹 · ','Other Folders · '):t('笔记：', 'Notes: ')) + reportName(notesRoot, t),
    knownHashes: state.hashes,
    groupMap,
    defaultGroupPath: other?notesRoot:joinPath(notesRoot, 'Inbox'),
    nextOrder: state.maxOrder + 1000,
    t,
    expectedRelativeGroup: source=>other && !source?relativePath(notesRoot,notesRoot):expectedNotesRelativeGroup(source),
    // Notes remain ordinary Markdown. In particular, do not add writer-type
    // or writer-kind, which would make them Ulixes Project sheets.
    decorateProperties: () => undefined,
  });
}

async function importCandidatesToTarget(
  app: App,
  repository: WritingRepository,
  candidates: ImportCandidate[],
  scanIssues: ImportScanIssues,
  target: ImportTargetPlan,
): Promise<ImportRunResult> {
  const { t } = target;
  const identities: SourceIndex = scanIssues.identities ?? (candidates.some(c => c.sourceId)
    ? await sourceIndex(app, [target.rootPath]) : new Map<string, never[]>());
  const details = scanDetails(scanIssues.skipped ?? [],scanIssues.warnings ?? [],t,scanIssues.unlistedStorages);
  const rows: ImportResultRow[] = [
    ...details.rows,
    ...details.other.map((detail): ImportResultRow => ({
      sourcePath: t('导入检查', 'Import check'), status: 'warning', detail: importIssue(detail,t),
    })),
  ];
  let nextOrder = target.nextOrder;
  let imported = 0;
  let skipped = scanIssues.skipped?.length ?? 0;
  let warnings = details.other.length;
  let failed = 0;
  const plannedSourceOrders = planSourceOrders(candidates, target.nextOrder, t);
  const reservedOrders = new Set(
    plannedSourceOrders.filter((order): order is number => order !== undefined),
  );

  for (const [candidateIndex, candidate] of candidates.entries()) {
    // Backup package paths identify internal records. Use the sheet title
    // in reports only. The original source remains intact for re-import.
    const sourcePath = /[.]ulysses$/i.test(candidate.sourcePath) ? candidate.title : candidate.sourcePath;
    const decision = await decideImport(app, identities, candidate);
    if (decision.kind !== 'new' && decision.kind !== 'same') {
      skipped += 1;
      warnings += 1;
      rows.push({
        sourcePath, destinationPath: decision.paths.join(' · '),
        status: 'warning', decision: decision.kind,
        detail: decisionText(decision.kind, t) + t('。保留本地文件，未覆盖或创建副本。', '. Local file kept, no duplicate created.'),
      });
      continue;
    }
    if (decision.kind === 'same' || target.knownHashes.has(candidate.hash)) {
      skipped += 1;
      rows.push({
        sourcePath,
        status: 'skipped', decision: 'same', destinationPath: decision.paths[0],
        detail: t(
          '这篇文稿已导入，内容相同。',
          'Already imported with the same content.',
        ),
      });
      continue;
    }

    const createdFiles: TFile[] = [];
    let savingAttachment = false;
    try {
      const groupPath = target.groupMap.get(candidate.groupPath) ?? target.defaultGroupPath;
      await repository.ensureFolder(groupPath);
      const writerId = createWriterId();
      const assetDestinations = planAssets(repository, target.rootPath, groupPath, writerId, candidate.assets);
      const linked = new Set<string>();
      const markdown = rewriteAssetReferences(candidate.markdown, assetDestinations.map((destination) => ({
        originalPath: destination.asset.originalPath,
        reference: destination.reference,
      })), linked);
      const standalone = assetDestinations.filter(({ asset, reference }) =>
        asset.standalone || !linked.has(reference)).map(item => mediaReference(groupPath, item.vaultPath));
      const fingerprint = await bodyFingerprint(ensureTrailingNewline(markdown));
      const destinationPath = repository.uniqueFilePath(joinPath(
        groupPath,
        `${importedMarkdownStem(candidate.title)}.md`,
      ));
      const sourceDates = candidateWriteOptions(candidate);
      // Publish the sheet only once all of its attachments exist.
      for (const destination of assetDestinations) {
        savingAttachment = true;
        await repository.ensureFolder(dirname(destination.vaultPath));
        const assetFile = await app.vault.createBinary(destination.vaultPath, destination.asset.data);
        createdFiles.push(assetFile);
        savingAttachment = false;
      }

      const file = await app.vault.create(
        destinationPath,
        ensureTrailingNewline(markdown),
        sourceDates,
      );
      createdFiles.push(file);

      // Notebook Navigator's manual sort uses a vault-visible `sort_index`.
      // Valid converter orders are shifted above the destination's current
      // maximum as one stable batch. Standard TextBundles keep the legacy
      // +1000 sequence, skipping any values reserved by that shifted batch.
      let order = plannedSourceOrders[candidateIndex];
      if (order === undefined) {
        while (reservedOrders.has(nextOrder)) nextOrder = addSafeOrder(nextOrder, 1000, t);
        order = nextOrder;
        reservedOrders.add(order);
        nextOrder = addSafeOrder(nextOrder, 1000, t);
      }
      await app.fileManager.processFrontMatter(file, (properties: Record<string, unknown>) => {
        Object.assign(properties, newIdentity(writerId));
        attachPaths(properties, standalone);
        properties[BODY_HASH] = fingerprint;
        properties[PROP_ORDER] = order;
        properties[PROP_SORT_INDEX] = order;
        properties[PROP_IMPORT_SOURCE] = candidate.sourcePath;
        properties[PROP_IMPORT_HASH] = candidate.hash;
        properties[PROP_IMPORTED_AT] = new Date().toISOString();
        decorateSourceProperties(properties, candidate);
        target.decorateProperties(properties, candidate);
      }, sourceDates);

      const rowWarnings = candidate.warnings.map((detail) => importIssue(detail, t));
      const mappedGroup = relativePath(target.rootPath, groupPath);
      if (mappedGroup !== target.expectedRelativeGroup(candidate.groupPath)) {
        rowWarnings.push(t(
          `已导入到「${reportName(mappedGroup, t)}」。`,
          `Imported into “${reportName(mappedGroup, t)}”.`,
        ));
      }
      const missingAssets = findMissingAssetReferences(candidate.markdown, candidate.assets.map((asset) => asset.originalPath));
      if (missingAssets.length > 0) {
        rowWarnings.push(t(
          `未在导出包中找到 ${missingAssets.length} 个图片引用。`,
          `${missingAssets.length} image reference${missingAssets.length === 1 ? ' was' : 's were'} not found in the export.`,
        ));
      }

      imported += 1;
      target.knownHashes.add(candidate.hash);
      if (candidate.sourceId) identities.set(candidate.sourceId, [{ file, hash: candidate.hash, body: fingerprint }]);
      // Only describe saved attachments after both file and metadata writes succeed.
      const unlinked = assetDestinations.filter(({ reference }) => !linked.has(reference)).length;
      const count = candidate.assets.length;
      const summary = !count ? t('已导入文稿。', 'Sheet imported.') : t(
        `已导入文稿和 ${count} 个附件${unlinked ? `，其中 ${unlinked} 个未在正文中引用` : ''}。`,
        `Imported the sheet and ${count} attachment${count === 1 ? '' : 's'}${unlinked ? `, including ${unlinked} not linked in the text` : ''}.`,
      );
      if (rowWarnings.length > 0) warnings += 1;
      rows.push({
        sourcePath,
        destinationPath: file.path,
        status: rowWarnings.length > 0 ? 'warning' : 'imported', decision: 'new',
        detail: rowWarnings.length
          ? rowWarnings.join(t('；', '; ')) + (unlinked ? t('', ' ') + summary : '')
          : summary,
      });
    } catch (error) {
      // Once visible in the vault, a created file may already contain a
      // user's edits. Report partial results instead of deleting by reference.
      const retained = createdFiles.map(file => reportName(file.path, t));
      const reason = importIssue(error, t, savingAttachment ? 'attachment' : 'file');
      failed += 1;
      rows.push({
        sourcePath,
        status: 'failed',
        detail: reason + (retained.length ? t(
          ` 已保留文件，请检查：${retained.join('、')}`,
          ` Retained files for review: ${retained.join(', ')}`,
        ) : ''),
      });
    }
  }

  const displayRows = rows.map(row => localizedRow(row, t));
  let reportPath: string | undefined;
  try {
    reportPath = await writeMigrationReport(app, repository, target.rootPath, target.reportTarget, displayRows, {
      imported,
      skipped,
      warnings,
      failed,
    }, t);
  } catch {
    warnings += 1;
    displayRows.push(localizedRow({
      sourcePath: t('导入结果', 'Import Results'),
      status: 'warning',
      detail: t('未能保存导入结果，请核对上方记录。', 'Could not save import results. Review the details above.'),
    }, t));
  }
  return { imported, skipped, warnings, failed, reportPath, rows: displayRows };
}

function planSourceOrders(
  candidates: ImportCandidate[],
  firstAvailableOrder: number,
  t: ImportTranslator = chineseOnly,
): Array<number | undefined> {
  assertPositiveSafeOrder(firstAvailableOrder, t);
  const groups = new Map<number, number[]>();
  for (const [index, candidate] of candidates.entries()) {
    const sourceOrder = candidate.sourceOrder;
    if (!Number.isSafeInteger(sourceOrder) || sourceOrder === undefined || sourceOrder <= 0) continue;
    const indices = groups.get(sourceOrder) ?? [];
    indices.push(index);
    groups.set(sourceOrder, indices);
  }
  const sourceOrders = [...groups.keys()].sort((left, right) => left - right);
  const result: Array<number | undefined> = new Array<number | undefined>(candidates.length).fill(undefined);
  const minimum = sourceOrders[0];
  if (minimum === undefined) return result;
  const existingMaximum = Math.max(0, firstAvailableOrder - 1000);
  const offset = minimum <= existingMaximum ? firstAvailableOrder - minimum : 0;

  let floor = addSafeOrder(minimum, offset, t);
  for (const sourceOrder of sourceOrders) {
    const desired = addSafeOrder(sourceOrder, offset, t);
    let assigned = Math.max(desired, floor);
    for (const index of groups.get(sourceOrder) ?? []) {
      assertPositiveSafeOrder(assigned, t);
      result[index] = assigned;
      assigned = addSafeOrder(assigned, 1, t);
    }
    floor = assigned;
  }
  return result;
}

function addSafeOrder(
  order: number,
  increment: number,
  t: ImportTranslator = chineseOnly,
): number {
  const result = order + increment;
  assertPositiveSafeOrder(result, t);
  return result;
}

function assertPositiveSafeOrder(
  order: number,
  t: ImportTranslator = chineseOnly,
): void {
  if (!Number.isSafeInteger(order) || order <= 0) {
    throw new Error(t(
      '无法确定文稿顺序，已跳过这篇文稿。请重新排序后再试。',
      'Could not determine the sheet order. This sheet was skipped. Reorder the group and try again.',
    ));
  }
}

function importedMarkdownStem(title: string): string {
  // sanitizeName's legacy UTF-16 slice can end on half of a surrogate pair.
  // Strip only lone surrogates so TextEncoder/file APIs never substitute U+FFFD.
  const safeTitle = removeLoneSurrogates(sanitizeName(title, '未命名稿片')) || '未命名稿片';
  if (utf8Encoder.encode(safeTitle).byteLength <= MAX_IMPORTED_STEM_BYTES) return safeTitle;

  let result = '';
  let bytes = 0;
  for (const character of safeTitle) {
    const characterBytes = utf8Encoder.encode(character).byteLength;
    if (bytes + characterBytes > MAX_IMPORTED_STEM_BYTES) break;
    result += character;
    bytes += characterBytes;
  }
  return result.replace(/[. ]+$/g, '') || '未命名稿片';
}

function removeLoneSurrogates(value: string): string {
  let result = '';
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint !== undefined && codePoint >= 0xD800 && codePoint <= 0xDFFF) continue;
    result += character;
  }
  return result;
}

function decorateSourceProperties(
  properties: Record<string, unknown>,
  candidate: ImportCandidate,
): void {
  if (candidate.sourceId !== undefined) properties[PROP_SOURCE_ID] = candidate.sourceId;
  if (candidate.originalSourcePath !== undefined) properties[PROP_SOURCE_PATH] = candidate.originalSourcePath;
  if (candidate.contentHash !== undefined) properties[PROP_SOURCE_CONTENT_HASH] = candidate.contentHash;
  if (candidate.keywords !== undefined) properties[PROP_SOURCE_KEYWORDS] = [...candidate.keywords];
  if (candidate.note !== undefined) properties[PROP_SOURCE_NOTE] = candidate.note;
  if (candidate.notes !== undefined) properties[PROP_SOURCE_NOTES] = [...candidate.notes];
  if (candidate.creationDate !== undefined) properties[PROP_SOURCE_CREATED_AT] = candidate.creationDate;
  if (candidate.modificationDate !== undefined) properties[PROP_SOURCE_MODIFIED_AT] = candidate.modificationDate;
}

export async function getNotesImportedHashes(app: App, notesRoot: string): Promise<Set<string>> {
  return (await readNotesImportState(app, notesRoot)).hashes;
}

/**
 * Repair files imported by releases that stored Ulysses dates in frontmatter
 * but did not apply them to TFile.stat. Content is read and written unchanged;
 * only the documented Obsidian ctime/mtime options are supplied.
 */
export async function restoreImportedFileDates(
  app: App,
  roots: string[],
  allowed: () => boolean = () => true,
  writable: (file: TFile) => boolean = () => true,
): Promise<RestoreImportedDatesResult> {
  const result: RestoreImportedDatesResult = {
    scanned: 0,
    restored: 0,
    skipped: 0,
    unchanged: 0,
    failed: 0,
  };
  const files: TFile[] = [];
  const seenPaths = new Set<string>();
  const visit = (folder: TFolder): void => {
    for (const child of folder.children) {
      if (child instanceof TFolder) {
        visit(child);
      } else if (child instanceof TFile
        && child.extension === 'md'
        && writable(child) && !seenPaths.has(child.path)) {
        seenPaths.add(child.path);
        files.push(child);
      }
    }
  };
  for (const rootPath of [...new Set(roots)]) {
    const root = app.vault.getAbstractFileByPath(rootPath);
    if (root instanceof TFolder) visit(root);
  }

  for (const file of files) {
    if (!allowed()) { result.skipped += files.length - result.scanned; break; }
    result.scanned += 1;
    try {
      const before = dateSnapshot(file);
      const content = await app.vault.read(file);
      const properties = frontmatterFromContent(content);
      const options = sourcePropertyWriteOptions(properties);
      if (!options) {
        result.unchanged += 1;
        continue;
      }
      const ctimeMatches = options.ctime === undefined || Math.abs(file.stat.ctime - options.ctime) < 1000;
      const mtimeMatches = options.mtime === undefined || Math.abs(file.stat.mtime - options.mtime) < 1000;
      if (ctimeMatches && mtimeMatches) {
        result.unchanged += 1;
        continue;
      }
      if (!await applyDatesIfCurrent(app, file, before, content, options, () => allowed() && writable(file))) {
        result.skipped += 1;
        continue;
      }
      result.restored += 1;
    } catch {
      result.failed += 1;
    }
  }
  return result;
}

export function planDestinationGroups(projectRoot: string, candidates: ImportCandidate[]): Map<string, string> {
  const mapping = new Map<string, string>();
  const used = new Map<string, string>();
  // The Extras folder is structural: Ulixes renders it as the Project's reserved
  // zone. A group the author named "Extras" is ordinary content, and since the
  // Main group's children are now promoted to the Project root it can land on
  // exactly that path — so reserve it up front and let the loop below rename the
  // impostor the same way it renames any other collision.
  used.set(foldPath(joinPath(projectRoot, 'Extras')), 'extras');
  for (const candidate of candidates) {
    const source = candidate.groupPath;
    if (mapping.has(source)) continue;
    const plan = sourceGroupPlan(source, candidate.zone);
    const safeSegments = [...plan.safeSegments];
    const baseSegments = [...safeSegments];
    let destination = joinPath(projectRoot, ...plan.destinationPrefix, ...safeSegments);
    let counter = 2;
    while (used.has(foldPath(destination)) && used.get(foldPath(destination)) !== plan.logicalKey) {
      const last = baseSegments[baseSegments.length - 1] ?? '组';
      if (safeSegments.length === 0) safeSegments.push(`${last} ${counter}`);
      else safeSegments[safeSegments.length - 1] = `${last} ${counter}`;
      destination = joinPath(projectRoot, ...plan.destinationPrefix, ...safeSegments);
      counter += 1;
    }
    used.set(foldPath(destination), plan.logicalKey);
    mapping.set(source, destination);
  }
  return mapping;
}

export function planNotesDestinationGroups(notesRoot: string, candidates: ImportCandidate[],other=false): Map<string, string> {
  const mapping = new Map<string, string>();
  const used = new Map<string, string>();
  for (const candidate of candidates) {
    const source = candidate.groupPath;
    if (mapping.has(source)) continue;
    const sourceSegments = sourcePathSegments(source);
    if (other && !sourceSegments.length) {mapping.set(source,notesRoot);continue;}
    if (sourceSegments.length === 0) sourceSegments.push('Inbox');
    const safeSegments = sourceSegments.map(safeGroupSegment);
    const baseSegments = [...safeSegments];
    const logicalKey = sourceSegments.map((segment) => segment.normalize('NFC')).join('/');
    let destination = joinPath(notesRoot, ...safeSegments);
    let counter = 2;
    while (used.has(foldPath(destination)) && used.get(foldPath(destination)) !== logicalKey) {
      const last = baseSegments[baseSegments.length - 1] ?? '组';
      safeSegments[safeSegments.length - 1] = `${last} ${counter}`;
      destination = joinPath(notesRoot, ...safeSegments);
      counter += 1;
    }
    used.set(foldPath(destination), logicalKey);
    mapping.set(source, destination);
  }
  return mapping;
}

interface SourceGroupPlan {
  destinationPrefix: string[];
  sourceSegments: string[];
  safeSegments: string[];
  logicalKey: string;
}

function sourceGroupPlan(source: string, zone?: 'extras' | 'main'): SourceGroupPlan {
  const sourceSegments = sourcePathSegments(source);
  const first = sourceSegments[0]?.normalize('NFC').toLocaleLowerCase('en-US');
  // A scan that already knows the sheet came from the reserved Extras zone says
  // so. Only fall back to reading the name when it does not — otherwise a user
  // group of their own called "Extras", which the Main group now promotes to
  // the Project root, is silently merged into the system folder.
  // A zone-aware scan tags every sheet, so an absent zone means the source had
  // none — a plain folder import, where the name is the only signal available.
  const reserved = zone === 'extras' || (zone === undefined && first === 'extras');
  const destinationPrefix = reserved ? ['Extras'] : [];
  if (reserved && first === 'extras') sourceSegments.shift();
  // An empty source group means the sheet sat directly in the Ulysses Main
  // group, which Ulysses shows at the Project root. Keep it there instead of
  // inventing a "Content" folder that has no counterpart in the source library.
  return {
    destinationPrefix,
    sourceSegments,
    safeSegments: sourceSegments.map(safeGroupSegment),
    logicalKey: [
      ...destinationPrefix.map((segment) => segment.toLocaleLowerCase('en-US')),
      ...sourceSegments.map((segment) => segment.normalize('NFC')),
    ].join('/'),
  };
}

function expectedRelativeGroup(source: string): string {
  const plan = sourceGroupPlan(source);
  return joinPath(...plan.destinationPrefix, ...plan.sourceSegments);
}

function expectedNotesRelativeGroup(source: string): string {
  const sourceSegments = sourcePathSegments(source);
  return sourceSegments.length > 0 ? joinPath(...sourceSegments) : 'Inbox';
}

function sourcePathSegments(source: string): string[] {
  return source
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment && segment !== '.' && segment !== '..');
}

interface NotesImportState {
  hashes: Set<string>;
  maxOrder: number;
}

async function readNotesImportState(app: App, notesRoot: string): Promise<NotesImportState> {
  const root = app.vault.getAbstractFileByPath(notesRoot);
  if (!(root instanceof TFolder)) return { hashes: new Set<string>(), maxOrder: 0 };
  const files: TFile[] = [];
  const visit = (folder: TFolder): void => {
    for (const child of folder.children) {
      if (child instanceof TFolder) visit(child);
      else if (child instanceof TFile && child.extension === 'md') files.push(child);
    }
  };
  visit(root);

  const hashes = new Set<string>();
  let maxOrder = 0;
  for (const file of files) {
    let properties = app.metadataCache.getFileCache(file)?.frontmatter;
    if (!properties) properties = frontmatterFromContent(await app.vault.cachedRead(file));
    const hash = importString(properties, PROP_IMPORT_HASH);
    if (hash !== undefined) hashes.add(hash);
    const order = positiveSafeInteger(properties?.[PROP_SORT_INDEX])
      ?? positiveSafeInteger(properties?.[PROP_ORDER]);
    if (order !== null) maxOrder = Math.max(maxOrder, order);
  }
  return { hashes, maxOrder };
}

function frontmatterFromContent(content: string): Record<string, unknown> | undefined {
  try {
    const info = getFrontMatterInfo(content);
    if (!info.exists) return undefined;
    const parsed: unknown = parseYaml(info.frontmatter);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

function candidateWriteOptions(candidate: ImportCandidate): DataWriteOptions | undefined {
  return sourceDateWriteOptions(candidate.creationDate, candidate.modificationDate);
}

function sourcePropertyWriteOptions(
  properties: Record<string, unknown> | undefined,
): DataWriteOptions | undefined {
  if (!properties) return undefined;
  return sourceDateWriteOptions(
    importValue(properties, PROP_SOURCE_CREATED_AT),
    importValue(properties, PROP_SOURCE_MODIFIED_AT),
  );
}

function sourceDateWriteOptions(
  created: unknown,
  modified: unknown,
): DataWriteOptions | undefined {
  const ctime = sourceTimestamp(created);
  const mtime = sourceTimestamp(modified);
  if (ctime === undefined && mtime === undefined) return undefined;
  return {
    ...(ctime === undefined ? {} : { ctime }),
    ...(mtime === undefined ? {} : { mtime }),
  };
}

function sourceTimestamp(value: unknown): number | undefined {
  if (value instanceof Date) {
    const timestamp = value.getTime();
    return Number.isFinite(timestamp) ? timestamp : undefined;
  }
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const timestamp = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(timestamp) && timestamp >= 0 ? timestamp : undefined;
}

function positiveSafeInteger(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function planAssets(
  repository: WritingRepository,
  projectRoot: string,
  sheetFolder: string,
  writerId: string,
  assets: ImportAsset[],
): AssetDestination[] {
  const root = repository.getAssetsFolder(projectRoot, writerId);
  const used = new Set<string>();
  return assets.map((asset) => {
    const relativeAssetPath = asset.originalPath
      .replace(/^\.\//, '')
      .replace(/^assets\//i, '')
      .split('/')
      .filter((segment) => segment && segment !== '.' && segment !== '..')
      .map((segment) => sanitizeName(segment, '附件'))
      .join('/');
    const basePath = joinPath(root, relativeAssetPath || sanitizeName(asset.name, '附件'));
    let vaultPath = basePath;
    let counter = 2;
    while (used.has(foldPath(vaultPath))) {
      const folder = dirname(basePath);
      const name = basePath.slice(folder ? folder.length + 1 : 0);
      const dot = name.lastIndexOf('.');
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const suffix = dot > 0 ? name.slice(dot) : '';
      vaultPath = joinPath(folder, `${stem} ${counter}${suffix}`);
      counter += 1;
    }
    used.add(foldPath(vaultPath));
    return {
      asset,
      vaultPath,
      // Never percent-encode the reference: Obsidian treats wikilink paths and
      // angle-bracketed destinations literally, so an encoded name points at a
      // file that does not exist. wrapBareDestination() angle-wraps any bare
      // destination that needs it.
      reference: relativePath(sheetFolder, vaultPath),
    };
  });
}

async function writeMigrationReport(
  app: App,
  repository: WritingRepository,
  targetRoot: string,
  targetLabel: string,
  rows: ImportResultRow[],
  totals: { imported: number; skipped: number; warnings: number; failed: number },
  t: ImportTranslator = chineseOnly,
): Promise<string> {
  const folder = joinPath(targetRoot, MIGRATION_FOLDER);
  await repository.ensureFolder(folder);
  const path = repository.uniqueFilePath(joinPath(folder, `import-report-${timestampForPath()}.md`));
  const body = importReport(rows, totals, [
    t('- 目标：', '- Destination: ') + reportCell(targetLabel),
  ], t);
  const file = await app.vault.create(path, body);
  return file.path;
}

function ensureTrailingNewline(value: string): string {
  return value.endsWith('\n') ? value : `${value}\n`;
}

function safeGroupSegment(segment: string): string {
  const safe = sanitizeName(segment, '分组');
  const reserved = new Set([ASSETS_FOLDER, EXPORTS_FOLDER, MIGRATION_FOLDER].map((value) => value.toLocaleLowerCase('en-US')));
  return reserved.has(safe.toLocaleLowerCase('en-US')) ? `${safe} imported` : safe;
}

function foldPath(path: string): string {
  return path.normalize('NFC').toLocaleLowerCase('en-US');
}
