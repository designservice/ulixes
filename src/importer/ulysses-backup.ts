import { BlobReader, Entry, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { XMLParser } from 'fast-xml-parser';
import type { ImportAsset, ImportCandidate, ImportSource } from './textbundle';

export interface BackupProjectImportPlan {
  name: string;
  goalWords: number;
  sourceId?: string;
  candidates: ImportCandidate[];
}

export interface BackupGroupAppearance {
  scope: 'notes' | 'project';
  groupPath: string;
  ulyssesIconName: string;
  projectName?: string;
}

export interface BackupImportPlan {
  notes: ImportCandidate[];
  projects: BackupProjectImportPlan[];
  groupAppearances: BackupGroupAppearance[];
  warnings: string[];
  skipped: string[];
  unlistedStorages?: {path:string; name:string; packages:number}[];
  source: {
    rootPath: string;
    orderedStorages: string[];
    isManualBackup: boolean;
    timestamp?: string;
    version?: number;
  };
  safety: {
    sourceReadOnly: true;
    activeLibraryRead: false;
  };
}

export interface BackupScanLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxReadBytes: number;
}

export interface BackupScanOptions {
  limits?: Partial<BackupScanLimits>;
  signal?: AbortSignal;
}

interface BackupEntry {
  path: string;
  size: number;
  read(): Promise<ArrayBuffer>;
}

interface StorageEntry {
  path: string;
  folderName: string;
  info: PlistRecord;
}

interface ScanState {
  entries: EntryIndex;
  warnings: string[];
  skipped: string[];
  notesOrder: number;
  projectOrders: Map<string, number>;
  groupAppearances: BackupGroupAppearance[];
  signal?: AbortSignal;
}

interface GroupContext {
  state: ScanState;
  destination: ImportCandidate[];
  groupPath: string;
  projectName?: string;
  /** The Ulysses Main group: scanned for its children, never rendered itself. */
  transparent?: boolean;
  /** Source zone, propagated to every sheet scanned beneath it. */
  zone?: 'extras' | 'main';
}

interface ParsedContent {
  markdown: string;
  material: boolean;
  keywords: string[];
  goalWords: number;
  notes: string[];
  fileAttachments: string[];
  mediaReferences: Array<{ kind: string; identifier: string; title: string }>;
}

interface PlannedAsset {
  asset: ImportAsset;
  referenceIds: string[];
}

type PlistValue = string | number | boolean | Date | Uint8Array | PlistValue[] | PlistRecord | null;
type PlistRecord = { [key: string]: PlistValue };
type OrderedNode = Record<string, unknown>;

const DEFAULT_LIMITS: BackupScanLimits = {
  maxEntries: 100_000,
  maxEntryBytes: 512 * 1024 * 1024,
  maxReadBytes: 2 * 1024 * 1024 * 1024,
};
const GROUP_SUFFIX = /-(?:ulgroup|ultrash)$/i;
const TICK = String.fromCharCode(96);
const textDecoder = new TextDecoder('utf-8', { fatal: false });
const textEncoder = new TextEncoder();
const orderedXmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: {
    enabled: true,
    maxEntitySize: 1024 * 1024,
    maxExpansionDepth: 20,
    maxTotalExpansions: 100_000,
    maxExpandedLength: 16 * 1024 * 1024,
    maxEntityCount: 1000,
  },
});

/**
 * Scan a folder selected with an `<input webkitdirectory>` element. Files are
 * read lazily, and neither the selected backup nor the active Ulysses library
 * is ever modified.
 */
export async function scanUlyssesBackupFiles(
  files: File[],
  options: BackupScanOptions = {},
): Promise<BackupImportPlan> {
  return scanBackupEntries(files.map((file) => ({
    path: file.webkitRelativePath || file.name,
    size: file.size,
    read: () => file.arrayBuffer(),
  })), options);
}

/** Scan already materialized browser sources, primarily for UI adapters/tests. */
export async function scanUlyssesBackupSources(
  sources: ImportSource[],
  options: BackupScanOptions = {},
): Promise<BackupImportPlan> {
  return scanBackupEntries(sources.map((source) => ({
    path: source.relativePath || source.name,
    size: source.data.byteLength,
    read: async () => source.data,
  })), options);
}

/**
 * Scan a ZIP containing one unpacked `.ulbackup` directory. A native macOS
 * `.ulbackup` package is a directory, so users either select that directory or
 * ZIP it first. The archive is expanded in memory under explicit safety caps.
 */
export async function scanUlyssesBackupArchive(
  archive: Blob,
  options: BackupScanOptions = {},
): Promise<BackupImportPlan> {
  const limits = mergeLimits(options.limits);
  const reader = new ZipReader(new BlobReader(archive), {
    useWebWorkers: false,
    filenameEncoding: 'utf-8',
  });
  try {
    const zipEntries = await reader.getEntries();
    if (zipEntries.length > limits.maxEntries) {
      throw new Error(`Library backup archive has more than ${limits.maxEntries} entries.`);
    }
    let totalBytes = 0;
    const entries: BackupEntry[] = [];
    for (const entry of zipEntries) {
      throwIfAborted(options.signal);
      if (entry.directory || !entry.getData || isIgnoredPath(entry.filename)) continue;
      const path = normalizeSafePath(entry.filename);
      if (!path) throw new Error(`Unsafe path in library backup archive: ${entry.filename}`);
      if (entry.uncompressedSize > limits.maxEntryBytes) {
        throw new Error(`Library backup entry exceeds the safety limit: ${path}`);
      }
      if (entry.uncompressedSize > 10 * 1024 * 1024
        && entry.compressedSize > 0
        && entry.uncompressedSize / entry.compressedSize > 500) {
        throw new Error(`Suspicious compression ratio in library backup entry: ${path}`);
      }
      totalBytes += entry.uncompressedSize;
      if (totalBytes > limits.maxReadBytes) {
        throw new Error('The expanded library backup exceeds the configured memory safety limit.');
      }
      const readable = entry as Entry & { getData: NonNullable<Entry['getData']> };
      let cached: Promise<ArrayBuffer> | undefined;
      entries.push({
        path,
        size: entry.uncompressedSize,
        read: () => {
          cached ??= readable.getData(new Uint8ArrayWriter(), { signal: options.signal }).then((bytes) => (
            bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
              ? bytes.buffer as ArrayBuffer
              : bytes.slice().buffer
          ));
          return cached;
        },
      });
    }
    return await scanBackupEntries(entries, options);
  } finally {
    await reader.close();
  }
}

/** Parse either an XML or Apple binary property list without native commands. */
export function parseUlyssesPlist(data: ArrayBuffer): PlistValue {
  const bytes = new Uint8Array(data);
  if (startsWithAscii(bytes, 'bplist00')) return parseBinaryPlist(bytes);
  const source = textDecoder.decode(bytes).replace(/^\uFEFF/, '');
  if (!source.includes('<plist')) throw new Error('Unsupported property-list format.');
  const document = orderedXmlParser.parse(source) as OrderedNode[];
  const plist = findNode(document, 'plist');
  if (!plist) throw new Error('XML property list has no plist root.');
  const valueNode = childrenOf(plist, 'plist').find((node) => Boolean(tagName(node)));
  if (!valueNode) throw new Error('XML property list is empty.');
  return parseXmlPlistNode(valueNode);
}

async function scanBackupEntries(
  rawEntries: BackupEntry[],
  options: BackupScanOptions,
): Promise<BackupImportPlan> {
  const limits = mergeLimits(options.limits);
  if (rawEntries.length > limits.maxEntries) {
    throw new Error(`The selected library backup has more than ${limits.maxEntries} files.`);
  }
  let totalReadBytes = 0;
  const normalized: BackupEntry[] = [];
  for (const raw of rawEntries) {
    throwIfAborted(options.signal);
    if (isIgnoredPath(raw.path)) continue;
    const path = normalizeSafePath(raw.path);
    if (!path) throw new Error(`Unsafe path in selected library backup: ${raw.path}`);
    if (raw.size > limits.maxEntryBytes) throw new Error(`Library backup file exceeds the safety limit: ${path}`);
    let cached: Promise<ArrayBuffer> | undefined;
    normalized.push({
      path,
      size: raw.size,
      read: () => {
        cached ??= raw.read().then((value) => {
          totalReadBytes += value.byteLength;
          if (totalReadBytes > limits.maxReadBytes) {
            throw new Error('The library backup exceeds the configured read-memory safety limit.');
          }
          return value;
        });
        return cached;
      },
    });
  }

  const entries = new EntryIndex(normalized);
  const root = await locateBackupRoot(entries);
  const rootInfo = requireRecord(parseUlyssesPlist(await root.info.read()), root.info.path);
  const orderedStorages = stringArray(rootInfo.orderedStorages);
  if (orderedStorages.length === 0) {
    throw new Error('The backup root Info.plist has no orderedStorages.');
  }
  const state: ScanState = {
    entries,
    warnings: [],
    skipped: [],
    notesOrder: 1000,
    projectOrders: new Map(),
    groupAppearances: [],
    signal: options.signal,
  };
  const storages = await discoverStorages(entries, root.path, state);
  const selected = new Set<string>();
  const notes: ImportCandidate[] = [];
  const projects: BackupProjectImportPlan[] = [];

  for (const reference of orderedStorages) {
    throwIfAborted(options.signal);
    const storage = resolveStorage(reference, storages, selected);
    if (!storage) throw new Error(`orderedStorages entry could not be resolved: ${reference}`);
    selected.add(storage.path.toLowerCase());
    const type = stringValue(storage.info.storageType).toLowerCase();
    if (type === 'ubiquitousproject') {
      projects.push(await scanProjectStorage(storage, reference, state));
    } else {
      await scanNotesStorage(storage, notes, state);
    }
  }

  // Count package entries without opening excluded documents or attachments.
  const unlisted = new Map<string, {path:string; name:string; packages:number}>();
  for (const storage of storages) {
    if (selected.has(storage.path.toLowerCase())) continue;
    unlisted.set(storage.folderName,{path:storage.path,name:storage.folderName,packages:0});
    state.skipped.push(storage.path);
    state.warnings.push(`Storage was not listed in root orderedStorages and was not read: ${storage.path}`);
  }

  if (unlisted.size) {
    const prefix = root.path ? root.path+'/' : '';
    for (const {path} of normalized) {
      if (!path.startsWith(prefix) || !/[.]ulysses\/Content[.]xml$/iu.test(path)) continue;
      const storage = unlisted.get(path.slice(prefix.length,path.indexOf('/',prefix.length)));
      if (storage) storage.packages++;
    }
  }
  return {
    notes,
    projects,
    unlistedStorages: [...unlisted.values()],
    groupAppearances: state.groupAppearances,
    warnings: uniqueStrings(state.warnings),
    skipped: uniqueStrings(state.skipped),
    source: {
      rootPath: root.path,
      orderedStorages,
      isManualBackup: rootInfo.isManualBackup === true,
      ...(stringValue(rootInfo.timestamp) ? { timestamp: stringValue(rootInfo.timestamp) } : {}),
      ...(typeof rootInfo.version === 'number' ? { version: rootInfo.version } : {}),
    },
    safety: { sourceReadOnly: true, activeLibraryRead: false },
  };
}

async function locateBackupRoot(entries: EntryIndex): Promise<{ path: string; info: BackupEntry }> {
  const candidates: Array<{ path: string; info: BackupEntry }> = [];
  for (const entry of entries.filesNamed('Info.plist')) {
    try {
      const value = parseUlyssesPlist(await entry.read());
      if (isRecord(value) && stringArray(value.orderedStorages).length > 0) {
        candidates.push({ path: parentPath(entry.path), info: entry });
      }
    } catch {
      // Storage plists and unrelated plist files are not backup-root manifests.
    }
  }
  if (candidates.length !== 1) {
    throw new Error(`Expected one .ulbackup root Info.plist; found ${candidates.length}.`);
  }
  return candidates[0]!;
}

async function discoverStorages(entries: EntryIndex, root: string, state: ScanState): Promise<StorageEntry[]> {
  const result: StorageEntry[] = [];
  const prefix = root ? `${root}/` : '';
  for (const entry of entries.filesNamed('Info.plist')) {
    if (!entry.path.startsWith(prefix)) continue;
    const relative = entry.path.slice(prefix.length);
    const parts = relative.split('/');
    if (parts.length !== 2 || parts[1] !== 'Info.plist') continue;
    try {
      const info = requireRecord(parseUlyssesPlist(await entry.read()), entry.path);
      if (!stringValue(info.storageType)) continue;
      result.push({ path: joinPath(root, parts[0]!), folderName: parts[0]!, info });
    } catch (error) {
      state.warnings.push(`Could not parse storage metadata ${entry.path}: ${errorMessage(error)}`);
    }
  }
  return result;
}

function resolveStorage(reference: string, storages: StorageEntry[], selected: Set<string>): StorageEntry | null {
  const matches = storages.filter((storage) => {
    if (selected.has(storage.path.toLowerCase())) return false;
    const identifier = stringValue(storage.info.storageIdentifier);
    return identifier === reference
      || storage.folderName === reference
      || storage.folderName === `${reference}.ulstoragebackup`
      || stripExtension(storage.folderName) === reference;
  });
  if (matches.length > 1) throw new Error(`orderedStorages entry is ambiguous: ${reference}`);
  return matches[0] ?? null;
}

async function scanNotesStorage(
  storage: StorageEntry,
  destination: ImportCandidate[],
  state: ScanState,
): Promise<void> {
  const content = joinPath(storage.path, 'Content');
  const groups = state.entries.findDirectPackage(content, 'Groups-ulgroup');
  const unfiled = state.entries.findDirectPackage(content, 'Unfiled-ulgroup');
  const trash = state.entries.findDirectPackage(content, 'Trash-ultrash');

  if (groups) {
    await scanGroup(groups, {
      state,
      destination,
      groupPath: 'Groups',
    }, true);
  } else {
    state.warnings.push(`Notes storage has no Groups-ulgroup: ${storage.path}`);
  }
  if (unfiled) {
    await scanGroup(unfiled, { state, destination, groupPath: 'Unfiled' }, false);
  }
  if (trash) {
    await scanGroup(trash, { state, destination, groupPath: 'Trash' }, false);
  }
}

async function scanProjectStorage(
  storage: StorageEntry,
  reference: string,
  state: ScanState,
): Promise<BackupProjectImportPlan> {
  const content = joinPath(storage.path, 'Content');
  const projectInfo = await readOptionalPlist(state.entries.get(joinPath(content, 'Info.ulgroup')), state);
  const projectName = sanitizePathSegment(stringValue(projectInfo.displayName) || reference || 'Untitled Project');
  recordGroupAppearance(state, {
    scope: 'project',
    projectName,
    groupPath: '',
  }, projectInfo);
  const plan: BackupProjectImportPlan = {
    name: projectName,
    goalWords: extractWordGoal(projectInfo),
    sourceId: stringValue(storage.info.storageIdentifier) || reference,
    candidates: [],
  };
  state.projectOrders.set(projectName, 1000);

  const main = state.entries.findDirectPackage(content, 'Main-ulgroup');
  const extras = state.entries.findDirectPackage(content, 'Extras-ulgroup');
  const templates = state.entries.findDirectPackage(content, 'Templates-ulgroup');
  const trash = state.entries.findDirectPackage(content, 'Trash-ultrash');
  const pending = state.entries.findDirectPackage(content, 'Imported-ulgroup');
  const recognized = new Set([main, extras, templates, trash, pending].filter(Boolean).map((value) => value!.toLowerCase()));

  if (main) {
    const metadata = await readGroupMetadata(main, state);
    // Ulysses does not render the Main group as a level of its own: its child
    // groups are the Project's top-level groups and its loose sheets sit in the
    // Project root. Importing its display name (often "Chapters") as a real
    // folder buried every custom group one level too deep.
    await scanGroupWithMetadata(main, metadata, {
      state,
      destination: plan.candidates,
      groupPath: '',
      projectName,
      transparent: true,
      zone: 'main',
    }, true);
  }
  if (extras) {
    const metadata = await readGroupMetadata(extras, state);
    const name = sanitizePathSegment(stringValue(metadata.displayName) || 'Extras');
    await scanGroupWithMetadata(extras, metadata, {
      state,
      destination: plan.candidates,
      groupPath: name,
      projectName,
      zone: 'extras',
    }, true);
  }
  if (templates) await scanGroup(templates, { state, destination: plan.candidates, groupPath: 'Extras/Templates', projectName, zone: 'extras' }, false);
  if (trash) await scanGroup(trash, { state, destination: plan.candidates, groupPath: 'Extras/Trash', projectName, zone: 'extras' }, false);
  if (pending) await scanGroup(pending, { state, destination: plan.candidates, groupPath: 'Extras/Pending', projectName, zone: 'extras' }, false);

  for (const child of state.entries.directGroupPackages(content)) {
    if (recognized.has(child.toLowerCase())) continue;
    const metadata = await readGroupMetadata(child, state);
    const name = sanitizePathSegment(stringValue(metadata.displayName) || stripGroupSuffix(baseName(child)));
    state.warnings.push(`Unrecognized Project root group was preserved under Extras: ${child}`);
    await scanGroupWithMetadata(child, metadata, {
      state,
      destination: plan.candidates,
      groupPath: joinPath('Extras', name),
      projectName,
      zone: 'extras',
    }, true);
  }
  return plan;
}

async function scanGroup(
  packagePath: string,
  context: GroupContext,
  includeChildren: boolean,
): Promise<void> {
  const metadata = await readGroupMetadata(packagePath, context.state);
  await scanGroupWithMetadata(packagePath, metadata, context, includeChildren);
}

async function scanGroupWithMetadata(
  packagePath: string,
  metadata: PlistRecord,
  context: GroupContext,
  includeChildren: boolean,
): Promise<void> {
  // The transparent Main group has no row of its own, so it must not claim the
  // Project root's appearance — doing so replaced the Project's own icon with
  // the Main group's.
  if (!context.transparent) {
    recordGroupAppearance(context.state, {
      scope: context.projectName ? 'project' : 'notes',
      ...(context.projectName ? { projectName: context.projectName } : {}),
      groupPath: context.groupPath,
      ...(context.zone ? { zone: context.zone } : {}),
    ...(context.zone ? { zone: context.zone } : {}),
    }, metadata);
  }
  await scanGroupSheets(packagePath, metadata, context);
  if (!includeChildren) return;
  const children = orderedChildGroups(packagePath, metadata, context.state);
  for (const child of children) {
    const childMetadata = await readGroupMetadata(child, context.state);
    const rawName = stringValue(childMetadata.displayName) || stripGroupSuffix(baseName(child));
    await scanGroupWithMetadata(child, childMetadata, {
      ...context,
      transparent: false,
      groupPath: joinPath(context.groupPath, sanitizePathSegment(rawName)),
    }, true);
  }
}

function recordGroupAppearance(
  state: ScanState,
  destination: Omit<BackupGroupAppearance, 'ulyssesIconName'>,
  metadata: PlistRecord,
): void {
  const ulyssesIconName = stringValue(metadata.userIconName).trim();
  if (!ulyssesIconName) return;
  const key = `${destination.scope}:${destination.projectName ?? ''}:${destination.groupPath}`;
  const existingIndex = state.groupAppearances.findIndex((appearance) => (
    `${appearance.scope}:${appearance.projectName ?? ''}:${appearance.groupPath}` === key
  ));
  const appearance: BackupGroupAppearance = { ...destination, ulyssesIconName };
  if (existingIndex >= 0) state.groupAppearances.splice(existingIndex, 1, appearance);
  else state.groupAppearances.push(appearance);
}

async function scanGroupSheets(
  packagePath: string,
  metadata: PlistRecord,
  context: GroupContext,
): Promise<void> {
  const directSheets = context.state.entries.directPackages(packagePath, (name) => name.toLowerCase().endsWith('.ulysses'));
  const byName = new Map(directSheets.map((path) => [baseName(path).toLowerCase(), path]));
  const ordered: string[] = [];
  const used = new Set<string>();
  for (const cluster of normalizeClusters(metadata.sheetClusters)) {
    for (const reference of cluster) {
      const direct = directReference(reference);
      const path = direct ? byName.get(direct.toLowerCase()) : undefined;
      if (!path) {
        context.state.warnings.push(`sheetClusters references a missing or unsafe sheet: ${packagePath}/${reference}`);
        continue;
      }
      if (!used.has(path.toLowerCase())) ordered.push(path);
      used.add(path.toLowerCase());
    }
  }
  for (const path of directSheets.sort(comparePath)) {
    if (used.has(path.toLowerCase())) continue;
    context.state.warnings.push(`Sheet was not listed in sheetClusters and was appended safely: ${path}`);
    ordered.push(path);
  }
  for (const sheet of ordered) {
    throwIfAborted(context.state.signal);
    const candidate = await scanSheet(sheet, context);
    if (candidate) context.destination.push(candidate);
  }
}

async function scanSheet(sheetPath: string, context: GroupContext): Promise<ImportCandidate | null> {
  const { state } = context;
  const contentEntry = state.entries.get(joinPath(sheetPath, 'Content.xml'));
  if (!contentEntry) {
    state.skipped.push(sheetPath);
    state.warnings.push(`Sheet package has no Content.xml and was skipped: ${sheetPath}`);
    return null;
  }
  const contentData = await contentEntry.read();
  const warnings: string[] = [];
  let parsed: ParsedContent;
  try {
    parsed = parseContentXml(textDecoder.decode(contentData), warnings);
  } catch (error) {
    state.skipped.push(sheetPath);
    state.warnings.push(`Content.xml could not be parsed: ${sheetPath}: ${errorMessage(error)}`);
    return null;
  }
  const metadataEntry = state.entries.get(joinPath(sheetPath, 'Metadata.plist'));
  const metadata = await readOptionalPlist(metadataEntry, state);
  const media = state.entries.filesUnder(joinPath(sheetPath, 'Media'));
  const assets = await allocateAssets(media);
  const plannedAssets = matchAssetReferences(assets, parsed.mediaReferences, parsed.fileAttachments, warnings);
  const rendered = new Set<PlannedAsset>();
  const markdown = renderMediaReferences(parsed.markdown, plannedAssets, warnings, rendered);
  // Content.xml supplies attachment membership separately from prose. Keep
  // unplaced files in Media, including unreferenced files from older backups.
  for (const item of plannedAssets) item.asset.standalone = !rendered.has(item);
  const title = extractTitle(markdown);
  const sourceId = stripExtension(baseName(sheetPath));
  const hash = await sheetHash(
    sourceId,
    joinPath(sheetPath, 'Media'),
    contentData,
    metadataEntry,
    media,
  );
  const order = nextOrder(context);
  const created = metadataCreationDate(metadata);
  const modified = metadataDate(metadata.lastEditingDate);
  return {
    title,
    sourcePath: sheetPath,
    originalSourcePath: sheetPath,
    sourceId,
    contentHash: hash,
    groupPath: context.groupPath,
    ...(context.zone ? { zone: context.zone } : {}),
    markdown,
    assets: plannedAssets.map((asset) => asset.asset),
    kind: parsed.material ? 'material' : 'draft',
    order,
    sourceOrder: order,
    goalWords: parsed.goalWords,
    keywords: parsed.keywords,
    note: parsed.notes.join('\n\n'),
    notes: parsed.notes,
    ...(created ? { creationDate: created } : {}),
    ...(modified ? { modificationDate: modified } : {}),
    hash,
    warnings,
  };
}

function nextOrder(context: GroupContext): number {
  if (!context.projectName) {
    const value = context.state.notesOrder;
    context.state.notesOrder += 1000;
    return value;
  }
  const value = context.state.projectOrders.get(context.projectName) ?? 1000;
  context.state.projectOrders.set(context.projectName, value + 1000);
  return value;
}

async function allocateAssets(entries: BackupEntry[]): Promise<ImportAsset[]> {
  const used = new Set<string>();
  const result: ImportAsset[] = [];
  for (const entry of [...entries].sort((left, right) => comparePath(left.path, right.path))) {
    let name = sanitizeFileName(baseName(entry.path), 'attachment');
    const extension = extensionOf(name);
    const stem = extension ? name.slice(0, -(extension.length + 1)) : name;
    let counter = 2;
    while (used.has(name.toLowerCase())) {
      name = `${stem} ${counter}${extension ? `.${extension}` : ''}`;
      counter += 1;
    }
    used.add(name.toLowerCase());
    result.push({ name, originalPath: `assets/${name}`, data: await entry.read() });
  }
  return result;
}

function matchAssetReferences(
  assets: ImportAsset[],
  mediaReferences: ParsedContent['mediaReferences'],
  fileAttachments: string[],
  warnings: string[],
): PlannedAsset[] {
  const identifiers = uniqueStrings([
    ...mediaReferences.map((item) => item.identifier),
    ...fileAttachments,
  ].filter(Boolean));
  const planned = assets.map((asset) => ({
    asset,
    referenceIds: identifiers.filter((identifier) => mediaNameMatches(asset.name, identifier)),
  }));
  for (const identifier of identifiers) {
    if (!planned.some((asset) => asset.referenceIds.includes(identifier))) {
      warnings.push(`Attachment or media UUID has no matching Media file: ${identifier}`);
    }
  }
  return planned;
}

function renderMediaReferences(markdown: string, assets: PlannedAsset[], warnings: string[], rendered: Set<PlannedAsset>): string {
  return markdown.replace(/@@ULYSSES_MEDIA:(image|video):([^:]*):([^@]*)@@/g, (_match: string, kind: string, identifier: string, encodedTitle: string) => {
    const title = decodeURIComponent(encodedTitle || '');
    if (!identifier) return title ? `[${title}]` : '';
    const asset = assets.find((candidate) => candidate.referenceIds.includes(identifier));
    if (!asset) {
      warnings.push(`Media reference has no matching Media file: ${identifier}`);
      return title ? `[${title}]` : '';
    }
    rendered.add(asset);
    const alt = title.replace(/\]/g, '\\]');
    return kind === 'image'
      ? `![${alt}](<${asset.asset.originalPath.replace(/>/g, '%3E')}>)`
      : `[${alt || asset.asset.name}](<${asset.asset.originalPath.replace(/>/g, '%3E')}>)`;
  });
}

async function sheetHash(
  sourceId: string,
  mediaRoot: string,
  content: ArrayBuffer,
  metadata: BackupEntry | undefined,
  media: BackupEntry[],
): Promise<string> {
  const parts: string[] = [`sheet\0${sourceId}`, `content.xml\0${await sha256(content)}`];
  if (metadata) parts.push(`metadata.plist\0${await sha256(await metadata.read())}`);
  const mediaPrefix = `${mediaRoot.replace(/\/+$/g, '')}/`;
  for (const entry of [...media].sort((left, right) => comparePath(left.path, right.path))) {
    const relativePath = entry.path.startsWith(mediaPrefix)
      ? entry.path.slice(mediaPrefix.length)
      : baseName(entry.path);
    parts.push(`media\0${relativePath}\0${await sha256(await entry.read())}`);
  }
  return sha256(textEncoder.encode(parts.join('\n')).buffer);
}

async function sha256(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

async function readGroupMetadata(path: string, state: ScanState): Promise<PlistRecord> {
  return readOptionalPlist(
    state.entries.get(joinPath(path, 'Info.ulgroup')) ?? state.entries.get(joinPath(path, 'Info.ultrash')),
    state,
  );
}

async function readOptionalPlist(entry: BackupEntry | undefined, state: ScanState): Promise<PlistRecord> {
  if (!entry) return {};
  try {
    return requireRecord(parseUlyssesPlist(await entry.read()), entry.path);
  } catch (error) {
    state.warnings.push(`Could not parse plist ${entry.path}: ${errorMessage(error)}`);
    return {};
  }
}

function orderedChildGroups(packagePath: string, metadata: PlistRecord, state: ScanState): string[] {
  const groups = state.entries.directGroupPackages(packagePath);
  const byName = new Map(groups.map((path) => [baseName(path).toLowerCase(), path]));
  const ordered: string[] = [];
  const used = new Set<string>();
  for (const reference of stringArray(metadata.childOrder)) {
    const direct = directReference(reference);
    const path = direct ? byName.get(direct.toLowerCase()) : undefined;
    if (!path) {
      state.warnings.push(`childOrder references a missing or unsafe group: ${packagePath}/${reference}`);
      continue;
    }
    ordered.push(path);
    used.add(path.toLowerCase());
  }
  for (const path of groups.sort(comparePath)) {
    if (used.has(path.toLowerCase())) continue;
    state.warnings.push(`Group was not listed in childOrder and was appended safely: ${path}`);
    ordered.push(path);
  }
  return ordered;
}

export function parseContentXml(xml: string, warnings: string[] = []): ParsedContent {
  const parsed = orderedXmlParser.parse(xml) as OrderedNode[];
  const sheetNode = findNode(parsed, 'sheet');
  if (!sheetNode) throw new Error('Content.xml has no sheet root.');
  const sheetChildren = childrenOf(sheetNode, 'sheet');
  const material = sheetChildren.some((node) => {
    if (!hasOwn(node, 'setting')) return false;
    const attributes = attributesOf(node);
    return stringValue(attributes.name).toLowerCase() === 'material'
      && /^(yes|true|1)$/i.test(stringValue(attributes.value));
  });
  const attachments = sheetChildren.filter((node) => hasOwn(node, 'attachment')).map((node) => {
    const attributes = attributesOf(node);
    const type = stringValue(attributes.type).toLowerCase() || 'unknown';
    const text = plainText(childrenOf(node, 'attachment')).trim();
    if (!['goal', 'keywords', 'file', 'note'].includes(type)) {
      warnings.push(`Unknown attachment type was retained in metadata: ${type}`);
    }
    return { type, text, attributes };
  });
  const goal = attachments.find((item) => (
    item.type === 'goal' && stringValue(item.attributes.counterIdentifier).toLowerCase() === 'words'
  ));
  const keywords = uniqueStrings(attachments
    .filter((item) => item.type === 'keywords')
    .flatMap((item) => item.text.split(',').map((value) => value.trim()).filter(Boolean)));
  const notes = attachments.filter((item) => item.type === 'note').map((item) => item.text.trim()).filter(Boolean);
  const fileAttachments = attachments.filter((item) => item.type === 'file').map((item) => item.text.trim()).filter(Boolean);
  const stringNode = sheetChildren.find((node) => hasOwn(node, 'string'));
  const markdown = (stringNode ? renderString(stringNode, warnings) : '')
    .replace(/[ \t]+\n/g, '\n').trimEnd();
  const mediaReferences: ParsedContent['mediaReferences'] = [];
  if (stringNode) {
    for (const element of findNodes(childrenOf(stringNode, 'string'), 'element')) {
      const kind = stringValue(attributesOf(element).kind).toLowerCase();
      if (kind !== 'image' && kind !== 'video') continue;
      mediaReferences.push({
        kind,
        identifier: attributeText(element, kind === 'video' ? ['video', 'image', 'file'] : ['image', 'file']),
        title: attributeText(element, ['title', 'name']),
      });
    }
  }
  return {
    markdown,
    material,
    keywords,
    goalWords: goal ? nonnegativeInteger(goal.attributes.targetResult) : 0,
    notes,
    fileAttachments,
    mediaReferences,
  };
}

function codeFence(text: string, minimum: number): string {
  let length = minimum;
  for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  return TICK.repeat(length);
}

function renderString(node: OrderedNode, warnings: string[]): string {
  const blocks = [];
  for (const child of childrenOf(node, 'string')) {
    const tag = tagName(child);
    if (tag === 'p') {
      blocks.push(renderParagraph(child, warnings).text);
    } else if (!['attribute', 'setting', 'attachment', 'tags'].includes(tag)) {
      // Preserve mixed paragraph and unwrapped text, including in notes.
      const text = renderInline([child], warnings);
      if (text.trim()) {
        warnings.push('Non-paragraph content retained as text: ' + (tag || 'text'));
        blocks.push(text);
      }
    }
  }
  return blocks.join('\n');
}

function renderParagraph(node: OrderedNode, warnings: string[]): { kind: string; text: string } {
  const children = childrenOf(node, 'p');
  const tagsNode = children.find((item) => hasOwn(item, 'tags'));
  const tags = tagsNode ? childrenOf(tagsNode, 'tags').filter((item) => hasOwn(item, 'tag')) : [];
  const kinds = tags.map((item) => stringValue(attributesOf(item).kind).toLowerCase());
  const content = renderInline(children.filter((item) => !hasOwn(item, 'tags')), warnings).trimEnd();
  const listIndexes = tags.map((item, index) => {
    const kind = stringValue(attributesOf(item).kind).toLowerCase();
    return kind === 'orderedlist' || kind === 'unorderedlist' ? index : -1;
  }).filter((index) => index >= 0);
  const lastList = listIndexes[listIndexes.length - 1] ?? -1;
  const prefix = tags.map((tag, index) => {
    const rawKind = stringValue(attributesOf(tag).kind);
    const kind = rawKind.toLowerCase();
    const literal = plainText(childrenOf(tag, 'tag'));
    if (/^heading[1-6]$/.test(kind)) return markerWithSpace(literal.trimStart(), '#'.repeat(Number(kind.slice(-1))));
    if (kind === 'divider') return '\n***\n\n';
    if (kind === 'blockquote') return markerWithSpace(literal.trimStart(), '>');
    if (kind === 'orderedlist' || kind === 'unorderedlist') {
      if (index !== lastList) return '';
      return `${'    '.repeat(Math.max(0, listIndexes.length - 1))}${markerWithSpace(literal.trimStart(), kind === 'orderedlist' ? '1.' : '-')}`;
    }
    if (['comment', 'nativeblock', 'native', 'codeblock'].includes(kind)) return '';
    if (kind) warnings.push(`Unknown paragraph tag kind retained as text: ${rawKind}`);
    return literal.trim() ? literal.replace(/^\t+/, '') : '';
  }).join('');
  const text = prefix + content.trimStart();
  if (kinds.includes('comment')) return { kind: 'comment', text: `%% ${text.replace(/%%/g, '% %')} %%` };
  if (kinds.some((kind) => ['nativeblock', 'native', 'codeblock'].includes(kind))) {
    const code = prefix + content;
    const fence = codeFence(code, 3);
    return { kind: 'code', text: fence + '\n' + code + '\n' + fence };
  }
  return { kind: 'paragraph', text };
}

function renderInline(nodes: OrderedNode[], warnings: string[]): string {
  let result = '';
  for (const node of nodes) {
    if (hasOwn(node, '#text')) {
      result += stringValue(node['#text']);
      continue;
    }
    const tag = tagName(node);
    if (!tag) continue;
    if (tag === 'br') result += '\n';
    else if (tag === 'escape') result += renderInline(childrenOf(node, tag), warnings);
    else if (tag === 'element') result += renderElement(node, warnings);
    else if (!['attribute', 'setting', 'attachment'].includes(tag)) {
      result += renderInline(childrenOf(node, tag), warnings);
      warnings.push(`Unknown inline node retained as visible text: ${tag}`);
    }
  }
  return result;
}

function renderElement(node: OrderedNode, warnings: string[]): string {
  const attributes = attributesOf(node);
  const rawKind = stringValue(attributes.kind);
  const kind = rawKind.toLowerCase();
  const children = childrenOf(node, 'element');
  const visible = renderInline(children.filter((child) => !hasOwn(child, 'attribute')), warnings);
  if (stringValue(attributes.closed).toLowerCase() === 'no') {
    warnings.push(`Unclosed inline element was kept as visible text: ${rawKind || 'unknown'}`);
    return visible;
  }
  if (kind === 'strong') return `**${visible}**`;
  if (kind === 'emph') return `*${visible}*`;
  if (kind === 'delete' || kind === 'strikethrough') {
    warnings.push('Deletion retained as visible Markdown strikethrough. Review before sharing.');
    return '~~' + visible + '~~';
  }
  if (kind === 'mark') return `==${visible}==`;
  if (['code', 'inlinenative', 'native'].includes(kind)) {
    const fence = codeFence(visible, 1);
    const pad = visible.startsWith(TICK) || visible.endsWith(TICK) ? ' ' : '';
    return fence + pad + visible + pad + fence;
  }
  if (kind === 'inlinecomment' || kind === 'comment') return `%% ${visible.replace(/%%/g, '% %')} %%`;
  if (kind === 'link') {
    const url = attributeText(node, ['url']);
    if (!url) {
      warnings.push('Link without a URL was kept as visible text.');
      return visible;
    }
    return `[${visible || url}](<${url.replace(/>/g, '%3E')}>)`;
  }
  if (kind === 'image' || kind === 'video') {
    const identifier = attributeText(node, kind === 'video' ? ['video', 'image', 'file'] : ['image', 'file']);
    const url = kind === 'video' ? attributeText(node, ['url']) : '';
    const title = attributeText(node, ['title', 'name']) || visible;
    if (!identifier && url) return `[${title || url}](<${url.replace(/>/g, '%3E')}>)`;
    return `@@ULYSSES_MEDIA:${kind}:${identifier}:${encodeURIComponent(title)}@@`;
  }
  if (kind === 'footnote' || kind === 'annotation') {
    const attribute = attributeMarkdown(node, ['text'], warnings);
    const note = attribute || visible;
    const anchor = attribute ? visible : '';
    return note ? `${anchor}^[${note.replace(/\s*\n+\s*/g, '; ').replace(/\]/g, '\\]')}]` : visible;
  }
  warnings.push(`Unknown inline element kind retained as visible text: ${rawKind || 'unknown'}`);
  return visible;
}

function attributeText(node: OrderedNode, identifiers: string[]): string {
  const wanted = identifiers.map((value) => value.toLowerCase());
  for (const attribute of childrenOf(node, 'element').filter((item) => hasOwn(item, 'attribute'))) {
    if (wanted.includes(stringValue(attributesOf(attribute).identifier).toLowerCase())) {
      return plainText(childrenOf(attribute, 'attribute')).trim();
    }
  }
  return '';
}

function attributeMarkdown(node: OrderedNode, identifiers: string[], warnings: string[]): string {
  const wanted = identifiers.map((value) => value.toLowerCase());
  for (const attribute of childrenOf(node, 'element').filter((item) => hasOwn(item, 'attribute'))) {
    if (!wanted.includes(stringValue(attributesOf(attribute).identifier).toLowerCase())) continue;
    const stringNode = findNode(childrenOf(attribute, 'attribute'), 'string');
    if (!stringNode) return plainText(childrenOf(attribute, 'attribute')).trim();
    return renderString(stringNode, warnings);
  }
  return '';
}

class EntryIndex {
  private readonly files: BackupEntry[];
  private readonly byPath: Map<string, BackupEntry>;

  constructor(files: BackupEntry[]) {
    this.files = [...files].sort((left, right) => comparePath(left.path, right.path));
    this.byPath = new Map(this.files.map((entry) => [entry.path.toLowerCase(), entry]));
  }

  get(path: string): BackupEntry | undefined {
    return this.byPath.get(normalizeSlashes(path).toLowerCase());
  }

  filesNamed(name: string): BackupEntry[] {
    return this.files.filter((entry) => baseName(entry.path).toLowerCase() === name.toLowerCase());
  }

  filesUnder(prefix: string): BackupEntry[] {
    const normalized = `${normalizeSlashes(prefix).replace(/\/$/, '')}/`.toLowerCase();
    return this.files.filter((entry) => entry.path.toLowerCase().startsWith(normalized));
  }

  directPackages(parent: string, predicate: (name: string) => boolean): string[] {
    const prefix = parent ? `${parent}/` : '';
    const result = new Set<string>();
    for (const entry of this.files) {
      if (!entry.path.startsWith(prefix)) continue;
      const relative = entry.path.slice(prefix.length);
      const first = relative.split('/')[0];
      if (first && relative.includes('/') && predicate(first)) result.add(joinPath(parent, first));
    }
    return [...result];
  }

  directGroupPackages(parent: string): string[] {
    return this.directPackages(parent, (name) => GROUP_SUFFIX.test(name));
  }

  findDirectPackage(parent: string, expected: string): string | null {
    return this.directPackages(parent, (name) => name.toLowerCase() === expected.toLowerCase())[0] ?? null;
  }
}

function parseXmlPlistNode(node: OrderedNode): PlistValue {
  const tag = tagName(node);
  const children = childrenOf(node, tag);
  if (tag === 'dict') {
    const result: PlistRecord = {};
    for (let index = 0; index < children.length;) {
      const keyNode = children[index++];
      if (!keyNode || tagName(keyNode) !== 'key') throw new Error('Malformed plist dictionary key.');
      const valueNode = children[index++];
      if (!valueNode) throw new Error('Malformed plist dictionary value.');
      result[plainText(childrenOf(keyNode, 'key'))] = parseXmlPlistNode(valueNode);
    }
    return result;
  }
  if (tag === 'array') return children.filter((item) => Boolean(tagName(item))).map(parseXmlPlistNode);
  if (tag === 'string' || tag === 'key' || tag === 'date') return plainText(children);
  if (tag === 'integer' || tag === 'real') {
    const number = Number(plainText(children));
    if (!Number.isFinite(number)) throw new Error(`Invalid ${tag} in plist.`);
    return number;
  }
  if (tag === 'true') return true;
  if (tag === 'false') return false;
  if (tag === 'data') return decodeBase64(plainText(children).replace(/\s+/g, ''));
  throw new Error(`Unsupported XML plist node: ${tag}`);
}

function parseBinaryPlist(bytes: Uint8Array): PlistValue {
  if (bytes.byteLength < 40) throw new Error('Binary plist is truncated.');
  const trailer = bytes.byteLength - 32;
  const offsetSize = bytes[trailer + 6]!;
  const referenceSize = bytes[trailer + 7]!;
  const objectCount = readSafeUnsigned(bytes, trailer + 8, 8);
  const topObject = readSafeUnsigned(bytes, trailer + 16, 8);
  const offsetTable = readSafeUnsigned(bytes, trailer + 24, 8);
  if (offsetSize < 1 || offsetSize > 8 || referenceSize < 1 || referenceSize > 8) throw new Error('Binary plist has invalid integer widths.');
  if (objectCount < 1 || objectCount > 1_000_000 || topObject >= objectCount) throw new Error('Binary plist has invalid object indexes.');
  if (offsetTable + objectCount * offsetSize > trailer) throw new Error('Binary plist offset table is out of bounds.');
  const offsets = Array.from({ length: objectCount }, (_, index) => readSafeUnsigned(bytes, offsetTable + index * offsetSize, offsetSize));
  const cache = new Map<number, PlistValue>();
  const visiting = new Set<number>();

  const parseObject = (index: number): PlistValue => {
    const cached = cache.get(index);
    if (cached !== undefined || cache.has(index)) return cached ?? null;
    if (visiting.has(index)) throw new Error('Binary plist contains a reference cycle.');
    const offset = offsets[index];
    if (offset === undefined || offset >= offsetTable) throw new Error('Binary plist object offset is out of bounds.');
    visiting.add(index);
    const marker = bytes[offset]!;
    const type = marker >> 4;
    const info = marker & 0x0f;
    let value: PlistValue;
    if (type === 0x0) {
      if (info === 0x0 || info === 0xf) value = null;
      else if (info === 0x8) value = false;
      else if (info === 0x9) value = true;
      else throw new Error(`Unsupported binary plist simple object: ${info}`);
    } else if (type === 0x1) {
      const length = 2 ** info;
      value = readSafeInteger(bytes, offset + 1, length);
    } else if (type === 0x2) {
      const length = 2 ** info;
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset + 1, length);
      if (length === 4) value = view.getFloat32(0, false);
      else if (length === 8) value = view.getFloat64(0, false);
      else throw new Error('Unsupported binary plist real width.');
    } else if (type === 0x3 && info === 0x3) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset + 1, 8);
      value = new Date((view.getFloat64(0, false) + 978307200) * 1000);
    } else if ([0x4, 0x5, 0x6, 0xa, 0xb, 0xc, 0xd].includes(type)) {
      const lengthInfo = readBinaryLength(bytes, offset, info);
      const start = lengthInfo.start;
      const length = lengthInfo.length;
      if (length > 1_000_000) throw new Error('Binary plist collection is unreasonably large.');
      if (type === 0x4) {
        assertBounds(bytes, start, length);
        value = bytes.slice(start, start + length);
      } else if (type === 0x5) {
        assertBounds(bytes, start, length);
        value = decodeAscii(bytes.subarray(start, start + length));
      } else if (type === 0x6) {
        assertBounds(bytes, start, length * 2);
        value = decodeUtf16Be(bytes.subarray(start, start + length * 2));
      } else if (type === 0xd) {
        assertBounds(bytes, start, length * referenceSize * 2);
        const result: PlistRecord = {};
        for (let item = 0; item < length; item += 1) {
          const keyIndex = readSafeUnsigned(bytes, start + item * referenceSize, referenceSize);
          const valueIndex = readSafeUnsigned(bytes, start + (length + item) * referenceSize, referenceSize);
          if (keyIndex >= objectCount || valueIndex >= objectCount) throw new Error('Binary plist dictionary reference is invalid.');
          const key = parseObject(keyIndex);
          if (typeof key !== 'string') throw new Error('Binary plist dictionary key is not a string.');
          result[key] = parseObject(valueIndex);
        }
        value = result;
      } else {
        assertBounds(bytes, start, length * referenceSize);
        const result: PlistValue[] = [];
        for (let item = 0; item < length; item += 1) {
          const reference = readSafeUnsigned(bytes, start + item * referenceSize, referenceSize);
          if (reference >= objectCount) throw new Error('Binary plist collection reference is invalid.');
          result.push(parseObject(reference));
        }
        value = result;
      }
    } else if (type === 0x8) {
      value = readSafeUnsigned(bytes, offset + 1, info + 1);
    } else {
      throw new Error(`Unsupported binary plist object type: ${type}`);
    }
    visiting.delete(index);
    cache.set(index, value);
    return value;
  };
  return parseObject(topObject);
}

function readBinaryLength(bytes: Uint8Array, offset: number, info: number): { length: number; start: number } {
  if (info < 0xf) return { length: info, start: offset + 1 };
  const marker = bytes[offset + 1];
  if (marker === undefined || marker >> 4 !== 0x1) throw new Error('Binary plist extended length is not an integer.');
  const byteCount = 2 ** (marker & 0x0f);
  return { length: readSafeUnsigned(bytes, offset + 2, byteCount), start: offset + 2 + byteCount };
}

function readSafeUnsigned(bytes: Uint8Array, offset: number, length: number): number {
  assertBounds(bytes, offset, length);
  let value = 0n;
  for (let index = 0; index < length; index += 1) value = (value << 8n) | BigInt(bytes[offset + index]!);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Binary plist integer exceeds JavaScript safe range.');
  return Number(value);
}

function readSafeInteger(bytes: Uint8Array, offset: number, length: number): number {
  assertBounds(bytes, offset, length);
  let value = 0n;
  for (let index = 0; index < length; index += 1) value = (value << 8n) | BigInt(bytes[offset + index]!);
  if ((bytes[offset]! & 0x80) !== 0) value -= 1n << BigInt(length * 8);
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error('Binary plist integer exceeds JavaScript safe range.');
  }
  return Number(value);
}

function assertBounds(bytes: Uint8Array, offset: number, length: number): void {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > bytes.byteLength) {
    throw new Error('Binary plist data is out of bounds.');
  }
}

function normalizeClusters(value: PlistValue | undefined): string[][] {
  if (!Array.isArray(value)) return [];
  return value.map((cluster) => Array.isArray(cluster)
    ? cluster.filter((item): item is string => typeof item === 'string')
    : typeof cluster === 'string' ? [cluster] : [])
    .filter((cluster) => cluster.length > 0);
}

function extractWordGoal(value: PlistValue): number {
  if (ArrayBuffer.isView(value) || value instanceof Date || value === null || typeof value !== 'object') return 0;
  if (Array.isArray(value)) {
    for (const item of value) {
      const result = extractWordGoal(item);
      if (result > 0) return result;
    }
    return 0;
  }
  if (stringValue(value.counterIdentifier).toLowerCase() === 'words') return nonnegativeInteger(value.targetResult);
  for (const child of Object.values(value)) {
    const result = extractWordGoal(child);
    if (result > 0) return result;
  }
  return 0;
}

function metadataDate(value: PlistValue | undefined): string | undefined {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date((value + 978307200) * 1000);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  return undefined;
}

/**
 * Ulysses does not expose one creation field consistently across backup
 * generations. Prefer explicit fields when present; otherwise the earliest
 * activity-history entry is the best date available to the browser importer.
 * (The native converter can additionally use the sheet package birth time.)
 */
function metadataCreationDate(metadata: PlistRecord): string | undefined {
  for (const key of ['creationDate', 'createdAt', 'dateCreated', 'creationTime']) {
    const explicit = metadataDate(metadata[key]);
    if (explicit) return explicit;
  }
  if (!Array.isArray(metadata.activityHistory)) return undefined;
  const dates = metadata.activityHistory
    .flatMap((entry) => {
      if (!isPlistRecord(entry)) return [];
      const date = metadataDate(entry.date);
      return date ? [date] : [];
    })
    .sort();
  return dates[0];
}

function isPlistRecord(value: PlistValue): value is PlistRecord {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && !(value instanceof Date)
    && !(value instanceof Uint8Array);
}

function extractTitle(markdown: string): string {
  for (const line of markdown.split(/\r?\n/)) {
    const clean = line.replace(/<!--.*?-->/g, '')
      .replace(/!\[([^\]]*)\]\(<[^>]*>\)/g, '$1')
      .replace(/\[([^\]]+)\]\(<[^>]*>\)/g, '$1')
      .replace(/\^\[[^\]]*\]/g, '')
      .replace(/[^\u0020-\u007e\u0080-\uffff]/g, ' ')
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/\*\*|__|[*_~=\x60]/g, '')
      .replace(/\s+/g, ' ').trim();
    if (clean) return clean;
  }
  return 'Untitled';
}

function findNode(nodes: OrderedNode[], tag: string): OrderedNode | null {
  for (const node of nodes) {
    if (hasOwn(node, tag)) return node;
    const current = tagName(node);
    if (!current) continue;
    const nested = findNode(childrenOf(node, current), tag);
    if (nested) return nested;
  }
  return null;
}

function findNodes(nodes: OrderedNode[], tag: string, result: OrderedNode[] = []): OrderedNode[] {
  for (const node of nodes) {
    if (hasOwn(node, tag)) result.push(node);
    const current = tagName(node);
    if (current) findNodes(childrenOf(node, current), tag, result);
  }
  return result;
}

function childrenOf(node: OrderedNode, tag: string): OrderedNode[] {
  return Array.isArray(node[tag]) ? node[tag] as OrderedNode[] : [];
}

function attributesOf(node: OrderedNode): Record<string, unknown> {
  return isRecord(node[':@']) ? node[':@'] : {};
}

function tagName(node: OrderedNode): string {
  return Object.keys(node).find((key) => key !== ':@' && key !== '#text') ?? '';
}

function plainText(nodes: OrderedNode[]): string {
  let result = '';
  for (const node of nodes) {
    if (hasOwn(node, '#text')) result += stringValue(node['#text']);
    else {
      const tag = tagName(node);
      if (tag) result += plainText(childrenOf(node, tag));
    }
  }
  return result;
}

function requireRecord(value: PlistValue, path: string): PlistRecord {
  if (!isRecord(value) || ArrayBuffer.isView(value)) throw new Error(`Property list is not a dictionary: ${path}`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date) && !ArrayBuffer.isView(value);
}

function hasOwn(value: OrderedNode, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function stringArray(value: PlistValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function stringValue(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
}

function nonnegativeInteger(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : 0;
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function mediaNameMatches(name: string, identifier: string): boolean {
  const lower = name.toLowerCase();
  const needle = identifier.trim().toLowerCase();
  return Boolean(needle) && (lower === needle || lower.includes(`.${needle}.`) || lower.includes(needle));
}

function directReference(value: string): string | null {
  const normalized = normalizeSlashes(value);
  return !normalized || normalized.includes('/') || normalized === '.' || normalized === '..' ? null : normalized;
}

function stripGroupSuffix(value: string): string {
  return value.replace(GROUP_SUFFIX, '');
}

function sanitizePathSegment(value: string): string {
  return sanitizeFileName(value, 'Untitled');
}

function sanitizeFileName(value: string, fallback: string): string {
  const clean = value.normalize('NFC').replace(/[\\/:*?"<>|]|[^\u0020-\uffff]/g, ' ')
    .replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').trim();
  return clean || fallback;
}

function markerWithSpace(literal: string, fallback: string): string {
  const marker = literal || fallback;
  return /\s$/.test(marker) ? marker : `${marker} `;
}



function extensionOf(path: string): string {
  const name = baseName(path);
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index + 1) : '';
}

function stripExtension(value: string): string {
  return value.replace(/\.[^.]+$/, '');
}

function baseName(value: string): string {
  const parts = normalizeSlashes(value).replace(/\/$/, '').split('/');
  return parts[parts.length - 1] ?? '';
}

function parentPath(value: string): string {
  const path = normalizeSlashes(value).replace(/\/$/, '');
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

function joinPath(...parts: string[]): string {
  return parts.map((part) => normalizeSlashes(part).replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
}

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/');
}

function normalizeSafePath(value: string): string | null {
  const normalized = normalizeSlashes(value).replace(/^\.\//, '').replace(/\/+$/g, '');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) return null;
  const parts = normalized.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\0'))) return null;
  return parts.join('/');
}

function comparePath(left: string | BackupEntry, right: string | BackupEntry): number {
  const leftPath = typeof left === 'string' ? left : left.path;
  const rightPath = typeof right === 'string' ? right : right.path;
  return leftPath.localeCompare(rightPath, undefined, { numeric: true, sensitivity: 'base' });
}

function isIgnoredPath(value: string): boolean {
  const path = normalizeSlashes(value);
  return path.split('/').some((part) => part === '__MACOSX' || part === '.DS_Store' || part.startsWith('._'));
}

function mergeLimits(value: Partial<BackupScanLimits> | undefined): BackupScanLimits {
  return { ...DEFAULT_LIMITS, ...value };
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('Library backup scan was cancelled.', 'AbortError');
}

function startsWithAscii(bytes: Uint8Array, value: string): boolean {
  return value.split('').every((character, index) => bytes[index] === character.charCodeAt(0));
}

function decodeAscii(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

function decodeUtf16Be(bytes: Uint8Array): string {
  let result = '';
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    result += String.fromCharCode((bytes[index]! << 8) | bytes[index + 1]!);
  }
  return result;
}

function decodeBase64(value: string): Uint8Array {
  if (!value) return new Uint8Array();
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isBackupTrashGroup(groupPath: string): boolean {
  const normalized = groupPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLocaleLowerCase('en-US');
  return normalized === 'trash' || normalized.startsWith('trash/');
}
