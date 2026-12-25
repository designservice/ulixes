#!/usr/bin/env node

/**
 * Read-only Ulysses .ulbackup converter.
 *
 * The default mode is a dry run: it reads a detached manual backup and prints a
 * manifest, but writes nothing. The only write mode is --write <existing empty
 * directory>. That mode creates TextBundle batches and ZIPs for Ulixes's
 * migration UI; it never opens or modifies the active Ulysses library.
 */

import { constants as fsConstants } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rmdir,
  stat,
} from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { XMLParser } from 'fast-xml-parser';

const execFileAsync = promisify(execFile);
const PLUTIL = '/usr/bin/plutil';
const TICK = String.fromCharCode(96);
const FORMAT_VERSION = 1;
const MAX_BATCH_BYTES = 128 * 1024 * 1024;
const MOBILE_BATCH_TARGET_BYTES = 29 * 1024 * 1024;
const MOBILE_MAX_INPUT_BYTES = 64 * 1024 * 1024;
const MOBILE_PREFERRED_BUDGET_BYTES = 60 * 1024 * 1024;
const MOBILE_MAX_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_BATCH_ENTRIES = 4500;
const SHEET_STEM_MAX_BYTES = 220;
const GROUP_SUFFIXES = ['-ulgroup', '-ultrash'];
const STRUCTURAL_PROJECT_DIRS = [
  'Chapters',
  'Extras',
  'Extras/Research Notes',
  'Extras/Templates',
  'Extras/Trash',
  'Extras/Pending',
];
const xmlParser = new XMLParser({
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
    maxTotalExpansions: 100000,
    maxExpandedLength: 16 * 1024 * 1024,
    maxEntityCount: 1000,
  },
});

const PROP_TYPE = 'writer-type';
const PROP_ID = 'writer-id';
const PROP_GOAL = 'writer-goal-words';
const PROP_IMPORT_SOURCE = 'ulysses-source-name';
const PROP_IMPORT_HASH = 'ulysses-import-hash';

export async function readPlist(filePath) {
  // The standalone converter uses the system plist reader. On Linux CI,
  // Python's standard library can also read binary and XML property lists.
  const mac = process.platform === 'darwin';
  const result = await execFileAsync(
    mac ? PLUTIL : 'python3',
    mac ? ['-convert', 'json', '-o', '-', filePath] : [
      '-I', '-c',
      'import json, pathlib, plistlib, sys; print(json.dumps(plistlib.loads(pathlib.Path(sys.argv[1]).read_bytes())))',
      filePath,
    ],
    { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 },
  );
  return JSON.parse(result.stdout);
}

export async function planUlyssesBackup(sourcePath) {
  const sourceRoot = await locateBackupRoot(sourcePath);
  const rootInfoPath = path.join(sourceRoot, 'Info.plist');
  const rootInfo = await readPlist(rootInfoPath);
  const orderedStorages = stringArray(rootInfo.orderedStorages);
  if (orderedStorages.length === 0) {
    throw new Error('The backup root Info.plist has no orderedStorages.');
  }

  const state = createState(sourceRoot, rootInfo, orderedStorages);
  const topStorages = await discoverTopStorages(sourceRoot, state);
  const selected = [];

  for (const [index, reference] of orderedStorages.entries()) {
    const match = resolveOrderedStorage(reference, topStorages, selected);
    if (!match) {
      throw new Error('orderedStorages entry could not be resolved: ' + reference);
    }
    selected.push(match);
    await processStorage(match, reference, index, state);
  }

  for (const candidate of topStorages) {
    if (selected.includes(candidate)) continue;
    const sheetCount = await countSheetPackages(candidate.path);
    const inactive = candidate.info.wasActive === false;
    const exclusion = {
      sourcePath: relativeSource(state, candidate.path),
      storageIdentifier: stringValue(candidate.info.storageIdentifier),
      storageType: stringValue(candidate.info.storageType),
      wasActive: candidate.info.wasActive,
      reason: inactive
        ? 'inactive storage excluded because it is not listed in root orderedStorages'
        : 'storage excluded because it is not listed in root orderedStorages',
      sheetCount,
    };
    state.exclusions.push(exclusion);
    if (inactive) state.counts.excludedInactiveSheets += sheetCount;
    else state.counts.excludedUnorderedSheets += sheetCount;
  }

  applyFavorites(state);
  splitLargeBatches(state);
  finalizeBatches(state);
  finalizeCounts(state);

  const manifest = {
    formatVersion: FORMAT_VERSION,
    generatedAt: new Date().toISOString(),
    mode: 'dry-run',
    source: {
      path: sourceRoot,
      isManualBackup: rootInfo.isManualBackup === true,
      timestamp: rootInfo.timestamp ?? null,
      version: rootInfo.version ?? null,
      orderedStorages,
    },
    safety: {
      sourceReadOnly: true,
      activeLibraryRead: false,
      bodyFilesWritten: false,
      writeRequiresExplicitEmptyDirectory: true,
    },
    counts: state.counts,
    storages: state.storages,
    projects: state.projects,
    batches: state.batches,
    groups: state.groups,
    sheets: state.sheets,
    exclusions: state.exclusions,
    warnings: state.warnings,
  };

  return {
    sourceRoot,
    manifest,
    artifacts: state.artifacts,
    directories: Array.from(state.directories),
  };
}

function createState(sourceRoot, rootInfo, orderedStorages) {
  return {
    sourceRoot,
    rootInfo,
    orderedStorages,
    warnings: [],
    warningSet: new Set(),
    exclusions: [],
    storages: [],
    projects: [],
    groups: [],
    sheets: [],
    batches: [],
    artifacts: [],
    directories: new Set(),
    reservedDestinations: new Set(),
    reservedProjectNames: new Set(),
    favoriteEntries: [],
    currentFavoritePaths: new Map(),
    notesNextOrder: 1000,
    projectNextOrder: new Map(),
    counts: {
      orderedStorages: orderedStorages.length,
      processedStorages: 0,
      notesStorages: 0,
      projects: 0,
      sheets: 0,
      visibleSheets: 0,
      trashSheets: 0,
      materialSheets: 0,
      mediaFiles: 0,
      mediaBytes: 0,
      referencedMedia: 0,
      orphanMedia: 0,
      missingMediaReferences: 0,
      emptyImagePlaceholders: 0,
      warnings: 0,
      favoritesCurrent: 0,
      favoritesStale: 0,
      excludedInactiveSheets: 0,
      excludedUnorderedSheets: 0,
      excluded_inactive: 0,
    },
  };
}

async function locateBackupRoot(sourcePath) {
  if (!sourcePath) throw new Error('A .ulbackup directory is required.');
  const resolved = await realpath(path.resolve(sourcePath));
  const sourceStat = await lstat(resolved);
  if (!sourceStat.isDirectory()) {
    throw new Error('The source must be an unpacked .ulbackup directory, not a file.');
  }
  const direct = path.join(resolved, 'Info.plist');
  if (await isFile(direct)) {
    const info = await readPlist(direct);
    if (Array.isArray(info.orderedStorages)) return resolved;
  }
  const children = await safeDirectoryEntries(resolved);
  const matches = [];
  for (const child of children) {
    if (!child.isDirectory() || child.isSymbolicLink()) continue;
    const candidate = path.join(resolved, child.name);
    const infoPath = path.join(candidate, 'Info.plist');
    if (!await isFile(infoPath)) continue;
    try {
      const info = await readPlist(infoPath);
      if (Array.isArray(info.orderedStorages)) matches.push(candidate);
    } catch {
      // Not the backup root plist.
    }
  }
  if (matches.length !== 1) {
    throw new Error('Could not identify one backup root containing orderedStorages.');
  }
  return matches[0];
}

async function discoverTopStorages(sourceRoot, state) {
  const entries = await safeDirectoryEntries(sourceRoot);
  const result = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const candidatePath = path.join(sourceRoot, entry.name);
    const infoPath = path.join(candidatePath, 'Info.plist');
    const contentPath = path.join(candidatePath, 'Content');
    if (!await isFile(infoPath) || !await isDirectory(contentPath)) continue;
    try {
      const info = await readPlist(infoPath);
      if (typeof info.storageType !== 'string') continue;
      result.push({ name: entry.name, path: candidatePath, info });
    } catch (error) {
      warn(state, 'Could not read storage metadata at ' + relativeSource(state, infoPath) + ': ' + errorMessage(error));
    }
  }
  return result;
}

function resolveOrderedStorage(reference, candidates, alreadySelected) {
  const available = candidates.filter(function(candidate) {
    return !alreadySelected.includes(candidate);
  });
  const matches = available.filter(function(candidate) {
    const identifier = stringValue(candidate.info.storageIdentifier);
    return identifier === reference
      || candidate.name === reference
      || candidate.name === reference + '.ulstoragebackup';
  });
  if (matches.length > 1) {
    throw new Error('orderedStorages entry is ambiguous and was not processed: ' + reference);
  }
  return matches[0] ?? null;
}

async function processStorage(storage, reference, storageOrder, state) {
  const storageType = stringValue(storage.info.storageType);
  const isProject = storageType.toLowerCase() === 'ubiquitousproject';
  const storageManifest = {
    reference,
    order: storageOrder,
    sourcePath: relativeSource(state, storage.path),
    storageIdentifier: stringValue(storage.info.storageIdentifier) || reference,
    storageType,
    wasActive: storage.info.wasActive,
    kind: isProject ? 'project' : 'notes',
    sheetCount: 0,
  };
  state.storages.push(storageManifest);
  state.counts.processedStorages += 1;

  const favoriteData = await readFavoriteOrder(storage.path, state);
  for (const value of favoriteData) {
    state.favoriteEntries.push({
      storagePath: storage.path,
      storageReference: reference,
      value,
      matched: false,
    });
  }

  const before = state.sheets.length;
  if (isProject) {
    state.counts.projects += 1;
    await processProjectStorage(storage, reference, storageOrder, state);
  } else {
    state.counts.notesStorages += 1;
    await processNotesStorage(storage, reference, storageOrder, state);
  }
  storageManifest.sheetCount = state.sheets.length - before;
}

async function processNotesStorage(storage, reference, storageOrder, state) {
  reserveDirectory(state, 'Notes');
  reserveDirectory(state, 'Notes/Inbox');
  reserveDirectory(state, 'Notes/Trash');
  const contentRoot = path.join(storage.path, 'Content');
  const inboxBatch = createBatch(state, 'notes', 'Inbox', 'Notes', storageOrder);
  const trashBatch = createBatch(state, 'notes', 'Trash', 'Notes', storageOrder);
  const groupsRoot = findChildDirectory(await safeDirectoryEntries(contentRoot), 'Groups-ulgroup');
  const unfiledRoot = findChildDirectory(await safeDirectoryEntries(contentRoot), 'Unfiled-ulgroup');
  const trashRoot = findChildDirectory(await safeDirectoryEntries(contentRoot), 'Trash-ultrash');

  if (groupsRoot) {
    const groupsPath = path.join(contentRoot, groupsRoot.name);
    const meta = await readGroupMetadata(groupsPath, state);
    const rootGroupRecord = recordGroup(state, {
      sourcePath: relativeSource(state, groupsPath),
      destinationPath: 'Notes',
      order: 0,
      batchId: null,
      displayName: stringValue(meta.displayName) || 'Notes',
      userIconName: stringValue(meta.userIconName) || null,
      collapsed: groupCollapsed(meta),
      childOrder: stringArray(meta.childOrder),
      effectiveChildOrder: stringArray(meta.childOrder).map(directReference).filter(Boolean),
      sheetClusters: normalizeClusters(meta.sheetClusters),
    });
    await processGroupSheets(groupsPath, 'Notes/Inbox', inboxBatch, meta, {
      storage,
      reference,
      project: null,
      state,
    });
    const childDirs = await orderedChildGroups(groupsPath, meta, state);
    rootGroupRecord.effectiveChildOrder = childDirs.map(function(child) { return child.name; });
    for (const [index, child] of childDirs.entries()) {
      const childMeta = await readGroupMetadata(child.path, state);
      const rawName = stringValue(childMeta.displayName) || stripGroupSuffix(child.name);
      const folder = reserveNamedDirectory(state, 'Notes', rawName, child.name);
      const batch = createBatch(state, 'notes', path.posix.basename(folder), 'Notes', storageOrder);
      await traverseGroup(child.path, folder, batch, index, childMeta, {
        storage,
        reference,
        project: null,
        state,
      });
    }
  } else {
    warn(state, 'Notes storage has no Content/Groups-ulgroup: ' + relativeSource(state, storage.path));
  }

  if (unfiledRoot) {
    const groupPath = path.join(contentRoot, unfiledRoot.name);
    const meta = await readGroupMetadata(groupPath, state);
    await traverseGroup(groupPath, 'Notes/Inbox', inboxBatch, 0, meta, {
      storage,
      reference,
      project: null,
      state,
      fixedDestination: true,
    });
  }
  if (trashRoot) {
    const groupPath = path.join(contentRoot, trashRoot.name);
    const meta = await readGroupMetadata(groupPath, state);
    await traverseGroup(groupPath, 'Notes/Trash', trashBatch, 0, meta, {
      storage,
      reference,
      project: null,
      state,
      fixedDestination: true,
      trash: true,
    });
  }
}

async function processProjectStorage(storage, reference, storageOrder, state) {
  const contentRoot = path.join(storage.path, 'Content');
  const projectInfoPath = path.join(contentRoot, 'Info.ulgroup');
  const projectInfo = await readOptionalPlist(projectInfoPath, state);
  const rawName = stringValue(projectInfo.displayName) || reference || 'Untitled Project';
  const projectName = reserveProjectName(state, rawName, reference);
  const projectRoot = 'Projects/' + projectName;
  reserveDirectory(state, 'Projects');
  reserveDirectory(state, projectRoot);
  for (const structural of STRUCTURAL_PROJECT_DIRS) {
    reserveDirectory(state, projectRoot + '/' + structural);
  }

  const projectId = stableId(stringValue(storage.info.storageIdentifier) || reference);
  const projectGoal = extractWordGoal(projectInfo);
  const projectHash = sha256String(stableJson({
    storageIdentifier: storage.info.storageIdentifier,
    displayName: rawName,
    projectGoal,
  }));
  const projectFrontmatter = {
    [PROP_TYPE]: 'project',
    [PROP_ID]: projectId,
    [PROP_GOAL]: projectGoal,
    [PROP_IMPORT_SOURCE]: relativeSource(state, projectInfoPath),
    [PROP_IMPORT_HASH]: projectHash,
  };
  const batch = createBatch(state, 'project', projectName, 'Project: ' + projectName, storageOrder);
  const project = {
    name: projectName,
    originalName: rawName,
    storageIdentifier: stringValue(storage.info.storageIdentifier) || reference,
    sourcePath: relativeSource(state, storage.path),
    destinationPath: projectRoot,
    batchId: batch.id,
    writerId: projectId,
    goalWords: projectGoal,
    projectFrontmatter,
    note: 'Create this Project in Ulixes first; _project.md is intentionally not included in the migration batch.',
  };
  state.projects.push(project);
  state.projectNextOrder.set(project.writerId, 1000);

  const categories = [
    ['Main-ulgroup', ''],
    ['Extras-ulgroup', 'Extras'],
    ['Templates-ulgroup', 'Extras/Templates'],
    ['Trash-ultrash', 'Extras/Trash'],
    ['Imported-ulgroup', 'Extras/Pending'],
  ];
  const contentEntries = await safeDirectoryEntries(contentRoot);
  const recognized = new Set();
  for (const [sourceName, destinationRelative] of categories) {
    const entry = findChildDirectory(contentEntries, sourceName);
    if (!entry) continue;
    recognized.add(entry.name);
    const groupPath = path.join(contentRoot, entry.name);
    const meta = await readGroupMetadata(groupPath, state);
    if (sourceName === 'Main-ulgroup') {
      await processProjectMainRoot(groupPath, projectRoot, batch, 0, meta, {
        storage,
        reference,
        project,
        state,
      });
      continue;
    }
    if (sourceName === 'Extras-ulgroup') {
      await processProjectExtrasRoot(groupPath, projectRoot, batch, categories.length, meta, {
        storage,
        reference,
        project,
        state,
      });
      continue;
    }
    await traverseGroup(
      groupPath,
      projectRoot + '/' + destinationRelative,
      batch,
      categories.findIndex(function(value) { return value[0] === sourceName; }),
      meta,
      {
        storage,
        reference,
        project,
        state,
        fixedDestination: true,
        trash: sourceName === 'Trash-ultrash',
      },
    );
  }

  for (const entry of contentEntries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (!isGroupDirectoryName(entry.name) || recognized.has(entry.name)) continue;
    const groupPath = path.join(contentRoot, entry.name);
    const meta = await readGroupMetadata(groupPath, state);
    const name = stringValue(meta.displayName) || stripGroupSuffix(entry.name);
    const destination = reserveNamedDirectory(
      state,
      projectRoot + '/Extras/Research Notes',
      name,
      entry.name,
    );
    warn(state, 'Unrecognized Project group was preserved under Extras/Research Notes: ' + relativeSource(state, groupPath));
    await traverseGroup(groupPath, destination, batch, categories.length, meta, {
      storage,
      reference,
      project,
      state,
    });
  }
}

async function processProjectMainRoot(groupPath, projectRoot, batch, order, metadata, context) {
  // Ulysses gives the Main group no row of its own: its children are the
  // Project's top-level groups and its loose sheets sit at the Project root.
  // Writing its display name (often "Chapters") as a real folder buried every
  // custom group one level too deep. Matches src/importer/ulysses-backup.ts.
  const chaptersRoot = projectRoot;
  const groupRecord = recordGroup(context.state, {
    sourcePath: relativeSource(context.state, groupPath),
    destinationPath: chaptersRoot,
    order,
    batchId: batch.id,
    displayName: stringValue(metadata.displayName) || 'Content',
    userIconName: stringValue(metadata.userIconName) || null,
    collapsed: groupCollapsed(metadata),
    childOrder: stringArray(metadata.childOrder),
    effectiveChildOrder: [],
    sheetClusters: normalizeClusters(metadata.sheetClusters),
  });
  await processGroupSheets(groupPath, chaptersRoot, batch, metadata, context);
  const children = await orderedChildGroups(groupPath, metadata, context.state);
  groupRecord.effectiveChildOrder = children.map(function(child) { return child.name; });
  let structuralClaimed = false;
  for (const [index, child] of children.entries()) {
    const childMeta = await readGroupMetadata(child.path, context.state);
    const rawName = stringValue(childMeta.displayName) || stripGroupSuffix(child.name);
    const normalized = rawName.trim().toLowerCase();
    // Main is transparent, so a child repeating its structural name ("Chapters"
    // or "Content") folds into the Project root rather than creating a folder
    // that Ulysses does not show. Any other child is a top-level group.
    const isStructural = normalized === 'chapters' || normalized === 'content';
    const childDestination = isStructural && !structuralClaimed
      ? chaptersRoot
      : reserveNamedDirectory(context.state, chaptersRoot, rawName, child.name);
    if (isStructural && !structuralClaimed) structuralClaimed = true;
    await traverseGroup(child.path, childDestination, batch, index, childMeta, context);
  }
}

async function processProjectExtrasRoot(groupPath, projectRoot, batch, order, metadata, context) {
  const extrasRoot = projectRoot + '/Extras';
  const researchRoot = extrasRoot + '/Research Notes';
  const groupRecord = recordGroup(context.state, {
    sourcePath: relativeSource(context.state, groupPath),
    destinationPath: extrasRoot,
    order,
    batchId: batch.id,
    displayName: stringValue(metadata.displayName) || 'Extras',
    userIconName: stringValue(metadata.userIconName) || null,
    collapsed: groupCollapsed(metadata),
    childOrder: stringArray(metadata.childOrder),
    effectiveChildOrder: [],
    sheetClusters: normalizeClusters(metadata.sheetClusters),
  });
  await processGroupSheets(groupPath, researchRoot, batch, metadata, context);
  const children = await orderedChildGroups(groupPath, metadata, context.state);
  groupRecord.effectiveChildOrder = children.map(function(child) { return child.name; });
  const claimedStructural = new Set();
  for (const [index, child] of children.entries()) {
    const childMeta = await readGroupMetadata(child.path, context.state);
    const rawName = stringValue(childMeta.displayName) || stripGroupSuffix(child.name);
    const structural = projectExtraStructuralPath(projectRoot, rawName);
    let childDestination;
    if (structural && !claimedStructural.has(structural.toLowerCase())) {
      childDestination = structural;
      claimedStructural.add(structural.toLowerCase());
    } else {
      childDestination = reserveNamedDirectory(context.state, extrasRoot, rawName, child.name);
    }
    await traverseGroup(child.path, childDestination, batch, index, childMeta, context);
  }
}

function projectExtraStructuralPath(projectRoot, rawName) {
  const normalized = stringValue(rawName).trim().toLowerCase();
  if (normalized === 'research notes' || normalized === 'research') {
    return projectRoot + '/Extras/Research Notes';
  }
  if (normalized === 'templates') return projectRoot + '/Extras/Templates';
  if (normalized === 'trash') return projectRoot + '/Extras/Trash';
  if (normalized === 'pending' || normalized === 'imported') return projectRoot + '/Extras/Pending';
  return null;
}

async function traverseGroup(groupPath, destinationPath, batch, order, metadata, context) {
  reserveDirectory(context.state, destinationPath);
  const groupRecord = recordGroup(context.state, {
    sourcePath: relativeSource(context.state, groupPath),
    destinationPath,
    order,
    batchId: batch.id,
    displayName: stringValue(metadata.displayName) || stripGroupSuffix(path.basename(groupPath)),
    userIconName: stringValue(metadata.userIconName) || null,
    collapsed: groupCollapsed(metadata),
    childOrder: stringArray(metadata.childOrder),
    effectiveChildOrder: stringArray(metadata.childOrder).map(directReference).filter(Boolean),
    sheetClusters: normalizeClusters(metadata.sheetClusters),
  });
  await processGroupSheets(groupPath, destinationPath, batch, metadata, context);
  const children = await orderedChildGroups(groupPath, metadata, context.state);
  groupRecord.effectiveChildOrder = children.map(function(child) { return child.name; });
  for (const [index, child] of children.entries()) {
    const childMeta = await readGroupMetadata(child.path, context.state);
    const rawName = stringValue(childMeta.displayName) || stripGroupSuffix(child.name);
    const childDestination = reserveNamedDirectory(
      context.state,
      destinationPath,
      rawName,
      child.name,
    );
    await traverseGroup(child.path, childDestination, batch, index, childMeta, context);
  }
}

async function processGroupSheets(groupPath, destinationPath, batch, metadata, context) {
  const state = context.state;
  const entries = await safeDirectoryEntries(groupPath);
  const directSheets = entries.filter(function(entry) {
    return entry.isDirectory() && !entry.isSymbolicLink() && entry.name.toLowerCase().endsWith('.ulysses');
  });
  const byName = new Map(directSheets.map(function(entry) {
    return [entry.name.toLowerCase(), entry];
  }));
  const clusters = normalizeClusters(metadata.sheetClusters);
  const consumed = new Set();
  let sheetPosition = 0;

  for (const [clusterIndex, cluster] of clusters.entries()) {
    for (const [gluedIndex, reference] of cluster.entries()) {
      const safeReference = directReference(reference);
      const entry = safeReference ? byName.get(safeReference.toLowerCase()) : null;
      if (!entry) {
        warn(state, 'sheetClusters references a missing or unsafe sheet: ' + relativeSource(state, groupPath) + '/' + reference);
        continue;
      }
      consumed.add(entry.name.toLowerCase());
      await processSheet(
        path.join(groupPath, entry.name),
        destinationPath,
        batch,
        {
          clusterIndex,
          gluedIndex,
          gluedClusterSize: cluster.length,
          order: (sheetPosition + 1) * 1000,
        },
        context,
      );
      sheetPosition += 1;
    }
  }

  const unlisted = directSheets.filter(function(entry) {
    return !consumed.has(entry.name.toLowerCase());
  }).sort(function(left, right) {
    return left.name.localeCompare(right.name);
  });
  for (const entry of unlisted) {
    warn(state, 'Sheet was not listed in sheetClusters and was appended safely: ' + relativeSource(state, path.join(groupPath, entry.name)));
    await processSheet(
      path.join(groupPath, entry.name),
      destinationPath,
      batch,
      {
        clusterIndex: clusters.length,
        gluedIndex: 0,
        gluedClusterSize: 1,
        order: (sheetPosition + 1) * 1000,
      },
      context,
    );
    sheetPosition += 1;
  }
}

async function processSheet(sheetPath, destinationGroup, batch, orderInfo, context) {
  const state = context.state;
  const contentPath = path.join(sheetPath, 'Content.xml');
  if (!await isFile(contentPath)) {
    warn(state, 'Sheet package has no Content.xml and was skipped: ' + relativeSource(state, sheetPath));
    return;
  }
  const xmlBytes = await readFile(contentPath);
  const xmlText = xmlBytes.toString('utf8');
  const sheetWarnings = [];
  let parsed;
  try {
    parsed = parseContentXml(xmlText, sheetWarnings);
  } catch (error) {
    warn(state, 'Content.xml could not be parsed: ' + relativeSource(state, contentPath) + ': ' + errorMessage(error));
    return;
  }

  const metadataPath = path.join(sheetPath, 'Metadata.plist');
  const metadata = await readOptionalPlist(metadataPath, state);
  const mediaRoot = path.join(sheetPath, 'Media');
  const mediaFiles = await listRegularFiles(mediaRoot);
  const sheetIdRaw = stripExtension(path.basename(sheetPath));
  const writerId = stableId(sheetIdRaw);
  const shortId = shortIdentifier(writerId);
  const fullTitle = extractTitle(parsed.markdown);
  const fileStem = safeSheetStem(fullTitle, shortId);
  const destinationFile = reserveSheetDestination(state, destinationGroup, fileStem);
  const targetRoot = context.project ? context.project.destinationPath : 'Notes';
  const batchRelativeMarkdown = posixRelative(targetRoot, destinationFile);
  const bundleRelativePath = replaceExtension(batchRelativeMarkdown, '.textbundle');

  const assets = allocateAssets(mediaFiles, parsed.mediaReferences, parsed.fileAttachments, sheetWarnings);
  const rendered = new Set();
  const markdownWithMedia = renderMediaReferences(parsed.markdown, assets, sheetWarnings, rendered);
  const markdown = appendFileAttachmentLinks(markdownWithMedia, parsed.fileAttachments, assets, sheetWarnings, rendered);
  const hash = await sheetImportHash(xmlBytes, metadataPath, mediaFiles);
  const favoriteRelative = normalizeSlash(path.relative(context.storage.path, sheetPath));
  const modifiedAt = metadataDate(metadata.lastEditingDate);
  const sheetStat = await stat(sheetPath);
  const createdAtBestEffort = Number.isFinite(sheetStat.birthtimeMs) && sheetStat.birthtimeMs > 0
    ? sheetStat.birthtime.toISOString()
    : null;
  const kind = parsed.material ? 'material' : 'draft';
  const goalWords = parsed.goalWords;
  const sourceName = relativeSource(state, sheetPath);
  const finalOrder = context.project
    ? nextProjectOrder(state, context.project.writerId)
    : nextNotesOrder(state);

  const odyssey = {
    title: fullTitle,
    sourceId: sheetIdRaw,
    sourcePath: sourceName,
    contentHash: hash,
    kind,
    order: finalOrder,
    favorite: false,
    goalWords,
    keywords: parsed.keywords,
    note: parsed.notes.join('\n\n'),
    ...(createdAtBestEffort ? { creationDate: createdAtBestEffort } : {}),
    ...(modifiedAt ? { modificationDate: modifiedAt } : {}),
  };
  const info = {
    version: 2,
    type: 'net.daringfireball.markdown',
    creatorIdentifier: 'app.ulixes.ulysses-backup-converter',
    odyssey,
  };

  const manifestSheet = {
    sourcePath: sourceName,
    storageReference: context.reference,
    project: context.project?.name ?? null,
    destinationPath: destinationFile,
    batchId: batch.id,
    batchBundlePath: bundleRelativePath,
    title: fullTitle,
    fileStem,
    writerId,
    kind,
    order: finalOrder,
    sourceGroupOrder: orderInfo.order,
    sortIndex: finalOrder,
    favorite: false,
    goalWords,
    goals: parsed.goals,
    keywords: parsed.keywords,
    notes: parsed.notes,
    fileAttachments: parsed.fileAttachments,
    sourceRelativeToStorage: favoriteRelative,
    modifiedAt,
    createdAtBestEffort,
    clusterIndex: orderInfo.clusterIndex,
    gluedIndex: orderInfo.gluedIndex,
    gluedClusterSize: orderInfo.gluedClusterSize,
    importHash: hash,
    media: assets.map(function(asset) {
      return {
        sourcePath: relativeSource(state, asset.sourcePath),
        bundlePath: 'assets/' + asset.bundleName,
        size: asset.size,
        referenced: asset.referenced,
        referenceIds: asset.referenceIds,
      };
    }),
    orphanMediaCount: assets.filter(function(asset) { return !asset.referenced; }).length,
    missingMediaReferences: parsed.mediaReferences.filter(function(reference) {
      return reference.identifier && !assets.some(function(asset) {
        return asset.referenceIds.includes(reference.identifier);
      });
    }).length,
    warnings: sheetWarnings,
  };

  state.sheets.push(manifestSheet);
  state.artifacts.push({
    batchId: batch.id,
    bundleRelativePath,
    markdown,
    info,
    assets,
    manifestSheet,
  });
  state.currentFavoritePaths.set(context.reference + ':' + normalizeFavoritePath(favoriteRelative), manifestSheet);

  state.counts.sheets += 1;
  if (context.trash || /\/Trash(?:\/|$)/i.test(destinationFile)) state.counts.trashSheets += 1;
  else state.counts.visibleSheets += 1;
  if (kind === 'material') state.counts.materialSheets += 1;
  state.counts.mediaFiles += assets.length;
  state.counts.mediaBytes += assets.reduce(function(sum, asset) { return sum + asset.size; }, 0);
  state.counts.orphanMedia += manifestSheet.orphanMediaCount;
  state.counts.referencedMedia += assets.length - manifestSheet.orphanMediaCount;
  state.counts.missingMediaReferences += manifestSheet.missingMediaReferences;
  state.counts.emptyImagePlaceholders += parsed.emptyImagePlaceholders;
  batch.sheetCount += 1;
  batch.estimatedBytes += Buffer.byteLength(markdown + (markdown.endsWith('\n') ? '' : '\n'), 'utf8')
    + Buffer.byteLength(JSON.stringify(info, null, 2) + '\n', 'utf8')
    + assets.reduce(function(sum, asset) { return sum + asset.size; }, 0);
  for (const warning of sheetWarnings) {
    warn(state, sourceName + ': ' + warning);
  }
}

export function parseContentXml(xml, warnings = []) {
  const parsed = xmlParser.parse(xml);
  const sheetNode = findNode(parsed, 'sheet');
  if (!sheetNode) throw new Error('Content.xml has no sheet root.');
  const sheetChildren = childrenOf(sheetNode, 'sheet');
  const settingNodes = sheetChildren.filter(function(node) {
    return Object.prototype.hasOwnProperty.call(node, 'setting');
  });
  const material = settingNodes.some(function(node) {
    const attributes = attributesOf(node);
    return stringValue(attributes.name).toLowerCase() === 'material'
      && /^(yes|true|1)$/i.test(stringValue(attributes.value));
  });
  const attachments = sheetChildren.filter(function(node) {
    return Object.prototype.hasOwnProperty.call(node, 'attachment');
  }).map(function(node) {
    return parseAttachment(node, warnings);
  });
  const goals = attachments.filter(function(item) { return item.type === 'goal'; }).map(function(item) {
    return item.goal;
  }).filter(Boolean);
  const wordGoal = goals.find(function(goal) {
    return stringValue(goal.counterIdentifier).toLowerCase() === 'words';
  });
  const goalWords = wordGoal ? nonnegativeInteger(wordGoal.targetResult) : 0;
  const keywords = attachments.filter(function(item) {
    return item.type === 'keywords';
  }).flatMap(function(item) {
    return item.text.split(',').map(function(value) { return value.trim(); }).filter(Boolean);
  });
  const notes = attachments.filter(function(item) {
    return item.type === 'note';
  }).map(function(item) {
    return item.text.trim();
  }).filter(Boolean);
  const fileAttachments = attachments.filter(function(item) {
    return item.type === 'file';
  }).map(function(item) {
    return item.text.trim();
  }).filter(Boolean);

  const stringNode = sheetChildren.find(function(node) {
    return Object.prototype.hasOwnProperty.call(node, 'string');
  });
  const markdown = (stringNode ? renderString(stringNode, warnings) : '')
    .replace(/[ \t]+\n/g, '\n').trimEnd();
  const mediaReferences = [];
  let emptyImagePlaceholders = 0;
  const bodyNodes = stringNode ? childrenOf(stringNode, 'string') : [];
  for (const element of findNodes(bodyNodes, 'element')) {
    const attributes = attributesOf(element);
    const kind = stringValue(attributes.kind).toLowerCase();
    if (kind !== 'image' && kind !== 'video') continue;
    const identifier = attributeText(element, kind === 'video' ? ['video', 'image', 'file'] : ['image', 'file']);
    const url = kind === 'video' ? attributeText(element, ['url']) : '';
    const title = attributeText(element, ['title', 'name']);
    if (!identifier && !url) {
      warnings.push('Empty ' + kind + ' placeholder was preserved as visible alt text only.');
      if (kind === 'image') emptyImagePlaceholders += 1;
    }
    mediaReferences.push({ kind, identifier, url, title });
  }
  return {
    markdown,
    material,
    keywords: uniqueStrings(keywords),
    goals,
    goalWords,
    notes,
    fileAttachments,
    mediaReferences,
    emptyImagePlaceholders,
  };
}

function parseAttachment(node, warnings) {
  const attributes = attributesOf(node);
  const type = stringValue(attributes.type).toLowerCase() || 'unknown';
  const text = plainText(childrenOf(node, 'attachment')).trim();
  if (type === 'goal') {
    return {
      type,
      text,
      goal: {
        counterIdentifier: attributes.counterIdentifier ?? null,
        targetResult: attributes.targetResult ?? null,
        goalType: attributes.goalType ?? null,
      },
    };
  }
  if (!['keywords', 'file', 'note'].includes(type)) {
    warnings.push('Unknown attachment type was retained in metadata: ' + type);
  }
  return { type, text, attributes };
}

function codeFence(text, minimum) {
  let length = minimum;
  for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  return TICK.repeat(length);
}

function renderString(node, warnings) {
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

function renderParagraph(paragraphNode, warnings) {
  const children = childrenOf(paragraphNode, 'p');
  const tagsNode = children.find(function(node) {
    return Object.prototype.hasOwnProperty.call(node, 'tags');
  });
  const tagNodes = tagsNode ? childrenOf(tagsNode, 'tags').filter(function(node) {
    return Object.prototype.hasOwnProperty.call(node, 'tag');
  }) : [];
  const tagKinds = tagNodes.map(function(node) {
    return stringValue(attributesOf(node).kind);
  }).filter(Boolean);
  const contentNodes = children.filter(function(node) {
    return !Object.prototype.hasOwnProperty.call(node, 'tags');
  });
  const text = renderInline(contentNodes, warnings).trimEnd();
  const normalizedKinds = tagKinds.map(function(kind) { return kind.toLowerCase(); });
  const listTagIndexes = tagNodes.map(function(node, index) {
    const kind = stringValue(attributesOf(node).kind).toLowerCase();
    return kind === 'orderedlist' || kind === 'unorderedlist' ? index : -1;
  }).filter(function(index) { return index >= 0; });
  const lastListTagIndex = listTagIndexes[listTagIndexes.length - 1] ?? -1;
  const prefix = tagNodes.map(function(node, index) {
    const kindRaw = stringValue(attributesOf(node).kind);
    const kind = kindRaw.toLowerCase();
    const literal = plainText(childrenOf(node, 'tag'));
    if (!kind) return '';
    if (/^heading[1-6]$/.test(kind)) {
      const level = Number(kind.slice(-1));
      return markerWithSpace(literal.trimStart(), '#'.repeat(level));
    }
    if (kind === 'divider') return '\n***\n\n';
    if (kind === 'blockquote') return markerWithSpace(literal.trimStart(), '>');
    if (kind === 'orderedlist' || kind === 'unorderedlist') {
      if (index !== lastListTagIndex) return '';
      const fallback = kind === 'orderedlist' ? '1.' : '-';
      return '    '.repeat(Math.max(0, listTagIndexes.length - 1))
        + markerWithSpace(literal.trimStart(), fallback);
    }
    if (kind === 'comment' || kind === 'nativeblock' || kind === 'native' || kind === 'codeblock') return '';
    warnings.push('Unknown paragraph tag kind retained as text: ' + kindRaw);
    return literal.trim() ? literal.replace(/^\t+/, '') : '';
  }).join('');
  const prefixed = prefix + text.trimStart();
  if (normalizedKinds.includes('comment')) {
    return { kind: 'comment', text: '<!-- ' + prefixed.replace(/-->/g, '-- >') + ' -->' };
  }
  if (normalizedKinds.some(function(kind) {
    return kind === 'nativeblock' || kind === 'native' || kind === 'codeblock';
  })) {
    const code = prefix + text;
    const fence = codeFence(code, 3);
    return { kind: 'code', text: fence + '\n' + code + '\n' + fence };
  }
  const kind = normalizedKinds.includes('orderedlist')
    ? 'orderedList'
    : normalizedKinds.includes('unorderedlist')
      ? 'unorderedList'
      : normalizedKinds.includes('blockquote')
        ? 'blockquote'
        : 'paragraph';
  return { kind, text: prefixed };
}

function renderInline(nodes, warnings) {
  let result = '';
  for (const node of nodes) {
    if (typeof node !== 'object' || node === null) continue;
    if (Object.prototype.hasOwnProperty.call(node, '#text')) {
      result += stringValue(node['#text']);
      continue;
    }
    const tag = tagName(node);
    if (!tag) continue;
    if (tag === 'br') {
      result += '\n';
      continue;
    }
    if (tag === 'escape') {
      result += renderInline(childrenOf(node, tag), warnings);
      continue;
    }
    if (tag === 'element') {
      result += renderElement(node, warnings);
      continue;
    }
    if (tag === 'attribute' || tag === 'setting' || tag === 'attachment') {
      continue;
    }
    const inner = renderInline(childrenOf(node, tag), warnings);
    warnings.push('Unknown inline node retained as visible text: ' + tag);
    result += inner;
  }
  return result;
}

function renderElement(node, warnings) {
  const attributes = attributesOf(node);
  const kindRaw = stringValue(attributes.kind);
  const kind = kindRaw.toLowerCase();
  const childNodes = childrenOf(node, 'element');
  const visibleChildren = childNodes.filter(function(child) {
    return !Object.prototype.hasOwnProperty.call(child, 'attribute');
  });
  const visible = renderInline(visibleChildren, warnings);
  if (stringValue(attributes.closed).toLowerCase() === 'no') {
    warnings.push('Unclosed inline element was kept as visible text without adding Markdown: ' + (kindRaw || 'unknown'));
    return visible;
  }
  if (kind === 'strong') return '**' + visible + '**';
  if (kind === 'emph') return '*' + visible + '*';
  if (kind === 'delete' || kind === 'strikethrough') {
    warnings.push('Deletion retained as visible Markdown strikethrough. Review before sharing.');
    return '~~' + visible + '~~';
  }
  if (kind === 'mark') return '==' + visible + '==';
  if (kind === 'code' || kind === 'inlinenative' || kind === 'native') {
    const fence = codeFence(visible, 1);
    const pad = visible.startsWith(TICK) || visible.endsWith(TICK) ? ' ' : '';
    return fence + pad + visible + pad + fence;
  }
  if (kind === 'inlinecomment' || kind === 'comment') {
    return '<!-- ' + visible.replace(/-->/g, '-- >') + ' -->';
  }
  if (kind === 'link') {
    const url = attributeText(node, ['url']);
    if (!url) {
      warnings.push('Link without a URL was kept as visible text.');
      return visible;
    }
    return '[' + (visible || url) + '](<' + url.replace(/>/g, '%3E') + '>)';
  }
  if (kind === 'image' || kind === 'video') {
    const identifier = attributeText(node, kind === 'video' ? ['video', 'image', 'file'] : ['image', 'file']);
    const url = kind === 'video' ? attributeText(node, ['url']) : '';
    const title = attributeText(node, ['title', 'name']) || visible;
    if (!identifier && url) {
      return '[' + (title || url) + '](<' + url.replace(/>/g, '%3E') + '>)';
    }
    const marker = '@@ULYSSES_MEDIA:' + kind + ':' + identifier + ':' + encodeURIComponent(title) + '@@';
    return marker;
  }
  if (kind === 'footnote' || kind === 'annotation') {
    const attribute = attributeMarkdown(node, ['text'], warnings);
    const note = attribute || visible;
    const anchor = attribute ? visible : '';
    if (!note) return visible;
    return anchor + '^[' + note.replace(/\s*\n+\s*/g, '; ').replace(/\]/g, '\\]') + ']';
  }
  warnings.push('Unknown inline element kind retained as visible text: ' + (kindRaw || 'unknown'));
  return visible;
}

function attributeText(elementNode, identifiers) {
  const wanted = identifiers.map(function(value) { return value.toLowerCase(); });
  const attributes = childrenOf(elementNode, 'element').filter(function(node) {
    return Object.prototype.hasOwnProperty.call(node, 'attribute');
  });
  for (const attribute of attributes) {
    const identifier = stringValue(attributesOf(attribute).identifier).toLowerCase();
    if (!wanted.includes(identifier)) continue;
    return plainText(childrenOf(attribute, 'attribute')).trim();
  }
  return '';
}

function attributeMarkdown(elementNode, identifiers, warnings) {
  const wanted = identifiers.map(function(value) { return value.toLowerCase(); });
  const attributes = childrenOf(elementNode, 'element').filter(function(node) {
    return Object.prototype.hasOwnProperty.call(node, 'attribute');
  });
  for (const attribute of attributes) {
    const identifier = stringValue(attributesOf(attribute).identifier).toLowerCase();
    if (!wanted.includes(identifier)) continue;
    const stringNode = findNode(childrenOf(attribute, 'attribute'), 'string');
    if (!stringNode) return plainText(childrenOf(attribute, 'attribute')).trim();
    return renderString(stringNode, warnings);
  }
  return '';
}

function markerWithSpace(literal, fallback) {
  const marker = literal || fallback;
  return /\s$/.test(marker) ? marker : marker + ' ';
}

function renderMediaReferences(markdown, assets, warnings, rendered) {
  return markdown.replace(/@@ULYSSES_MEDIA:(image|video):([^:]*):([^@]*)@@/g, function(_match, kind, identifier, encodedTitle) {
    const title = decodeURIComponent(encodedTitle || '');
    if (!identifier) return title ? '[' + title + ']' : '';
    const asset = assets.find(function(candidate) {
      return candidate.referenceIds.includes(identifier);
    });
    if (!asset) {
      warnings.push('Media reference has no matching Media file: ' + identifier);
      return title ? '[' + title + ']' : '';
    }
    rendered.add(asset);
    const alt = title.replace(/\]/g, '\\]');
    return '![' + alt + '](<assets/' + asset.bundleName.replace(/>/g, '%3E') + '>)';
  });
}

export function appendFileAttachmentLinks(markdown, attachmentIds, assets, warnings, rendered = new Set()) {
  const links = [];
  for (const identifier of attachmentIds) {
    const asset = assets.find(function(candidate) {
      return candidate.referenceIds.includes(identifier);
    });
    if (!asset) {
      warnings.push('File attachment has no matching Media file: ' + identifier);
      continue;
    }
    // The same asset may also be listed as a file attachment in Content.xml.
    // Preserve every inline placement, but emit at most one fallback link.
    if (rendered.has(asset)) continue;
    rendered.add(asset);
    const label = asset.sourceName.replace(/\]/g, '\\]');
    const destination = '<assets/' + asset.bundleName.replace(/>/g, '%3E') + '>';
    links.push(/\.pdf$/i.test(asset.sourceName)
      ? '![[assets/' + escapeWikiLinkSegment(asset.bundleName) + ']]'
      : '- [' + label + '](' + destination + ')');
  }
  if (links.length === 0) return markdown;
  const heading = '## Ulysses Attachments';
  return (markdown ? markdown.trimEnd() + '\n\n' : '') + heading + '\n\n' + links.join('\n');
}

function escapeWikiLinkSegment(value) {
  return value
    .replace(/%/g, '%25')
    .replace(/#/g, '%23')
    .replace(/\^/g, '%5E')
    .replace(/\[/g, '%5B')
    .replace(/\]/g, '%5D')
    .replace(/\|/g, '%7C');
}

function allocateAssets(mediaFiles, mediaReferences, fileAttachments, warnings) {
  const usedNames = new Set();
  const allReferenceIds = new Set(
    mediaReferences.map(function(reference) { return reference.identifier; })
      .concat(fileAttachments)
      .filter(Boolean),
  );
  const assets = mediaFiles.map(function(file) {
    const referenceIds = Array.from(allReferenceIds).filter(function(identifier) {
      return mediaNameMatches(file.name, identifier);
    });
    const bundleName = uniqueFileName(truncateFileName(sanitizeFileName(file.name, 'attachment'), 180), usedNames);
    return {
      sourcePath: file.path,
      sourceName: file.name,
      bundleName,
      size: file.size,
      referenced: referenceIds.length > 0,
      referenceIds,
    };
  });
  const missing = Array.from(allReferenceIds).filter(function(identifier) {
    return !assets.some(function(asset) { return asset.referenceIds.includes(identifier); });
  });
  for (const identifier of missing) {
    warnings.push('Attachment or media UUID has no matching Media file: ' + identifier);
  }
  return assets;
}

function mediaNameMatches(name, identifier) {
  const needle = stringValue(identifier).trim().toLowerCase();
  if (!needle) return false;
  const lower = name.toLowerCase();
  return lower.includes('.' + needle + '.') || lower === needle || lower.includes(needle);
}

async function sheetImportHash(xmlBytes, metadataPath, mediaFiles) {
  const hash = createHash('sha256');
  hash.update('content.xml\0');
  hash.update(xmlBytes);
  if (await isFile(metadataPath)) {
    hash.update('metadata.plist\0');
    hash.update(await readFile(metadataPath));
  }
  const sorted = [...mediaFiles].sort(function(left, right) {
    return left.name.localeCompare(right.name);
  });
  for (const media of sorted) {
    hash.update('media-name\0' + media.name + '\0');
    hash.update(await readFile(media.path));
  }
  return hash.digest('hex');
}

async function readFavoriteOrder(storagePath, state) {
  const files = await listRegularFiles(storagePath, function(candidate) {
    return /favorite/i.test(path.basename(candidate));
  });
  const result = [];
  for (const file of files) {
    try {
      const value = await readPlist(file.path);
      if (Array.isArray(value.order)) {
        result.push(...value.order.filter(function(item) { return typeof item === 'string'; }));
      }
    } catch (error) {
      warn(state, 'Favorites metadata could not be read at ' + relativeSource(state, file.path) + ': ' + errorMessage(error));
    }
  }
  return result;
}

function applyFavorites(state) {
  for (const entry of state.favoriteEntries) {
    const normalized = normalizeFavoritePath(entry.value);
    const exact = state.currentFavoritePaths.get(entry.storageReference + ':' + normalized);
    if (exact) {
      exact.favorite = true;
      const artifact = state.artifacts.find(function(item) {
        return item.manifestSheet === exact;
      });
      if (artifact) artifact.info.odyssey.favorite = true;
      entry.matched = true;
      state.counts.favoritesCurrent += 1;
    }
  }
  state.counts.favoritesStale = state.favoriteEntries.filter(function(entry) {
    return !entry.matched;
  }).length;
}

function nextNotesOrder(state) {
  const value = state.notesNextOrder;
  state.notesNextOrder += 1000;
  return value;
}

function nextProjectOrder(state, projectId) {
  const value = state.projectNextOrder.get(projectId) ?? 1000;
  state.projectNextOrder.set(projectId, value + 1000);
  return value;
}

function splitLargeBatches(state) {
  const result = [];
  for (const batch of state.batches) {
    const artifacts = state.artifacts.filter(function(item) {
      return item.batchId === batch.id;
    });
    const estimatedEntries = artifacts.reduce(function(sum, artifact) {
      return sum + 2 + artifact.assets.length;
    }, 0);
    if (batch.estimatedBytes <= MOBILE_BATCH_TARGET_BYTES && estimatedEntries <= MAX_BATCH_ENTRIES) {
      result.push(batch);
      continue;
    }

    const parts = [];
    let current = [];
    let currentBytes = 0;
    let currentEntries = 0;
    for (const artifact of artifacts) {
      const artifactBytes = artifactEstimatedBytes(artifact);
      const artifactEntries = 2 + artifact.assets.length;
      const needsSplit = current.length > 0
        && (currentBytes + artifactBytes > MOBILE_BATCH_TARGET_BYTES
          || currentEntries + artifactEntries > MAX_BATCH_ENTRIES);
      if (needsSplit) {
        parts.push({ artifacts: current, bytes: currentBytes, entries: currentEntries });
        current = [];
        currentBytes = 0;
        currentEntries = 0;
      }
      current.push(artifact);
      currentBytes += artifactBytes;
      currentEntries += artifactEntries;
    }
    if (current.length > 0) {
      parts.push({ artifacts: current, bytes: currentBytes, entries: currentEntries });
    }

    const partIds = [];
    for (const [index, part] of parts.entries()) {
      const partNumber = String(index + 1).padStart(2, '0');
      const clone = {
        ...batch,
        id: batch.id + '-part-' + partNumber,
        name: batch.name + ' (' + String(index + 1) + '/' + String(parts.length) + ')',
        sheetCount: part.artifacts.length,
        artifactCount: part.artifacts.length,
        estimatedBytes: part.bytes,
        estimatedEntries: part.entries,
        directoryPath: batch.directoryPath + '-part-' + partNumber,
        zipPath: batch.zipPath.replace(/\.zip$/i, '-part-' + partNumber + '.zip'),
        splitFromBatchId: batch.id,
        part: index + 1,
        partCount: parts.length,
      };
      partIds.push(clone.id);
      result.push(clone);
      for (const artifact of part.artifacts) {
        artifact.batchId = clone.id;
        artifact.manifestSheet.batchId = clone.id;
      }
      if (part.bytes > MOBILE_BATCH_TARGET_BYTES) {
        warn(state, 'A single TextBundle is larger than the mobile-safe batch target: ' + part.artifacts[0].manifestSheet.sourcePath);
      }
    }
    for (const group of state.groups) {
      if (group.batchId !== batch.id) continue;
      group.batchIds = partIds;
      group.batchId = partIds[0] ?? null;
    }
    for (const project of state.projects) {
      if (project.batchId !== batch.id) continue;
      project.batchIds = partIds;
      project.batchId = partIds[0] ?? null;
    }
  }
  state.batches = result;
}

function artifactEstimatedBytes(artifact) {
  return Buffer.byteLength(artifact.markdown + (artifact.markdown.endsWith('\n') ? '' : '\n'), 'utf8')
    + Buffer.byteLength(JSON.stringify(artifact.info, null, 2) + '\n', 'utf8')
    + artifact.assets.reduce(function(sum, asset) { return sum + asset.size; }, 0);
}

function normalizeFavoritePath(value) {
  return normalizeSlash(stringValue(value))
    .replace(/^\.?\//, '')
    .normalize('NFC')
    .toLowerCase();
}

function finalizeBatches(state) {
  for (const batch of state.batches) {
    const artifacts = state.artifacts.filter(function(item) {
      return item.batchId === batch.id;
    });
    batch.artifactCount = artifacts.length;
    batch.estimatedEntries = artifacts.reduce(function(sum, artifact) {
      return sum + 2 + artifact.assets.length;
    }, 0);
    batch.maxEntryBytes = artifacts.reduce(function(maximum, artifact) {
      return Math.max(
        maximum,
        Buffer.byteLength(artifact.markdown + (artifact.markdown.endsWith('\n') ? '' : '\n'), 'utf8'),
        Buffer.byteLength(JSON.stringify(artifact.info, null, 2) + '\n', 'utf8'),
        ...artifact.assets.map(function(asset) { return asset.size; }),
      );
    }, 0);
    if (batch.estimatedBytes > MAX_BATCH_BYTES) {
      warn(state, 'Batch exceeds Ulixes 128 MiB input limit and must be split: ' + batch.name);
      batch.overInputLimit = true;
    } else {
      batch.overInputLimit = false;
    }
    batch.mobileSafeEstimate = batch.estimatedBytes * 2 <= MOBILE_PREFERRED_BUDGET_BYTES
      && batch.estimatedEntries <= MAX_BATCH_ENTRIES
      && batch.maxEntryBytes <= MOBILE_MAX_ENTRY_BYTES;
    batch.mobileImportCompatibleEstimate = batch.mobileSafeEstimate;
    if (batch.maxEntryBytes > MOBILE_MAX_ENTRY_BYTES) {
      warn(state, 'Batch has an entry larger than the 32 MiB mobile archive-entry limit: ' + batch.name);
    }
  }
}

function finalizeCounts(state) {
  state.counts.warnings = state.warnings.length;
  state.counts.excluded_inactive = state.counts.excludedInactiveSheets;
}

function createBatch(state, kind, name, target, storageOrder) {
  const sameKind = state.batches.filter(function(batch) { return batch.kind === kind; }).length + 1;
  const prefix = String(sameKind).padStart(3, '0');
  const safeName = truncateName(sanitizeFileName(name, kind === 'project' ? 'Project' : 'Notes'), 80);
  const category = kind === 'project' ? 'projects' : 'notes';
  const base = prefix + '-' + safeName;
  const batch = {
    id: category + '-' + base,
    kind,
    name,
    target,
    storageOrder,
    sheetCount: 0,
    artifactCount: 0,
    estimatedBytes: 0,
    directoryPath: 'batches/' + category + '/' + base,
    zipPath: 'batches/' + category + '/' + base + '.zip',
    zipRootRule: kind === 'project'
      ? 'ZIP root starts directly with Chapters/ and Extras/. Create/select the Ulixes Project first.'
      : 'ZIP root preserves Inbox/, Trash/, or the original top-level Notes group.',
  };
  state.batches.push(batch);
  return batch;
}

function recordGroup(state, group) {
  state.groups.push(group);
  return group;
}

async function orderedChildGroups(groupPath, metadata, state) {
  const entries = await safeDirectoryEntries(groupPath);
  const groups = entries.filter(function(entry) {
    return entry.isDirectory() && !entry.isSymbolicLink() && isGroupDirectoryName(entry.name);
  });
  const byName = new Map(groups.map(function(entry) {
    return [entry.name.toLowerCase(), entry];
  }));
  const ordered = [];
  const used = new Set();
  for (const reference of stringArray(metadata.childOrder)) {
    const safe = directReference(reference);
    const entry = safe ? byName.get(safe.toLowerCase()) : null;
    if (!entry) {
      warn(state, 'childOrder references a missing or unsafe group: ' + relativeSource(state, groupPath) + '/' + reference);
      continue;
    }
    ordered.push({ name: entry.name, path: path.join(groupPath, entry.name) });
    used.add(entry.name.toLowerCase());
  }
  for (const entry of groups.sort(function(left, right) { return left.name.localeCompare(right.name); })) {
    if (used.has(entry.name.toLowerCase())) continue;
    warn(state, 'Group was not listed in childOrder and was appended safely: ' + relativeSource(state, path.join(groupPath, entry.name)));
    ordered.push({ name: entry.name, path: path.join(groupPath, entry.name) });
  }
  return ordered;
}

async function readGroupMetadata(groupPath, state) {
  const groupInfo = path.join(groupPath, 'Info.ulgroup');
  if (await isFile(groupInfo)) return readOptionalPlist(groupInfo, state);
  return readOptionalPlist(path.join(groupPath, 'Info.ultrash'), state);
}

async function readOptionalPlist(filePath, state) {
  if (!await isFile(filePath)) return {};
  try {
    return await readPlist(filePath);
  } catch (error) {
    warn(state, 'Could not parse plist ' + relativeSource(state, filePath) + ': ' + errorMessage(error));
    return {};
  }
}

function normalizeClusters(value) {
  if (!Array.isArray(value)) return [];
  return value.map(function(cluster) {
    if (Array.isArray(cluster)) return cluster.filter(function(item) { return typeof item === 'string'; });
    return typeof cluster === 'string' ? [cluster] : [];
  }).filter(function(cluster) { return cluster.length > 0; });
}

function groupCollapsed(metadata) {
  if (typeof metadata.collapsed === 'boolean') return metadata.collapsed;
  if (typeof metadata.isCollapsed === 'boolean') return metadata.isCollapsed;
  if (typeof metadata.expanded === 'boolean') return !metadata.expanded;
  return null;
}

function reserveDirectory(state, value) {
  const normalized = normalizeSlash(value).replace(/^\/+|\/+$/g, '');
  if (!normalized) return;
  state.directories.add(normalized);
  state.reservedDestinations.add(normalized.toLowerCase());
}

function reserveNamedDirectory(state, parent, rawName, fallback) {
  const base = truncateName(sanitizeFileName(rawName, stripGroupSuffix(fallback) || 'Untitled'), 100);
  let name = base;
  let suffix = 2;
  while (state.reservedDestinations.has((parent + '/' + name).toLowerCase())) {
    name = truncateName(base, 100 - String(suffix).length) + ' ' + String(suffix);
    suffix += 1;
  }
  const result = parent + '/' + name;
  reserveDirectory(state, result);
  return result;
}

function reserveProjectName(state, rawName, identifier) {
  const base = truncateName(sanitizeFileName(rawName, 'Untitled Project'), 100);
  let name = base;
  let suffix = shortIdentifier(identifier);
  if (!suffix) suffix = '2';
  if (state.reservedProjectNames.has(name.toLowerCase())) {
    name = truncateName(base, 100 - suffix.length - 3) + ' - ' + suffix;
  }
  let counter = 2;
  while (state.reservedProjectNames.has(name.toLowerCase())) {
    name = truncateName(base, 92) + ' - ' + suffix + '-' + String(counter);
    counter += 1;
  }
  state.reservedProjectNames.add(name.toLowerCase());
  return name;
}

function reserveSheetDestination(state, group, fileStem) {
  let stem = fileStem;
  let counter = 2;
  let candidate = group + '/' + stem + '.md';
  while (state.reservedDestinations.has(candidate.toLowerCase())) {
    stem = truncateName(fileStem, 110 - String(counter).length) + ' ' + String(counter);
    candidate = group + '/' + stem + '.md';
    counter += 1;
  }
  state.reservedDestinations.add(candidate.toLowerCase());
  return candidate;
}

function safeSheetStem(title, shortId) {
  const clean = sanitizeFileName(title, 'Untitled');
  const suffix = shortId || sha256String(title).slice(0, 8);
  const suffixText = ' - ' + suffix;
  return truncateName(
    clean,
    SHEET_STEM_MAX_BYTES - Buffer.byteLength(suffixText, 'utf8'),
  ) + suffixText;
}

function extractTitle(markdown) {
  for (const line of markdown.split(/\r?\n/)) {
    const clean = line
      .replace(/<!--.*?-->/g, '')
      .replace(/!\[([^\]]*)\]\(<[^>]*>\)/g, '$1')
      .replace(/\[([^\]]+)\]\(<[^>]*>\)/g, '$1')
      .replace(/\^\[[^\]]*\]/g, '')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/\*\*|__|[*_~=\x60]/g, '')
      .replace(/<!--|-->/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean) return clean;
  }
  return 'Untitled';
}

function metadataDate(value) {
  if (typeof value === 'string') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const milliseconds = (value + 978307200) * 1000;
    const date = new Date(milliseconds);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return null;
}

function extractWordGoal(value) {
  if (typeof value !== 'object' || value === null) return 0;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractWordGoal(item);
      if (found > 0) return found;
    }
    return 0;
  }
  if (stringValue(value.counterIdentifier).toLowerCase() === 'words') {
    return nonnegativeInteger(value.targetResult);
  }
  for (const item of Object.values(value)) {
    const nested = extractWordGoal(item);
    if (nested > 0) return nested;
  }
  return 0;
}

function stableId(value) {
  const clean = stringValue(value).replace(/\.ulysses$/i, '').trim();
  if (/^[a-z0-9][a-z0-9._-]{5,}$/i.test(clean)) return clean;
  return 'ulysses-' + sha256String(clean || 'unknown').slice(0, 24);
}

function shortIdentifier(value) {
  const compact = stringValue(value).replace(/[^a-z0-9]/gi, '');
  return compact.slice(0, 8).toLowerCase();
}

function sha256String(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(function(key) {
      return JSON.stringify(key) + ':' + stableJson(value[key]);
    }).join(',') + '}';
  }
  return JSON.stringify(value);
}

export async function writeMigrationBatches(plan, destinationPath) {
  const requestedDestination = path.resolve(destinationPath);
  const destination = await assertEmptyDestination(requestedDestination, plan.sourceRoot);
  const staging = path.join(destination, '.ulixes-staging');
  await mkdir(staging, { recursive: false });
  let promotionStarted = false;
  try {
    for (const batch of plan.manifest.batches) {
      const artifacts = plan.artifacts.filter(function(item) {
        return item.batchId === batch.id;
      });
      if (artifacts.length === 0) continue;
      const batchDirectory = safeOutputPath(staging, batch.directoryPath);
      await mkdir(batchDirectory, { recursive: true });
      for (const artifact of artifacts) {
        await writeTextBundleDirectory(batchDirectory, artifact);
      }
      const zipPath = safeOutputPath(staging, batch.zipPath);
      await mkdir(path.dirname(zipPath), { recursive: true });
      const zipBytes = await writeBatchZip(zipPath, artifacts);
      batch.actualZipBytes = zipBytes;
      batch.actualMobileBudgetBytes = zipBytes + batch.estimatedBytes;
      batch.mobileSafeActual = batch.actualMobileBudgetBytes <= MOBILE_MAX_INPUT_BYTES
        && batch.maxEntryBytes <= MOBILE_MAX_ENTRY_BYTES;
      batch.mobileImportCompatible = batch.mobileSafeActual;
      if (!batch.mobileSafeActual) {
        const warning = 'Generated ZIP is not directly importable on mobile; import this singleton batch on Mac and let the vault sync: '
          + batch.zipPath + ' (mobile budget ' + formatBytes(batch.actualMobileBudgetBytes)
          + ', max entry ' + formatBytes(batch.maxEntryBytes) + ')';
        batch.mobileFallback = 'Import on Mac, then sync the Obsidian vault to iOS.';
        if (!plan.manifest.warnings.includes(warning)) plan.manifest.warnings.push(warning);
        plan.manifest.counts.warnings = plan.manifest.warnings.length;
      }
    }

    const writtenManifest = structuredClone(plan.manifest);
    writtenManifest.mode = 'write';
    writtenManifest.safety.bodyFilesWritten = true;
    writtenManifest.safety.destination = destination;
    await writeExclusive(
      path.join(staging, 'ulysses-migration-manifest.json'),
      JSON.stringify(writtenManifest, null, 2) + '\n',
    );
    await writeExclusive(
      path.join(staging, 'ulysses-migration-manifest.md'),
      renderManifestMarkdown(writtenManifest),
    );

    const completed = await safeDirectoryEntries(staging);
    for (const entry of completed) {
      if (await pathExists(path.join(destination, entry.name))) {
        throw new Error('Destination changed during conversion; refusing to overwrite ' + entry.name);
      }
    }
    promotionStarted = true;
    for (const entry of completed) {
      await rename(path.join(staging, entry.name), path.join(destination, entry.name));
    }
    await rmdir(staging);
    return writtenManifest;
  } catch (error) {
    throw new Error(
      promotionStarted
        ? 'Conversion stopped without overwriting anything. Some completed outputs may already be in '
          + destination + '; remaining output is isolated at ' + staging + ': ' + errorMessage(error)
        : 'Conversion stopped without overwriting anything. Partial output, if any, remains isolated at '
          + staging + ': ' + errorMessage(error),
    );
  }
}

async function writeTextBundleDirectory(batchDirectory, artifact) {
  const root = safeOutputPath(batchDirectory, artifact.bundleRelativePath);
  await mkdir(path.join(root, 'assets'), { recursive: true });
  await writeExclusive(path.join(root, 'info.json'), JSON.stringify(artifact.info, null, 2) + '\n');
  await writeExclusive(path.join(root, 'text.md'), artifact.markdown + (artifact.markdown.endsWith('\n') ? '' : '\n'));
  for (const asset of artifact.assets) {
    const target = safeOutputPath(path.join(root, 'assets'), asset.bundleName);
    await copyFile(asset.sourcePath, target, fsConstants.COPYFILE_EXCL);
  }
}

async function writeBatchZip(zipPath, artifacts) {
  const blobWriter = new BlobWriter('application/zip');
  const zip = new ZipWriter(blobWriter, { useWebWorkers: false });
  try {
    for (const artifact of artifacts) {
      const root = normalizeSlash(artifact.bundleRelativePath);
      await zip.add(root + '/info.json', new TextReader(JSON.stringify(artifact.info, null, 2) + '\n'));
      await zip.add(root + '/text.md', new TextReader(artifact.markdown + (artifact.markdown.endsWith('\n') ? '' : '\n')));
      for (const asset of artifact.assets) {
        const bytes = new Uint8Array(await readFile(asset.sourcePath));
        await zip.add(root + '/assets/' + asset.bundleName, new Uint8ArrayReader(bytes));
      }
    }
    const blob = await zip.close();
    const bytes = Buffer.from(await blob.arrayBuffer());
    await writeExclusive(zipPath, bytes);
    return bytes.byteLength;
  } catch (error) {
    try {
      await zip.close();
    } catch {
      // Preserve the original failure.
    }
    throw error;
  }
}

async function assertEmptyDestination(destination, sourceRoot) {
  const sourceReal = await realpath(sourceRoot);
  let suppliedStat;
  try {
    suppliedStat = await lstat(destination);
  } catch {
    throw new Error('--write requires an existing empty directory; it will not create or replace one.');
  }
  if (suppliedStat.isSymbolicLink()) {
    throw new Error('--write destination must be a real directory, not a file or symlink.');
  }
  let destinationReal;
  try {
    destinationReal = await realpath(destination);
  } catch {
    throw new Error('--write requires an existing empty directory; it will not create or replace one.');
  }
  if (destinationReal === sourceReal || destinationReal.startsWith(sourceReal + path.sep)) {
    throw new Error('The write destination cannot be inside the source backup.');
  }
  const destinationStat = await lstat(destinationReal);
  if (!destinationStat.isDirectory()) {
    throw new Error('--write destination must be a real directory, not a file or symlink.');
  }
  const entries = await readdir(destinationReal);
  if (entries.length > 0) {
    throw new Error('--write refuses to overwrite an existing non-empty directory.');
  }
  return destinationReal;
}

function safeOutputPath(root, relative) {
  const normalized = normalizeSlash(relative).replace(/^\/+/, '');
  if (!normalized || normalized.split('/').includes('..')) {
    throw new Error('Unsafe output path: ' + relative);
  }
  const result = path.resolve(root, ...normalized.split('/'));
  const rootResolved = path.resolve(root);
  if (!result.startsWith(rootResolved + path.sep)) {
    throw new Error('Output path escapes destination: ' + relative);
  }
  return result;
}

async function writeExclusive(filePath, data) {
  const handle = await open(filePath, 'wx');
  try {
    await handle.writeFile(data);
  } finally {
    await handle.close();
  }
}

export function renderManifestJson(manifest) {
  return JSON.stringify(manifest, null, 2) + '\n';
}

export function renderManifestMarkdown(manifest) {
  const lines = [
    '# Ulysses Backup Migration Manifest',
    '',
    '- Mode: ' + manifest.mode,
    '- Source is read-only: ' + String(manifest.safety.sourceReadOnly),
    '- Active Ulysses library read: ' + String(manifest.safety.activeLibraryRead),
    '- Ordered storages processed: ' + String(manifest.counts.processedStorages),
    '- Sheets: ' + String(manifest.counts.sheets) + ' (' + String(manifest.counts.visibleSheets) + ' visible, ' + String(manifest.counts.trashSheets) + ' trash)',
    '- Media: ' + String(manifest.counts.mediaFiles) + ' files / ' + formatBytes(manifest.counts.mediaBytes),
    '- Excluded inactive sheets: ' + String(manifest.counts.excludedInactiveSheets),
    '- Warnings: ' + String(manifest.counts.warnings),
    '',
    '## Import batches',
    '',
  ];
  for (const batch of manifest.batches) {
    lines.push(
      '- ' + batch.name + ' -> ' + batch.target
      + ' | ' + String(batch.sheetCount) + ' sheets'
      + ' | ZIP: ' + batch.zipPath
      + ' | mobile estimate: ' + (batch.mobileImportCompatibleEstimate ? 'compatible' : 'Mac import recommended')
      + ' | root rule: ' + batch.zipRootRule,
    );
  }
  lines.push('', '## Projects', '');
  for (const project of manifest.projects) {
    lines.push(
      '- ' + project.originalName + ' -> ' + project.destinationPath
      + ' | create in Ulixes before importing batch ' + project.batchId,
    );
  }
  lines.push('', '## Groups', '');
  for (const group of manifest.groups) {
    lines.push(
      '- ' + group.sourcePath + ' -> ' + group.destinationPath
      + ' | icon: ' + (group.userIconName ?? 'none')
      + ' | childOrder: ' + JSON.stringify(group.childOrder),
    );
  }
  lines.push('', '## Sheets', '');
  for (const sheet of manifest.sheets) {
    lines.push(
      '- ' + sheet.sourcePath + ' -> ' + sheet.destinationPath
      + ' | ' + sheet.kind
      + ' | order ' + String(sheet.order)
      + ' | media ' + String(sheet.media.length),
    );
  }
  if (manifest.exclusions.length > 0) {
    lines.push('', '## Excluded storages', '');
    for (const exclusion of manifest.exclusions) {
      lines.push(
        '- ' + exclusion.sourcePath + ': ' + exclusion.reason
        + ' (' + String(exclusion.sheetCount) + ' sheets)',
      );
    }
  }
  if (manifest.warnings.length > 0) {
    lines.push('', '## Warnings', '');
    for (const warning of manifest.warnings) lines.push('- ' + warning);
  }
  return lines.join('\n') + '\n';
}

function warn(state, message) {
  if (state.warningSet.has(message)) return;
  state.warningSet.add(message);
  state.warnings.push(message);
}

function relativeSource(state, value) {
  return normalizeSlash(path.relative(state.sourceRoot, value)) || '.';
}

async function countSheetPackages(root) {
  let count = 0;
  async function visit(directory) {
    for (const entry of await safeDirectoryEntries(directory)) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const child = path.join(directory, entry.name);
      if (entry.name.toLowerCase().endsWith('.ulysses') && await isFile(path.join(child, 'Content.xml'))) {
        count += 1;
      } else {
        await visit(child);
      }
    }
  }
  await visit(root);
  return count;
}

async function listRegularFiles(root, predicate) {
  if (!await isDirectory(root)) return [];
  const result = [];
  async function visit(directory) {
    for (const entry of await safeDirectoryEntries(directory)) {
      if (entry.isSymbolicLink()) continue;
      const child = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(child);
      } else if (entry.isFile() && (!predicate || predicate(child))) {
        const fileStat = await stat(child);
        result.push({ path: child, name: entry.name, size: fileStat.size });
      }
    }
  }
  await visit(root);
  return result;
}

async function safeDirectoryEntries(directory) {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
}

async function isFile(value) {
  try {
    return (await lstat(value)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(value) {
  try {
    const valueStat = await lstat(value);
    return valueStat.isDirectory() && !valueStat.isSymbolicLink();
  } catch {
    return false;
  }
}

async function pathExists(value) {
  try {
    await lstat(value);
    return true;
  } catch {
    return false;
  }
}

function findChildDirectory(entries, expected) {
  return entries.find(function(entry) {
    return entry.isDirectory() && !entry.isSymbolicLink() && entry.name.toLowerCase() === expected.toLowerCase();
  }) ?? null;
}

function isGroupDirectoryName(name) {
  const lower = name.toLowerCase();
  return GROUP_SUFFIXES.some(function(suffix) { return lower.endsWith(suffix); });
}

function stripGroupSuffix(name) {
  return stringValue(name).replace(/-(?:ulgroup|ultrash)$/i, '');
}

function directReference(value) {
  const normalized = normalizeSlash(stringValue(value));
  if (!normalized || normalized.includes('/') || normalized === '.' || normalized === '..') return null;
  return normalized;
}

function findNode(nodes, tag) {
  if (!Array.isArray(nodes)) return null;
  for (const node of nodes) {
    if (node && typeof node === 'object' && Object.prototype.hasOwnProperty.call(node, tag)) return node;
    const currentTag = tagName(node);
    if (!currentTag) continue;
    const nested = findNode(childrenOf(node, currentTag), tag);
    if (nested) return nested;
  }
  return null;
}

function findNodes(nodes, tag, result = []) {
  if (!Array.isArray(nodes)) return result;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (Object.prototype.hasOwnProperty.call(node, tag)) result.push(node);
    const currentTag = tagName(node);
    if (currentTag) findNodes(childrenOf(node, currentTag), tag, result);
  }
  return result;
}

function childrenOf(node, tag) {
  return Array.isArray(node?.[tag]) ? node[tag] : [];
}

function attributesOf(node) {
  return node && typeof node[':@'] === 'object' && node[':@'] !== null ? node[':@'] : {};
}

function tagName(node) {
  if (!node || typeof node !== 'object') return '';
  return Object.keys(node).find(function(key) {
    return key !== ':@' && key !== '#text';
  }) ?? '';
}

function plainText(nodes) {
  if (!Array.isArray(nodes)) return '';
  let result = '';
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (Object.prototype.hasOwnProperty.call(node, '#text')) {
      result += stringValue(node['#text']);
      continue;
    }
    const tag = tagName(node);
    if (tag) result += plainText(childrenOf(node, tag));
  }
  return result;
}

function stringArray(value) {
  return Array.isArray(value) ? value.filter(function(item) { return typeof item === 'string'; }) : [];
}

function stringValue(value) {
  return value === undefined || value === null ? '' : String(value);
}

function nonnegativeInteger(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : 0;
}

function uniqueStrings(values) {
  return Array.from(new Set(values));
}

function sanitizeFileName(value, fallback) {
  const clean = stringValue(value)
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '')
    .trim();
  return clean || fallback;
}

function truncateName(value, limit) {
  const maximum = Math.max(1, limit);
  let result = '';
  let bytes = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character, 'utf8');
    if (bytes + size > maximum) break;
    result += character;
    bytes += size;
  }
  return result.trim();
}

function truncateFileName(value, limit) {
  const extension = path.extname(value);
  if (!extension) return truncateName(value, limit);
  const stem = value.slice(0, -extension.length);
  return truncateName(stem, Math.max(1, limit - Buffer.byteLength(extension, 'utf8'))) + extension;
}

function uniqueFileName(name, used) {
  const extension = path.extname(name);
  const stem = extension ? name.slice(0, -extension.length) : name;
  let candidate = name;
  let counter = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = truncateName(stem, 100 - extension.length - String(counter).length) + ' ' + String(counter) + extension;
    counter += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function replaceExtension(value, replacement) {
  return value.replace(/\.[^/.]+$/, '') + replacement;
}

function stripExtension(value) {
  return value.replace(/\.[^.]+$/, '');
}

function normalizeSlash(value) {
  return stringValue(value).replace(/\\/g, '/');
}

function posixRelative(from, to) {
  return path.posix.relative(normalizeSlash(from), normalizeSlash(to));
}

function formatBytes(value) {
  if (value < 1024) return String(value) + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KiB';
  return (value / (1024 * 1024)).toFixed(1) + ' MiB';
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function usage() {
  return [
    'Usage:',
    '  node scripts/ulysses-backup-converter.mjs <backup.ulbackup> [--format markdown|json]',
    '  node scripts/ulysses-backup-converter.mjs <backup.ulbackup> --write <existing-empty-directory>',
    '',
    'Dry run is the default and writes nothing. --write creates TextBundle batch directories,',
    'directly selectable ZIP batches, and JSON/Markdown manifests. Existing content is never overwritten.',
  ].join('\n');
}

function parseArguments(argv) {
  let source = '';
  let destination = '';
  let format = 'markdown';
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--help' || value === '-h') return { help: true };
    if (value === '--write') {
      destination = argv[++index] ?? '';
      if (!destination) throw new Error('--write requires an existing empty directory.');
      continue;
    }
    if (value === '--format') {
      format = argv[++index] ?? '';
      if (!['markdown', 'json'].includes(format)) throw new Error('--format must be markdown or json.');
      continue;
    }
    if (value === '--json') {
      format = 'json';
      continue;
    }
    if (value.startsWith('-')) throw new Error('Unknown option: ' + value);
    if (source) throw new Error('Only one backup source may be supplied.');
    source = value;
  }
  if (!source) throw new Error('A .ulbackup directory is required.');
  return { help: false, source, destination, format };
}

async function main() {
  try {
    const args = parseArguments(process.argv.slice(2));
    if (args.help) {
      process.stdout.write(usage() + '\n');
      return;
    }
    const plan = await planUlyssesBackup(args.source);
    if (args.destination) {
      const manifest = await writeMigrationBatches(plan, args.destination);
      process.stdout.write(
        'Created ' + String(manifest.batches.length) + ' safe migration batch plan(s) for '
        + String(manifest.counts.sheets) + ' sheets in ' + path.resolve(args.destination) + '\n',
      );
      return;
    }
    process.stdout.write(args.format === 'json'
      ? renderManifestJson(plan.manifest)
      : renderManifestMarkdown(plan.manifest));
  } catch (error) {
    process.stderr.write('Ulysses backup conversion failed: ' + errorMessage(error) + '\n\n' + usage() + '\n');
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  await main();
}
