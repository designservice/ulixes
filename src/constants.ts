import { currentFilters, historyFolder, legacyFilters } from './storage-profile';

export const DEFAULT_NOTES_FOLDER = 'Ulixes/Notes';
export const DEFAULT_PROJECTS_FOLDER = 'Ulixes/Projects';
export const PROP_IMPORTED_AT = 'ulixes-imported-at';

export const VIEW_TYPE_WRITER_LIBRARY = 'manuscript-studio-library';
export { sheetListView as VIEW_TYPE_WRITER_SHEET_LIST } from './storage-profile';
export const VIEW_TYPE_NOTEBOOK_NAVIGATOR = 'notebook-navigator';

export const PROJECT_FILE = '_project.md';
export const PROJECT_ARCHIVE_FOLDER = 'Archive';
export const EXPORTS_FOLDER = '_exports';
export const ASSETS_FOLDER = '_assets';
export const MIGRATION_FOLDER = '_migration';

export function isInternalProjectFolder(name: string): boolean {
  return name === ASSETS_FOLDER || name === EXPORTS_FOLDER || name === MIGRATION_FOLDER;
}

const internalNoteFolders = new Set([
  '_ulixes import', '_odyssey import',
  currentFilters.toLowerCase(), legacyFilters.toLowerCase(), '_canvas', '_bases',
]);

export function isInternalNoteFolder(name: string): boolean {
  const key = name.toLowerCase();
  return isInternalProjectFolder(key) || internalNoteFolders.has(key);
}

// Normalized vault-relative paths only. History is reserved at the vault root,
// never by substring or leaf name: Research/_Ulixes History is a user group.
const historyRoot = historyFolder.toLowerCase();
export function isReservedLibraryPath(path: string, roots?: { notesFolder: string; rootFolder: string }): boolean {
  const key = path.toLowerCase();
  const first = key.split('/', 1)[0]!;
  if (first === historyRoot || isInternalNoteFolder(first)) return true;
  if (!roots) return false;
  const notes = roots.notesFolder.toLowerCase() + '/';
  const projects = roots.rootFolder.toLowerCase() + '/';
  if (key.startsWith(notes)) return key.slice(notes.length).split('/').some(isInternalNoteFolder);
  if (key.startsWith(projects)) return key.slice(projects.length).split('/').some(isInternalProjectFolder);
  return false;
}

export const PROP_TYPE = 'writer-type';
export const PROP_ID = 'writer-id';
export const PROP_KIND = 'writer-kind';
export const PROP_ORDER = 'writer-order';
export const PROP_SORT_INDEX = 'sort_index';
export const PROP_PINNED = 'odyssey-pinned';
export const PROP_FAVORITE = 'writer-favorite';
export const PROP_GOAL = 'writer-goal-words';
export const PROP_IMPORT_HASH = 'ulixes-import-hash';
export const PROP_IMPORT_SOURCE = 'ulixes-source-name';
export const PROP_SOURCE_ID = 'ulixes-source-id';
export const PROP_SOURCE_PATH = 'ulixes-source-path';
export const PROP_SOURCE_CONTENT_HASH = 'ulixes-content-hash';
export const PROP_SOURCE_KEYWORDS = 'ulixes-keywords';
export const PROP_SOURCE_NOTE = 'ulixes-note';
export const PROP_SOURCE_NOTES = 'ulixes-notes';
export const PROP_NOTE = 'odyssey-note';
export const PROP_NOTES = 'odyssey-notes';
export const PROP_ATTACHMENTS = 'odyssey-attachments';
export const PROP_SOURCE_CREATED_AT = 'ulixes-created-at';
export const PROP_SOURCE_MODIFIED_AT = 'ulixes-modified-at';
export const PROP_PROJECT_SOURCE_ID = 'ulixes-project-source-id';

export const WRITER_TYPE_PROJECT = 'project';
export const WRITER_TYPE_SHEET = 'sheet';
