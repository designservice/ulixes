import { isOtherFolderPath, otherFolderBase, otherFolderBases, libraryTrash, overlaps as pathsOverlap } from '../library-paths';
import { DEFAULT_NOTES_FOLDER, DEFAULT_PROJECTS_FOLDER, isInternalNoteFolder } from '../constants';
import { localeForSorting, type OdysseyLanguage } from '../i18n';
import { RemovalPlan, stamp } from '../removal-plan';
import { checkDestination, nextCreationOrder } from '../creation-order';
import { type BrowseRequest, readSheetText, SheetReadCache } from '../sheet-read-cache';
import { copyMarkdown, newIdentity } from '../sheet-model';
import {
  App,
  getFrontMatterInfo,
  normalizePath,
  parseYaml,
  stringifyYaml,
  TFile,
  TFolder,
} from 'obsidian';
import {
  PROJECT_FILE,
  PROP_FAVORITE,
  PROP_GOAL,
  PROP_ID,
  PROP_KIND,
  PROP_ORDER,
  PROP_SORT_INDEX,
} from '../constants';
import { documentFromSheet, sheetFromMarkdown } from '../repository';
import { updateSheetProperties } from '../metadata';
import type {
  GroupRecord,
  LibraryDocumentRecord,
  LibraryDocumentType,
  SheetPatch,
  SheetRecord,
} from '../types';
import {
  clampGoal,
  createWriterId,
  dirname,
  frontmatter,
  isWithinPath,
  joinPath,
  sanitizeName,
} from '../utils';

const LIBRARY_DOCUMENT_EXTENSIONS = new Set(['md', 'canvas', 'base']);

/**
 * Owns Ulixes's global Notes library. Notes remain ordinary Markdown and do
 * not receive Project-only writer-type metadata.
 */
export class NotesRepository {
  private readonly noteCache = new SheetReadCache();

  cachedTitle(file: TFile): string | undefined {
    return this.noteCache.cachedTitle(file);
  }

  constructor(
    private readonly app: App,
    private readonly getRootPath: () => string,
    private readonly getProjectRootPath: () => string = () => DEFAULT_PROJECTS_FOLDER,
    private readonly defaultGoal: () => number = () => 0,
    private readonly language: () => OdysseyLanguage = () => 'auto',
  ) {}

  get rootPath(): string {
    return normalizePath(this.getRootPath().trim() || DEFAULT_NOTES_FOLDER);
  }

  get projectRootPath(): string {
    return normalizePath(this.getProjectRootPath().trim() || DEFAULT_PROJECTS_FOLDER);
  }

  get trashPath(): string {
    return libraryTrash({notesFolder:this.rootPath, rootFolder:this.projectRootPath});
  }

  private get roots() {
    return { notesFolder: this.rootPath, rootFolder: this.projectRootPath };
  }

  otherFolderContainer(): TFolder | null {
    const base = otherFolderBase(this.roots);
    const folder = base ? this.app.vault.getAbstractFileByPath(base) : this.app.vault.getRoot();
    return folder instanceof TFolder ? folder : null;
  }

  listExternalRoots(): TFolder[] {
    const locale = localeForSorting(this.language());
    const roots = this.roots;
    const folders = otherFolderBases(roots).flatMap(base => {
      const parent = base ? this.app.vault.getAbstractFileByPath(base) : this.app.vault.getRoot?.();
      if (!(parent instanceof TFolder)) return [];
      return parent.children.filter((child): child is TFolder =>
        child instanceof TFolder && child.parent === parent && isOtherFolderPath(child.path, roots));
    });
    return folders.sort((left, right) => left.name.localeCompare(right.name, locale)
      || left.path.localeCompare(right.path, locale));
  }

  // Only the navigator reuses directory snapshots. File operations always
  // enumerate the live tree. Draft edits never change folder membership.
  private directories = new WeakMap<TFolder, { path: string; notes: boolean; locale: string; groups: GroupRecord[] }>();

  invalidateDirectories(): void {
    this.directories = new WeakMap();
  }

  async listGroups(rootPath = this.rootPath, browsing = false): Promise<GroupRecord[]> {
    const normalizedRoot = normalizePath(rootPath);
    this.requireTrustedRoot(normalizedRoot);
    const root = this.app.vault.getAbstractFileByPath(normalizedRoot);
    if (!(root instanceof TFolder)) return [];

    const notes = root.path === this.rootPath;
    const locale = localeForSorting(this.language());
    const cached = browsing && this.directories.get(root);
    if (cached && cached.path === root.path && cached.notes === notes && cached.locale === locale) return cached.groups;
    const groups: GroupRecord[] = [{
      name: notes ? 'All' : root.name,
      path: root.path,
      depth: 0,
      projectRoot: root.path,
    }];
    const visit = (folder: TFolder, depth: number): void => {
      const children = folder.children
        .filter((child): child is TFolder => (
          child instanceof TFolder && !isInternalNoteFolder(child.name)
        ))
        .sort((left, right) => left.name.localeCompare(right.name, locale));
      for (const child of children) {
        groups.push({
          name: child.name,
          path: child.path,
          depth,
          projectRoot: root.path,
        });
        visit(child, depth + 1);
      }
    };
    visit(root, 1);
    if (browsing) this.directories.set(root, { path: root.path, notes, locale, groups });
    return groups;
  }

  // The phone library needs a badge before any sheet list has been opened.
  // Use the vault index alone, including Canvas and Base in the same way as listDocuments.
  countDirectDocuments(folderPath: string): number {
    const normalized = normalizePath(folderPath);
    this.requireTrustedRoot(normalized);
    const folder = this.app.vault.getAbstractFileByPath(normalized);
    return folder instanceof TFolder
      ? folder.children.filter((child) => this.isLibraryDocument(child)).length
      : 0;
  }

  private isLibraryDocument(child: unknown): child is TFile {
    return child instanceof TFile && child.name !== PROJECT_FILE
      && LIBRARY_DOCUMENT_EXTENSIONS.has(child.extension.toLowerCase());
  }

  async listDocuments(folderPath: string, recursive = false, current?: BrowseRequest, excludeFolder?: string): Promise<LibraryDocumentRecord[]> {
    const normalized = normalizePath(folderPath);
    this.requireTrustedRoot(normalized);
    const folder = this.app.vault.getAbstractFileByPath(normalized);
    if (!(folder instanceof TFolder)) return [];

    const files: TFile[] = [];
    const visit = (current: TFolder): void => {
      for (const child of current.children) {
        if (child instanceof TFolder) {
          if (recursive && child.path !== excludeFolder && !isInternalNoteFolder(child.name)) visit(child);
        } else if (this.isLibraryDocument(child)) {
          files.push(child);
        }
      }
    };
    visit(folder);
    // A miss in the first folder must not displace a hit in a later one.
    const pending = current?.pendingExternal;
    const protect = pending?.size ? (file: TFile) => pending.has(file.path.split('/', 1)[0]!) : undefined;
    const index = current?.phone && current.phoneIndex;
    const documents = await this.noteCache.list(files, file => this.getDocument(file, undefined, protect), current,
      index ? file => {
        if (file.extension.toLowerCase() !== 'md') return;
        this.requireTrustedRoot(file.path);
        const sheet = index(file);
        return sheet && documentFromSheet(sheet);
      } : undefined);
    const locale = localeForSorting(this.language());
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

  async listNotes(folderPath: string, recursive = false): Promise<SheetRecord[]> {
    const documents = await this.listDocuments(folderPath, recursive);
    return documents
      .filter((document) => document.documentType === 'markdown')
      .map((document) => document.sheet);
  }

  async getDocument(file: TFile, editorContent?: string, protect?: (file: TFile) => boolean): Promise<LibraryDocumentRecord | null> {
    const documentType = documentTypeFor(file);
    if (!documentType) return null;
    if (documentType === 'markdown') {
      const sheet = await this.getNote(file, editorContent, protect);
      return documentFromSheet(sheet);
    }
    this.requireTrustedRoot(file.path);
    return nativeDocumentRecord(file, documentType);
  }

  // Ulixes preserves dates, and two keyword sets can have the same byte
  // length. Neither stat alone nor the pair identifies a metadata revision.
  invalidateNote(path: string, subtree = false): void {
    this.noteCache.invalidate(path, subtree);
  }

  async getNote(file: TFile, editorContent?: string, protect?: (file: TFile) => boolean): Promise<SheetRecord> {
    this.requireTrustedRoot(file.path);
    if (file.extension.toLowerCase() !== 'md') {
      throw new Error('Only Markdown documents can be read as Notes.');
    }
    if (editorContent !== undefined) return this.readNote(file, editorContent);
    return this.noteCache.read(file, () => this.readNote(file), protect);
  }

  private async readNote(file: TFile, editorContent?: string): Promise<SheetRecord> {
    const markdown = editorContent ?? await readSheetText(this.app.vault, file);
    const properties = editorContent === undefined
      ? this.frontmatterFor(file) ?? frontmatterFromContent(markdown) ?? {}
      : frontmatterFromContent(markdown) ?? this.frontmatterFor(file) ?? {};
    return sheetFromMarkdown(file, properties, markdown);
  }

  async createGroup(parentPath: string, name: string): Promise<TFolder> {
    const parent = normalizePath(parentPath);
    this.requireTrustedRoot(parent);
    const safeName = sanitizeName(name, 'New Group');
    if (isInternalNoteFolder(safeName)) throw new Error('Reserved Ulixes group name');
    const path = this.uniqueFolderPath(joinPath(parent, safeName));
    if (pathsOverlap(path, this.trashPath)) throw new Error('Reserved Ulixes group name');
    await this.app.vault.createFolder(path);
    const created = this.app.vault.getAbstractFileByPath(path);
    if (!(created instanceof TFolder)) throw new Error(`Unable to create folder: ${path}`);
    return created;
  }

  async renameGroup(groupPath: string, libraryRoot: string, name: string): Promise<TFolder> {
    const sourcePath = normalizePath(groupPath);
    const trustedRoot = this.requireTrustedRoot(sourcePath);
    const normalizedLibraryRoot = normalizePath(libraryRoot);
    if (trustedRoot !== normalizedLibraryRoot || sourcePath === normalizedLibraryRoot) {
      throw new Error('笔记根目录需要在设置中修改，不能作为普通组重命名。');
    }
    const source = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!(source instanceof TFolder)) throw new Error('没有找到这个笔记组。');
    const safeName = sanitizeName(name, source.name);
    if (isInternalNoteFolder(safeName)) throw new Error('Reserved Ulixes group name');
    const destination = joinPath(dirname(sourcePath), safeName);
    if (pathsOverlap(destination, this.trashPath)) throw new Error('Reserved Ulixes group name');
    if (destination === sourcePath) return source;
    if (this.app.vault.getAbstractFileByPath(destination)) {
      throw new Error(`已经存在同名笔记组：${destination.split('/').pop() ?? destination}`);
    }
    await this.app.fileManager.renameFile(source, destination);
    const renamed = this.app.vault.getAbstractFileByPath(destination);
    return renamed instanceof TFolder ? renamed : source;
  }

  /** A Notes subgroup or a user folder moves as a single tree into Ulixes Trash. */
  async moveGroupToTrash(groupPath: string, libraryRoot: string, allowed: () => boolean = () => true): Promise<TFolder> {
    const sourcePath = normalizePath(groupPath);
    const trustedRoot = this.requireTrustedRoot(sourcePath);
    const normalizedLibraryRoot = normalizePath(libraryRoot);
    if (trustedRoot !== normalizedLibraryRoot
      || (sourcePath === normalizedLibraryRoot && !this.externalRootFor(sourcePath))
      || isWithinPath(sourcePath, this.trashPath)) {
      throw new Error('笔记根目录和 Ulixes 废纸篓不能作为普通组删除。');
    }
    const source = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!(source instanceof TFolder)) throw new Error('没有找到这个笔记组。');
    const removal = new RemovalPlan([source]);
    const path = this.trashPath;
    const trash = await this.ensureFolder(path);
    if (!allowed() || path !== this.trashPath) throw new Error('已停止移动组。');
    checkDestination(this.app, trash, path);
    removal.check(this.app, source);
    const destination = this.uniqueFolderPath(joinPath(this.trashPath, source.name));
    await this.app.fileManager.renameFile(source, destination);
    return source;
  }

  async createNote(folderPath: string, untitledName: string): Promise<TFile> {
    return this.createDocument(folderPath, untitledName, 'markdown');
  }

  async createDocument(
    folderPath: string,
    title: string,
    documentType: LibraryDocumentType,
  ): Promise<TFile> {
    const folder = normalizePath(folderPath);
    const libraryRoot = this.requireTrustedRoot(folder);
    const existing = this.app.vault.getAbstractFileByPath(folder);
    if (!(existing instanceof TFolder)) throw new Error(`Notes folder does not exist: ${folder}`);
    const fallback = documentType === 'canvas' ? 'Canvas' : documentType === 'base' ? 'Base' : 'Untitled';
    const extension = extensionFor(documentType);
    const path = this.uniqueFilePath(joinPath(folder, `${sanitizeName(title, fallback)}.${extension}`));
    if (documentType === 'canvas') {
      return this.app.vault.create(path, '{\n  "nodes": [],\n  "edges": []\n}\n');
    }
    if (documentType === 'base') {
      return this.app.vault.create(path, `${stringifyYaml({
        filters: { and: [
          'file.inFolder(this.file.folder)',
          'file.path != this.file.path',
        ] },
        views: [{ type: 'table', name: 'Files', order: ['file.name', 'file.mtime'] }],
      })}\n`);
    }
    const order = await this.nextOrder(libraryRoot);
    checkDestination(this.app, existing, folder);
    const goal = libraryRoot === this.rootPath ? clampGoal(this.defaultGoal()) : 0;
    return this.app.vault.create(path, `${frontmatter({
      ...newIdentity(),
      ...(goal ? { [PROP_GOAL]: goal } : {}),
      [PROP_ORDER]: order,
      [PROP_SORT_INDEX]: order,
    })}\n`);
  }

  async updateGoal(file: TFile, goalWords: number, expectedGoal?: number): Promise<void> {
    await this.updateSheet(file, { goalWords }, expectedGoal);
  }

  async updateSheet(file: TFile, patch: SheetPatch, expectedGoal?: number): Promise<void> {
    this.requireTrustedRoot(file.path);
    if (file.extension.toLowerCase() !== 'md') {
      throw new Error('Only Markdown documents can store sheet metadata.');
    }
    await updateSheetProperties(this.app, file, patch, expectedGoal, this.language(), (properties) => {
      if (!properties[PROP_ID]) properties[PROP_ID] = createWriterId();
      if (patch.kind !== undefined) properties[PROP_KIND] = patch.kind;
      if (patch.favorite !== undefined) properties[PROP_FAVORITE] = patch.favorite;
      if (patch.goalWords !== undefined) {
        const goal = clampGoal(patch.goalWords);
        if (goal > 0) properties[PROP_GOAL] = goal;
        else delete properties[PROP_GOAL];
      }
      if (patch.order !== undefined) {
        const order = Math.max(1, Math.round(patch.order));
        properties[PROP_ORDER] = order;
        properties[PROP_SORT_INDEX] = order;
      }
    });
    this.invalidateNote(file.path);
  }

  async duplicateNote(source: TFile, sourceContent?: string): Promise<TFile> {
    const libraryRoot = this.requireTrustedRoot(source.path);
    if (source.extension.toLowerCase() !== 'md') {
      throw new Error('Only Markdown Notes can be duplicated as sheets.');
    }
    const parent = source.parent;
    const target = parent?.path ?? libraryRoot;
    const sourcePath = source.path;
    const revision = stamp(source);
    const content = sourceContent ?? await this.app.vault.cachedRead(source);
    const order = await this.nextOrder(libraryRoot);
    if (parent) checkDestination(this.app, parent, target);
    if (source.path !== sourcePath || stamp(source) !== revision || this.app.vault.getAbstractFileByPath(sourcePath) !== source) {
      throw new Error('文稿已变化，请重新复制。');
    }
    const destination = this.uniqueFilePath(joinPath(target, `${sanitizeName(source.basename, 'Untitled')}.md`));
    const copy = copyMarkdown(content, (properties, body) => {
      properties[PROP_ORDER] = order;
      properties[PROP_SORT_INDEX] = order;
      return body;
    });
    return this.app.vault.create(destination, copy);
  }

  private nextOrder(libraryRoot: string): Promise<number> {
    return nextCreationOrder(this.app, libraryRoot, isInternalNoteFolder);
  }

  private requireTrustedRoot(path: string): string {
    const normalized = normalizePath(path);
    if (isWithinPath(normalized, this.rootPath)) return this.rootPath;
    if (isWithinPath(normalized, this.trashPath)) return this.trashPath;
    const external = this.externalRootFor(normalized);
    if (external) return external.path;
    throw new Error('Target path is outside Notes and trusted external folders.');
  }

  // Look up at most two direct children, independent of vault size.
  externalRootFor(path: string): TFolder | null {
    const roots = this.roots;
    const normalized = normalizePath(path);
    if (normalized.split('/').some(part => part === '.' || part === '..')) return null;
    for (const base of otherFolderBases(roots)) {
      const prefix = base ? base + '/' : '';
      if (!normalized.startsWith(prefix)) continue;
      const candidate = prefix + normalized.slice(prefix.length).split('/', 1)[0]!;
      if (!isOtherFolderPath(candidate, roots)) continue;
      const folder = this.app.vault.getAbstractFileByPath(candidate);
      const parent = base ? this.app.vault.getAbstractFileByPath(base) : this.app.vault.getRoot?.();
      if (parent instanceof TFolder && folder instanceof TFolder && folder.path === candidate
        && folder.parent === parent) return folder;
    }
    return null;
  }

  private uniqueFilePath(desiredPath: string): string {
    if (!this.app.vault.getAbstractFileByPath(desiredPath)) return desiredPath;
    const dot = desiredPath.lastIndexOf('.');
    const stem = dot > 0 ? desiredPath.slice(0, dot) : desiredPath;
    const extension = dot > 0 ? desiredPath.slice(dot) : '';
    let counter = 2;
    while (this.app.vault.getAbstractFileByPath(`${stem} ${counter}${extension}`)) counter += 1;
    return `${stem} ${counter}${extension}`;
  }

  private uniqueFolderPath(desiredPath: string): string {
    if (!this.app.vault.getAbstractFileByPath(desiredPath)) return desiredPath;
    let counter = 2;
    while (this.app.vault.getAbstractFileByPath(`${desiredPath} ${counter}`)) counter += 1;
    return `${desiredPath} ${counter}`;
  }

  private async ensureFolder(path: string): Promise<TFolder> {
    const normalized = normalizePath(path);
    const existing = this.app.vault.getAbstractFileByPath(normalized);
    if (existing instanceof TFolder) return existing;
    if (existing) throw new Error(`Path is occupied by a file: ${normalized}`);
    let current = '';
    for (const part of normalized.split('/').filter(Boolean)) {
      current = joinPath(current, part);
      const item = this.app.vault.getAbstractFileByPath(current);
      if (!item) await this.app.vault.createFolder(current);
      else if (!(item instanceof TFolder)) throw new Error(`Path is occupied by a file: ${current}`);
    }
    const folder = this.app.vault.getAbstractFileByPath(normalized);
    if (!(folder instanceof TFolder)) throw new Error(`Unable to create folder: ${normalized}`);
    return folder;
  }

  private frontmatterFor(file: TFile): Record<string, unknown> | undefined {
    return this.app.metadataCache.getFileCache(file)?.frontmatter;
  }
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


function documentTypeFor(file: TFile): LibraryDocumentType | null {
  const extension = file.extension.toLowerCase();
  if (extension === 'md') return 'markdown';
  if (extension === 'canvas' || extension === 'base') return extension;
  return null;
}

function extensionFor(documentType: LibraryDocumentType): string {
  return documentType === 'markdown' ? 'md' : documentType;
}

function nativeDocumentRecord(
  file: TFile,
  documentType: 'canvas' | 'base',
): LibraryDocumentRecord {
  return {
    id: file.path,
    title: file.basename,
    excerpt: '',
    file,
    groupPath: file.parent?.path ?? '',
    documentType,
    // Unset, like a sheet with no order key: sorts last, ties on mtime.
    order: Number.MAX_SAFE_INTEGER,
    words: 0,
    sheet: null,
  };
}


