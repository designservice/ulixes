import { DEFAULT_NOTES_FOLDER, DEFAULT_PROJECTS_FOLDER } from './constants';
import type { TFile } from 'obsidian';
import type { OdysseyLanguage } from './i18n';
import type { UlyssesThemePreset } from './themes/ulysses-theme';

export type WriterKind = 'draft' | 'material';
export type LibraryDocumentType = 'markdown' | 'canvas' | 'base';
export type EditorTheme = string;
export type NotesSortMode = 'manual' | 'title' | 'modified' | 'created';

export interface NotesSortPreference {
  mode: NotesSortMode;
  reverse: boolean;
}

export interface FolderAppearance {
  icon: string | null;
  color: string | null;
}

/**
 * Every appearance Ulixes has seen, including a folder's former paths.
 * Active appearances remain in `folderAppearances`; this archive lets Ulixes
 * recover after an offline Finder move, a root-folder change, or an older
 * upgrade that briefly stopped owning Notebook Navigator metadata.
 */
export type FolderAppearanceArchive = Record<string, FolderAppearance>;

export interface ManuscriptStudioSettings {
  migratedLibraryAt?: number;
  lockOnStart?: boolean; // Legacy Mac lock preference
  lockIdleMinutes?: number;
  favoriteKeywords?: string[];
  rootFolder: string;
  notesFolder: string;
  defaultGoalWords: number;
  focusLineWidth: number;
  writingFont?: 'default' | 'serif' | 'sans' | 'mono';
  writingSpacing?: 'default' | 'compact' | 'loose';
  followImportedTitles: boolean;
  showMaterialsInLibrary: boolean;
  manuscriptLight: boolean;
  /** whether the navigator lists archived Projects. */
  showArchivedProjects: boolean;
  includeProjectsInGlobalFilters: boolean;
  /** Explicitly included vault roots. Discovery in the sidebar alone does not opt a folder in. */
  globalExternalFolders: string[];
  importedDateRepairVersion: number;
  /** One-time repair of embeds left pointing at a textbundle-relative path. */
  assetLinkRepairVersion: number;
  importedCommentRepairVersion?: number;
  language: OdysseyLanguage;
  editorTheme: EditorTheme;
  importedThemes: UlyssesThemePreset[];
  themeRemovals?: {device:string; items:{id:string; owner:string; n:number}[]};
  folderAppearances: Record<string, FolderAppearance>;
  folderAppearanceArchive: FolderAppearanceArchive;
  navigationOrders: Record<string, string[]>;
  notesSorts: Record<string, NotesSortPreference>;
  notesDocumentOrders: Record<string, string[]>;
  /** Canvas/Base files carry no frontmatter, so their list order lives here. */
  nativeDocumentOrders: Record<string, number>;
  /** Original folder for individual Canvas/Base moves to Ulixes Trash. */
  nativeTrashOrigins: Record<string, string>;
  /** One-time cleanup of the editors the old open-in menu left in the layout. */
  tidiedExtraEditors: boolean;

}

export const DEFAULT_SETTINGS: ManuscriptStudioSettings = {
  rootFolder: DEFAULT_PROJECTS_FOLDER,
  notesFolder: DEFAULT_NOTES_FOLDER,
  defaultGoalWords: 0,
  focusLineWidth: 760,
  writingFont: 'default',
  writingSpacing: 'default',
  followImportedTitles: true,
  showMaterialsInLibrary: true,
  manuscriptLight: true,
  showArchivedProjects: true,
  includeProjectsInGlobalFilters: true,
  globalExternalFolders: [],
  importedDateRepairVersion: 0,
  assetLinkRepairVersion: 0,
  importedCommentRepairVersion: 0,
  language: 'auto',
  editorTheme: 'freestraction',
  importedThemes: [],
  folderAppearances: {},
  folderAppearanceArchive: {},
  navigationOrders: {},
  notesSorts: {},
  notesDocumentOrders: {},
  nativeDocumentOrders: {},
  nativeTrashOrigins: {},
  tidiedExtraEditors: false,
};

export interface ProjectRecord {
  id: string;
  name: string;
  rootPath: string;
  /** Optional metadata file. Folder placement, not this file, defines a Project. */
  file: TFile | null;
  goalWords: number;
  archived?: boolean;
  ulyssesSourceId?: string;
}

export interface GroupRecord {
  name: string;
  path: string;
  depth: number;
  projectRoot: string;
}

export interface SheetRecord {
  id: string;
  title: string;
  excerpt: string;
  file: TFile;
  groupPath: string;
  kind: WriterKind;
  order: number;
  favorite: boolean;
  goalWords: number;
  keywords?: string[];
  words: number;
  /** Only a leading ATX level-one heading receives title styling. */
  hasExplicitTitle?: boolean;
  /** False when the internal label falls back to a filename. */
  hasPreviewText?: boolean;
  /** In-memory search source; never written as Ulixes metadata. */
  sourceMarkdown?: string;
  importHash?: string;
}

interface LibraryDocumentBase {
  id: string;
  title: string;
  excerpt: string;
  file: TFile;
  groupPath: string;
  documentType: LibraryDocumentType;
  order: number;
  words: number;
}

export interface MarkdownLibraryDocumentRecord extends LibraryDocumentBase {
  documentType: 'markdown';
  sheet: SheetRecord;
}

export interface NativeLibraryDocumentRecord extends LibraryDocumentBase {
  documentType: 'canvas' | 'base';
  sheet: null;
}

export type LibraryDocumentRecord = MarkdownLibraryDocumentRecord | NativeLibraryDocumentRecord;

export interface SheetPatch {
  kind?: WriterKind;
  favorite?: boolean;
  goalWords?: number;
  order?: number;
}

export interface ImportResultRow {
  skippedFolder?: true;
  /** Set only after the importer has replaced raw diagnostics with user-facing text. */
  localized?: true;
  decision?: import('./importer/source-index').ReimportDecision;
  sourcePath: string;
  destinationPath?: string;
  status: 'imported' | 'skipped' | 'warning' | 'failed';
  detail: string;
}

export interface ImportRunResult {
  imported: number;
  skipped: number;
  warnings: number;
  failed: number;
  reportPath?: string;
  rows: ImportResultRow[];
}
