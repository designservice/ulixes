import { localeForSorting } from './i18n';
import { yieldToHost } from './yield';
import { importString, importValue } from './import-properties';
import { DEFAULT_PROJECTS_FOLDER } from './constants';
import { writingStatistics, type WritingStatistics } from './writing-statistics';
import { RemovalPlan, stamp } from './removal-plan';
import { checkDestination, nextCreationOrder, scanSheetOrders, sheetOrder } from './creation-order';
import { imagePreview } from './image-preview';
import { type BrowseRequest, readSheetText, SheetReadCache } from './sheet-read-cache';
import { copyMarkdown, mediaFolder, newIdentity } from './sheet-model';
import {
  App,
  getFrontMatterInfo,
  normalizePath,
  parseYaml,
  stringifyYaml,
  TAbstractFile,
  TFile,
  TFolder,
} from 'obsidian';
import {
  EXPORTS_FOLDER,
  isInternalProjectFolder as isInternalFolder,
  PROJECT_ARCHIVE_FOLDER,
  PROJECT_FILE,
  PROP_FAVORITE,
  PROP_GOAL,
  PROP_ID,
  PROP_IMPORT_HASH,
  PROP_KIND,
  PROP_ORDER,
  PROP_PROJECT_SOURCE_ID,
  PROP_SORT_INDEX,
  PROP_SOURCE_KEYWORDS,
  PROP_TYPE,
  WRITER_TYPE_PROJECT,
  WRITER_TYPE_SHEET,
} from './constants';
import type {
  GroupRecord,
  LibraryDocumentRecord,
  LibraryDocumentType,
  ManuscriptStudioSettings,
  ProjectRecord,
  SheetPatch,
  SheetRecord,
  WriterKind,
} from './types';
import { processFrontMatterPreservingDates, updateSheetProperties } from './metadata';
import {
  clampGoal,
  combineMarkdownBodies,
  countBodyWords,
  createWriterId,
  dirname,
  frontmatter,
  isSheetHeading,
  isWithinPath,
  joinPath,
  orderBetween,
  needsPortableOrderBackfill,
  rewriteRelativeMarkdownLinks,
  sanitizeName,
  stripFrontmatter,
  timestampForPath,
} from './utils';

const PROP_TRASH_ORIGIN = 'writer-trash-origin';
const PROP_TRASH_GROUP_ORIGIN = 'writer-trash-group-origin';
const PROJECT_TRASH_PATH = 'Extras/Trash';

type MoveSnapshot = { properties: Record<string, unknown>; body: string };
function checkMoveProperties(properties: Record<string, unknown>, expected: Record<string, unknown>): void {
  for (const key of [PROP_ID, PROP_TRASH_ORIGIN, PROP_TRASH_GROUP_ORIGIN]) {
    if (properties[key] !== expected[key]) throw new Error('文稿或恢复位置已更改，请重新确认。');
  }
}

export class WritingRepository {
  private readonly previews = new SheetReadCache();

  cachedTitle(file: TFile): string | undefined {
    return this.previews.cachedTitle(file);
  }

  invalidateSheet(path: string, subtree = false): void {
    this.previews.invalidate(path, subtree);
  }

  constructor(
    private readonly app: App,
    private readonly getSettings: () => ManuscriptStudioSettings,
    private readonly compilation?: {
      openSheets: () => (file: TFile) => string | undefined;
      verifyRemoval?: () => Promise<void>;
      allowed: () => boolean;
    },
  ) {}

  get rootPath(): string {
    return normalizePath(this.getSettings().rootFolder.trim() || DEFAULT_PROJECTS_FOLDER);
  }

  async ensureRoot(): Promise<TFolder> {
    return this.ensureFolder(this.rootPath);
  }

  async ensureFolder(path: string): Promise<TFolder> {
    const normalized = normalizePath(path);
    const existing = this.app.vault.getAbstractFileByPath(normalized);
    if (existing instanceof TFolder) return existing;
    if (existing) throw new Error(`路径已被文件占用：${normalized}`);

    let current = '';
    for (const part of normalized.split('/').filter(Boolean)) {
      current = joinPath(current, part);
      const item = this.app.vault.getAbstractFileByPath(current);
      if (!item) await this.app.vault.createFolder(current);
      else if (!(item instanceof TFolder)) throw new Error(`路径已被文件占用：${current}`);
    }
    const result = this.app.vault.getAbstractFileByPath(normalized);
    if (!(result instanceof TFolder)) throw new Error(`无法创建文件夹：${normalized}`);
    return result;
  }

  async createProject(name: string, goalWords = 0): Promise<ProjectRecord> {
    await this.ensureRoot();
    const safeName = sanitizeName(name, '新项目');
    const projectRoot = this.uniqueFolderPath(joinPath(this.rootPath, safeName));
    this.assertWritable(projectRoot);
    await this.ensureFolder(projectRoot);
    await this.ensureFolder(joinPath(projectRoot, 'Chapters'));
    await this.ensureFolder(joinPath(projectRoot, 'Extras', 'Templates'));
    await this.ensureFolder(joinPath(projectRoot, 'Extras', 'Trash'));

    const goal = clampGoal(goalWords);
    const file = goal > 0 ? await this.createProjectMetadata(projectRoot, goal) : null;
    return {
      id: file ? recordId(this.frontmatterFor(file)?.[PROP_ID], projectRoot) : projectRoot,
      name: projectRoot.split('/').pop() ?? safeName,
      rootPath: projectRoot,
      file,
      goalWords: goal,
    };
  }

  async listProjects(): Promise<ProjectRecord[]> {
    const root = this.app.vault.getAbstractFileByPath(this.rootPath);
    if (!(root instanceof TFolder)) return [];

    const projects: ProjectRecord[] = [];
    const append = (child: TFolder, archived: boolean): void => {
      const projectFile = this.app.vault.getAbstractFileByPath(joinPath(child.path, PROJECT_FILE));
      const metadataFile = projectFile instanceof TFile ? projectFile : null;
      const properties = metadataFile ? this.frontmatterFor(metadataFile) : undefined;
      const sourceId = importString(properties, PROP_PROJECT_SOURCE_ID);
      projects.push({
        id: recordId(properties?.[PROP_ID], child.path),
        name: child.name,
        rootPath: child.path,
        file: metadataFile,
        goalWords: clampGoal(properties?.[PROP_GOAL]),
        archived,
        ...(sourceId !== undefined
          ? { ulyssesSourceId: sourceId }
          : {}),
      });
    };
    for (const child of root.children) {
      if (!(child instanceof TFolder)) continue;
      if (child.name === PROJECT_ARCHIVE_FOLDER) {
        for (const archivedProject of child.children) {
          if (archivedProject instanceof TFolder) append(archivedProject, true);
        }
      } else {
        append(child, false);
      }
    }
    const locale = localeForSorting(this.getSettings().language ?? 'auto');
    return projects.sort((a, b) => (
      Number(Boolean(a.archived)) - Number(Boolean(b.archived))
      || a.name.localeCompare(b.name, locale)
    ));
  }

  async renameProject(projectRoot: string, name: string): Promise<TFolder> {
    this.assertWritable(projectRoot);
    const sourcePath = this.requireProjectRoot(projectRoot);
    const source = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!(source instanceof TFolder)) throw new Error('没有找到指定的写作项目。');
    const destination = joinPath(dirname(sourcePath), sanitizeName(name, source.name));
    this.assertWritable(destination);
    if (destination === sourcePath) return source;
    if (this.app.vault.getAbstractFileByPath(destination)) {
      throw new Error(`已经存在同名项目：${destination.split('/').pop() ?? destination}`);
    }
    await this.app.fileManager.renameFile(source, destination);
    const renamed = this.app.vault.getAbstractFileByPath(destination);
    return renamed instanceof TFolder ? renamed : source;
  }

  private assertWritable(path: string): void {
    if (isWithinPath(path, joinPath(this.rootPath, PROJECT_ARCHIVE_FOLDER))) {
      throw new Error('归档项目为只读。');
    }
  }

  isArchivedProjectRoot(projectRoot: string): boolean {
    return dirname(normalizePath(projectRoot)) === joinPath(this.rootPath, PROJECT_ARCHIVE_FOLDER);
  }

  async archiveProject(projectRoot: string): Promise<TFolder> {
    const sourcePath = this.requireProjectRoot(projectRoot);
    const source = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!(source instanceof TFolder)) throw new Error('没有找到指定的写作项目。');
    if (this.isArchivedProjectRoot(sourcePath)) return source;
    const archiveRoot = joinPath(this.rootPath, PROJECT_ARCHIVE_FOLDER);
    await this.ensureFolder(archiveRoot);
    const destination = this.uniqueFolderPath(joinPath(archiveRoot, source.name));
    await this.app.fileManager.renameFile(source, destination);
    const archived = this.app.vault.getAbstractFileByPath(destination);
    return archived instanceof TFolder ? archived : source;
  }

  async restoreProject(projectRoot: string): Promise<TFolder> {
    const sourcePath = this.requireProjectRoot(projectRoot);
    const source = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!(source instanceof TFolder)) throw new Error('没有找到指定的归档项目。');
    if (!this.isArchivedProjectRoot(sourcePath)) return source;
    const destination = this.uniqueFolderPath(joinPath(this.rootPath, source.name));
    await this.app.fileManager.renameFile(source, destination);
    const restored = this.app.vault.getAbstractFileByPath(destination);
    return restored instanceof TFolder ? restored : source;
  }

  // Match the sidebar at every level, keeping new siblings after manually ranked ones.
  private projectFolders(folder: TFolder): TFolder[] {
    const locale = localeForSorting(this.getSettings().language ?? 'auto');
    const saved = this.getSettings().navigationOrders?.['folder:' + folder.path] ?? [];
    const rank = new Map(saved.map((path, index) => [path, index]));
    return folder.children
      .filter((child): child is TFolder => child instanceof TFolder && !isInternalFolder(child.name))
      .sort((a,b) => (rank.get(a.path) ?? saved.length) - (rank.get(b.path) ?? saved.length)
        || a.name.localeCompare(b.name, locale));
  }

  async listGroups(projectRoot: string): Promise<GroupRecord[]> {
    this.assertInsideProject(projectRoot, projectRoot);
    const root = this.app.vault.getAbstractFileByPath(projectRoot);
    if (!(root instanceof TFolder)) return [];

    const groups: GroupRecord[] = [{
      name: '全部文稿',
      path: root.path,
      depth: 0,
      projectRoot,
    }];

    const visit = (folder: TFolder, depth: number): void => {
      for (const child of this.projectFolders(folder)) {
        groups.push({
          name: child.name,
          path: child.path,
          depth,
          projectRoot,
        });
        visit(child, depth + 1);
      }
    };
    visit(root, 1);
    return groups;
  }

  async defaultMainGroup(projectRoot: string): Promise<string> {
    const rootPath = this.requireProjectRoot(projectRoot);
    const root = this.app.vault.getAbstractFileByPath(rootPath);
    if (!(root instanceof TFolder)) throw new Error('没有找到指定的写作项目。');

    const existing = this.projectFolders(root).find(child => child.name !== 'Extras');
    if (existing) return existing.path;

    this.assertWritable(rootPath);
    return (await this.ensureFolder(this.uniqueFolderPath(joinPath(rootPath, 'Content')))).path;
  }

  hasDirectDocuments(folderPath: string): boolean {
    const folder = this.app.vault.getAbstractFileByPath(normalizePath(folderPath));
    return folder instanceof TFolder && folder.children.some((child) => child instanceof TFile
      && child.name !== PROJECT_FILE && (child.extension === 'md' || nativeDocumentTypeFor(child) !== null));
  }

  // Statistics do not need sorted previews or a second copy of the book.
  // Keep only file references and one batch of bodies, and let navigation cancel it.
  async projectStatistics(projectRoot: string, current: () => boolean) {
    const root = this.app.vault.getAbstractFileByPath(projectRoot);
    if (!(root instanceof TFolder)) throw new Error('未找到写作项目。');
    const active = () => current() && (!this.compilation || this.compilation.allowed());
    if (!active()) return null;
    const live = this.compilation?.openSheets();
    const extras = joinPath(projectRoot, 'Extras');
    const stack = [root];
    const files: Array<{file: TFile; path: string}> = [];
    let lastYield = performance.now();
    let visited = 0;
    while (stack.length) {
      for (const child of stack.pop()!.children) {
        if (child instanceof TFolder && child.path !== extras && !isInternalFolder(child.name)) stack.push(child);
        if (child instanceof TFile && child.extension === 'md' && child.name !== PROJECT_FILE) {
          files.push({file: child, path: child.path});
        }
        if (++visited % 512 === 0 && performance.now() - lastYield >= 8) {
          await yieldToHost();
          if (!active()) return null;
          lastYield = performance.now();
        }
      }
    }
    const sum = writingStatistics('');
    const keys = Object.keys(sum) as (keyof WritingStatistics)[];
    let count = 0;
    for (let i = 0; i < files.length; i += 12) {
      if (!active()) return null;
      checkDestination(this.app, root, projectRoot);
      const batch = files.slice(i, i + 12);
      const texts = await Promise.all(batch.map(async ({file, path}) => {
        if (file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file) throw new Error('文稿已移动。');
        return live?.(file) ?? readSheetText(this.app.vault, file);
      }));
      for (const [index, text] of texts.entries()) {
        if (!active()) return null;
        const {file, path} = batch[index]!;
        if (file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file) throw new Error('文稿已移动。');
        const properties = this.frontmatterFromContent(text) ?? this.frontmatterFor(file);
        if (properties?.[PROP_KIND] !== 'material') {
          const stats = writingStatistics(stripFrontmatter(text));
          for (const key of keys) sum[key] += stats[key];
          count++;
        }
        if (performance.now() - lastYield >= 8) {
          await yieldToHost();
          lastYield = performance.now();
        }
      }
    }
    if (!active()) return null;
    checkDestination(this.app, root, projectRoot);
    return { ...sum, count };
  }

  async listSheets(folderPath: string, recursive = false, excludeFolder?: string, current?: BrowseRequest,
    draftText?: (file: TFile) => Promise<string>,
    capture?: (files: TFile[], folders: TFolder[]) => void,
  ): Promise<SheetRecord[]> {
    return this.collectSheets(folderPath, recursive, excludeFolder, current, true, draftText, capture);
  }

  private async collectSheets(folderPath: string, recursive: boolean, excludeFolder: string | undefined,
    current: BrowseRequest | undefined, sortSheets: boolean, draftText?: (file: TFile) => Promise<string>,
    capture?: (files: TFile[], folders: TFolder[]) => void,
  ): Promise<SheetRecord[]> {
    const folder = this.app.vault.getAbstractFileByPath(normalizePath(folderPath));
    if (!(folder instanceof TFolder)) return [];
    const files: TFile[] = [];

    const folders: TFolder[] = [];
    const groupRank = draftText ? new Map<string, number>() : null;
    const visit = (current: TFolder): void => {
      if (capture) folders.push(current);
      groupRank?.set(current.path, groupRank.size);
      for (const child of current.children) {
        if (child instanceof TFile && child.extension === 'md' && child.name !== PROJECT_FILE) files.push(child);
        else if (!groupRank && recursive && child instanceof TFolder
          && child.path !== excludeFolder && !isInternalFolder(child.name)) visit(child);
      }
      if (groupRank && recursive) {
        for (const child of this.projectFolders(current)) if (child.path !== excludeFolder) visit(child);
      }
    };
    visit(folder);
    capture?.(files, folders);

    // Outside the Library, exports and mutations must reread the current Markdown.
    const pending = current?.pendingProjects;
    const protect = pending?.size ? (victim: TFile) => pending.has(this.findProjectRoot(victim) ?? '') : undefined;
    const sheets = await this.previews.list(files, file => {
      if (draftText) return draftText(file).then(text => this.getSheet(file, text));
      return current ? this.previews.read(file, () => this.readSheet(file), protect) : this.getSheet(file);
    }, current, !sortSheets && !draftText && current?.phone ? current.phoneIndex : undefined);
    // Document lists sort Markdown together with Canvas and Base just once.
    if (!sortSheets) return sheets;
    const locale = localeForSorting(this.getSettings().language ?? 'auto');
    return sheets.sort((a, b) => {
      if (recursive && a.groupPath !== b.groupPath) {
        if (groupRank) return (groupRank.get(a.groupPath) ?? groupRank.size) - (groupRank.get(b.groupPath) ?? groupRank.size);
        return a.groupPath.localeCompare(b.groupPath, locale);
      }
      return a.order - b.order || a.title.localeCompare(b.title, locale);
    });
  }

  async listDocuments(folderPath: string, recursive = false, excludeFolder?: string, current?: BrowseRequest): Promise<LibraryDocumentRecord[]> {
    const normalized = normalizePath(folderPath);
    const folder = this.app.vault.getAbstractFileByPath(normalized);
    if (!(folder instanceof TFolder)) return [];

    const sheets = await this.collectSheets(normalized, recursive, excludeFolder, current, false);
    if (current && !current()) return [];
    const documents: LibraryDocumentRecord[] = sheets.map(documentFromSheet);
    const visit = (current: TFolder): void => {
      for (const child of current.children) {
        if (child instanceof TFolder) {
          if (recursive && child.path !== excludeFolder && !isInternalFolder(child.name)) visit(child);
          continue;
        }
        if (!(child instanceof TFile)) continue;
        const documentType = nativeDocumentTypeFor(child);
        if (!documentType) continue;
        documents.push(nativeDocumentRecord(
          child,
          documentType,
          this.getSettings().nativeDocumentOrders?.[child.path] ?? Number.MAX_SAFE_INTEGER,
        ));
      }
    };
    visit(folder);

    const locale = localeForSorting(this.getSettings().language ?? 'auto');
    return documents.sort((left, right) => {
      if (recursive && left.groupPath !== right.groupPath) {
        return left.groupPath.localeCompare(right.groupPath, locale);
      }
      const leftOrder = left.order;
      const rightOrder = right.order;
      return leftOrder - rightOrder
        || right.file.stat.mtime - left.file.stat.mtime
        || left.title.localeCompare(right.title, locale);
    });
  }

  async getSheet(file: TFile, editorContent?: string, browsing = false): Promise<SheetRecord | null> {
    if (file.extension.toLowerCase() !== 'md' || file.name === PROJECT_FILE) return null;
    if (browsing && editorContent === undefined) return this.previews.read(file, () => this.readSheet(file));
    return this.readSheet(file, editorContent);
  }

  private async readSheet(file: TFile, editorContent?: string): Promise<SheetRecord> {
    let markdown = editorContent;
    let properties = editorContent === undefined ? this.frontmatterFor(file)
      : this.frontmatterFromContent(editorContent) ?? this.frontmatterFor(file) ?? {};
    if (!properties) {
      markdown ??= await readSheetText(this.app.vault, file);
      properties = this.frontmatterFromContent(markdown) ?? properties;
    }
    properties ??= {};
    markdown ??= await readSheetText(this.app.vault, file);
    return sheetFromMarkdown(file, properties, markdown);
  }

  async createGroup(projectRoot: string, parentPath: string, name: string): Promise<TFolder> {
    this.assertWritable(projectRoot);
    this.assertInsideProject(parentPath, projectRoot);
    const safeName = sanitizeName(name, '新分组');
    if (isInternalFolder(safeName.toLowerCase())) throw new Error('Reserved Ulixes group name');
    const path = this.uniqueFolderPath(joinPath(parentPath, safeName));
    return this.ensureFolder(path);
  }

  async renameGroup(projectRoot: string, groupPath: string, name: string): Promise<TFolder> {
    this.assertWritable(projectRoot);
    const root = this.requireProjectRoot(projectRoot);
    const sourcePath = normalizePath(groupPath);
    this.assertInsideProject(sourcePath, root);
    if (sourcePath === root) throw new Error('项目根目录不能作为组重命名。');
    const relativePath = sourcePath.slice(root.length + 1);
    if (relativePath === 'Extras'
      || relativePath === 'Extras/Templates'
      || relativePath === PROJECT_TRASH_PATH
      || isInternalFolder(sourcePath.split('/').pop() ?? '')) {
      throw new Error('Ulixes 的结构组不能重命名。');
    }
    const folder = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!(folder instanceof TFolder) || this.findProjectRoot(folder) !== root) {
      throw new Error('没有找到指定的项目组。');
    }
    const safeName = sanitizeName(name, folder.name);
    if (safeName === folder.name) return folder;
    if (isInternalFolder(safeName.toLowerCase())) throw new Error('Reserved Ulixes group name');
    const destination = this.uniqueFolderPath(joinPath(dirname(sourcePath), safeName));
    await this.app.fileManager.renameFile(folder, destination);
    return folder;
  }

  /**
   * Moves an ordinary Project group into the Project's own Trash. Keeping the
   * folder intact preserves nested documents and attachments; Markdown sheets
   * also remember their original parent so an individual restore can recreate
   * the deleted group hierarchy later.
   */
  async moveGroupToTrash(groupPath: string, projectRoot: string, expected?: RemovalPlan): Promise<TFolder> {
    this.assertWritable(projectRoot);
    const root = this.requireProjectRoot(projectRoot);
    const sourcePath = normalizePath(groupPath);
    this.assertInsideProject(sourcePath, root);
    const relativePath = sourcePath.slice(root.length + 1);
    const trashRoot = joinPath(root, PROJECT_TRASH_PATH);
    if (!relativePath
      || relativePath === 'Extras'
      || relativePath === 'Extras/Templates'
      || relativePath === PROJECT_TRASH_PATH
      || isWithinPath(sourcePath, trashRoot)
      || isInternalFolder(sourcePath.split('/').pop() ?? '')) {
      throw new Error('Ulixes 的结构组不能删除。');
    }
    const source = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!(source instanceof TFolder) || this.findProjectRoot(source) !== root) {
      throw new Error('没有找到指定的项目组。');
    }

    const plan = expected ?? new RemovalPlan([source]);
    plan.check(this.app, source);
    this.checkMoveAllowed();
    const trash = await this.ensureFolder(trashRoot);
    const checkGroup = () => {
      this.checkMoveAllowed();
      checkDestination(this.app, trash, trashRoot);
      plan.check(this.app, source, false);
    };
    const stamped = new Map<TFile, { origin: unknown; group: unknown; id: unknown }>();
    try {
      for (const file of plan.postorder) {
        if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md' || file.name === PROJECT_FILE) continue;
        checkGroup();
        plan.check(this.app, file);
        const snapshot = await this.readMoveSnapshot(file);
        checkGroup();
        plan.check(this.app, file);
        await processFrontMatterPreservingDates(this.app, file, (properties: Record<string, unknown>) => {
          checkGroup();
          plan.check(this.app, file);
          checkMoveProperties(properties, snapshot.properties);
          stamped.set(file, { origin: properties[PROP_TRASH_ORIGIN], group: properties[PROP_TRASH_GROUP_ORIGIN], id: properties[PROP_ID] });
          properties[PROP_TRASH_ORIGIN] = dirname(file.path);
          properties[PROP_TRASH_GROUP_ORIGIN] = sourcePath;
        });
        plan.afterMetadataWrite(this.app, file);
        await this.verifyMoveWrite(plan, file, snapshot, dirname(file.path), sourcePath);
        plan.check(this.app, file);
      }
      checkGroup();
      plan.check(this.app, source);
      const destination = this.uniqueFolderPath(joinPath(trashRoot, source.name));
      await this.app.fileManager.renameFile(source, destination);
      return source;
    } catch (error) {
      // Undo only our own markers on unchanged files, never restore a body.
      let skipped = 0;
      for (const [file, before] of stamped) {
        try {
          this.checkMoveAllowed();
          plan.check(this.app, file);
          await processFrontMatterPreservingDates(this.app, file, properties => {
            this.checkMoveAllowed();
            plan.check(this.app, file);
            if (properties[PROP_ID] !== before.id || properties[PROP_TRASH_ORIGIN] !== dirname(file.path)
              || properties[PROP_TRASH_GROUP_ORIGIN] !== sourcePath) throw new Error('恢复位置已更改。');
            restoreProperty(properties, PROP_TRASH_ORIGIN, before.origin);
            restoreProperty(properties, PROP_TRASH_GROUP_ORIGIN, before.group);
          });
        } catch { skipped++; }
      }
      if (skipped) throw new Error(`${errorMessage(error)}；有 ${skipped} 篇文稿的恢复位置未能回滚。`);
      throw error;
    }
  }

  async createSheet(
    projectRoot: string,
    groupPath: string,
    title: string,
    kind: WriterKind = 'draft',
  ): Promise<TFile> {
    this.assertWritable(projectRoot);
    this.assertInsideProject(groupPath, projectRoot);
    const folder = await this.ensureFolder(groupPath);
    const order = await this.nextSheetOrder(projectRoot);
    checkDestination(this.app, folder, groupPath);
    const safeTitle = sanitizeName(title, '未命名稿片');
    const path = this.uniqueFilePath(joinPath(groupPath, `${safeTitle}.md`));
    const content = `${frontmatter({
      [PROP_TYPE]: WRITER_TYPE_SHEET,
      ...newIdentity(),
      [PROP_KIND]: kind,
      [PROP_ORDER]: order,
      [PROP_SORT_INDEX]: order,
      [PROP_FAVORITE]: false,
      [PROP_GOAL]: this.getSettings().defaultGoalWords,
    })}\n`;
    return this.app.vault.create(path, content);
  }

  async createDocument(
    projectRoot: string,
    groupPath: string,
    title: string,
    documentType: LibraryDocumentType,
    kind: WriterKind = 'draft',
  ): Promise<TFile> {
    this.assertWritable(projectRoot);
    if (documentType === 'markdown') {
      return this.createSheet(projectRoot, groupPath, title, kind);
    }
    const root = this.requireProjectRoot(projectRoot);
    const target = await this.ensureProjectGroup(root, groupPath);
    const fallback = documentType === 'canvas' ? 'Canvas' : 'Base';
    const path = this.uniqueFilePath(joinPath(target.path, `${sanitizeName(title, fallback)}.${documentType}`));
    // A Canvas or Base has nowhere to keep frontmatter, so the order key that
    // puts it at the top of the list — exactly where a new sheet lands — is
    // remembered in settings against its path.
    const settings = this.getSettings();
    settings.nativeDocumentOrders ??= {};
    settings.nativeDocumentOrders[path] = await this.nextSheetOrder(root);
    if (documentType === 'canvas') {
      return this.app.vault.create(path, '{\n  "nodes": [],\n  "edges": []\n}\n');
    }
    return this.app.vault.create(path, `${stringifyYaml({
      filters: { and: [
        'file.inFolder(this.file.folder)',
        'file.path != this.file.path',
      ] },
      views: [{ type: 'table', name: 'Files', order: ['file.name', 'file.mtime'] }],
    })}\n`);
  }

  async duplicateSheetToGroup(
    source: TFile,
    projectRoot: string,
    targetGroup: string,
    kind?: WriterKind,
    sourceContent?: string,
  ): Promise<TFile> {
    this.assertWritable(projectRoot);
    const root = this.requireProjectRoot(projectRoot);
    this.requireFileInProject(source, root);
    const sourcePath = source.path;
    const revision = stamp(source);
    const content = sourceContent ?? await this.app.vault.cachedRead(source);
    const targetFolder = await this.ensureProjectGroup(root, targetGroup);
    const target = targetFolder.path;
    const order = await this.nextSheetOrder(root);
    checkDestination(this.app, targetFolder, target);
    if (source.path !== sourcePath || stamp(source) !== revision || this.app.vault.getAbstractFileByPath(sourcePath) !== source) {
      throw new Error('文稿已变化，请重新复制。');
    }
    const destination = this.uniqueFilePath(joinPath(target, `${sanitizeName(source.basename, '未命名稿片')}.md`));
    const copy = copyMarkdown(content, (properties, body) => {
      properties[PROP_ORDER] = order;
      properties[PROP_SORT_INDEX] = order;
      properties[PROP_TYPE] = WRITER_TYPE_SHEET;
      properties[PROP_KIND] = kind ?? (properties[PROP_KIND] === 'material' ? 'material' : 'draft');
      delete properties[PROP_TRASH_ORIGIN];
      delete properties[PROP_TRASH_GROUP_ORIGIN];
      const from = dirname(sourcePath);
      return from === target ? body : rewriteRelativeMarkdownLinks(body, from, target);
    });
    return this.app.vault.create(destination, copy);
  }

  private checkMoveAllowed(): void {
    if (this.compilation && !this.compilation.allowed()) throw new Error('已停止移动。');
  }

  // Notes and native documents have no project trash metadata to rewrite.
  async moveDocument(source: TFile, target: string, plan = new RemovalPlan([source]), create = false): Promise<void> {
    plan.check(this.app, source);
    this.checkMoveAllowed();
    this.assertWritable(source.path);
    this.assertWritable(target);
    const owner = this.findProjectRoot(source);
    if (owner && (this.isArchivedProjectRoot(owner) || !isWithinPath(target, owner))) {
      throw new Error('不能移动归档或跨项目文件。');
    }
    const folder = create ? await this.ensureFolder(target) : this.app.vault.getAbstractFileByPath(target);
    if (!(folder instanceof TFolder)) throw new Error('目标组已不存在。');
    checkDestination(this.app, folder, target);
    plan.check(this.app, source);
    this.checkMoveAllowed();
    if (owner !== this.findProjectRoot(source) || owner !== this.findProjectRoot(folder)) {
      throw new Error('文件或目标组的所属项目已变更。');
    }
    if (dirname(source.path) === target) return;
    await this.app.fileManager.renameFile(source, this.uniqueFilePath(joinPath(target, source.name)));
  }

  async moveSheetToGroup(source: TFile, projectRoot: string, targetGroup: string): Promise<TFile> {
    this.assertWritable(projectRoot);
    const root = this.requireProjectRoot(projectRoot);
    const plan = new RemovalPlan([source]);
    this.requireFileInProject(source, root);
    const target = normalizePath(targetGroup);
    const existing = this.app.vault.getAbstractFileByPath(target);
    this.checkMoveAllowed();
    const snapshot = await this.readMoveSnapshot(source);
    plan.check(this.app, source);
    this.checkMoveAllowed();
    if (existing instanceof TFolder) checkDestination(this.app, existing, target);
    return this.finishSheetMove(source, root, target, plan, snapshot);
  }

  private async finishSheetMove(source: TFile, root: string, target: string, plan: RemovalPlan,
    snapshot: MoveSnapshot): Promise<TFile> {
    const expected = snapshot.properties;
    const original = source.path;
    const checkSource = () => {
      if (source.path !== original || this.app.vault.getAbstractFileByPath(original) !== source
        || (this.compilation && !this.compilation.allowed())) throw new Error('文稿已移动或不可用。');
    };
    const targetFolder = await this.ensureProjectGroup(root, target);
    plan.check(this.app, source);
    checkSource();
    checkDestination(this.app, targetFolder, target);
    const currentGroup = dirname(source.path);
    if (currentGroup === target) return source;
    const trashRoot = joinPath(root, PROJECT_TRASH_PATH);
    const sourceInTrash = isWithinPath(currentGroup, trashRoot);
    const targetInTrash = isWithinPath(target, trashRoot);
    let previousTrashOrigin: unknown;
    let previousTrashGroupOrigin: unknown;
    const changesTrashState = sourceInTrash !== targetInTrash;

    if (changesTrashState) {
      await this.app.fileManager.processFrontMatter(source, (properties: Record<string, unknown>) => {
        checkSource();
        plan.check(this.app, source);
        checkDestination(this.app, targetFolder, target);
        checkMoveProperties(properties, expected);
        previousTrashOrigin = properties[PROP_TRASH_ORIGIN];
        previousTrashGroupOrigin = properties[PROP_TRASH_GROUP_ORIGIN];
        if (targetInTrash) {
          properties[PROP_TRASH_ORIGIN] = currentGroup;
          delete properties[PROP_TRASH_GROUP_ORIGIN];
        } else {
          delete properties[PROP_TRASH_ORIGIN];
          delete properties[PROP_TRASH_GROUP_ORIGIN];
        }
      });
    }

    try {
      if (changesTrashState) {
        checkSource();
        plan.afterMetadataWrite(this.app, source);
        await this.verifyMoveWrite(plan, source, snapshot, targetInTrash ? currentGroup : undefined, undefined);
      }
      plan.check(this.app, source);
      const destination = this.uniqueFilePath(joinPath(target, source.name));
      checkSource();
      checkDestination(this.app, targetFolder, target);
      // FileManager is the public link-safe move API. It lets Obsidian update
      // backlinks according to the user's link preferences.
      await this.app.fileManager.renameFile(source, destination);
    } catch (error) {
      if (changesTrashState) {
        try {
          checkSource();
          plan.check(this.app, source);
          await this.app.fileManager.processFrontMatter(source, (properties: Record<string, unknown>) => {
            checkSource();
            plan.check(this.app, source);
            if (properties[PROP_ID] !== expected[PROP_ID]
              || properties[PROP_TRASH_ORIGIN] !== (targetInTrash ? currentGroup : undefined)
              || properties[PROP_TRASH_GROUP_ORIGIN] !== undefined) throw new Error('恢复位置已更改。');
            restoreProperty(properties, PROP_TRASH_ORIGIN, previousTrashOrigin);
            restoreProperty(properties, PROP_TRASH_GROUP_ORIGIN, previousTrashGroupOrigin);
          });
        } catch (rollbackError) {
          throw new Error(`${errorMessage(error)}；Trash 元数据回滚失败：${errorMessage(rollbackError)}`);
        }
      }
      throw error;
    }
    return source;
  }

  async moveSheetToTrash(source: TFile, projectRoot: string): Promise<TFile> {
    const root = this.requireProjectRoot(projectRoot);
    return this.moveSheetToGroup(source, root, joinPath(root, PROJECT_TRASH_PATH));
  }

  async restoreSheetFromTrash(source: TFile, projectRoot: string): Promise<TFile> {
    this.assertWritable(projectRoot);
    const root = this.requireProjectRoot(projectRoot);
    const plan = new RemovalPlan([source]);
    this.requireFileInProject(source, root);
    this.checkMoveAllowed();
    const trashRoot = joinPath(root, PROJECT_TRASH_PATH);
    if (!isWithinPath(source.path, trashRoot)) throw new Error('只有 Project Trash 中的文稿可以恢复。');

    const snapshot = await this.readMoveSnapshot(source);
    plan.check(this.app, source);
    this.checkMoveAllowed();
    const { properties } = snapshot;
    const savedOrigin = properties[PROP_TRASH_ORIGIN];
    const deletedGroupOrigin = properties[PROP_TRASH_GROUP_ORIGIN];
    const migrated = this.getSettings().migratedLibraryAt && root.startsWith(DEFAULT_PROJECTS_FOLDER + '/');
    const originPath = (value: string) => migrated
      ? normalizePath(value).replace(/^Ulysses\/Projects\//, DEFAULT_PROJECTS_FOLDER + '/')
      : normalizePath(value);
    const normalizedOrigin = typeof savedOrigin === 'string' ? originPath(savedOrigin) : '';
    if (normalizedOrigin.split('/').some(part => part === '..' || part === '.')) throw new Error('恢复位置无效。');
    const existingOrigin = normalizedOrigin
      && isWithinPath(normalizedOrigin, root)
      && !isWithinPath(normalizedOrigin, trashRoot)
      && this.app.vault.getAbstractFileByPath(normalizedOrigin) instanceof TFolder;
    const mayRecreateDeletedGroup = typeof deletedGroupOrigin === 'string'
      && isWithinPath(normalizedOrigin, originPath(deletedGroupOrigin))
      && isWithinPath(normalizedOrigin, root)
      && !isWithinPath(normalizedOrigin, trashRoot);
    const target = existingOrigin || mayRecreateDeletedGroup
      ? normalizedOrigin
      : await this.defaultMainGroup(root);
    plan.check(this.app, source);
    this.checkMoveAllowed();
    return this.finishSheetMove(source, root, target, plan, snapshot);
  }

  async removeFromProjectTrash(source: TFile, projectRoot: string, plan = new RemovalPlan([source])): Promise<void> {
    const root = this.requireProjectRoot(projectRoot);
    if (this.isArchivedProjectRoot(root)) throw new Error('归档项目为只读。');
    this.requireFileInProject(source, root);
    const trashRoot = joinPath(root, PROJECT_TRASH_PATH);
    if (!isWithinPath(source.path, trashRoot)) {
      throw new Error('删除只允许用于 Project Trash 中的文稿。');
    }
    // Direct repository calls also pin the destination before any await.
    if (!plan.captureDestination(this.app)) throw new Error('删除设置已更改，请重新确认。');
    await plan.checkEditors(this.app);
    await this.compilation?.verifyRemoval?.();
    if (this.requireProjectRoot(projectRoot) !== root || this.isArchivedProjectRoot(root)
      || (this.compilation && !this.compilation.allowed())) throw new Error('删除已停止。');
    await plan.moveToHostTrash(this.app, source, true, () => this.requireProjectRoot(projectRoot) === root
      && !this.isArchivedProjectRoot(root) && (!this.compilation || this.compilation.allowed()));
  }

  async emptyProjectTrash(projectRoot: string, expected?: RemovalPlan): Promise<number> {
    const root = this.requireProjectRoot(projectRoot);
    const trashRoot = joinPath(root, PROJECT_TRASH_PATH);
    if (this.isArchivedProjectRoot(root)) throw new Error('归档项目为只读。');
    const trash = this.app.vault.getAbstractFileByPath(trashRoot);
    if (!trash) return 0;
    if (!(trash instanceof TFolder)) throw new Error('Project Trash 路径已被文件占用。');
    const plan = expected ?? new RemovalPlan(trash.children);
    if (!plan.captureDestination(this.app)) throw new Error('删除设置已更改，请重新确认。');
    await plan.checkEditors(this.app);
    plan.checkRoots(this.app, trash.children);
    const deleted = await plan.removeConfirmedFiles(this.app, async () => {
      await this.compilation?.verifyRemoval?.();
    }, () => this.requireProjectRoot(projectRoot) === root && this.app.vault.getAbstractFileByPath(trashRoot) === trash
      && !this.isArchivedProjectRoot(root) && (!this.compilation || this.compilation.allowed()));
    return deleted;
  }

  async updateSheet(file: TFile, patch: SheetPatch, expectedGoal?: number): Promise<void> {
    this.assertWritable(file.path);
    await updateSheetProperties(this.app, file, patch, expectedGoal, this.getSettings().language, (properties: Record<string, unknown>) => {
      this.assertWritable(file.path);
      properties[PROP_TYPE] = WRITER_TYPE_SHEET;
      if (!properties[PROP_ID]) properties[PROP_ID] = createWriterId();
      if (patch.kind !== undefined) properties[PROP_KIND] = patch.kind;
      if (patch.favorite !== undefined) properties[PROP_FAVORITE] = patch.favorite;
      if (patch.goalWords !== undefined) properties[PROP_GOAL] = clampGoal(patch.goalWords);
      if (patch.order !== undefined) {
        const order = Math.max(1, Math.round(patch.order));
        properties[PROP_ORDER] = order;
        properties[PROP_SORT_INDEX] = order;
      }
    });
  }

  async updateProjectGoal(file: TFile, goalWords: number, expectedGoal?: number): Promise<void> {
    this.assertWritable(file.path);
    await updateSheetProperties(this.app, file, { goalWords }, expectedGoal, this.getSettings().language, (properties: Record<string, unknown>) => {
      this.assertWritable(file.path);
      properties[PROP_GOAL] = clampGoal(goalWords);
    });
  }

  async ensureProjectMetadata(projectRoot: string): Promise<TFile> {
    this.assertWritable(projectRoot);
    const root = this.requireProjectRoot(projectRoot);
    const existing = this.app.vault.getAbstractFileByPath(joinPath(root, PROJECT_FILE));
    if (existing instanceof TFile) return existing;
    if (existing) throw new Error('Project 元数据路径已被文件夹占用。');
    return this.createProjectMetadata(root, 0);
  }

  async reorderSheets(sheets: SheetRecord[], movedId: string, targetIndex: number): Promise<void> {
    const moved = sheets.find((sheet) => sheet.id === movedId);
    if (!moved) return;
    const ordered = sheets.filter((sheet) => sheet.id !== movedId);
    ordered.splice(Math.max(0, Math.min(targetIndex, ordered.length)), 0, moved);
    if (ordered.every((sheet, index) => sheet.id === sheets[index]?.id)) return;

    const movedIndex = ordered.findIndex((sheet) => sheet.id === movedId);
    const previous = movedIndex > 0 ? ordered[movedIndex - 1] : undefined;
    const next = movedIndex < ordered.length - 1 ? ordered[movedIndex + 1] : undefined;
    const sparseOrder = orderBetween(previous?.order, next?.order);
    const projectRoot = this.findProjectRoot(moved.file);
    const projectSheets = projectRoot ? await this.listSheets(projectRoot, true) : sheets;
    const collidesOutsideGroup = sparseOrder !== null && projectSheets.some((sheet) => (
      sheet.id !== moved.id
      && sheet.groupPath !== moved.groupPath
      && sheet.order === sparseOrder
    ));
    if (sparseOrder !== null && !collidesOutsideGroup) {
      await this.writeSheetOrders([{ sheet: moved, nextOrder: sparseOrder }]);
      return;
    }

    let groupIndex = 0;
    const normalized = projectSheets.map((sheet) => (
      sheet.groupPath === moved.groupPath ? ordered[groupIndex++] ?? sheet : sheet
    ));
    await this.writeSheetOrders(normalized
      .map((sheet, index) => ({ sheet, nextOrder: (index + 1) * 1000 }))
      .filter(({ sheet, nextOrder }) => nextOrder !== sheet.order));
  }

  /** Capture both raw keys inside the write transaction. SheetRecord.order
   * is a derived value and cannot represent a missing or divergent key. */
  private async writeSheetOrders(changes: Array<{
    sheet: SheetRecord; nextOrder: number; expected?: { path: string; order: unknown; index: unknown };
  }>): Promise<void> {
    const applied: Array<{ file: TFile; path: string; previous: unknown; index: unknown; written: number }> = [];
    const check = (file: TFile, path: string) => {
      if (file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file
        || (this.compilation && !this.compilation.allowed())) throw new Error('文稿已移动或不可用。');
    };
    try {
      for (const { sheet, nextOrder, expected } of changes) {
        const file = sheet.file;
        const path = expected?.path ?? joinPath(sheet.groupPath, file.name);
        check(file, path);
        await processFrontMatterPreservingDates(this.app, file, (properties: Record<string, unknown>) => {
          check(file, path);
          const previous = properties[PROP_ORDER], index = properties[PROP_SORT_INDEX];
          if (sheetOrder(properties) !== sheet.order
            || (expected && (expected.order !== previous || expected.index !== index))) {
            throw new Error('文稿排序已在其他地方更改。');
          }
          applied.push({ file, path, previous, index, written: nextOrder });
          properties[PROP_ORDER] = nextOrder;
          properties[PROP_SORT_INDEX] = nextOrder;
        });
      }
    } catch (error) {
      const failures: string[] = [];
      for (const { file, path, previous, index, written } of applied.reverse()) {
        try {
          check(file, path);
          await processFrontMatterPreservingDates(this.app, file, (properties: Record<string, unknown>) => {
            check(file, path);
            const order = properties[PROP_ORDER];
            const sort = properties[PROP_SORT_INDEX];
            if (order === previous && sort === index) return;
            // A later edit belongs to its author, not to this rollback.
            if (order !== written || sort !== written) throw new Error('Concurrent order edit');
            restoreProperty(properties, PROP_ORDER, previous);
            restoreProperty(properties, PROP_SORT_INDEX, index);
          });
        } catch {
          failures.push(file.path);
        }
      }
      throw new Error(failures.length > 0
        ? `${errorMessage(error)}；排序回滚未能恢复：${failures.join('、')}`
        : `${errorMessage(error)}；排序未完成，已恢复原顺序。`);
    }
  }

  async ensurePortableProjectOrders(projectRoot: string): Promise<number> {
    this.assertInsideProject(projectRoot, projectRoot);
    const originals = new Map<TFile, { path: string; order: unknown; index: unknown }>();
    await scanSheetOrders(this.app, projectRoot, isInternalFolder, (file, props) => {
      originals.set(file, { path: file.path, order: props[PROP_ORDER], index: props[PROP_SORT_INDEX] });
    });
    if (!needsPortableOrderBackfill(Array.from(originals.values(), state => state.index))) return 0;

    // Legacy projects still need the original group/title tie-breakers.
    const sheets = await this.listSheets(projectRoot, true);
    if (sheets.length !== originals.size) throw new Error('项目内容已变更。');
    const changes = sheets.map((sheet, i) => {
      const expected = originals.get(sheet.file);
      if (!expected || expected.path !== sheet.file.path) throw new Error('项目内容已变更。');
      return { sheet, expected, nextOrder: (i + 1) * 1000 };
    }).filter(({ expected, nextOrder }) => expected.order !== nextOrder || expected.index !== nextOrder);
    await this.writeSheetOrders(changes);
    return changes.length;
  }

  private compilationFolder(projectRoot: string): string {
    return joinPath(this.isArchivedProjectRoot(projectRoot) ? this.getSettings().notesFolder : projectRoot, EXPORTS_FOLDER);
  }

  async draftBody(scopePath: string, projectRoot: string,
    exportSheet?: (file: TFile, markdown: string) => string,
    live = this.compilation?.openSheets(),
  ): Promise<{ body: string; count: number; checkCurrent: () => void }> {
    this.assertInsideProject(scopePath, projectRoot);
    const extras = joinPath(projectRoot, 'Extras');
    // Use the same revision for kind, order, links and prose. A second read
    // could mix a newer body with the previous sheet's metadata.
    const originals = new Map<TFile, {path: string; text: string}>();
    const versions = new Map<TFile, {path: string; version: string; draft?: string}>();
    const scopeFolders = new Map<TFolder, {path: string; groups: TFolder[]; files: TFile[]}>();
    const children = (folder: TFolder) => this.projectFolders(folder)
      .filter(group => scopePath !== projectRoot || group.path !== extras);
    const manuscripts = (folder: TFolder) => folder.children.filter((child): child is TFile =>
      child instanceof TFile && child.extension === 'md' && child.name !== PROJECT_FILE);
    const capture = (files: TFile[], folders: TFolder[]) => {
      for (const folder of folders) {
        scopeFolders.set(folder, {path:folder.path, groups:children(folder), files:manuscripts(folder)});
      }
      for (const file of files) versions.set(file, {path:file.path, version:stamp(file), draft:live?.(file)});
    };
    const same = <T>(before: T[], after: T[]) => before.length === after.length && before.every((item,i) => item === after[i]);
    const checkCurrent = () => {
      this.checkCompilation();
      for (const [folder, {path, groups, files}] of scopeFolders) {
        if (folder.path !== path || this.app.vault.getAbstractFileByPath(path) !== folder
          || !same(groups, children(folder)) || !same(files, manuscripts(folder))) {
          throw new Error('项目组或文稿列表已更改，请重新合并。');
        }
      }
      for (const [file, {path, version, draft}] of versions) {
        if (file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file
          || stamp(file) !== version || live?.(file) !== draft) {
          throw new Error('文稿已移动或更改，请重新合并。');
        }
      }
    };
    const read = async (file: TFile): Promise<string> => {
      this.checkCompilation();
      const before = versions.get(file) ?? {path:file.path, version:stamp(file), draft:live?.(file)};
      if (before.path !== file.path || before.version !== stamp(file)) throw new Error('文稿已移动或更改，请重新合并。');
      const {path, draft} = before;
      versions.set(file, before);
      const text = draft ?? await readSheetText(this.app.vault, file);
      originals.set(file, {path, text});
      return text;
    };
    const sheets = (await this.listSheets(scopePath, true, scopePath === projectRoot ? extras : undefined,
      undefined, read, capture)).filter((sheet) => (
      sheet.kind === 'draft'
      && (scopePath !== projectRoot || !isWithinPath(sheet.file.path, extras))
    ));
    if (sheets.length === 0) throw new Error('当前范围没有可合并的文稿。');

    const exportFolder = this.compilationFolder(projectRoot);
    const bodies: string[] = [];
    for (const sheet of sheets) {
      this.checkCompilation();
      const original = originals.get(sheet.file);
      if (original && (original.path !== sheet.file.path || this.app.vault.getAbstractFileByPath(original.path) !== sheet.file)) {
        throw new Error('文稿已移动，请重新合并。');
      }
      const raw = original?.text ?? await read(sheet.file);
      originals.delete(sheet.file);
      const content = exportSheet ? exportSheet(sheet.file, raw)
        : rewriteRelativeMarkdownLinks(stripFrontmatter(raw), sheet.groupPath, exportFolder);
      if (content.trim()) bodies.push(content);
    }
    if (bodies.length === 0) throw new Error('可合并的文稿均为空白，未生成合并稿。');

    checkCurrent();
    return { body: combineMarkdownBodies(bodies), count: sheets.length, checkCurrent };
  }

  private checkCompilation(): void {
    if (this.compilation && !this.compilation.allowed()) throw new Error('已停止合并文稿。');
  }

  async compile(scopePath: string, projectRoot: string): Promise<TFile> {
    this.checkCompilation();
    const source = this.app.vault.getAbstractFileByPath(scopePath);
    const exportFolder = this.compilationFolder(projectRoot);
    if (!(source instanceof TFolder)) throw new Error('未找到需要合并的组。');
    const checkSource = () => {
      this.checkCompilation();
      if (source.path !== scopePath
        || this.app.vault.getAbstractFileByPath(scopePath) !== source || exportFolder !== this.compilationFolder(projectRoot)) {
        throw new Error('项目或组已移动，请重新合并。');
      }
    };
    checkSource();
    const {body, count, checkCurrent} = await this.draftBody(scopePath, projectRoot);
    checkSource();
    await this.ensureFolder(exportFolder);
    checkSource();
    checkCurrent();
    const scopeName = source.name;
    const name = sanitizeName(`${scopeName}-${timestampForPath()}`);
    const path = this.uniqueFilePath(joinPath(exportFolder, `${name}.md`));
    const content = `${frontmatter({
      [PROP_TYPE]: 'export',
      'writer-source-path': scopePath,
      'writer-sheet-count': count,
      'writer-created-at': new Date().toISOString(),
    })}\n${body}\n`;
    return this.app.vault.create(path, content);
  }

  async getImportedHashes(projectRoot: string): Promise<Set<string>> {
    const root = this.app.vault.getAbstractFileByPath(projectRoot);
    if (!(root instanceof TFolder)) return new Set<string>();
    const files: TFile[] = [];
    const visit = (folder: TFolder): void => {
      for (const child of folder.children) {
        if (child instanceof TFolder) {
          if (!isInternalFolder(child.name)) visit(child);
        } else if (child instanceof TFile && child.extension === 'md' && child.name !== PROJECT_FILE) {
          files.push(child);
        }
      }
    };
    visit(root);

    const hashes = new Set<string>();
    for (const file of files) {
      let properties = this.frontmatterFor(file);
      if (!properties) {
        properties = this.frontmatterFromContent(await this.app.vault.cachedRead(file));
      }
      const hash = importString(properties, PROP_IMPORT_HASH);
      if (properties?.[PROP_TYPE] === WRITER_TYPE_SHEET && hash !== undefined) {
        hashes.add(hash);
      }
    }
    return hashes;
  }

  findProjectRoot(file: TAbstractFile | null): string | null {
    if (!file) return null;
    const root = this.app.vault.getAbstractFileByPath(this.rootPath);
    if (!(root instanceof TFolder) || !isWithinPath(file.path, root.path) || file.path === root.path) return null;
    const archivePath = joinPath(root.path, PROJECT_ARCHIVE_FOLDER);
    let folder = file instanceof TFolder ? file : file.parent;
    while (folder?.parent) {
      if (folder.parent.path === root.path) {
        return folder.name === PROJECT_ARCHIVE_FOLDER ? null : folder.path;
      }
      if (folder.parent.path === archivePath) return folder.path;
      folder = folder.parent;
    }
    return null;
  }

  getAssetsFolder(projectRoot: string, writerId: string): string {
    return mediaFolder(projectRoot, writerId);
  }

  uniqueFilePath(desiredPath: string): string {
    const normalized = normalizePath(desiredPath);
    if (!this.app.vault.getAbstractFileByPath(normalized)) return normalized;
    const folder = dirname(normalized);
    const name = normalized.slice(folder ? folder.length + 1 : 0);
    const dot = name.toLowerCase().endsWith('.ulixes.zip')
      ? name.length - '.ulixes.zip'.length : name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const suffix = dot > 0 ? name.slice(dot) : '';
    let counter = 2;
    while (this.app.vault.getAbstractFileByPath(joinPath(folder, `${stem} ${counter}${suffix}`))) counter += 1;
    return joinPath(folder, `${stem} ${counter}${suffix}`);
  }

  uniqueFolderPath(desiredPath: string): string {
    const normalized = normalizePath(desiredPath);
    if (!this.app.vault.getAbstractFileByPath(normalized)) return normalized;
    let counter = 2;
    while (this.app.vault.getAbstractFileByPath(`${normalized} ${counter}`)) counter += 1;
    return `${normalized} ${counter}`;
  }

  private requireProjectRoot(projectRoot: string): string {
    const root = normalizePath(projectRoot);
    this.assertInsideProject(root, root);
    const folder = this.app.vault.getAbstractFileByPath(root);
    const archivePath = joinPath(this.rootPath, PROJECT_ARCHIVE_FOLDER);
    if (!(folder instanceof TFolder)
      || (folder.parent?.path !== this.rootPath && folder.parent?.path !== archivePath)
      || folder.name === PROJECT_ARCHIVE_FOLDER) {
      throw new Error('没有找到指定的写作项目。');
    }
    return root;
  }

  private async createProjectMetadata(projectRoot: string, goalWords: number): Promise<TFile> {
    const id = createWriterId();
    const content = `${frontmatter({
      [PROP_TYPE]: WRITER_TYPE_PROJECT,
      [PROP_ID]: id,
      [PROP_GOAL]: clampGoal(goalWords),
    })}\n`;
    return this.app.vault.create(joinPath(projectRoot, PROJECT_FILE), content);
  }

  private requireFileInProject(file: TFile, projectRoot: string): void {
    this.assertInsideProject(file.path, projectRoot);
    if (this.findProjectRoot(file) !== projectRoot) throw new Error('文稿不属于指定写作项目。');
  }

  private sheetPropertiesFromContent(content: string): Record<string, unknown> | null {
    const properties = this.frontmatterFromContent(content);
    return properties?.[PROP_TYPE] === WRITER_TYPE_SHEET ? properties : null;
  }

  private async ensureProjectGroup(projectRoot: string, groupPath: string): Promise<TFolder> {
    this.assertWritable(projectRoot);
    const target = normalizePath(groupPath);
    this.assertInsideProject(target, projectRoot);

    // Validate against the nearest existing ancestor before creating anything;
    // this prevents a nested Ulixes project from being mutated accidentally.
    let ancestorPath = target;
    let ancestor = this.app.vault.getAbstractFileByPath(ancestorPath);
    while (!ancestor && ancestorPath !== projectRoot) {
      ancestorPath = dirname(ancestorPath);
      ancestor = this.app.vault.getAbstractFileByPath(ancestorPath);
    }
    if (!(ancestor instanceof TFolder) || this.findProjectRoot(ancestor) !== projectRoot) {
      throw new Error('目标组不属于指定写作项目。');
    }

    const folder = await this.ensureFolder(target);
    if (this.findProjectRoot(folder) !== projectRoot) throw new Error('目标组不属于指定写作项目。');
    return folder;
  }

  private async readMoveSnapshot(file: TFile): Promise<MoveSnapshot> {
    if (file.extension.toLowerCase() !== 'md' || file.name === PROJECT_FILE) throw new Error('目标文件不是 Ulixes 文稿。');
    // The metadata index may still describe the previous occupant of this path.
    const content = await this.app.vault.cachedRead(file);
    const live = this.compilation?.openSheets()(file);
    if (live !== undefined && live !== content && live.replace(/\r\n/g, '\n') !== content.replace(/\r\n/g, '\n')) {
      throw new Error('文稿尚未保存，已停止移动。');
    }
    return { properties: this.frontmatterFromContent(content) ?? {}, body: stripFrontmatter(content) };
  }

  // A frontmatter write emits its own modify event. Verify the actual saved
  // body and markers before allowing a rename, even for same-size sync edits.
  private async verifyMoveWrite(plan: RemovalPlan, file: TFile, snapshot: MoveSnapshot,
    origin: string | undefined, group: string | undefined): Promise<void> {
    this.checkMoveAllowed();
    const written = await this.app.vault.read(file);
    const after = this.frontmatterFromContent(written) ?? {};
    if (stripFrontmatter(written) !== snapshot.body || after[PROP_ID] !== snapshot.properties[PROP_ID]
      || after[PROP_TRASH_ORIGIN] !== origin || after[PROP_TRASH_GROUP_ORIGIN] !== group) {
      throw new Error('文稿或恢复位置已更改，已停止移动。');
    }
    plan.confirmMarkerReadback(this.app, file, written);
  }

  private nextSheetOrder(projectRoot: string): Promise<number> {
    return nextCreationOrder(this.app, projectRoot, isInternalFolder);
  }

  private assertInsideProject(path: string, projectRoot: string): void {
    if (!isWithinPath(path, projectRoot) || !isWithinPath(projectRoot, this.rootPath)) {
      throw new Error('目标路径不在写作项目内。');
    }
  }

  private frontmatterFor(file: TFile): Record<string, unknown> | undefined {
    return this.app.metadataCache.getFileCache(file)?.frontmatter;
  }

  private frontmatterFromContent(content: string): Record<string, unknown> | undefined {
    try {
      const info = getFrontMatterInfo(content);
      if (!info.exists) return undefined;
      const parsed: unknown = parseYaml(info.frontmatter);
      return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : undefined;
    } catch {
      return undefined;
    }
  }
}

export function documentFromSheet(sheet: SheetRecord): LibraryDocumentRecord {
  return {
    id: sheet.id, title: sheet.title, excerpt: sheet.excerpt, file: sheet.file,
    groupPath: sheet.groupPath, documentType: 'markdown', order: sheet.order,
    get words() { return sheet.words; }, sheet,
  };
}

// The phone index and full previews must agree on membership and sorting.
export function sheetFields(file: TFile, properties: Record<string, unknown>) {
  return {
    id: recordId(properties[PROP_ID], file.path),
    file,
    groupPath: file.parent?.path ?? '',
    kind: properties[PROP_KIND] === 'material' ? 'material' as const : 'draft' as const,
    order: sheetOrder(properties),
    favorite: properties[PROP_FAVORITE] === true || properties[PROP_FAVORITE] === 'true',
    goalWords: clampGoal(properties[PROP_GOAL]),
    keywords: extractSheetKeywords(properties),
    importHash: importString(properties, PROP_IMPORT_HASH),
  };
}

export function sheetFromMarkdown(file: TFile, properties: Record<string, unknown>, markdown: string): SheetRecord {
  const sourceMarkdown = stripFrontmatter(markdown);
  let words: number | undefined;
  return {
    ...sheetFields(file, properties),
    ...deriveSheetDisplay(markdown, file.basename),
    get words() { return words ??= countBodyWords(sourceMarkdown); },
    sourceMarkdown,
  };
}

export function deriveSheetDisplay(markdown: string, fallbackTitle: string) {
  const body = stripFrontmatter(markdown.replace(/^\uFEFF/u, ''));
  let first = true;
  let title = '';
  let hasExplicitTitle = false;
  const preview: string[] = [];
  // Only the first four visible lines are used. Markup-only lines still
  // count as the first nonblank line for explicit heading detection.
  for (let start = 0; start < body.length && preview.length < 3;) {
    const lf = body.indexOf('\n', start);
    const end = lf < 0 ? body.length : lf;
    const raw = body.slice(start, lf >= 0 && body[end - 1] === '\r' ? end - 1 : end);
    start = end + 1;
    if (!raw.trim()) continue;
    const line = cleanDisplayLine(raw);
    if (line && !title) {
      title = line;
      hasExplicitTitle = first && isSheetHeading(raw);
    } else if (line) preview.push(truncateDisplayLine(line, 120));
    first = false;
  }
  return { title: title || fallbackTitle, excerpt: preview.join('\n'), hasExplicitTitle, hasPreviewText: !!title };
}

function cleanDisplayLine(line: string): string {
  let value = line.trim();
  if (/^#{1,6}(?:[ \t]+#+)?$/u.test(value)) return '';
  if (/^#{1,6}[ \t]/u.test(value)) value = value.replace(/[ \t]+#+$/u, '');
  if (!value || /^(?:```|~~~)/.test(value) || /^(?:[-*_]\s*){3,}$/.test(value)) return '';
  value = imagePreview(value)
    .replace(/^(?:>\s*)+/, '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:[-+*]|\d+[.)])\s+(?:\[[ xX-]\]\s+)?/, '')
    // Angle-bracketed destinations may contain ')' (dates in filenames), so
    // strip them before the paren-delimited fallback can be cut short by one.
    .replace(/\[([^\]]+)\]\(<[^>]*>[^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_whole, target: string, alias?: string) => alias ?? target)
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(^|\s)\*([^*]+)\*(?=\s|$)/g, '$1$2')
    .replace(/(^|\s)_([^_]+)_(?=\s|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
  return value;
}

function truncateDisplayLine(value: string, maximum: number): string {
  const characters = Array.from(value);
  return characters.length <= maximum ? value : `${characters.slice(0, maximum - 1).join('')}…`;
}

export function extractSheetKeywords(properties: Record<string, unknown>): string[] {
  const values = [
    properties.keywords,
    properties.keyword,
    properties.tags,
    importValue(properties, PROP_SOURCE_KEYWORDS),
  ];
  return [...new Set(values.flatMap((value) => {
    if (Array.isArray(value)) {
      return value.filter((entry): entry is string => typeof entry === 'string');
    }
    return typeof value === 'string' ? value.split(/[,\n]/u) : [];
  }).map((value) => value.trim().replace(/^#+/u, '')).filter(Boolean))];
}

function nativeDocumentTypeFor(file: TFile): 'canvas' | 'base' | null {
  const extension = file.extension.toLowerCase();
  return extension === 'canvas' || extension === 'base' ? extension : null;
}

function nativeDocumentRecord(
  file: TFile,
  documentType: 'canvas' | 'base',
  // A Canvas or Base with no remembered key sorts last, like an unset sheet.
  order = Number.MAX_SAFE_INTEGER,
): LibraryDocumentRecord {
  return {
    id: file.path,
    title: file.basename,
    excerpt: '',
    file,
    groupPath: file.parent?.path ?? '',
    documentType,
    order,
    words: 0,
    sheet: null,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}


function restoreProperty(properties: Record<string, unknown>, key: string, value: unknown): void {
  if (value === undefined) delete properties[key];
  else properties[key] = value;
}

function recordId(value: unknown, fallback: string): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;
}
