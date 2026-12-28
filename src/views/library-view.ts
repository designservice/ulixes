import { observePhoneDrawers, syncPhoneDrawers } from './phone-drawers';
import { isCompositionKey, isComposingInput } from '../ime';
import { createDetachedEl, domType, workspaceDocument } from '../windows';
import { privacyLockLabel } from '../password-copy';
import { localKey } from '../storage-profile';
import { isObjectRecord } from '../record';
import { userMessage } from '../user-message';
import { needsPhonePreviews, PhoneAllPreviews, PreviewChanged } from './phone-all-previews';
import { mountSheetWindow, revealWindowRow, syncSheetDivider, syncSheetWindow } from './desktop-sheet-window';
import { localeForSorting } from '../i18n';
import { libraryTrash, safeRoots } from '../library-paths';
import { RemovalPlan } from '../removal-plan';
import { trashCopy } from '../trash-destination';
import type { TrashReview } from '../trash-review';
import { QuickSearchModal } from '../modals/quick-search';
import { searchOrder } from '../quick-search';
import type { QuickSource, QuickGroup, RecentHit } from '../quick-search';
import { observeDrawerClearance, observePhoneFind, syncPhoneDock } from './phone-find';
import { fitKeywordStrip } from '../desktop-keywords';
import { compileFilter, requestsMaterial, filterScopeLabels } from '../filters';
import { filterLocation, type FilterLocation } from '../filters';
import { FilterLocationModal, type LocationChoice } from '../modals/filter-location-modal';
import { iosPhoneInterface, nativePhoneUI, PhoneMenu } from './phone-menu';
import { FilterModal } from '../modals/filter-modal';
import { SheetReadError, type BrowseRequest } from '../sheet-read-cache';
import {
  ItemView,
  Menu,
  Notice,
  Platform,
  setIcon,
  TAbstractFile,
  TFile,
  TFolder,
  WorkspaceLeaf,
} from 'obsidian';
import { searchScopes, type SearchScope, type SmartFolder } from '../library-shortcuts';
export { markdownSearchText } from '../sheet-search';
import { appendHighlightedText, matchSearch, normalizeSearch, parseSearch, markdownSearchText } from '../sheet-search';
import { attachPhoneLibraryActions, phoneActions } from './phone-library-actions';
import { rememberListTop, restoreDesktopListTop, updateReviewDot, watchReviewDots } from './sheet-list-view';
import { PROJECT_FILE, VIEW_TYPE_WRITER_LIBRARY } from '../constants';
import type ManuscriptStudioPlugin from '../main';
import { odysseyIcon } from '../icons';
import { odysseyIcon as appearanceIcon, projectIcon, extrasTint } from '../appearance-icons';
import { promptForConfirmation, promptForName } from '../modals/prompts';
import type {
  GroupRecord,
  LibraryDocumentRecord,
  LibraryDocumentType,
  NotesSortMode,
  NotesSortPreference,
  ProjectRecord,
  SheetRecord,
  WriterKind,
} from '../types';
import { createWriterId, dirname, formatCount, isLibraryDocument, isWithinPath, joinPath } from '../utils';
import { formatReadingDuration, formatStatisticDecimal } from '../writing-statistics';

type SheetFilter = 'all' | 'favorite' | 'material';
type SheetDateDisplay = 'default' | 'hidden' | 'created' | 'modified';
type LibraryMode = 'notes';
type NoteTreeKind = 'notes' | 'external';

/* A Project navigator and a Notes navigator want opposite body classes; both
   are applied at swap time so neither restyles the pane that is still up. */
const PROJECT_BODY_CLASSES = {
  add: ['manuscript-studio-project-mode'],
  remove: ['manuscript-studio-notes-mode'],
};

/* The same curve the screen transition uses, one step shorter: a list opening
   inside the screen you are already on is a smaller event than a new screen. */
const LIBRARY_COLLAPSE_TIMING: KeyframeAnimationOptions = {
  duration: 200,
  easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
};

const collators = new Map<string,Intl.Collator>();
const folderCollator = new Intl.Collator(undefined, { numeric: true });

// A selected row can override the wrapper's text colour. Keep a saved tint
// on the glyph itself, leaving labels and automatic colours to the theme.
function tintGroupIcon(icon: HTMLElement, color: string): void {
  const glyph = icon.querySelector('svg') ?? icon;
  glyph.style.color = color;
}

export class WriterLibraryView extends ItemView {
  private get sheetCollator(): Intl.Collator {
    const locale = localeForSorting(this.plugin.settings.language ?? 'auto');
    let collator = collators.get(locale);
    if (!collator) {
      collator = new Intl.Collator(locale, {numeric:true,sensitivity:'base'});
      collators.set(locale,collator);
    }
    return collator;
  }

  private get owner(): Document { return this.containerEl?.ownerDocument ?? workspaceDocument(this.app?.workspace); }

  private stampFormatter?: Intl.DateTimeFormat;
  private selectedProjectRoot: string | null = null;
  private selectedGroupPath: string | null = null;
  private searchTerm = '';
  private searchVisible = false;
  // A wider search is temporary. Preserve the group to return to on close.
  private expandedSearchFrom?: string;
  private filter: SheetFilter = 'all';
  // Retain one normalized body per live record, never one per search term.
  private readonly searchBodies = new WeakMap<SheetRecord, { source: string; scope: string; text: string }>();
  private snippets = new Map<LibraryDocumentRecord, string>();
  private renderedSnippets = new Map<LibraryDocumentRecord, string>();
  private searchScope: SearchScope = 'anywhere';
  private keywordFilter: string | null = null;
  /** whether the keyword rail under the search row is open. */
  private keywordStripVisible = false;
  private readonly phoneListDisplay = { keywords: true };
  private sheetDateDisplay: SheetDateDisplay = 'default';
  private renderToken = 0;
  private unavailableSheets = 0;

  private browseRequest(token: number) {
    return Object.assign(() => !this.closed && token === this.renderToken, {
      phone: this.isPhoneLayout(),
      unavailable: new Set<string>(),
      pendingProjects: new Set<string>(),
    });
  }

  private renderRetry(list: HTMLElement): void {
    const count = this.unavailableSheets;
    if (!count) return;
    const row = list.createEl('p', { cls: 'ms-sheet-retry ms-muted' });
    row.createSpan({ text: this.plugin.t(`有 ${count} 篇文稿暂时无法读取 `, `Unavailable sheets: ${count} `) });
    const retry = row.createEl('button', { text: this.plugin.t('重试', 'Retry'), attr: { type: 'button' } });
    retry.addEventListener('click', () => void this.refresh());
  }
  /** Guards the automatic return in renderMissingProject against re-entry. */
  private returningFromMissingProject = false;
  /** Extras collapses like any other group in the Project structure. */
  private extrasCollapsed = false;
  private readonly collapsedExtrasRoots = new Set<string>();
  private get collapseKey(): string {
    return this.isPhoneLayout() ? localKey('phone-collapse-v1') : localKey('desktop-collapse-v1');
  }

  private remembersDesktopFolds(): boolean {
    return Platform.isDesktopApp && !Platform.isMobile && !this.isPhoneLayout();
  }

  isDesktopRailHidden(): boolean {
    return this.remembersDesktopFolds() && this.structureCollapsed;
  }

  private restoreFolds(): void {
    if (!this.isPhoneLayout() && !this.remembersDesktopFolds()) return;
    try {
      const state: unknown = this.app.loadLocalStorage?.(this.collapseKey);
      if (!isObjectRecord(state)) return;
      const restore = (set: Set<string>, values: unknown): void => {
        if (!Array.isArray(values)) return;
        set.clear();
        for (const value of values) if (typeof value === 'string' && value) set.add(value);
      };
      const date = state.sheetDateDisplay;
      this.sheetDateDisplay = date === 'hidden' || date === 'created' || date === 'modified'
        ? date : this.isPhoneLayout() && state.listDates === false ? 'hidden' : 'default';
      if (this.isPhoneLayout()) {
        this.phoneListDisplay.keywords = state.listKeywords !== false;
      }
      restore(this.collapsedGroupPaths, state.groups);
      restore(this.collapsedStructureSections, state.sections);
      restore(this.collapsedExtrasRoots, state.extras);
      if (this.remembersDesktopFolds() && typeof state.hidden === 'boolean' && state.hidden !== this.structureCollapsed) {
        this.setStructureCollapsed(state.hidden, 'groups');
      }
    } catch {
      // Local preferences may be unavailable. Keep the native workspace state.
    }
  }

  private saveFolds(): void {
    if (!this.isPhoneLayout() && !this.remembersDesktopFolds()) return;
    try {
      this.app.saveLocalStorage?.(this.collapseKey, {
        ...(this.remembersDesktopFolds() ? { hidden: this.structureCollapsed } : {}),
        sheetDateDisplay: this.sheetDateDisplay,
        ...(this.isPhoneLayout() ? {
          listDates: this.sheetDateDisplay !== 'hidden', listKeywords: this.phoneListDisplay.keywords,
        } : {}),
        groups: [...this.collapsedGroupPaths],
        sections: [...this.collapsedStructureSections],
        extras: [...this.collapsedExtrasRoots],
      });
    } catch {
      // A storage failure should never block navigation.
    }
  }

  private draggedId: string | null = null;
  private draggedNotesDocumentPath: string | null = null;
  private draggedNavigationItem: { key: string; path: string } | null = null;
  private statsRequest = 0;
  private dismissLibraryMenu?: () => void;
  private dismissStatistics: (() => void) | null = null;
  private searchTimer: number | null = null;
  private searchFocusFrame: number | null = null;
  private restoreSearchFocus = false;
  private closed = false;
  private awaitingEditor = false;
  private sheetPage = 0;
  private activeSheetPath: string | null = null;
  private revealActiveSheet = false;
  private revealFrame: number | null = null;
  private mobilePane: 'groups' | 'sheets' = 'groups';
  /** How deep the last committed phone render was — see phoneTransitionDirection. */
  private renderedPhoneDepth: number | null = null;
  /** Sheets directly inside each Notes folder — the Inbox badge, nothing else. */
  private noteCountsByGroup = new Map<string, number>();
  /**
   * Which Project owns a row that the Notes lists are showing.
   *
   * In the reference, All — and Last 7 Days and Favorites with it — includes
   * the sheets inside Projects. Reading them in is easy — WritingRepository.listDocuments has no
   * trusted-root guard, only its MUTATIONS do. What is not easy is everything a
   * row can then be asked to do: NotesRepository refuses a project path on
   * favourite, material and duplicate, and — worse, because it does NOT refuse —
   * "move to trash" would rename a chapter into `Ulysses/Trash` with no origin
   * stamp, while restore hardcodes `Notes/Inbox`. The chapter could never go
   * back to its book, under a confirmation that promises it can.
   *
   * So every mutating path asks this map first and dispatches to the repository
   * that owns the file. An entry here is the only thing that says "this row is
   * not ours"; when it is empty, everything behaves exactly as it did.
   */
  private readonly noteProjectOwners = new Map<string, ProjectRecord>();

  /**
   * A phone shows one screen at a time — Library, then the sheets of whatever
   * you tapped — instead of the desktop's three columns. The sheet list is not
   * a separate leaf there (a leaf is a TAB on mobile, which is why "Sheets"
   * showed up in the tab switcher); it renders into this view, on the screen
   * the navigation stack is currently on.
   */
  private isPhoneLayout(): boolean {
    return Platform.isPhone;
  }

  private showsPhoneSheets(): boolean {
    return this.isPhoneLayout() && this.mobilePane === 'sheets';
  }
  private structureCollapsed = false;
  private libraryMode: LibraryMode = 'notes';
  private notesRecentOnly: boolean | 'opened' = false;
  private weekOldestFirst = false;
  get showsRecentlyOpened(): boolean { return this.notesRecentOnly === 'opened'; }
  // Capture the order on entry, not the results: renamed/removed files and
  // changed previews still come from the live list on each refresh.
  private openedOrder?: Map<TFile, number>;
  private openedTimes = new Map<string, number>();
  private smart?: SmartFolder;
  private draggedFilter?: SmartFolder;
  private projectFavoritesOnly = false;
  private renderedProjectRoot: string | null = null;
  private readonly collapsedGroupPaths = new Set<string>();
  private readonly collapsedStructureSections = new Set<string>();
  private readonly locallyRemovedPaths = new Set<string>();
  private readonly locallyRemovedDocumentIds = new Set<string>();
  private readonly navigationOrderItems = new Map<string, string[]>();
  private currentVisibleDocuments: LibraryDocumentRecord[] = [];
  private hasRenderedQuery = false;
  private currentSheetRerender: (() => void) | null = null;
  private phoneCollapseAnimation: Animation | null = null;
  private settleFold?: () => void;

  // A WAAPI cancel event arrives asynchronously. Commit the previous section
  // before measuring another, even if the second tap disables motion.
  private finishFold(): void {
    const animation = this.phoneCollapseAnimation;
    this.settleFold?.();
    animation?.cancel();
  }
  private phoneScreenAnimation: Animation | null = null;
  private phoneExit?: { layer: HTMLElement; animation: Animation };
  private highlightValues: string[] = [];
  private phoneFolders: {group: GroupRecord; project?: string}[] = [];
  private get phoneSearching(): boolean { return this.isPhoneLayout() && this.searchVisible; }

  private phoneSearchOrigin: 'notes' | 'project' | null = null;
  private returnFromPhoneSearch?: () => void;
  private readonly phoneScroll = new Map<string, number>();
  private structureScrollToken = -1;
  private readonly desktopScroll = new Map<string, number>();
  private deferredScroll?: ResizeObserver;
  private phoneReturnObserver?: IntersectionObserver;
  private notesReturn?: { root: string; restore: () => void };

  private rememberLibrary(root: string, selected?: TFile): void {
    if (this.renderedProjectRoot) return;
    const state = {
      selectedGroupPath: this.selectedGroupPath, activeSheetPath: this.activeSheetPath,
      notesRecentOnly: this.notesRecentOnly, openedOrder: this.openedOrder, smart: this.smart, mobilePane: this.mobilePane,
      expandedSearchFrom: this.expandedSearchFrom,
      searchTerm: this.searchTerm, searchVisible: this.searchVisible, searchScope: this.searchScope,
      keywordFilter: this.keywordFilter, keywordStripVisible: this.keywordStripVisible,
      phoneSearchOrigin: this.phoneSearchOrigin, returnFromPhoneSearch: this.returnFromPhoneSearch,
      filter: this.filter, sheetPage: this.sheetPage,
    };
    this.notesReturn = { root, restore: () => {
      Object.assign(this, state);
      if (selected) this.activeSheetPath = selected.path;
    } };
  }

  resumeLibrary(root: string): boolean {
    const state = this.notesReturn;
    this.notesReturn = undefined;
    if (!state || state.root !== root || this.closed) return false;
    this.syncProjectSession(null);
    this.selectedProjectRoot = null;
    this.cancelSearchTimer();
    state.restore();
    // Closing a project may have emptied the editor. Restore the browsing
    // context, but never paint an old selection over an empty pane.
    if (this.activeSheetPath && this.plugin.editorForLibrary()?.path !== this.activeSheetPath) {
      this.activeSheetPath = null;
    }
    this.restoreSearchFocus = false;
    this.revealActiveSheet = false;
    return true;
  }
  private pendingListCrossfade: 'sort' | 'search' | null = null;
  private phoneListAnimation: Animation | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: ManuscriptStudioPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_WRITER_LIBRARY;
  }

  get selectedSheetPath(): string | null {
    return this.activeSheetPath;
  }

  getDisplayText(): string {
    return 'Ulixes';
  }

  getIcon(): string {
    return 'book-open';
  }

  async onOpen(): Promise<void> {
    this.closed = false;
    watchReviewDots(this,this.plugin);
    if (Platform.isPhone && this.app.vault?.on) {
      const invalidate = () => { this.largePhoneLibrary = undefined; };
      invalidate();
      this.registerEvent(this.app.vault.on('create', invalidate));
      this.registerEvent(this.app.vault.on('delete', invalidate));
      this.registerEvent(this.app.vault.on('rename', invalidate));
    }
    const leftSplit = this.app.workspace.leftSplit;
    this.structureCollapsed = 'collapsed' in leftSplit ? leftSplit.collapsed : false;
    this.restoreFolds();
    if (this.remembersDesktopFolds()) {
      this.registerEvent(this.app.workspace.on('layout-change', () => {
        if (this.awaitingEditor && !this.closed) {
          const editor = this.plugin.editorForLibrary();
          if (editor) this.resumeDelayedEditor(editor);
        }
        if (this.closed || typeof leftSplit.collapsed !== 'boolean' || leftSplit.collapsed === this.structureCollapsed) return;
        this.setStructureCollapsed(leftSplit.collapsed, 'groups', false);
      }));
    }
    this.contentEl.addClass('manuscript-studio-library');
    this.containerEl.classList?.add('ms-library-host');
    if (this.isPhoneLayout()) {
      // The side gutters and the space above the dock belong to the view,
      // outside the shell that is replaced on navigation.
      const gestures = attachPhoneLibraryActions(this.contentEl,
        () => !this.renderedProjectRoot && !this.showsPhoneSheets());
      this.resetPhoneGestures = gestures.resetPage;
      this.register(gestures.dispose);
    }
    this.containerEl
      .closest<HTMLElement>('.workspace-tabs')
      ?.addClass('ms-library-tabs');
    /* Apply full width before the phone drawer opens: Obsidian MEASURES the drawer to decide how far to push the
       manuscript, and a width that arrives a frame late is measured at the old
       84%. This class is on the body before the leaf is ever revealed. */
    this.owner.body.addClass('manuscript-studio-library-mounted');
    if (iosPhoneInterface()) {
      this.contentEl.addClass('ms-ios-library');
      this.syncPhoneWindow();
      syncPhoneDrawers(this.owner);
      this.register(this.containerEl.onWindowMigrated(() => this.syncPhoneWindow()));
      this.register(() => this.releasePhoneWindow?.());
    }
    // Resolve the editor before painting All. Once All has rows it deliberately
    // keeps selection inside the collection, even for a nested project's sheet.
    if (!Platform.isPhone && !this.app.workspace.layoutReady) {
      this.app.workspace.onLayoutReady(() => {
        if (!this.closed) void this.run(() => this.restoreEditorSelection());
      });
      return;
    }
    if (Platform.isPhone) await this.refresh();
    else await this.restoreEditorSelection();
  }

  // The outgoing screen is a sibling. Only the mounted list sets the
  // paper colour behind the safe-area insets, including local search renders.
  private syncPhonePaper(): void {
    const list = this.contentEl.querySelector<HTMLElement>('.ms-phone-screen .ms-sheet-list');
    this.owner?.body?.classList?.toggle('ms-phone-list-paper', !!list && !list.hasClass('ms-search-results'));
  }

  private resetPhoneGestures?: () => void;
  private phoneWindow?: Document;
  private releasePhoneWindow?: () => void;

  // iOS moves the same drawer between the sidebar WebView and the main
  // window. This does not run onOpen again. Keep the list and search intact.
  syncPhoneWindow(): void {
    if (this.closed || !iosPhoneInterface()) return;
    const doc = this.owner;
    if (this.phoneWindow !== doc) {
      this.releasePhoneWindow?.();
      this.phoneWindow = doc;
      const clearance = observeDrawerClearance(this.contentEl);
      const drawers = observePhoneDrawers(doc);
      const find = doc !== workspaceDocument(this.app.workspace) ? observePhoneFind(doc) : undefined;
      this.releasePhoneWindow = () => {
        clearance();
        drawers();
        find?.();
        if (!doc.querySelector('.manuscript-studio-library')) {
          doc.body?.classList.remove('manuscript-studio-library-mounted',
            'manuscript-studio-notes-mode', 'manuscript-studio-project-mode', 'ms-phone-list-paper');
        }
        this.phoneWindow = undefined;
        this.releasePhoneWindow = undefined;
      };
    }
    this.syncPhonePaper();
    const classes = doc.body.classList;
    if (!classes.contains('manuscript-studio-library-mounted')) classes.add('manuscript-studio-library-mounted');
    const shell = this.contentEl.querySelector('.ms-library-shell');
    if (shell) {
      const project = shell.classList.contains('is-project');
      classes.toggle('manuscript-studio-notes-mode', !project);
      classes.toggle('manuscript-studio-project-mode', project);
    }
  }

  // Obsidian can finish the layout with an empty editor, then restore its
  // file after All has painted. Only that first passive open owns the folder.
  resumeDelayedEditor(file: TFile): boolean {
    if (!this.awaitingEditor || this.closed) return false;
    if (this.plugin.editorNavigationPending || this.hasListFilter()
      || this.plugin.projectMode.isActive() || this.plugin.projectMode.isEntering()) {
      this.awaitingEditor = false;
      return false;
    }
    if (this.plugin.editorForLibrary() !== file || this.app.vault.getAbstractFileByPath(file.path) !== file) return false;
    this.awaitingEditor = false;
    if (!isLibraryDocument(file) || file.name === PROJECT_FILE
      || (!this.plugin.isNotesLibraryPath(file.path) && !this.plugin.repository.findProjectRoot(file))) return false;
    void this.run(() => this.restoreEditorSelection(file));
    return true;
  }

  private async restoreEditorSelection(file = this.plugin.editorForLibrary()): Promise<void> {
    this.awaitingEditor = !file && !Platform.isMobile && !Platform.isPhone && !this.plugin.editorNavigationPending;
    if (this.awaitingEditor) {
      const cancel = () => { this.awaitingEditor = false; };
      this.registerDomEvent(this.owner, 'pointerdown', cancel, { capture: true, once: true });
      this.registerDomEvent(this.owner, 'keydown', cancel, { capture: true, once: true });
    }
    if (file instanceof TFile && isLibraryDocument(file) && file.name !== PROJECT_FILE
      && this.app.vault.getAbstractFileByPath(file.path) === file) {
      const project = this.plugin.repository.findProjectRoot(file);
      if (project && this.plugin.projectMode.restoreEditorProject(project, file)) {
        this.revealLocation(filterLocation(project, dirname(file.path), this.plugin.settings.notesFolder), false);
        await this.refresh(project, file.path);
        return;
      }
      if (!project && !this.plugin.projectMode.isActive() && this.plugin.isNotesLibraryPath(file.path)) {
        await this.showNotes(file, true);
        return;
      }
    }
    await this.refresh();
  }

  async onClose(): Promise<void> {
    this.closed = true;
    this.pendingFolderPreview = undefined;
    this.awaitingEditor = false;
    this.closeQuickSearch();
    this.phoneReturnObserver?.disconnect();
    this.phoneReturnObserver = undefined;
    this.dismissLibraryMenu?.();
    this.statsRequest++;
    this.dismissStatistics?.();
    this.deferredScroll?.disconnect();
    this.phoneScroll.clear();
    this.desktopScroll.clear();
    this.folderSheets.clear();
    this.notesReturn = undefined;
    this.noteProjectOwners.clear();
    this.navigationOrderItems.clear();
    this.phoneListAnimation?.cancel();
    this.phoneScreenAnimation?.cancel();
    this.clearPhoneExit();
    this.finishFold();
    this.hasRenderedQuery = false;
    this.currentSheetRerender = null;
    this.currentVisibleDocuments = [];
    this.snippets.clear();
    this.renderedSnippets.clear();
    this.containerEl
      .closest<HTMLElement>('.workspace-tabs')
      ?.removeClass('ms-library-tabs');
    this.renderToken += 1;
    if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
    if (this.searchFocusFrame !== null) window.cancelAnimationFrame(this.searchFocusFrame);
    if (this.revealFrame !== null) window.cancelAnimationFrame(this.revealFrame);
    this.contentEl.removeClass('ms-pane-sheets', 'ms-pane-dock', 'ms-dock-native', 'ms-dock-search', 'ms-pane-groups', 'ms-pane-project');
    this.contentEl.empty();
    this.plugin.getSheetListView()?.clearOwner(this);
    this.owner.body.removeClass('manuscript-studio-notes-mode', 'manuscript-studio-project-mode');
    this.owner.body.removeClass('manuscript-studio-structure-collapsed');
    this.containerEl.classList?.remove('ms-library-host');
    this.owner.body.removeClass('manuscript-studio-library-mounted');
    this.owner.body.removeClass('ms-phone-list-paper');
    syncPhoneDrawers(this.owner);
    this.plugin.projectMode.handleWriterViewClosed();
  }

  async refresh(preferredProjectRoot?: string, activeSheetPath?: string): Promise<void> {
    if (this.closed) return;
    if (this.searchTimer !== null) {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    // An edit to a project sheet can request a refresh of its owning project
    // even though it is on screen in a library-wide collection.
    const refreshedPath = activeSheetPath ?? this.activeSheetPath;
    if (preferredProjectRoot && refreshedPath && this.isCollection() && !this.renderedProjectRoot
      && this.noteProjectOwners.get(refreshedPath)?.rootPath === preferredProjectRoot
      && !this.plugin.projectMode.isActive()
      && this.currentVisibleDocuments.some(row => row.file.path === refreshedPath)) {
      preferredProjectRoot = undefined;
    }
    if (preferredProjectRoot && preferredProjectRoot !== this.selectedProjectRoot) {
      this.smart = undefined;
      this.notesRecentOnly = false;
      this.expandedSearchFrom = undefined;
      this.selectedProjectRoot = preferredProjectRoot;
      this.selectedGroupPath = null;
      this.returnFromPhoneSearch = undefined;
      this.phoneSearchOrigin = null;
      this.searchTerm = '';
      this.searchVisible = false;
      this.clearKeywordFilter();
      this.filter = 'all';
      this.projectFavoritesOnly = false;
      this.sheetPage = 0;
      this.activeSheetPath = null;
      this.mobilePane = activeSheetPath ? 'sheets' : 'groups';
    }
    if (activeSheetPath) {
      const activeSheetChanged = activeSheetPath !== this.activeSheetPath;
      if (activeSheetChanged) {
        this.revealActiveSheet = true;
        this.mobilePane = 'sheets';
        const parentPath = dirname(activeSheetPath);
        // A group already showing this sheet keeps the selection. Reducing it to
        // the sheet's own folder is what made every guard upstream pointless:
        // followNote could decide to stay put and refresh would move anyway,
        // walking into a subgroup on the way in and — when a stale event carried
        // the sheet still in the editor — back to the group it came from.
        const staysInScope = Boolean(
          (this.isCollection() && this.renderedProjectRoot === (preferredProjectRoot ?? null)
            && this.currentVisibleDocuments.some(row => row.file.path === activeSheetPath))
          || (!preferredProjectRoot && this.libraryMode === 'notes' && this.selectedGroupPath === this.plugin.settings.notesFolder
            && this.showsNoteInCurrentScope(activeSheetPath))
          || this.selectedGroupPath && isWithinPath(activeSheetPath, this.selectedGroupPath)
          && (!preferredProjectRoot || this.selectedGroupPath === parentPath
            || this.projectFavoritesOnly || this.smart || !!this.expandedSearchFrom || this.phoneSearchOrigin === 'project'),
        );
        if (!staysInScope && (!preferredProjectRoot || isWithinPath(parentPath, preferredProjectRoot))) {
          this.keywordFilter = null;
          this.selectedGroupPath = parentPath;
        }
      }
      this.activeSheetPath = activeSheetPath;
    }
    this.stampFormatter = undefined;
    const token = ++this.renderToken;
    // Projects are part of the top-level Ulixes library even while Notes is
    // active. 0.7.3 only loaded them after entering Project mode, which made
    // every Project (and its import menu) disappear from the library.
    try {
      const projects = await this.plugin.repository.listProjects();
      if (this.closed || token !== this.renderToken) return;
      await this.render(projects, token);
      if (this.closed || token !== this.renderToken) return;
      // A metadata refresh can replace the original render. Only the newest
      // committed list consumes the user's folder choice, exactly once.
      const preview = this.pendingFolderPreview;
      this.pendingFolderPreview = undefined;
      if (preview && preview.request === this.plugin.editorNavigationId
        && preview.group === this.selectedGroupPath && this.selectionKey(preview.group) === preview.key
        && preview.project === this.plugin.projectMode.getProjectRoot() && preview.previous !== this.currentVisibleDocuments
        && !this.plugin.lock?.isLocked() && !this.searchTerm && !this.keywordFilter) {
        await this.previewFolderSelection(preview.key);
      }
    } catch (error) {
      if (token === this.renderToken) this.pendingFolderPreview = undefined;
      throw error;
    }
  }

  async showHome(): Promise<void> {
    if (this.isPhoneLayout()) this.mobilePane = 'groups';
    await this.showNotes();
  }

  async showNotes(activeFile?: TFile, revealParent = false): Promise<void> {
    this.pendingFolderPreview = undefined;
    this.returnFromPhoneSearch = undefined;
    this.restoreGroupSearch();
    this.notesReturn = undefined;
    this.libraryMode = 'notes';
    this.smart = undefined;
    this.notesRecentOnly = false;
    this.phoneSearchOrigin = null;
    this.searchTerm = '';
    this.searchVisible = false;
    this.clearKeywordFilter();
    this.filter = 'all';
    this.sheetPage = 0;
    const root = this.plugin.settings.notesFolder;
    const trash = this.plugin.notesRepository.trashPath;
    const externalRoots = this.plugin.notesRepository.listExternalRoots().map((folder) => folder.path);
    const isLibraryPath = (path: string): boolean => (
      isWithinPath(path, root) || externalRoots.some((externalRoot) => isWithinPath(path, externalRoot))
    );
    const keepsCurrentGroup = Boolean(
      !revealParent && activeFile
      && this.selectedGroupPath
      && isLibraryPath(this.selectedGroupPath)
      && isWithinPath(activeFile.path, this.selectedGroupPath),
    );
    // A group already showing this sheet stays selected. Reducing the selection
    // to the sheet's own folder walked the navigator down into a subgroup —
    // opening a sheet from SKETCHES dropped you into SKETCHES/Scene — and, when the
    // editor still held a sheet from elsewhere, back to the previous group.
    this.selectedGroupPath = activeFile && trash && isWithinPath(activeFile.path, trash)
      ? trash
      : keepsCurrentGroup ? this.selectedGroupPath
      : activeFile && isLibraryPath(activeFile.path)
        ? dirname(activeFile.path)
        : this.selectedGroupPath && isLibraryPath(this.selectedGroupPath)
          ? this.selectedGroupPath
          : root;
    if (revealParent && activeFile && this.selectedGroupPath && this.selectedGroupPath !== trash) {
      this.revealLocation(filterLocation(null, this.selectedGroupPath, root), false);
    }
    this.activeSheetPath = activeFile?.path ?? null;
    this.revealActiveSheet = Boolean(activeFile);
    if (typeof document !== 'undefined') this.owner.body.addClass('manuscript-studio-notes-mode');
    await this.refresh(undefined, activeFile?.path);
  }

  async showWorkspaceCollection(kind: 'canvas' | 'base'): Promise<void> {
    void kind;
    await this.showNotes();
  }

  private isCollection(): boolean {
    if (this.isPhoneLayout()) {
      // A project sheet opened from the Library's All or filter belongs to
      // that list until the reader explicitly reveals its parent folder.
      if (!this.showsPhoneSheets() || this.renderedProjectRoot || this.phoneSearching) return false;
    } else if (Platform.isMobile) return false;
    return !!this.selectedGroupPath
      && (this.hasListFilter() || (!this.renderedProjectRoot && this.selectedGroupPath === this.plugin.settings.notesFolder));
  }

  // Build the membership index only on navigation. New filters replace the
  // result array, so no index survives a change in the displayed results.
  private readonly positionsByList = new WeakMap<LibraryDocumentRecord[], Map<TFile, number>>();

  private documentPositions(rows: LibraryDocumentRecord[]): Map<TFile, number> {
    let positions = this.positionsByList.get(rows);
    if (!positions) {
      positions = new Map();
      for (let i = 0; i < rows.length; i++) positions.set(rows[i]!.file, i);
      this.positionsByList.set(rows, positions);
    }
    return positions;
  }

  private collectionContains(file: TFile): boolean {
    return !this.closed && this.isCollection() && this.documentPositions(this.currentVisibleDocuments).has(file);
  }

  // Collection membership, not the file's parent folder, owns selection.
  // During a repaint the result set can be ready before the row is mounted.
  selectCollectionMember(file: TFile, project: string | null): boolean {
    if (this.pendingFolderPreview) {
      // Ignore the previous editor catching up, but yield to a new open
      // (including keyboard/history navigation) while the folder is loading.
      if (this.pendingFolderPreview.request !== this.plugin.editorNavigationId) this.pendingFolderPreview = undefined;
      else if (this.plugin.editorNavigationPending) return true;
    }
    // Native links on the phone still navigate normally. Only a row that
    // already owns the selection may consume its own file-open events.
    if (this.isPhoneLayout() && this.activeSheetPath !== file.path) return false;
    if (this.renderedProjectRoot !== project || !this.collectionContains(file)) return false;
    if (this.isPhoneLayout()) return true;
    if (!this.activateVisibleDocument(file.path) && this.activeSheetPath !== file.path) {
      this.activeSheetPath = file.path;
      this.revealActiveSheet = true;
      void this.run(() => this.refresh(project ?? undefined, file.path));
    }
    return true;
  }

  async reconcileFailedOpen(failedPath: string, current: TFile | null): Promise<void> {
    if (this.closed || this.pendingFolderPreview || this.activeSheetPath !== failedPath) return;
    if (this.selectedGroupPath) {
      const key = this.selectionKey(this.selectedGroupPath);
      if (this.folderSheets.get(key)?.path === failedPath) this.folderSheets.delete(key);
    }
    // A different folder may have replaced the entire list, so moving the
    // highlight in the current DOM alone cannot restore the previous sheet.
    this.activeSheetPath = null;
    if (current && isLibraryDocument(current) && current.name !== PROJECT_FILE
      && this.app.vault.getAbstractFileByPath(current.path) === current) {
      if (this.currentVisibleDocuments.some(row => row.file === current)) {
        this.activeSheetPath = current.path;
      } else if (!this.isPhoneLayout()) {
        const root = this.plugin.projectMode.getProjectRoot();
        if (root && isWithinPath(current.path, root)) return this.followProjectFile(root, current);
        if (!root && this.plugin.isNotesLibraryPath(current.path)) return this.followNote(current);
      }
    }
    await this.refresh();
  }

  async followNote(file: TFile): Promise<void> {
    if (this.plugin.projectMode.isActive()
      || !['md', 'canvas', 'base'].includes(file.extension.toLocaleLowerCase('en-US'))) return;
    const trash = this.plugin.notesRepository.trashPath;
    const inTrash = trash && isWithinPath(file.path, trash);
    if (!inTrash && !isWithinPath(file.path, this.plugin.settings.notesFolder)
      && !this.plugin.notesRepository.externalRootFor(file.path)) return;
    if (this.activateVisibleDocument(file.path)) return;
    // The row may simply not be painted yet — the list re-renders around a
    // click, and a DOM lookup that lands mid-render used to fall through to
    // switching groups. Selecting a sheet inside the group you are already
    // looking at must never move you somewhere else, so decide from the path
    // rather than from whatever the DOM happens to contain at this instant.
    if (this.showsNoteInCurrentScope(file.path)
      && (!this.hasListFilter() || this.currentVisibleDocuments.some(row => row.file === file))) {
      this.activeSheetPath = file.path;
      this.revealActiveSheet = true;
      await this.refresh(undefined, file.path);
      return;
    }
    this.libraryMode = 'notes';
    this.resetShortcut();
    this.selectedGroupPath = dirname(file.path);
    // Deleted groups and their children share a single virtual Trash row.
    if (inTrash) this.selectedGroupPath = trash;
    this.activeSheetPath = file.path;
    this.revealActiveSheet = true;
    if (typeof document !== 'undefined') this.owner.body.addClass('manuscript-studio-notes-mode');
    await this.refresh(undefined, file.path);
  }

  /**
   * Does the list as currently scoped already show this note? A group shows its
   * own sheets and those of every group beneath it, and the recent/favourite
   * scopes are filters over the whole library rather than a location.
   */
  private showsNoteInCurrentScope(path: string): boolean {
    if (this.libraryMode !== 'notes') return false;
    const trash = this.plugin.notesRepository.trashPath;
    if (trash && isWithinPath(path, trash)) return this.selectedGroupPath === trash;
    if (this.notesRecentOnly === 'opened') return true;
    const scope = this.selectedGroupPath;
    if (!scope) return false;
    const root = this.plugin.settings.notesFolder;
    const global = this.notesRecentOnly || this.filter === 'favorite' || !this.smart?.notesOnly;
    if (this.phoneSearchOrigin === 'notes' && scope === root) return true;
    if (global && scope === root && !isWithinPath(path,root)) {
      return this.plugin.settings.globalExternalFolders?.some(folder => isWithinPath(path,folder)) ?? false;
    }
    return isWithinPath(path, scope);
  }

  onSheetRenamed(oldPath: string, file: TFile): void {
    if (this.activeSheetPath === oldPath) {
      // A move needs a new scope calculation; a rename stays in place.
      const moving = file.extension !== 'md' && dirname(oldPath) !== dirname(file.path);
      this.activeSheetPath = moving && !this.isCollection() ? null : file.path;
    }
    const owner = this.noteProjectOwners.get(oldPath);
    if (owner) {
      this.noteProjectOwners.delete(oldPath);
      this.noteProjectOwners.set(file.path, owner);
    }
  }

  hasMountedProjectSheet(root: string, path: string): boolean {
    if (this.closed || this.renderedProjectRoot !== root || this.activeSheetPath !== path) return false;
    const list = this.sheetContentRoot().querySelector<HTMLElement>('.ms-sheet-list');
    const row = list && this.rowIndexes.get(list)?.selected;
    return !!row && row.isConnected && row.dataset.sheetPath === path;
  }

  async followProjectFile(projectRoot: string, file: TFile): Promise<void> {
    if (!isWithinPath(file.path, projectRoot)) return;
    if (this.selectedProjectRoot === projectRoot) {
      if (this.activateVisibleDocument(file.path)) return;
      if (this.hasListFilter() && !this.currentVisibleDocuments.some(row => row.file === file)) {
        this.resetShortcut();
        this.selectedGroupPath = dirname(file.path);
      }
    }
    await this.refresh(projectRoot, file.path);
  }

  private hasListFilter(): boolean {
    return !!(this.notesRecentOnly || this.projectFavoritesOnly || this.smart
      || this.filter !== 'all' || this.keywordFilter || this.searchTerm.trim());
  }

  // Only explicit sidebar navigation drives the desktop editor. Transient
  // filters, typing, background refresh and phone browsing never open a file.
  private readonly folderSheets = new Map<string, TFile>();

  private selectionKey(group: string): string {
    const scope = this.smart ? 'filter:' + this.smart.id
      : this.notesRecentOnly === 'opened' ? 'opened' : this.notesRecentOnly ? 'week'
      : this.projectFavoritesOnly || this.isNotesFavoritesView() ? 'favorites' : '';
    return scope ? group + '\0' + scope : group;
  }

  private async browseFolder(): Promise<void> {
    this.awaitingEditor = false;
    this.pendingFolderPreview = undefined;
    if (this.isPhoneLayout()) this.plugin.keepPhoneLibraryLocation?.();
    const group = this.selectedGroupPath;
    if (!group || Platform.isMobile || this.isPhoneLayout()) return this.refresh();
    this.pendingFolderPreview = {
      group, key: this.selectionKey(group), project: this.plugin.projectMode.getProjectRoot(),
      previous: this.currentVisibleDocuments, request: this.plugin.editorNavigationId,
    };
    await this.refresh();
  }

  private pendingFolderPreview?: {
    group: string;
    key: string;
    project: string | null;
    previous: LibraryDocumentRecord[];
    request: number;
  };

  // Choose from committed rows only. A recent path alone must never
  // open hidden, deleted or out-of-scope material.
  desktopEntrySheet(recent: readonly string[]): TFile | undefined {
    if (this.closed || this.pendingFolderPreview || this.hasListFilter()) return;
    const trash = this.plugin.notesRepository.trashPath;
    const rows = new Map<string, TFile>();
    for (const {file} of this.currentVisibleDocuments) {
      if (file.extension !== 'md' || file.name === PROJECT_FILE
        || (trash && isWithinPath(file.path, trash))
        || (!this.renderedProjectRoot && this.noteProjectOwners.has(file.path))
        || (this.renderedProjectRoot && isWithinPath(file.path, joinPath(this.renderedProjectRoot, 'Extras', 'Trash')))
        || this.app.vault.getAbstractFileByPath(file.path) !== file) continue;
      rows.set(file.path, file);
    }
    for (const path of recent) {
      const file = rows.get(path);
      if (file) return file;
    }
    return rows.values().next().value;
  }

  private async previewFolderSelection(key: string): Promise<void> {
    // Do not preview a different project's sheet on a folder switch.
    const rows = this.currentVisibleDocuments;
    const remembered = this.folderSheets.get(key);
    const current = this.app.workspace?.getActiveFile?.();
    const local = (row: LibraryDocumentRecord) => !!this.renderedProjectRoot || !this.noteProjectOwners.has(row.file.path);
    const target = (remembered && rows.find(row => row.file === remembered && local(row)))
      || (current && rows.find(row => row.file === current && local(row))) || rows.find(local);
    if (!target) {
      if (this.unavailableSheets) return;
      this.activeSheetPath = null;
      await this.plugin.clearFolderEditor();
      return;
    }
    const file = target.file;
    if (this.app.vault.getAbstractFileByPath(file.path) !== file) return;
    if (!this.activateVisibleDocument(file.path, false)) {
      this.activeSheetPath = file.path;
      this.revealActiveSheet = true;
    } else {
      // Start the editor read before measuring the newly mounted sidebar.
      const list = this.sheetContentRoot().querySelector<HTMLElement>('.ms-sheet-list');
      if (list) this.revealActiveRow(list);
    }
    if (file !== current || this.plugin.editorNavigationPending) await this.plugin.openFile(file, undefined, 'preview');
  }

  private async render(projects: ProjectRecord[], token: number): Promise<void> {
    if (this.closed || token !== this.renderToken) return;
    const activeElement = this.owner.activeElement;
    const sheetContent = this.sheetContentRoot();
    const searchWasMounted = sheetContent.querySelector("input[type='search']") !== null;
    const shouldRestoreSearch = this.restoreSearchFocus
      && ((!searchWasMounted && this.searchVisible)
        || (domType(activeElement, HTMLInputElement)
          && activeElement.type === 'search'
          && sheetContent.contains(activeElement)));
    this.restoreSearchFocus = shouldRestoreSearch;
    if (this.structureCollapsed) this.owner.body.addClass('manuscript-studio-structure-collapsed');
    else this.owner.body.removeClass('manuscript-studio-structure-collapsed');
    // Build the next navigator off-screen. The current library remains usable
    // while repositories scan large Ulysses imports, then swaps in one frame.
    const staging = createDetachedEl(this.owner, 'div');
    const shell = staging.createDiv({ cls: 'ms-library-shell' });
    this.trackScrolledState(shell);
    if (this.isPhoneLayout()) this.dismissKeyboardOnScroll(shell);
    shell.dataset.scrollScope = this.plugin.projectMode.getProjectRoot() ?? '';

    if (!this.plugin.projectMode.isActive()) {
      this.syncProjectSession(null);
      this.libraryMode = 'notes';
      await this.renderNotesLibrary(shell, projects, token);
      this.commitStagedRender(staging, token, {
        add: ['manuscript-studio-notes-mode'],
        remove: ['manuscript-studio-project-mode'],
      });
      return;
    }

    shell.addClass('is-project');
    const activeProjectRoot = this.plugin.projectMode.getProjectRoot();
    this.syncProjectSession(activeProjectRoot);
    if (activeProjectRoot) this.selectedProjectRoot = activeProjectRoot;
    if (!projects.some((project) => project.rootPath === this.selectedProjectRoot)) {
      this.renderProjectHeader(shell, null);
      this.renderMissingProject(shell);
      this.commitStagedRender(staging, token, PROJECT_BODY_CLASSES);
      return;
    }
    const project = projects.find((item) => item.rootPath === this.selectedProjectRoot);
    if (!project) return;

    this.quickProjectName = project.name;
    const rawGroups = await this.plugin.repository.listGroups(project.rootPath);
    if (token !== this.renderToken) return;
    const groups = this.orderProjectTree(rawGroups, project.rootPath);
    this.syncSmartFolder(project.rootPath, groups);
    if (!groups.some((group) => group.path === this.selectedGroupPath)) {
      this.selectedGroupPath = project.rootPath;
    }

    const rootHasDocuments = this.plugin.repository.hasDirectDocuments(project.rootPath);
    const extras = joinPath(project.rootPath, 'Extras');
    if (!this.smart && !this.projectFavoritesOnly && this.selectedGroupPath === project.rootPath && !rootHasDocuments) {
      // Browsing an empty or archived Project must never create a Content folder.
      this.selectedGroupPath = groups.find((group) => group.depth === 1 && group.path !== extras)?.path
        ?? project.rootPath;
    }
    const current = this.browseRequest(token);
    const selectedPath = this.selectedGroupPath ?? project.rootPath;
    let selectedDocuments: LibraryDocumentRecord[] = [];
    if (!this.isPhoneLayout() || this.showsPhoneSheets()) {
      const projectWide = this.smart ? this.smart.projectWide : this.searchingProject || this.projectFavoritesOnly;
      selectedDocuments = projectWide
        ? await this.plugin.repository.listDocuments(project.rootPath, true, this.phoneSearching ? extras : joinPath(extras, 'Trash'), current)
        : await this.plugin.repository.listDocuments(selectedPath, !!this.smart,
          this.smart ? joinPath(extras,'Trash') : undefined, current);
      if (token !== this.renderToken) return;
      this.unavailableSheets = current.unavailable.size;
      if (!this.unavailableSheets) this.reconcileLocallyRemovedPaths(selectedDocuments);
    }

    const paintSheets = (sheetsColumn: HTMLElement): void => {
      sheetsColumn.addClass('ms-project-sheets-column');
      this.phoneFolders = this.phoneSearching ? groups
        .filter(g => g.path !== project.rootPath && !isWithinPath(g.path, extras)
          && (this.searchingProject || isWithinPath(g.path, selectedPath)))
        .map(group => ({group, project: project.rootPath})) : [];
      this.renderSheets(sheetsColumn, selectedDocuments, project);
    };
    if (!this.showsPhoneSheets()) {
      const structureColumn = shell.createDiv({ cls: 'ms-project-structure-column' });
      this.renderProjectHeader(structureColumn, project, shell);
      this.renderGroups(structureColumn, groups, project, rootHasDocuments);
      this.renderStructureCornerToggle(shell, !this.isPhoneLayout() && !project.archived
        ? event => this.showAddMenu(event.currentTarget as HTMLElement, project) : undefined);
    }
    if (this.isPhoneLayout()) {
      if (this.showsPhoneSheets()) {
        const screen = shell.createDiv({ cls: 'ms-phone-screen' });
        paintSheets(screen);
        this.renderPhoneBottomBar(shell, {
          trail: screen.querySelector<HTMLElement>('.ms-phone-bar-trail'),
          onSearch: () => this.openPhoneSearch(),
        });
      } else {
        /* an archived Project is read-only, and the reference shows
           the Search pill alone — no Add group, no New document. Offering two
           create controls that refuse is worse than not offering them. */
        const archived = Boolean(project.archived);
        this.renderPhoneBottomBar(shell, {
          trail: archived ? null : this.iconButton('f7-square-pen', this.plugin.t('新建文件', 'New File'), (event) => {
            this.showDocumentCreateMenu(
              event.currentTarget as HTMLElement,
              'project',
              project.rootPath,
              project.rootPath,
            );
          }),
          onSearch: () => this.openPhoneSearch(),
        });
      }
    } else {
      const sheetList = await this.plugin.activateSheetList();
      if (this.closed || token !== this.renderToken) return;
      this.rememberDesktopStructure(token);
      sheetList?.renderFrom(
        this,
        ['project', project.rootPath, this.smart?.id ?? (this.projectFavoritesOnly ? 'favorites' : selectedPath)].join(':'),
        paintSheets,
        {
          listPositions: this.desktopScroll,
          navigationCollapsed: this.structureCollapsed,
          revealNavigation: () => this.setStructureCollapsed(false, 'groups'),
        },
      );
    }
    this.commitStagedRender(staging, token, PROJECT_BODY_CLASSES);
  }

  /**
   * Project-only virtual destinations must not survive a trip back to the
   * global Notes library. Keeping `projectFavoritesOnly` on the long-lived
   * view instance made re-entering the same Project appear to have no sheets:
   * the structure selected Chapters while the list still used Favorites.
   * Preserve the filter while navigating inside one Project session, but
   * reset it whenever a new Project session begins.
   */
  private syncProjectSession(projectRoot: string | null): void {
    if (projectRoot !== this.renderedProjectRoot) {
      this.closeQuickSearch();
      this.statsRequest++;
      this.dismissStatistics?.();
    }
    if (projectRoot === null) {
      if (this.projectFavoritesOnly) {
        this.projectFavoritesOnly = false;
        if (this.filter === 'favorite') this.filter = 'all';
      }
      if (this.renderedProjectRoot) {
        this.keywordFilter = null;
        this.expandedSearchFrom = undefined;
      }
      if (this.renderedProjectRoot && this.isPhoneLayout()) {
        this.mobilePane = 'groups';
        this.returnFromPhoneSearch = undefined;
        this.phoneSearchOrigin = null;
        this.searchVisible = false;
        this.clearKeywordFilter();
        this.searchTerm = '';
        this.filter = 'all';
      }
      if (this.smart?.project) this.resetShortcut();
      this.renderedProjectRoot = null;
      return;
    }
    if (this.renderedProjectRoot === projectRoot) return;
    this.expandedSearchFrom = undefined;
    this.keywordFilter = null;
    if (this.isPhoneLayout()) {
      this.returnFromPhoneSearch = undefined;
      this.phoneSearchOrigin = null;
      this.searchVisible = false;
      this.clearKeywordFilter();
      this.searchTerm = '';
    }
    this.smart = undefined;
    this.notesRecentOnly = false;
    this.renderedProjectRoot = projectRoot;
    if (this.isPhoneLayout() || this.remembersDesktopFolds()) {
      this.extrasCollapsed = this.collapsedExtrasRoots.has(projectRoot);
    }
    this.projectFavoritesOnly = false;
    this.filter = 'all';
    /* A new Project opens on its own structure. On a phone the pane is the
       navigation stack, so carrying the previous screen over dropped the reader
       straight into a sheet list belonging to somewhere else. */
    this.mobilePane = 'groups';
  }

  // Capture both columns before replacing either one. Reading the previous
  // sidebar's scroll geometry after the sheet swap lays out the new list
  // twice. Missing-project renders have no sheet column, so capture at commit.
  private rememberDesktopStructure(token: number): void {
    if (this.isPhoneLayout() || this.structureScrollToken === token) return;
    const structure = this.contentEl.querySelector<HTMLElement>('.ms-groups');
    const root = this.contentEl.querySelector<HTMLElement>('.ms-library-shell')?.dataset?.scrollScope ?? '';
    if (structure) rememberListTop(this.desktopScroll, 'groups:' + root, structure);
    this.structureScrollToken = token;
  }

  /**
   * Swaps the staged navigator in. The body classes that decide this pane's
   * geometry flip HERE, in the same frame as the DOM: flipping them earlier
   * restyled the navigator that was still on screen, so the gap under the
   * header collapsed a moment before the new content arrived.
   */
  private commitStagedRender(
    staging: HTMLElement,
    token: number,
    bodyClasses?: { add?: string[]; remove?: string[] },
  ): void {
    if (this.closed || token !== this.renderToken) return;
    this.dismissLibraryMenu?.();
    this.dismissLibraryMenu = undefined;
    this.rememberDesktopStructure(token);
    const newRoot = this.plugin.projectMode.getProjectRoot?.() ?? '';
    const structureScroll = this.desktopScroll.get('groups:' + newRoot) ?? 0;
    const phone = this.isPhoneLayout();
    const previous = phone && this.contentEl.querySelector<HTMLElement>('.ms-library-shell');
    const next = phone && staging.querySelector<HTMLElement>('.ms-library-shell');
    if (previous) {
      this.resetPhoneGestures?.();
      this.rememberPhoneScroll(previous);
    }
    const direction = this.phoneTransitionDirection();
    const departing = direction && previous && !this.searchVisible
      && !previous.querySelector('.is-searching') && this.phoneCollapseMotion()
      ? this.capturePhonePage(previous) : null;
    for (const name of bodyClasses?.remove ?? []) this.owner.body.removeClass(name);
    for (const name of bodyClasses?.add ?? []) this.owner.body.addClass(name);
    // Keep the connected search field, including its iOS keyboard, selection
    // and unfinished IME composition, across asynchronous vault refreshes.
    const bar = this.searchVisible && previous && previous.querySelector('.ms-phone-bottom-bar.is-searching');
    const screen = next && next.querySelector('.ms-phone-screen');
    if (bar && previous && next && screen) {
      for (const child of Array.from(previous.children)) if (child !== bar) child.remove();
      previous.className = next.className;
      previous.dataset.scrollScope = next.dataset.scrollScope;
      previous.prepend(screen);
    } else {
      this.contentEl.replaceChildren(...Array.from(staging.childNodes));
    }
    if (phone) {
      this.contentEl.toggleClass('ms-pane-sheets', !!screen);
      this.contentEl.toggleClass('ms-pane-project', !!next && next.hasClass('is-project') && !!next.querySelector('.ms-library-toolbar'));
      this.contentEl.toggleClass('ms-pane-groups', !!next && next.hasClass('ms-pane-groups'));
      syncPhoneDock(this.contentEl, this.contentEl.querySelector('.ms-phone-bottom-bar'));
      this.syncPhonePaper();
      syncPhoneDrawers(this.owner);
    }
    // Project entry can settle over several commits. Carry on at the same
    // frame and leave the dock and connected search input stationary.
    if (phone) this.runPhoneTransition(direction, departing);
    if (phone) {
      const shell = this.contentEl.querySelector<HTMLElement>('.ms-library-shell');
      if (shell) {
        const { key, scroller } = this.phoneScrollTarget(shell);
        this.restorePhoneScroll(scroller, this.phoneScroll.get(key) ?? 0);
        this.contentEl.toggleClass('is-scrolled', Boolean(scroller?.scrollTop && !this.showsPhoneSheets()));
        if (scroller && !this.showsPhoneSheets()) this.syncPhoneTitle(scroller);
      }
      if (!this.showsPhoneSheets()) {
        this.currentSheetRerender = null;
        this.currentVisibleDocuments = [];
        this.snippets.clear();
        this.renderedSnippets.clear();
      }
    }
    /* Optional: the render tests mount this view against a plugin double. */
    this.plugin.schedulePhoneDrawerRepair?.();
    if (phone) return;
    window.requestAnimationFrame(() => {
      if (this.closed || token !== this.renderToken) return;
      const structure = this.contentEl.querySelector<HTMLElement>('.ms-groups');
      if (structure) structure.scrollTop = structureScroll;
    });
  }

  /**
   * iOS moves between screens by pushing and popping, and which one it is comes
   * from DEPTH, not from the caller: the ten places that set `mobilePane` would
   * each have had to remember to say "this is a push".
   *
   *   Library 0 → its sheets 1 → (a Project) its structure 1 → its sheets 2
   *
   * Deeper than last time is a push, shallower is a pop, same is neither — a
   * re-render in place must not slide, or every keystroke in the search field
   * would animate the list.
   */
  private phoneMotion: 'push' | 'pop' | null = null;
  private phoneTravel = 1;
  private phoneSlideWidth = 0;

  private clearPhoneExit(): void {
    const exit = this.phoneExit;
    this.phoneExit = undefined;
    exit?.animation.cancel();
    exit?.layer.remove();
  }

  // Keep the real departing list for a single transition. Do not clone all the
  // rows, copy input fields or leave a second set of commands in the live view.
  private capturePhonePage(shell: HTMLElement) {
    const page = shell.querySelector<HTMLElement>('.ms-phone-screen, .ms-project-structure-column');
    if (!page || !page.animate || !shell.isConnected) return null;
    const rect = page.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    // A reverse gesture can catch the project column in mid-slide.
    // Horizontal placement always belongs to the stationary shell.
    const bounds = shell.getBoundingClientRect();
    const pane = this.contentEl.getBoundingClientRect();
    const { scroller } = this.phoneScrollTarget(shell);
    const paneClass = page.hasClass('ms-phone-screen') ? ' ms-pane-sheets'
      : page.hasClass('ms-notes-structure-column') ? ' ms-pane-groups' : '';
    return { page, shell, scroller, paneClass, viewportWidth: pane.width, top: scroller?.scrollTop ?? 0,
      inset: rect.top - pane.top, left: bounds.left - pane.left, width: bounds.width, height: rect.height };
  }

  private runPhoneTransition(direction: 'push' | 'pop' | null,
    departing: ReturnType<WriterLibraryView['capturePhonePage']> = null): void {
    const previous = this.phoneScreenAnimation;
    const resume = !direction && previous?.playState === 'running';
    const elapsed = resume ? Number(previous.currentTime ?? 0) : 0;
    // Reverse from the visible edge, including after several quick taps.
    // Computed progress includes easing, unlike elapsed time / duration.
    const reversing = departing && direction && direction !== this.phoneMotion
      && this.phoneExit && previous?.playState === 'running';
    if (!resume) this.phoneTravel = reversing
      ? 1 - this.phoneTravel * (1 - (previous.effect?.getComputedTiming().progress ?? 0))
      : 1;
    // The list has side insets, but the departing layer covers the viewport.
    // Both tracks must use the same distance or a reversal jumps by the insets.
    if (departing) this.phoneSlideWidth = departing.viewportWidth;
    const travel = this.phoneTravel;
    previous?.cancel();
    this.phoneScreenAnimation = null;
    if (!resume || this.searchVisible || this.app.workspace.leftSplit?.collapsed) this.clearPhoneExit();
    if (!direction && resume) direction = this.phoneMotion;
    this.phoneMotion = direction;
    if (!direction || this.searchVisible || this.app.workspace.leftSplit?.collapsed) return;
    const screen = this.contentEl.querySelector<HTMLElement>('.ms-phone-screen .ms-sheet-list, .ms-project-structure-column');
    if (travel < .01 || !screen || !screen.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
      this.clearPhoneExit();
      return;
    }
    const push = direction === 'push';
    // The outgoing page keeps its pressed row. Move both pages immediately.
    const timing: KeyframeAnimationOptions = { duration: (push ? 280 : 240) * Math.sqrt(travel),
      easing: 'cubic-bezier(.22,.82,.22,1)' };
    if (departing && this.contentEl.parentElement) {
      const { page, shell, scroller, top, inset, left, width, height } = departing;
      const layer = createDetachedEl(this.contentEl.ownerDocument, 'div');
      layer.className = 'manuscript-studio-library ms-phone-departure' + departing.paneClass;
      layer.inert = true;
      layer.setAttribute('aria-hidden', 'true');
      // Only the foreground page travels a whole width. The page underneath
      // travels a quarter width and darkens as the front edge covers it.
      const frame = layer.createDiv({cls:shell.className});
      for (const [key, value] of Object.entries({'margin-left':left, 'margin-top':inset, width, height})) {
        frame.style.setProperty(key, value + 'px', 'important');
      }
      frame.style.setProperty('--ms-title-progress', shell.style.getPropertyValue('--ms-title-progress'));
      frame.append(page);
      this.contentEl.after(layer);
      if (scroller) scroller.scrollTop = top;
      const outgoing = (progress: number) => ({
        translate: (push ? -26 : 100) * progress + '% 0',
        clipPath: push ? `inset(0 ${74 * progress}% 0 0)` : 'inset(0)',
        opacity: push ? 1 - .26 * progress : 1,
      });
      const animation = layer.animate([outgoing(1 - travel), outgoing(1)], timing);
      this.phoneExit = {layer, animation};
      const finish = () => {
        layer.remove();
        if (this.phoneExit?.layer === layer) this.phoneExit = undefined;
      };
      animation.onfinish = animation.oncancel = finish;
    }
    const paired = !!this.phoneExit;
    const animation = screen.animate([
      { translate: paired ? (push ? 1 : -.26) * this.phoneSlideWidth * travel + 'px 0' : (push ? '12% 0' : '-9% 0'),
        opacity: paired ? (push ? 1 : 1 - .26 * travel) : .66 },
      { translate: '0 0', opacity: 1 },
    ], timing);
    this.phoneScreenAnimation = animation;
    if (elapsed > 0) this.phoneScreenAnimation.currentTime = elapsed;
    animation.onfinish = () => {
      if (this.phoneScreenAnimation === animation) this.phoneScreenAnimation = null;
    };
  }

  /**
   * Collapsing a list should slide rather than cut — iOS never cuts a list's
   * height, it slides, and the chevron turns through the same quarter turn
   * rather than being swapped for a different glyph.
   *
   * Two shapes, because the two collapses are built differently. A SECTION owns
   * a content element, so it can be clipped and slid on its own — which keeps
   * its rows on screen while they leave, in both directions. A GROUP hides
   * sibling rows with `hidden`, so there is nothing to clip; the honest
   * animation there is the enclosing list closing the gap they left.
   */
  private phoneCollapseMotion(): boolean {
    if (!this.isPhoneLayout()) return false;
    return !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  }

  private turnDisclosure(toggle: HTMLElement | null, collapsing: boolean): void {
    if (!toggle || typeof toggle.animate !== 'function') return;
    /* The glyph is already the collapsed one by the time this runs, and
       chevron-down IS chevron-right turned a quarter. Starting the new glyph
       where the old one stood therefore reads as the old one turning. */
    toggle.animate(
      [{ transform: `rotate(${collapsing ? 90 : -90}deg)` }, { transform: 'none' }],
      LIBRARY_COLLAPSE_TIMING,
    );
  }

  private animateSectionCollapse(
    content: HTMLElement | null,
    toggle: HTMLElement | null,
    collapsing: boolean,
    applyCollapsedClass: () => void,
  ): void {
    this.finishFold();
    if (!content || typeof content.animate !== 'function' || !this.phoneCollapseMotion()) {
      applyCollapsedClass();
      return;
    }
    this.turnDisclosure(toggle, collapsing);
    if (!collapsing) applyCollapsedClass();
    const height = content.scrollHeight;
    const frames = [{ height: `${height}px`, opacity: 1 }, { height: '0px', opacity: 0 }];
    content.addClass('ms-clip-transition');
    const animation = content.animate(
      collapsing ? frames : [...frames].reverse(),
      LIBRARY_COLLAPSE_TIMING,
    );
    this.phoneCollapseAnimation = animation;
    /* `cancel()` queues its event rather than firing it, so a second tap that
       supersedes this one would otherwise land the PREVIOUS tap's class after
       the new one — an expand that stays collapsed. Identity is the guard. */
    const settle = (): void => {
      if (this.phoneCollapseAnimation !== animation) return;
      this.phoneCollapseAnimation = null;
      this.settleFold = undefined;
      content.removeClass('ms-clip-transition');
      if (collapsing) applyCollapsedClass();
    };
    this.settleFold = settle;
    animation.addEventListener('finish', settle);
    animation.addEventListener('cancel', settle);
  }

  /**
   * A group's children are hidden siblings, not a wrapper that can be slid, so
   * the motion belongs to the CARD they sit in.
   *
   * A group holding subgroups should slide when the parent collapses, too.
   * The first cut animated the enclosing `nav`, which is the wrong box twice
   * over: the card resizes in one frame regardless, and the nav's own height
   * often changes nothing a reader can see because the scroller absorbs it.
   *
   * And the rows go back for the length of the slide. Hiding them first leaves
   * an EMPTY card to shrink — the children blink out and the box catches up
   * afterwards, which is the jump being described. Put them back, animate the
   * card down over them, and commit the hiding when the box has arrived: the
   * children travel up under their parent and are clipped, as they should be.
   */
  private animateGroupCollapse(
    card: HTMLElement | null,
    nav: HTMLElement | null,
    toggle: HTMLElement | null,
    path: string,
    collapsing: boolean,
  ): void {
    this.finishFold();
    const apply = (): void => { if (nav) this.applyCollapsedGroupVisibility(nav); };
    if (!card || typeof card.animate !== 'function' || !this.phoneCollapseMotion()) {
      apply();
      return;
    }
    this.turnDisclosure(toggle, collapsing);
    const rows = Array.from(nav?.querySelectorAll<HTMLElement>('.ms-group-row[data-group-path], .ms-saved-filter-row[data-filter-id]') ?? []);
    const hiddenBefore = new Set(rows.filter((row) => row.hidden));
    const before = card.getBoundingClientRect().height;
    apply();
    const after = card.getBoundingClientRect().height;
    if (Math.abs(after - before) < 1) return;
    /* The children fold; everything BELOW them has to ride the card's edge.
       Clipping alone left those rows sitting at their old y for the whole
       transition and then jumping when the class landed — the card moved and the
       list did not. Rows cannot fold by height (`min-height` is !important on
       both the row and the phone card, and an author !important outranks a
       WAAPI animation), so the leaving rows fade and the staying rows
       translate by exactly the height the card loses. */
    const folding = rows.filter((row) => row.hidden !== hiddenBefore.has(row));
    const trailing: HTMLElement[] = [];
    for (let node = folding.at(-1)?.nextElementSibling ?? null; node; node = node.nextElementSibling) {
      if (domType(node, HTMLElement) && !node.hidden) trailing.push(node);
    }
    if (collapsing) {
      this.collapsedGroupPaths.delete(path);
      apply();
      this.collapsedGroupPaths.add(path);
    }
    card.addClass('ms-clip-transition');
    const shift = after - before;
    const rowMotions: Animation[] = [];
    for (const row of folding) {
      rowMotions.push(row.animate(
        collapsing ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 0 }, { opacity: 1 }],
        LIBRARY_COLLAPSE_TIMING,
      ));
    }
    for (const row of trailing) {
      rowMotions.push(row.animate(
        collapsing
          ? [{ translate: '0 0' }, { translate: `0 ${shift}px` }]
          : [{ translate: `0 ${-shift}px` }, { translate: '0 0' }],
        LIBRARY_COLLAPSE_TIMING,
      ));
    }
    const animation = card.animate(
      [{ height: `${before}px` }, { height: `${after}px` }],
      LIBRARY_COLLAPSE_TIMING,
    );
    this.phoneCollapseAnimation = animation;
    const settle = (): void => {
      if (this.phoneCollapseAnimation !== animation) return;
      this.phoneCollapseAnimation = null;
      this.settleFold = undefined;
      for (const motion of rowMotions) motion.cancel();
      card.removeClass('ms-clip-transition');
      apply();
    };
    this.settleFold = settle;
    animation.addEventListener('finish', settle);
    animation.addEventListener('cancel', settle);
  }

  /**
   * EXTRAS collapses through a full re-render — its rows are rendered
   * conditionally rather than hidden — so it cannot use the group helper. It
   * sits inches from siblings that both slide and turn, and it was doing
   * neither: rows vanished in one frame and the chevron swapped glyph without
   * moving. Fade the rows out BEFORE the re-render and in after it, and slide
   * the height either way.
   */
  private async toggleExtras(toggle: HTMLElement, collapsing: boolean): Promise<void> {
    const motion = this.phoneCollapseMotion();
    const scroller = (): HTMLElement | null => this.contentEl.querySelector<HTMLElement>('.ms-groups > nav');
    const extrasRows = (): HTMLElement[] => Array.from(
      this.contentEl.querySelectorAll<HTMLElement>('.ms-groups > nav [data-zone="extras"]'),
    ).filter((row) => row.hasClass('ms-group-row'));
    // Persist the tap synchronously, before an animation or a project switch.
    const root = this.renderedProjectRoot;
    this.extrasCollapsed = collapsing;
    if (root) {
      if (collapsing) this.collapsedExtrasRoots.add(root);
      else this.collapsedExtrasRoots.delete(root);
      this.saveFolds();
    }
    if (!motion) {
      await this.refresh();
      return;
    }
    this.turnDisclosure(toggle, collapsing);
    const before = scroller()?.getBoundingClientRect().height ?? 0;
    if (collapsing) {
      await Promise.all(extrasRows().map((row) => row
        .animate([{ opacity: 1 }, { opacity: 0 }], LIBRARY_COLLAPSE_TIMING).finished
        .catch(() => undefined)));
    }
    if (this.closed || this.renderedProjectRoot !== root || this.extrasCollapsed !== collapsing) return;
    await this.refresh();
    if (this.closed || this.renderedProjectRoot !== root || this.extrasCollapsed !== collapsing) return;
    const nav = scroller();
    if (!nav || typeof nav.animate !== 'function') return;
    if (!collapsing) {
      for (const row of extrasRows()) {
        row.animate([{ opacity: 0 }, { opacity: 1 }], LIBRARY_COLLAPSE_TIMING);
      }
    }
    const after = nav.getBoundingClientRect().height;
    if (Math.abs(after - before) < 1) return;
    this.finishFold();
    nav.addClass('ms-clip-transition');
    const animation = nav.animate(
      [{ height: `${before}px` }, { height: `${after}px` }],
      LIBRARY_COLLAPSE_TIMING,
    );
    this.phoneCollapseAnimation = animation;
    const settle = (): void => {
      if (this.phoneCollapseAnimation !== animation) return;
      this.phoneCollapseAnimation = null;
      this.settleFold = undefined;
      nav.removeClass('ms-clip-transition');
    };
    this.settleFold = settle;
    animation.addEventListener('finish', settle);
    animation.addEventListener('cancel', settle);
  }

  private phoneTransitionDirection(): 'push' | 'pop' | null {
    if (!this.isPhoneLayout()) return null;
    const depth = (this.plugin.projectMode.isActive() ? 1 : 0) + (this.showsPhoneSheets() ? 1 : 0);
    const previous = this.renderedPhoneDepth;
    this.renderedPhoneDepth = depth;
    if (previous === null || previous === depth) return null;
    /* Entering a Project re-renders this pane while the drawer is closed around
       it. Animating a screen nobody is looking at spends the whole 320ms
       off-stage and can hand the reader a dim first frame when the drawer opens
       — and the drawer's own slide is already the transition for that step. */
    const leftSplit = this.app.workspace.leftSplit;
    if (leftSplit && 'collapsed' in leftSplit && leftSplit.collapsed) return null;
    return depth > previous ? 'push' : 'pop';
  }

  /**
   * Ulysses lets scrolled content pass under the material at the top of
   * a pane rather than meet a hard edge. Record only whether the pane is
   * scrolled; the stylesheet owns how that reads.
   */
  private syncPhoneTitle(scroller: HTMLElement): void {
    if (!scroller.classList?.contains('ms-notes-groups')) return;
    // The large title starts 52pt below the centred title. Hand off only
    // when both labels meet, without layout measurements during scrolling.
    const progress = Math.min(1, Math.max(0, scroller.scrollTop / 52));
    const shell = scroller.closest<HTMLElement>('.ms-library-shell');
    const value = progress.toFixed(2);
    if (shell && shell.style.getPropertyValue('--ms-title-progress') !== value) {
      shell.style.setProperty('--ms-title-progress',value);
    }
  }

  private trackScrolledState(scroller: HTMLElement): void {
    const sync = () => {
      if (!scroller.isConnected || scroller.closest?.('.ms-phone-departure')) return;
      if (this.isPhoneLayout()) this.syncPhoneTitle(scroller);
      const scrolled = scroller.scrollTop > 0;
      if (this.contentEl.classList?.contains('is-scrolled') !== scrolled) {
        this.contentEl.toggleClass('is-scrolled', scrolled);
      }
    };
    // An unmounted list starts at zero. Keep the sticky phone title in place until commit.
    if (!this.isPhoneLayout()) this.contentEl.toggleClass('is-scrolled', scroller.scrollTop > 0);
    // These nodes are ephemeral. Registering each with the long-lived view
    // keeps every detached list (and all its row closures) until unload.
    scroller.addEventListener('scroll', sync, { passive: true });
  }

  private dismissKeyboardOnScroll(shell: HTMLElement): void {
    let startY: number | null = null;
    shell.addEventListener('touchstart', (event) => {
      startY = event.touches.length === 1 && domType(event.target, Element)
        && event.target.closest('.ms-sheet-list') ? event.touches[0]!.clientY : null;
    }, { passive: true });
    shell.addEventListener('touchmove', (event) => {
      if (startY === null || event.touches.length !== 1) return;
      if (Math.abs(event.touches[0]!.clientY - startY) < 14) return;
      startY = null;
      const input = shell.querySelector<HTMLInputElement>('.ms-phone-bar-search-input:focus');
      if (input && input.dataset.composing !== 'true') input.blur();
    }, { passive: true });
  }

  private phoneScrollTarget(shell: HTMLElement) {
    const sheets = shell.querySelector<HTMLElement>('.ms-sheets');
    const key = sheets
      ? 'list:' + sheets.dataset.msListKey
      : 'groups:' + shell.dataset.scrollScope;
    const scroller = shell.querySelector<HTMLElement>(sheets ? '.ms-sheet-list' : '.ms-groups');
    return { key, scroller };
  }

  private restorePhoneScroll(scroller: HTMLElement | null, top: number): void {
    this.deferredScroll?.disconnect();
    this.deferredScroll = undefined;
    if (!scroller) return;
    if (!top || scroller.clientHeight !== 0 || typeof ResizeObserver === 'undefined') {
      scroller.scrollTop = top;
      if (top) syncSheetWindow(scroller);
      return;
    }
    // Hidden lists cannot accept scrollTop until the drawer has a layout.
    const observer = new ResizeObserver(() => {
      if (!scroller.clientHeight) return;
      observer.disconnect();
      if (this.closed || this.deferredScroll !== observer) return;
      this.deferredScroll = undefined;
      if (!scroller.scrollTop) scroller.scrollTop = top;
      syncSheetWindow(scroller);
    });
    this.deferredScroll = observer;
    observer.observe(scroller);
  }

  private rememberPhoneScroll(shell: HTMLElement): void {
    const { key, scroller } = this.phoneScrollTarget(shell);
    if (!scroller) return;
    // WebKit reports out-of-range positions during rubber-banding.
    rememberListTop(this.phoneScroll, key, scroller);
  }

  /**
   * Move the painted selection to `path` without touching the repository.
   * Public because a pointerdown has to move it in the same frame it changes
   * the focus zone — see ManuscriptStudioPlugin.registerWorkspaceEvents.
   */
  moveVisibleSelection(path: string): boolean {
    return this.activateVisibleDocument(path, false);
  }

  // Use the painted order, including current filters. Never jump to a different
  // group, a canvas, or a replacement file that happens to have the same path.
  stepSheet(file: TFile, direction: -1 | 1, checking: boolean): boolean {
    const rows = this.currentVisibleDocuments;
    if (this.closed || this.unavailableSheets) return false;
    const index = this.documentPositions(rows).get(file);
    if (index === undefined || rows[index]?.file !== file) return false;
    for (let i = index + direction; i >= 0 && i < rows.length; i += direction) {
      const row = rows[i]!;
      if (row.documentType !== 'markdown') continue;
      if (this.locallyRemovedPaths.has(row.file.path) || this.locallyRemovedDocumentIds.has(row.id)
        || this.app.vault.getAbstractFileByPath(row.file.path) !== row.file) return false;
      if (!checking) this.openVisibleDocument(row.file);
      return true;
    }
    return false;
  }

  // A new result set replaces the whole list. Keep the lookup with that
  // particular DOM tree so a path cannot select a row from a previous list.
  private readonly rowIndexes = new WeakMap<HTMLElement, {
    rows: Map<string, HTMLElement>;
    selected?: HTMLElement;
  }>();

  // This theme fixes the height (including dates) and hides .ms-sheet-meta.
  // Defer layout outside the viewport and skip
  // the hidden counters. Filters and statistics can still request exact counts.
  private usesFixedDesktopRows(list: HTMLElement): boolean {
    return !Platform.isMobile && !this.isPhoneLayout()
      && !!list.ownerDocument?.body.classList.contains('manuscript-light');
  }

  private paintDocumentRows(list: HTMLElement, visible: LibraryDocumentRecord[], windowed: boolean,
    create: (document: LibraryDocumentRecord) => HTMLElement): void {
    if (!windowed || visible.length < 240 || typeof ResizeObserver === 'undefined') {
      for (const doc of visible) syncSheetDivider(create(doc).previousElementSibling);
      return;
    }
    mountSheetWindow(list, visible.length, i => create(visible[i]!), row => {
      const index = this.rowIndexes.get(list);
      if (!index) return;
      if (index.selected === row) index.selected = undefined;
      index.rows.delete(row.dataset.sheetPath!);
    }, this.isPhoneLayout());
  }

  private ensureSheetRow(list: HTMLElement, path: string): void {
    if (this.rowIndexes.get(list)?.rows.has(path)) return;
    const file = this.app?.vault?.getAbstractFileByPath?.(path);
    if (!(file instanceof TFile)) return;
    const i = this.documentPositions(this.currentVisibleDocuments).get(file);
    if (i !== undefined) revealWindowRow(list, i);
  }

  private indexSheetRow(list: HTMLElement, path: string, row: HTMLElement, fixedRows: boolean): void {
    if (fixedRows && this.currentVisibleDocuments.length > 32) row.addClass('ms-window-row');
    let index = this.rowIndexes.get(list);
    if (!index) {
      index = { rows: new Map() };
      this.rowIndexes.set(list, index);
    }
    index.rows.set(path, row);
    if (this.activeSheetPath === path) index.selected = row;
  }

  private activateVisibleDocument(path: string, reveal = true): boolean {
    const sheetContent = this.sheetContentRoot();
    const list = sheetContent.querySelector?.<HTMLElement>('.ms-sheet-list');
    const index = list && this.rowIndexes.get(list);
    if (list && index) this.ensureSheetRow(list, path);
    const rows = index ? [] : Array.from((list ?? sheetContent).querySelectorAll?.<HTMLElement>('.ms-document-row') ?? []);
    const activeRow = index ? index.rows.get(path) : rows.find(row => row.dataset.sheetPath === path);
    if (!activeRow || (list && !list.contains(activeRow))) return false;
    const unchanged = index?.selected === activeRow && this.activeSheetPath === path && !this.revealActiveSheet;
    this.activeSheetPath = path;
    if (this.selectedGroupPath && !Platform.isMobile && !this.isPhoneLayout()
      && !this.keywordFilter && !this.searchTerm && !this.noteProjectOwners.has(path)) {
      const selected = this.app?.vault?.getAbstractFileByPath(path);
      if (selected instanceof TFile) this.folderSheets.set(this.selectionKey(this.selectedGroupPath), selected);
    }
    this.revealActiveSheet = false;
    if (unchanged) return true;
    const paint = (row: HTMLElement, active: boolean) => {
      if (row.classList?.contains('is-active') === active) return;
      row.toggleClass('is-active', active);
      row.setAttribute('aria-selected', String(active));
      if (active) row.setAttribute('aria-current', 'page');
      else row.removeAttribute('aria-current');
      syncSheetDivider(row.previousElementSibling);
    };
    if (index) {
      if (index.selected && index.selected !== activeRow) paint(index.selected, false);
      paint(activeRow, true);
      index.selected = activeRow;
    } else {
      const byPath = new Map<string, HTMLElement>();
      for (const row of rows) {
        paint(row, row === activeRow);
        if (row.dataset.sheetPath) byPath.set(row.dataset.sheetPath, row);
      }
      if (list) this.rowIndexes.set(list, {rows: byPath, selected: activeRow});
    }
    // Scrolling during pointerdown moves a partially visible target before
    // click/drag dispatch. Only keyboard and external navigation need reveal.
    if (reveal) activeRow.scrollIntoView({ block: 'nearest' });
    if (this.isPhoneLayout()) {
      const shell = this.contentEl.querySelector?.<HTMLElement>('.ms-library-shell');
      if (shell) this.rememberPhoneScroll(shell);
    }
    return true;
  }

  // The drawer may slide off screen or be hidden entirely. Only a real
  // round trip after tapping a sheet should mark a row on the way back.
  private watchPhoneReturn(path: string): void {
    if (!this.isPhoneLayout() || typeof IntersectionObserver === 'undefined') return;
    this.phoneReturnObserver?.disconnect();
    let left = false;
    const observer = new IntersectionObserver(entries => {
      if (this.closed || this.phoneReturnObserver !== observer) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) { left = true; continue; }
        if (!left) continue;
        observer.disconnect();
        this.phoneReturnObserver = undefined;
        const list = this.contentEl.querySelector<HTMLElement>('.ms-sheet-list');
        const row = list && this.rowIndexes.get(list)?.selected;
        if (row && row.dataset.sheetPath === path) {
          row.addClass('ms-phone-returned');
          window.setTimeout(() => row.removeClass('ms-phone-returned'), 620);
        }
        break;
      }
    });
    this.phoneReturnObserver = observer;
    observer.observe(this.contentEl);
  }

  /**
   * Keep the navigator truthful before Obsidian finishes changing the editor
   * leaf. `file-open` can arrive after focus/metadata events (or be coalesced
   * when reusing a tab), so waiting for it left the previously opened sheet
   * painted as selected while the new document was already on screen.
   */
  private openVisibleDocument(file: TFile, reveal = true): void {
    this.pendingFolderPreview = undefined;
    this.activateVisibleDocument(file.path, reveal);
    this.watchPhoneReturn(file.path);
    const owner = this.noteProjectOwners.get(file.path);
    if (owner && !this.collectionContains(file)) this.rememberLibrary(owner.rootPath, file);
    // Re-collapse after the native reveal only if the reader has not
    // already tapped Back, opened another row or started an edge swipe.
    this.plugin.showManuscriptOnPhone();
    const ticket = this.plugin.phoneNavigationEpoch;
    const query = this.searchTerm.trim() || this.smart?.query;
    const scope = this.searchTerm.trim() ? this.searchScope : this.smart?.scope ?? 'anywhere';
    const opening = query && file.extension === 'md'
      ? this.plugin.openFile(file, { query, scope }) : this.plugin.openFile(file);
    void this.run(async () => {
      await opening;
      if (!this.closed && ticket === this.plugin.phoneNavigationEpoch) this.plugin.showManuscriptOnPhone();
    });
  }

  private renderSheetKeywords(open: HTMLElement, document: LibraryDocumentRecord): void {
    // Preview hydration can repaint the same row with different metadata.
    const row = open.parentElement;
    if (row) delete row.dataset.msKeywords;
    if (document.documentType !== 'markdown') return;
    // The search filter strip and the chips on a browsing row are independent.
    if (this.isPhoneLayout() && (this.searchVisible ? !this.keywordStripVisible : !this.phoneListDisplay.keywords)) return;
    const keywords = document.sheet.keywords ?? [];
    if (keywords.length === 0) return;
    const list = open.createDiv({ cls: 'ms-sheet-keywords' });
    if (row) row.dataset.msKeywords = '';
    const limit = this.isPhoneLayout() ? 4 : keywords.length;
    for (const keyword of keywords.length > limit ? keywords.slice(0, limit) : keywords) {
      list.createSpan({ cls: 'ms-sheet-keyword', text: `#${keyword.replace(/^#+/u, '')}` });
    }
    if (keywords.length > limit) {
      list.createSpan({ cls: 'ms-sheet-keyword' }).createSpan({ cls: 'ms-keyword-dots', text: '…' });
    }
    if (!Platform.isMobile) fitKeywordStrip(list, () => {
      void this.plugin.editWritingFileKeywords(document.file, open.parentElement ?? open);
    });
  }

  private sheetContentRoot(): HTMLElement {
    const sheetView = this.plugin.getSheetListView?.();
    return sheetView?.isOwnedBy(this) ? sheetView.getContentRoot() : this.contentEl;
  }

  private appendDateChoices(menu: Menu | PhoneMenu): string {
    const phone = this.isPhoneLayout();
    const choices: Array<[SheetDateDisplay, string]> = [
      ['modified', this.plugin.t('修改日期', 'Modified')],
      ['created', this.plugin.t('创建日期', 'Created')],
      ['hidden', this.plugin.t('不显示', 'Hidden')],
    ];
    if (!phone) choices.unshift(['default', this.plugin.t('默认（仅全部）', 'Default (All only)')]);
    const active = phone && this.sheetDateDisplay === 'default' ? 'modified' : this.sheetDateDisplay;
    const icons = { default: 'calendar', modified: 'calendar-clock', created: 'calendar-plus', hidden: 'eye-off' };
    for (const [mode, label] of choices) {
      menu.addItem(choice => choice.setTitle(label).setIcon(icons[mode]).setChecked(active === mode).onClick(() => {
        if (mode === active) return;
        this.sheetDateDisplay = mode;
        this.saveFolds();
        this.currentSheetRerender?.();
      }));
    }
    return choices.find(([mode]) => mode === active)![1];
  }

  // The desktop default preserves the compact folder layout. An explicit date
  // is a display preference across lists, independent of each folder's sort.
  private renderSheetStamp(host: HTMLElement, file: TFile, allScope = false): void {
    const row = host.parentElement;
    if (row) delete row.dataset.msDated;
    const phone = this.isPhoneLayout();
    const mode = this.sheetDateDisplay;
    if (mode === 'hidden' || (phone ? this.searchVisible : Platform.isMobile)) return;
    const desktopDefault = !phone && mode === 'default';
    if (desktopDefault && (!allScope || this.smart || this.notesRecentOnly || this.isNotesFavoritesView())) return;
    const byCreated = mode === 'created' || (desktopDefault
      && this.notesSortPreference(this.selectedGroupPath ?? this.plugin.settings.notesFolder).mode === 'created');
    const stamp = new Date(byCreated ? file.stat.ctime : file.stat.mtime);
    if (Number.isNaN(stamp.getTime())) return;
    this.stampFormatter ??= new Intl.DateTimeFormat(undefined, {
      year: '2-digit', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit',
    });
    const text = this.stampFormatter.format(stamp);
    /* The reference spells the label out:
       "11/19/23, 5:09 PM · Novel Drafts". The project's name rides the stamp,
       after the date, in the same grey — it is context for the row, not a
       second line of its own. */
    const owner = this.projectOwnerOf(file);
    const dated = byCreated ? this.plugin.t(`创建：${text}`, `Created: ${text}`) : text;
    host.createDiv({
      cls: 'ms-sheet-created-stamp',
      text: owner ? `${dated} · ${owner.name}` : dated,
    });
    if (row) row.dataset.msDated = '';
  }

  private isNotesFavoritesView(root = this.plugin.settings.notesFolder): boolean {
    return !this.smart && !this.notesRecentOnly
      && this.selectedGroupPath === root
      && this.filter === 'favorite';
  }

  // All, Last 7 Days, Favorites, library search and the editor preview share
  // these sources. Only the mounted list needs the project ownership map.
  private searchBody(document: LibraryDocumentRecord, scope: string): string {
    const sheet = document.sheet;
    if (!sheet) return '';
    const source = sheet.sourceMarkdown ?? '';
    let entry = this.searchBodies.get(sheet);
    if (!entry || entry.source !== source || entry.scope !== scope) {
      entry = {source,scope,text:normalizeSearch(markdownSearchText(source,scope))};
      this.searchBodies.set(sheet,entry);
    }
    return entry.text;
  }

  private searchDialog?: QuickSearchModal;

  closeQuickSearch(): void {
    const dialog = this.searchDialog;
    this.searchDialog = undefined;
    dialog?.close();
  }

  openQuickSearch(): void {
    if (this.closed || this.plugin.lock?.isLocked() || this.searchDialog?.refocus()) return;
    const project = this.renderedProjectRoot ?? undefined;
    const root = project ?? this.plugin.settings.notesFolder;
    const label = project ? this.quickProjectName || project.split('/').pop()! : this.plugin.t('文库','Library');
    const pathLabel = (path:string, base:string, name:string) =>
      [name,...path.slice(base.length).split('/').filter(Boolean)].join(' › ');
    // Opening the palette must not read files. Use the visible titles and
    // the vault's heading index for recent sheets outside the current list.
    const visibleByFile = new Map(this.currentVisibleDocuments.map(row => [row.file, row]));
    const recent: RecentHit[] = [];
    for (const {file} of this.plugin.shortcuts?.opened() ?? []) {
      if (project && !isWithinPath(file.path, root)) continue;
      const owner = this.plugin.repository.findProjectRoot(file) ?? undefined;
      const path = dirname(file.path);
      const base = owner ?? (isWithinPath(path,root) ? root : this.plugin.notesRepository.externalRootFor?.(path)?.path ?? path);
      const name = owner ? (project ? label : owner.split('/').pop()!)
        : base === root ? label : base.split('/').pop()!;
      const visible = visibleByFile.get(file);
      const title = visible?.sheet?.hasPreviewText === false ? this.plugin.t('空白文稿', 'Empty Sheet')
        : visible?.title?.trim() || visible?.excerpt?.trim()
        || (owner ? this.plugin.repository : this.plugin.notesRepository).cachedTitle?.(file)?.trim()
        || this.app.metadataCache.getFileCache(file)?.headings?.[0]?.heading?.trim()
        || (file.extension === 'md'
          ? this.plugin.t('文稿', 'Sheet') + ' · ' + new Date(file.stat.mtime).toLocaleString()
          : file.basename);
      recent.push({path, label:pathLabel(path,base,name), project:owner, recentFile:file, preview:title});
    }
    const load = async (active: () => boolean): Promise<QuickSource> => {
      const {repository,notesRepository,settings} = this.plugin;
      const current: BrowseRequest = Object.assign(
        () => active() && !this.closed && !this.plugin.lock?.isLocked() && (this.renderedProjectRoot ?? undefined) === project,
        {unavailable:new Set<string>()},
      );
      current.pendingProjects = new Set();
      const groups: QuickGroup[] = [];
      const tree = async (path:string,name:string,isProject:boolean) => {
        if (!current()) return;
        const rows = await (isProject ? repository : notesRepository).listGroups(path);
        const exclude = isProject ? joinPath(path,'Extras') : notesRepository.trashPath;
        // Section names are presentation only. They must not turn a query
        // for "Projects" into a hit on every project subfolder.
        const section = isProject ? this.plugin.t('项目','Projects')
          : path === settings.notesFolder ? undefined : this.plugin.t('其他文件夹','Other Folders');
        for (const row of rows) {
          if (isWithinPath(row.path,exclude)) continue;
          groups.push({path:row.path,label:pathLabel(row.path,path,name),section,project:isProject ? path : undefined});
        }
      };
      if (project) {
        await tree(project,label,true);
        const documents = await repository.listDocuments(project,true,joinPath(project,'Extras'),current);
        if (current() && current.unavailable?.size) new Notice(this.plugin.t('部分文稿暂时无法检索','Some sheets could not be searched'));
        return {groups,documents};
      }
      const projects = await repository.listProjects();
      await tree(root,this.plugin.t('笔记','Notes'),false);
      // Search includes every live external root, independent of All and saved filters.
      for (const {path} of notesRepository.listExternalRoots()) await tree(path,path,false);
      for (const item of projects) if (!item.archived) await tree(item.rootPath,item.name,true);
      const documents = await this.rootDocuments(false,current,projects,undefined,'library-search');
      if (current() && current.unavailable?.size) new Notice(this.plugin.t('部分文稿暂时无法检索','Some sheets could not be searched'));
      return {groups,documents};
    };
    const dialog = new QuickSearchModal(this.app,label,recent,load,doc => this.searchBody(doc,'anywhere'),
      (hit,reveal,query) => void this.run(async () => {
        if (this.closed || this.plugin.lock?.isLocked() || (this.renderedProjectRoot ?? undefined) !== project) return;
        const file = hit.document?.file ?? hit.recentFile;
        if (file && (this.app.vault.getAbstractFileByPath(file.path) !== file || dirname(file.path) !== hit.path)) {
          new Notice(this.plugin.t('文稿位置已变化，请重新搜索。','Sheet moved. Please search again.'));
          return;
        }
        if (reveal || !file) {
          const owner = hit.project ?? (file ? this.projectOwnerOf(file)?.rootPath : undefined);
          await this.openPhoneFolder(hit.path,owner,file);
        } else {
          const owner = hit.project ?? this.plugin.repository.findProjectRoot(file);
          if (!project && owner && !this.collectionContains(file)) this.rememberLibrary(owner, file);
          await this.plugin.openFile(file,query && file.extension === 'md' ? {query,scope:'anywhere'} : undefined);
        }
      }), (zh,en) => this.plugin.t(zh,en), () => {
        if (this.searchDialog === dialog) this.searchDialog = undefined;
      });
    this.searchDialog = dialog;
    dialog.open();
  }

  private quickProjectName = '';

  private async rootDocuments(notesOnly: boolean, current: BrowseRequest, projects?: ProjectRecord[],
    owners?: Map<string, ProjectRecord>, scope: 'filters' | 'library-search' = 'filters'): Promise<LibraryDocumentRecord[]> {
    const {notesRepository,repository,settings} = this.plugin;
    const trash = notesRepository.trashPath;
    // Resolve configured paths against live roots before reading anything.
    const search = scope === 'library-search';
    const included = new Set(settings.globalExternalFolders);
    const roots = !notesOnly && (search || included.size)
      ? notesRepository.listExternalRoots().filter(root => search || included.has(root.path)) : [];
    current.pendingExternal = new Set(roots.map(root => root.path));
    const documents = (await notesRepository.listDocuments(settings.notesFolder,true,current,trash))
      .filter(doc => !isWithinPath(doc.file.path,trash));
    if (notesOnly || !current()) return documents;
    for (const root of roots) {
      if (!current()) return [];
      current.pendingExternal.delete(root.path);
      const rows = await notesRepository.listDocuments(root.path,true,current);
      for (const row of rows) documents.push(row);
    }
    if (!current() || (!search && settings.includeProjectsInGlobalFilters === false)) return documents;
    const active = (projects ?? await repository.listProjects()).filter(p => !p.archived);
    for (const project of active) current.pendingProjects?.add(project.rootPath);
    for (const project of active) {
      if (!current()) return [];
      current.pendingProjects?.delete(project.rootPath);
      const extras = joinPath(project.rootPath,'Extras');
      const rows = await repository.listDocuments(project.rootPath,true,extras,current);
      for (const doc of rows) {
        if (isWithinPath(doc.file.path,extras)) continue;
        owners?.set(doc.file.path,project);
        documents.push(doc);
      }
    }
    return documents;
  }

  private largePhoneLibrary?: boolean;
  private readonly phoneIndexes = new WeakMap<LibraryDocumentRecord[], PhoneAllPreviews>();
  private fullReadToken = -1;

  // A changed index or a cloud read failure needs the normal, complete
  // pass, including its existing unavailable count and Retry action.
  private async retryPhoneAll(token: number, error: unknown): Promise<void> {
    if (this.closed || token !== this.renderToken) return;
    if (!(error instanceof PreviewChanged || error instanceof SheetReadError)) throw error;
    this.fullReadToken = token + 1;
    await this.refresh();
  }

  private async renderNotesLibrary(
    container: HTMLElement,
    projects: ProjectRecord[],
    token: number,
  ): Promise<void> {
    container.addClass('is-notes');
    const root = this.plugin.settings.notesFolder;
    const groups = await this.plugin.notesRepository.listGroups(root, true);
    if (token !== this.renderToken) return;
    const externalTrees = await Promise.all(this.plugin.notesRepository.listExternalRoots().map(async (externalRoot) => ({
      root: externalRoot,
      groups: await this.plugin.notesRepository.listGroups(externalRoot.path, true),
    })));
    if (token !== this.renderToken) return;
    const trustedGroups = [...groups, ...externalTrees.flatMap((tree) => tree.groups)];
    this.syncSmartFolder(null, trustedGroups);
    const trashPath = this.plugin.notesRepository.trashPath;
    if (!this.selectedGroupPath
      || (this.selectedGroupPath !== trashPath
        && !trustedGroups.some((group) => group.path === this.selectedGroupPath))) {
      this.selectedGroupPath = root;
    }
    const current = this.browseRequest(token);
    const structureOnly = this.isPhoneLayout() && !this.showsPhoneSheets();
    // Search from Library can show a bounded history immediately. Defer
    // loading the full source until the first committed query.
    const librarySearch = this.phoneSearching && this.phoneSearchOrigin === 'notes';
    const recentPreview = librarySearch && !this.searchTerm.trim();
    const openedOnly = this.notesRecentOnly === 'opened' || recentPreview;
    const needsAll = !structureOnly && !openedOnly && (this.notesRecentOnly || this.selectedGroupPath === root);
    const owners = new Map<string, ProjectRecord>();
    const previews = needsAll && current.phone && token !== this.fullReadToken && !this.smart
      && !this.notesRecentOnly && !this.searchVisible && !this.searchTerm && !this.phoneSearching
      && !this.keywordFilter && this.filter === 'all' && typeof ResizeObserver !== 'undefined'
      && (this.largePhoneLibrary ??= needsPhonePreviews(this.app.vault))
      ? new PhoneAllPreviews(this.app, current, file => owners.has(file.path)
        ? this.plugin.repository.getSheet(file, undefined, true) : this.plugin.notesRepository.getNote(file))
      : undefined;
    if (previews) Object.assign(current, { phoneIndex: previews.index });
    const allDocuments = needsAll
      ? await this.rootDocuments(!!this.smart?.notesOnly,current,projects,owners,librarySearch ? 'library-search' : 'filters')
      : [];
    if (token !== this.renderToken) return;
    let selectedDocuments: LibraryDocumentRecord[] = [];
    if (!structureOnly) {
      selectedDocuments = openedOnly
        ? await this.openedDocuments(projects, owners, current)
        : this.notesRecentOnly
        ? allDocuments
          .filter((document) => Date.now() - document.file.stat.mtime <= 7 * 24 * 60 * 60 * 1000)
          .sort((left, right) => right.file.stat.mtime - left.file.stat.mtime)
        : this.selectedGroupPath === root
          ? allDocuments
          : await this.plugin.notesRepository.listDocuments(this.selectedGroupPath ?? root, true, current);
    }
    if (token !== this.renderToken) return;
    let prepared: LibraryDocumentRecord[] | undefined;
    if (previews) {
      prepared = this.prioritizePins(this.sortNotesDocuments(this.filteredDocuments(selectedDocuments)), false);
      const top = this.phoneScroll.get('list:' + this.notesListKey()) ?? 0;
      const active = this.revealActiveSheet ? prepared.findIndex(doc => doc.file.path === this.activeSheetPath) : -1;
      try { await previews.prime(prepared, top, active); }
      catch (error) { return this.retryPhoneAll(token, error); }
      if (!current()) return;
      this.phoneIndexes.set(selectedDocuments, previews);
    }
    if (!structureOnly) {
      this.noteProjectOwners.clear();
      for (const [path, owner] of owners) this.noteProjectOwners.set(path, owner);
    }
    if (!structureOnly) {
      this.unavailableSheets = current.unavailable.size;
      if (!this.unavailableSheets) this.reconcileLocallyRemovedPaths(needsAll ? allDocuments : selectedDocuments);
    }
    // A query can arrive before the first preview has finished loading.
    if (recentPreview && this.searchTerm.trim()) return this.refresh();
    // Reuse the trusted tree throughout a search, including empty folders.
    this.phoneFolders = [];
    if (!recentPreview && this.phoneSearching && !this.smart && !this.notesRecentOnly && this.filter === 'all') {
      const scope = this.selectedGroupPath ?? root;
      const global = scope === root;
      const included = new Set(this.plugin.settings.globalExternalFolders);
      const trees = global
        ? [...groups, ...externalTrees.filter(t => librarySearch || included.has(t.root.path)).flatMap(t => t.groups)]
        : trustedGroups.filter(g => isWithinPath(g.path, scope));
      const folders: typeof this.phoneFolders = trees
        .filter(g => g.path !== scope && !isWithinPath(g.path, trashPath)).map(group => ({group}));
      if (global && (librarySearch || this.plugin.settings.includeProjectsInGlobalFilters !== false)) {
        for (const project of projects) {
          if (project.archived) continue;
          const path = project.rootPath;
          const tree = await this.plugin.repository.listGroups(path);
          if (token !== this.renderToken) return;
          for (const group of tree) {
            if (!isWithinPath(group.path, joinPath(path, 'Extras'))) {
              folders.push({group:group.path === path ? {...group,name:project.name} : group, project:path});
            }
          }
        }
      }
      this.phoneFolders = folders;
    }
    // The Inbox badge only counts direct children, irrespective of global sources.
    this.noteCountsByGroup.clear();
    const inbox = joinPath(root, 'Inbox');
    this.noteCountsByGroup.set(inbox, this.plugin.notesRepository.countDirectDocuments(inbox));

    if (!this.showsPhoneSheets()) {
      const structureColumn = container.createDiv({ cls: 'ms-project-structure-column ms-notes-structure-column' });
      if (this.isPhoneLayout()) container.addClass('ms-pane-groups');
      this.renderNotesGroups(structureColumn, projects, groups, externalTrees);
      this.renderStructureCornerToggle(
        container,
        (event) => this.showAddMenu(event.currentTarget as HTMLElement),
      );
    }
    const paintNoteSheets = (sheetsColumn: HTMLElement): void => {
      sheetsColumn.addClass('ms-project-sheets-column', 'ms-notes-sheets-column');
      this.renderNoteSheets(sheetsColumn, selectedDocuments, false, prepared);
      if (recentPreview) {
        // While the source loads, input events update searchTerm. The
        // completed render uses the latest value including a possible clear.
        let loading = false;
        this.currentSheetRerender = () => {
          if (loading || !this.searchTerm.trim()) return;
          loading = true;
          void this.run(() => this.refresh()).finally(() => { loading = false; });
        };
      }
    };
    if (this.isPhoneLayout()) {
      if (this.showsPhoneSheets()) {
        const screen = container.createDiv({ cls: 'ms-phone-screen' });
        paintNoteSheets(screen);
        this.renderPhoneBottomBar(container, {
          trail: screen.querySelector<HTMLElement>('.ms-phone-bar-trail'),
          onSearch: () => this.openPhoneSearch(),
        });
      } else {
        // Keep the phone Add menu limited to creation. Archive visibility lives in Settings.
        const addGroup = this.iconButton('f7-folder-plus', this.plugin.t('新建', 'New'),
          event => this.showAddMenu(event.currentTarget as HTMLElement));
        const create = this.iconButton('f7-square-pen', this.plugin.t('新建文件', 'New File'), (event) => {
          /* The Library screen is not inside a group, so it does not ask the
             resolver: `selectedGroupPath` is whatever the LAST screen left
             behind, and nothing on the back path clears it — Library → SKETCHES →
             Back → New sheet was still creating in SKETCHES. The root list has
             one honest answer and it is the Inbox. */
          this.showDocumentCreateMenu(event.currentTarget as HTMLElement, 'notes', null, this.notesInboxFolder());
        });
        const tools = container.createDiv({cls:'ms-phone-library-tools'});
        tools.append(addGroup, this.iconButton('f7-gear', this.plugin.t('设置', 'Settings'),
          event => this.showPhoneSettings(event.currentTarget as HTMLElement)));
        this.renderPhoneBottomBar(container, {
          trail: create,
          onSearch: () => this.openPhoneSearch(root),
        });
      }
      return;
    }
    const sheetList = await this.plugin.activateSheetList();
    if (this.closed || token !== this.renderToken) return;
    this.rememberDesktopStructure(token);
    sheetList?.renderFrom(
      this,
      [
        'notes',
        this.smart?.id ?? (this.notesRecentOnly
          ? String(this.notesRecentOnly)
          : this.isNotesFavoritesView(root)
            ? 'favorites'
            : this.selectedGroupPath ?? root),
      ].join(':'),
      paintNoteSheets,
      {
        listPositions: this.desktopScroll,
        navigationCollapsed: this.structureCollapsed,
        revealNavigation: () => this.setStructureCollapsed(false, 'groups'),
      },
    );
  }

  private syncSmartFolder(project: string | null, groups: {path: string}[]): void {
    if (!this.smart) return;
    const rule = this.plugin.shortcuts?.folders(project).find(folder => folder.id === this.smart?.id);
    if (!rule || !groups.some(g => g.path === rule.group)
      || isWithinPath(rule.group, project ? joinPath(project, 'Extras', 'Trash') : this.plugin.notesRepository.trashPath)) {
      this.resetShortcut();
      this.mobilePane = 'groups';
      new Notice(this.plugin.t('过滤器或原组不可用。', 'Filter or original group unavailable.'));
      return;
    }
    this.smart = rule;
    this.selectedGroupPath = rule.group;
  }

  private resetShortcut(): void {
    this.returnFromPhoneSearch = undefined;
    this.expandedSearchFrom = undefined;
    this.openedOrder = undefined;
    this.smart = undefined;
    this.notesRecentOnly = false;
    this.cancelSearchTimer();
    this.filter = 'all';
    this.clearKeywordFilter();
    this.phoneSearchOrigin = null;
    this.restoreSearchFocus = false;
    this.searchVisible = false;
    this.searchTerm = '';
    this.searchScope = 'anywhere';
    this.projectFavoritesOnly = false;
    this.sheetPage = 0;
  }

  private shortcutRow(host: HTMLElement, label: string, icon: string, active: boolean, action: () => void): HTMLElement {
    const row = host.createDiv({
      cls: 'ms-group-row ms-virtual-group ms-utility-row ms-local-shortcut' + (active ? ' is-active' : ''),
      attr: { style: '--ms-depth:0' },
    });
    const button = row.createEl('button', { cls: 'ms-group-main' });
    setIcon(button.createSpan({ cls: 'ms-group-icon' }), appearanceIcon(icon));
    button.createSpan({ text: label });
    button.addEventListener('click', action);
    return row;
  }

  private bindRowMenu(row: HTMLElement, open: (target: HTMLElement | MouseEvent) => void,
    swipe?: { edit?: () => void }): void {
    if (this.isPhoneLayout()) {
      // Fixed destinations expose their commands on the next screen.
      if (swipe) phoneActions(row, {
        icon:'f7-circle-ellipsis', title:this.plugin.t('更多','More'), run:open,
      }, swipe.edit && {icon:'f7-pencil', title:this.plugin.t('编辑','Edit'), run:swipe.edit});
      return;
    }
    row.addEventListener('contextmenu', event => {
      event.preventDefault();
      open(event);
    });
  }

  // No recursive scan of Projects or external folders just to read recent items.
  private async openedDocuments(projects: ProjectRecord[], owners: Map<string, ProjectRecord>,
    current: ReturnType<WriterLibraryView['browseRequest']>): Promise<LibraryDocumentRecord[]> {
    const result: LibraryDocumentRecord[] = [];
    const times = new Map<string, number>();
    const opened = this.plugin.shortcuts?.opened() ?? [];
    const previous = this.openedOrder;
    if (previous) {
      const rank = (file: TFile) => previous.get(file) ?? previous.size;
      opened.sort((a, b) => rank(a.file) - rank(b.file));
    }
    this.openedOrder = new Map(opened.map(({ file }, index) => [file, index]));
    for (const { file, time } of opened) {
      if (!current()) return [];
      try {
        const root = this.plugin.repository.findProjectRoot(file);
        if (root) {
          const project = projects.find(p => p.rootPath === root && !p.archived);
          if (!project) continue;
          const sheet = await this.plugin.repository.getSheet(file);
          if (!sheet) continue;
          owners.set(file.path, project);
          result.push({ ...sheet, documentType: 'markdown', sheet });
        } else {
          const doc = await this.plugin.notesRepository.getDocument(file);
          if (!doc) continue;
          result.push(doc);
        }
        times.set(file.path, time);
      } catch (error) {
        if (!(error instanceof SheetReadError)) throw error;
        current.unavailable.add(file.path);
      }
    }
    if (current()) this.openedTimes = times;
    return result;
  }

  private addFilterItem(menu: Menu | PhoneMenu, project: string | null, group: string, library = false, separate = false): void {
    if (!this.plugin.shortcuts || !this.validFilterTarget(project, group)) return;
    if (separate) menu.addSeparator();
    menu.addItem(item => item.setTitle(this.plugin.t('新建过滤器','New Filter')).setIcon('odyssey-filter')
      .onClick(() => this.newFilterAt(project,group,library)));
  }

  private newFilterAt(project: string | null, group: string, library = false): void {
    this.editFilter({id:createWriterId(), name:'', ...filterLocation(project,group,this.plugin.settings.notesFolder,library),
      query:'',scope:'anywhere',keyword:null,filter:'all'});
  }

  private addProjectItem(menu: Menu | PhoneMenu): void {
    menu.addItem(item => item.setTitle(this.plugin.t('新建项目', 'New Project')).setIcon(appearanceIcon(projectIcon(null)))
      .onClick(() => void this.plugin.createProjectFromUi()));
  }

  private addGroupItems(menu: Menu | PhoneMenu, project: ProjectRecord | undefined, parent: string, subgroup = false): void {
    if (project?.archived) return;
    const label = subgroup ? this.plugin.t('新建子组', 'New Subgroup') : this.plugin.t('新建组', 'New Group');
    menu.addItem(item => item.setTitle(label).setIcon('odyssey-sheets')
      .onClick(() => project ? void this.createGroup(project, parent) : void this.createNoteGroup(parent)));
    this.addFilterItem(menu, project?.rootPath ?? null, parent);
  }

  private showAddMenu(target: HTMLElement, project?: ProjectRecord): void {
    if (project?.archived) return;
    const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
    if (project) {
      this.addGroupItems(menu, project, project.rootPath);
    } else {
      const notes = this.plugin.settings.notesFolder;
      this.addProjectItem(menu);
      menu.addItem(item => item.setTitle(this.plugin.t('新建组', 'New Group'))
        .setIcon('odyssey-sheets').onClick(() => void this.createNoteGroup(notes)));
      this.addFilterItem(menu, null, notes, false, true);
    }
    this.showMenu(menu, target);
  }

  // Preview and browse use the same sources.
  private async filterPreview(rule: SmartFolder, alive: () => boolean): Promise<LibraryDocumentRecord[]> {
    const current = Object.assign(() => alive() && !this.closed && !this.plugin.lock?.isLocked(),
      {unavailable:new Set<string>()});
    const {repository, notesRepository} = this.plugin;
    let docs: LibraryDocumentRecord[];
    if (rule.project) {
      docs = await repository.listDocuments(rule.group, true, joinPath(rule.project,'Extras','Trash'), current);
    } else if (rule.group === this.plugin.settings.notesFolder) {
      docs = await this.rootDocuments(!!rule.notesOnly,current);
    } else {
      docs = (await notesRepository.listDocuments(rule.group,true,current))
        .filter(d => !isWithinPath(d.file.path,notesRepository.trashPath));
    }
    if (current.unavailable.size) throw new Error('Incomplete preview');
    return docs;
  }

  private editFilter(seed: SmartFolder, original?: SmartFolder): void {
    const store = this.plugin.shortcuts;
    if (!store || this.plugin.lock?.isLocked()) return;
    const folder = this.app.vault.getAbstractFileByPath(seed.group);
    if (!(folder instanceof TFolder)) {
      new Notice(this.plugin.t('原组不可用。','The original group is unavailable.'));
      return;
    }
    const location = !seed.project && seed.group === this.plugin.settings.notesFolder
      ? (seed.notesOnly ? this.plugin.t('笔记', 'Notes') : this.plugin.t('全部','All')) : seed.group.split('/').join(' › ');
    new FilterModal(this.app, (zh,en) => this.plugin.t(zh,en), seed, !!original, location,
      this.plugin.settings.showMaterialsInLibrary, (rule,current) => this.filterPreview(rule,current), async next => {
        if (this.closed || this.plugin.lock?.isLocked() || this.app.vault.getAbstractFileByPath(seed.group) !== folder
          || (seed.project && this.plugin.repository.isArchivedProjectRoot(seed.project))) throw new Error('Group changed');
        await store.changeFilter(next,original);
        if (this.smart?.id === next.id) { this.smart = next; this.sheetPage = 0; }
        if (!original) this.revealLocation(next);
        void this.run(() => this.refresh());
      }).open();
  }

  private revealLocation(rule: FilterLocation, persist = true): void {
    const root = this.plugin.settings.notesFolder;
    if (!rule.project && rule.group === root && !rule.notesOnly) {
      if (this.collapsedGroupPaths.delete(root) && persist) this.saveFolds();
      return;
    }
    if (!rule.project) this.collapsedStructureSections.delete(isWithinPath(rule.group, root) ? 'notes' : 'external');
    if (rule.project && isWithinPath(rule.group, joinPath(rule.project,'Extras'))) {
      this.collapsedExtrasRoots.delete(rule.project);
      this.extrasCollapsed = false;
    }
    for (const path of this.collapsedGroupPaths) {
      // The Notes root path is also the disclosure key for All.
      if (path !== root && isWithinPath(rule.group, path)) this.collapsedGroupPaths.delete(path);
    }
    if (persist) this.saveFolds();
  }

  private validFilterTarget(project: string | null, group: string): boolean {
    const {notesRepository, settings} = this.plugin;
    if (project) return isWithinPath(group,project) && !isWithinPath(group,joinPath(project,'Extras','Trash'));
    return !isWithinPath(group,notesRepository.trashPath) && !isWithinPath(group,joinPath(settings.notesFolder,'Trash'));
  }

  private sameLocation(a: FilterLocation, b: FilterLocation): boolean {
    return a.group === b.group && a.project === b.project && !!a.notesOnly === !!b.notesOnly;
  }

  private async chooseFilterLocation(rule: SmartFolder): Promise<void> {
    const {repository, notesRepository, settings} = this.plugin;
    const root = settings.notesFolder;
    const choices: LocationChoice[] = [];
    const add = (project: string | null, group: string, label: string, library = false) => {
      const location = filterLocation(project, group, root, library);
      if (!this.sameLocation(rule, location) && this.validFilterTarget(project,group)) {
        choices.push({label,location});
      }
    };
    add(null, root, this.plugin.t('全部','All'), true);
    const tree = (project: string | null, base: string, title: string, groups: {path:string}[]) => {
      add(project, base, title);
      for (const {path} of groups) {
        if (path !== base && isWithinPath(path,base)) add(project, path, title + path.slice(base.length).split('/').join(' › '));
      }
    };
    tree(null, root, this.plugin.t('笔记', 'Notes'), await notesRepository.listGroups(root));
    for (const project of await repository.listProjects()) {
      if (!project.archived) tree(project.rootPath, project.rootPath, 'Projects › ' + project.name,
        await repository.listGroups(project.rootPath));
    }
    for (const {path} of notesRepository.listExternalRoots()) {
      tree(null, path, this.plugin.t('其他文件夹','Other Folders') + ' › ' + path, await notesRepository.listGroups(path));
    }
    if (this.closed || this.plugin.lock?.isLocked()) return;
    new FilterLocationModal(this.app, (zh,en) => this.plugin.t(zh,en), choices,
      location => void this.run(() => this.moveFilter(rule, location))).open();
  }

  private async moveFilter(rule: SmartFolder, location: FilterLocation): Promise<void> {
    const {shortcuts, repository, notesRepository, settings} = this.plugin;
    if (!shortcuts || this.closed || this.plugin.lock?.isLocked() || this.sameLocation(rule,location)) return;
    const {group,project} = location;
    const known = project ? dirname(project) === repository.rootPath && !repository.isArchivedProjectRoot(project)
      : isWithinPath(group, settings.notesFolder) || notesRepository.listExternalRoots().some(r => isWithinPath(group,r.path));
    if (!known || !this.validFilterTarget(project, group) || (rule.project && repository.isArchivedProjectRoot(rule.project))
      || !(this.app.vault.getAbstractFileByPath(group) instanceof TFolder)
      || !(this.app.vault.getAbstractFileByPath(rule.group) instanceof TFolder)) {
      new Notice(this.plugin.t('组不可用，未移动过滤器。','Group unavailable. Filter was not moved.'));
      return;
    }
    const next = {...rule, ...location};
    await shortcuts.changeFilter(next,rule);
    this.revealLocation(next);
    if (this.smart?.id === rule.id) {
      if (rule.project !== project) { this.resetShortcut(); this.mobilePane = 'groups'; }
      else { this.smart = next; this.selectedGroupPath = group; this.sheetPage = 0; }
    }
    const label = !project && group === settings.notesFolder
      ? (next.notesOnly ? this.plugin.t('笔记', 'Notes') : this.plugin.t('全部','All')) : group;
    new Notice(this.plugin.t('过滤器已移至 ', 'Filter moved to ') + label);
    await this.refresh();
  }

  private bindFilterDrop(row: HTMLElement, project: string | null, group: string, library = false): void {
    if (this.isPhoneLayout() || !this.plugin.shortcuts || !this.validFilterTarget(project,group)) return;
    const location = filterLocation(project,group,this.plugin.settings.notesFolder,library);
    row.addEventListener('dragover', event => {
      if (!this.draggedFilter || this.sameLocation(this.draggedFilter,location)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      row.addClass('ms-filter-drop-target');
    });
    row.addEventListener('dragleave', () => row.removeClass('ms-filter-drop-target'));
    row.addEventListener('drop', event => {
      const rule = this.draggedFilter;
      if (!rule || event.dataTransfer?.getData('application/x-odyssey-filter') !== rule.id) return;
      event.preventDefault();
      row.removeClass('ms-filter-drop-target');
      this.draggedFilter = undefined;
      void this.run(() => this.moveFilter(rule,location));
    });
  }


  // One render owns one snapshot, including external folders and Extras.
  private filtersByGroup(project: string | null): Map<string, SmartFolder[]> {
    const grouped = new Map<string, SmartFolder[]>();
    for (const rule of this.plugin.shortcuts?.folders(project) ?? []) {
      const siblings = grouped.get(rule.group);
      if (siblings) siblings.push(rule);
      else grouped.set(rule.group, [rule]);
    }
    return grouped;
  }

  private renderFilters(host: HTMLElement, rules: SmartFolder[], depth: number, extras = false, archived = false): void {
    const store = this.plugin.shortcuts;
    if (!store) return;
    for (const rule of rules) {
      const row = this.shortcutRow(host,rule.name,rule.icon ?? 'folder-search',this.smart?.id === rule.id,() => {
        if (!(this.app.vault.getAbstractFileByPath(rule.group) instanceof TFolder)) {
          new Notice(this.plugin.t('原组不可用，请检查位置。','Original group unavailable. Check its location.'));
          return;
        }
        this.resetShortcut();
        this.smart = rule;
        this.selectedGroupPath = rule.group;
        this.mobilePane = 'sheets';
        void this.run(() => this.browseFolder());
      });
      row.addClass('ms-saved-filter-row');
      row.querySelector('.ms-group-icon')?.addClass('ms-saved-filter-icon');
      row.setAttribute('style','--ms-depth:'+depth+';--ms-group-accent:'+(rule.color ?? 'var(--interactive-accent)'));
      row.setAttribute('data-group-depth',String(depth));
      row.setAttribute('data-filter-id',rule.id);
      if (extras) { row.addClass('is-extras-group'); row.setAttribute('data-zone','extras'); }
      if (archived) continue;
      if (!this.isPhoneLayout()) {
        row.draggable = true;
        row.addEventListener('dragstart', event => {
          if (!event.dataTransfer) return;
          this.draggedFilter = rule;
          event.dataTransfer.setData('application/x-odyssey-filter', rule.id);
          event.dataTransfer.effectAllowed = 'move';
        });
        row.addEventListener('dragend', () => {
          this.draggedFilter = undefined;
          this.contentEl.querySelectorAll('.ms-filter-drop-target').forEach(el => el.removeClass('ms-filter-drop-target'));
        });
      }
      const openMenu = (target: MouseEvent | HTMLElement) => {
        const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
        menu.addItem(item => item.setTitle(this.plugin.t('编辑过滤器…','Edit Filter…')).setIcon('sliders-horizontal')
          .onClick(() => this.editFilter(rule,rule)));
        menu.addItem(item => item.setTitle(this.plugin.t('重命名…','Rename…')).setIcon('pencil')
          .onClick(() => void this.run(async () => {
            const name = await promptForName(this.app,this.plugin.t('过滤器名称','Filter name'),
              rule.name,(zh,en) => this.plugin.t(zh,en));
            if (!name?.trim() || this.closed) return;
            await store.changeFilter({...rule,name:name.trim()},rule);
            await this.refresh();
          })));
        menu.addItem(item => item.setTitle(this.plugin.t('移动过滤器…','Move Filter…')).setIcon('folder-input')
          .onClick(() => void this.run(() => this.chooseFilterLocation(rule))));
        menu.addItem(item => item.setTitle(this.plugin.t('复制过滤器','Duplicate')).setIcon('copy')
          .onClick(() => void this.run(async () => {
            const names = new Set(store.folders(rule.project).filter(r => r.group === rule.group).map(r => r.name));
            const base = rule.name + this.plugin.t(' 副本',' Copy');
            let name = base;
            for (let i=2; names.has(name); i++) name = base+' '+i;
            await store.changeFilter({...rule,id:createWriterId(),name});
            this.revealLocation(rule);
            await this.refresh();
          })));
        menu.addItem(item => item.setTitle(this.plugin.t('删除过滤器…','Delete Filter…')).setIcon('trash-2')
          .onClick(() => void this.run(async () => {
            if (!await promptForConfirmation(this.app,rule.name,
              this.plugin.t('同步设备也会移除此过滤器。文稿不变。','This also removes the filter on synced devices. Your sheets stay intact.'),
              this.plugin.t('删除','Delete'),(zh,en) => this.plugin.t(zh,en))) return;
            await store.changeFilter(null,rule);
            if (this.smart?.id === rule.id) { this.resetShortcut(); this.mobilePane = 'groups'; }
            await this.refresh();
          })));
        this.showMenu(menu,target);
      };
      this.bindRowMenu(row,openMenu,{edit:() => this.editFilter(rule,rule)});
      const more = this.menuButton(this.plugin.t('过滤器菜单','Filter menu'),openMenu);
      row.setAttribute('data-ms-row-menu', 'filter');
      more.addClass('ms-smart-menu');
      row.append(more);
    }
  }


  private pinnedGroups = new Set<string>();

  private prioritizePins(rows: LibraryDocumentRecord[], grouped: boolean): LibraryDocumentRecord[] {
    this.pinnedGroups.clear();
    const store = this.plugin.shortcuts;
    if (!store || this.notesRecentOnly === 'opened') return rows;
    // Partition each displayed section in its existing order. Don't copy
    // the list until we encounter a pin, or change the saved manual order.
    let result: LibraryDocumentRecord[] | undefined;
    const pins: number[] = [];
    let start = 0;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      if (row.documentType === 'markdown' && store.isPinned(row.file)) {
        this.pinnedGroups.add(row.groupPath);
        pins.push(i);
      }
      if (i + 1 < rows.length && (!grouped || rows[i + 1]!.groupPath === row.groupPath)) continue;
      if (pins.length) {
        result ??= rows.slice(0, start);
        for (const index of pins) result.push(rows[index]!);
        for (const index of pins) {
          while (start < index) result.push(rows[start++]!);
          start = index + 1;
        }
        pins.length = 0;
      }
      if (result) while (start <= i) result.push(rows[start++]!);
      start = i + 1;
    }
    return result ?? rows;
  }

  // A body-led preview is itself a clamped block. Put status glyphs in its
  // first line so subsequent lines use the full width of the sheet.
  private renderSheetLead(open: HTMLElement, document: LibraryDocumentRecord): void {
    const sheet = document.documentType === 'markdown' ? document.sheet : null;
    if (this.isPhoneLayout() && sheet && (sheet.hasPreviewText === false
      || (sheet.hasExplicitTitle && !sheet.excerpt))) open.addClass('ms-no-body');
    const bodyLed = sheet?.hasExplicitTitle === false;
    const line = open.createDiv({ cls: 'ms-sheet-title-line' + (bodyLed ? ' is-body-led' : '') });
    const label = { cls: bodyLed ? 'ms-sheet-body-preview' : 'ms-sheet-title' };
    if (!sheet) label.cls += ' ms-native-name';
    const host = bodyLed ? line.createSpan(label) : line;
    if (sheet?.id) {
      host.dataset.reviewId='id:'+sheet.id;
      updateReviewDot(this.plugin,host);
    }
    this.showPin(host, document.file);
    if (sheet?.favorite) {
      const icon = host.createSpan({ cls: 'ms-sheet-state-icon is-favorite',
        attr: { 'aria-label': this.plugin.t('已添加到最爱', 'Favorite') } });
      setIcon(icon, 'f7-star-fill');
    }
    if (sheet?.kind === 'material') {
      const icon = host.createSpan({ cls: 'ms-sheet-state-icon is-material',
        attr: { 'aria-label': this.plugin.t('素材', 'Material') } });
      setIcon(icon, 'odyssey-material');
    }
    const text = this.sheetPreviewLabel(document, bodyLed);
    this.appendMatch(bodyLed ? host : line.createSpan(label), text);
    if (document.documentType !== 'markdown') {
      open.setAttribute('title', document.title);
      this.renderDocumentTypeBadge(line, document.documentType);
    }
    if (!bodyLed && (this.snippets.has(document) || document.excerpt)) {
      // Let the desktop column allocate whole preview lines after the actual
      // title wraps. Character counts can't predict the width of mixed scripts.
      const space = Platform.isMobile || this.isPhoneLayout()
        ? open : open.createDiv({ cls: 'ms-sheet-preview-space' });
      const preview = space.createDiv({ cls: 'ms-sheet-preview' });
      const snippet = this.snippets.get(document);
      // Keep a second Markdown heading (often a date) distinct from body text.
      const lead = !snippet && sheet?.hasExplicitTitle
        ? /^[\s\uFEFF]*#{1,6}[ \t]+[^\n]*\n([ \t]*\r?\n)*[ \t]*#{1,6}[ \t]+/u.exec(sheet.sourceMarkdown ?? '') : null;
      if (lead) {
        const [heading, ...rest] = document.excerpt.split('\n');
        if (lead[1] && !this.searchTerm.trim()) {
          if (space === open) preview.append('\n');
          else preview.createSpan({ cls: 'ms-preview-break', text: '\n' });
        }
        preview.addClass('ms-lead-heading');
        this.appendMatch(preview.createEl('strong'), heading ?? '');
        if (rest.length) this.appendMatch(preview.createSpan(), '\n' + rest.join(this.isPhoneLayout() ? ' ' : '\n'));
      } else this.appendMatch(preview, snippet ?? document.excerpt);
    }
  }

  private showPin(host: HTMLElement, file: TFile): void {
    if (!this.plugin.shortcuts?.isPinned(file)) return;
    host.addClass('ms-pinned-lead');
    const icon = host.createSpan({ cls: 'ms-sheet-state-icon is-pinned',
      attr: { 'aria-label': this.plugin.t('已置顶', 'Pinned') } });
    setIcon(icon, 'odyssey-pin');
  }

  private renderNotesGroups(
    container: HTMLElement,
    projects: ProjectRecord[],
    groups: GroupRecord[],
    externalTrees: Array<{ root: TFolder; groups: GroupRecord[] }>,
  ): void {
    this.navigationOrderItems.clear();
    const section = container.createEl('section', { cls: 'ms-groups ms-notes-groups' });
    /* The phone's Library screen scrolls HERE — not in the pane and not in the
       shell, both of which are exactly viewport-tall. */
    if (this.isPhoneLayout()) {
      this.trackScrolledState(section);
      /* The large title belongs INSIDE the scroller, which is what lets the
         cards pass under the nav bar as iOS does. Held outside it, the list
         started below the title and left a band of empty page under the bar
         that the reference does not have. */
      const title = section.createEl('h1', { cls: 'ms-phone-screen-title' });
      title.textContent = this.plugin.t('文库', 'Library');
    }
    // Cupertino turns aria-labels on large containers into visual tooltips.
    // Keep the semantic <nav>, but label individual actionable rows instead.
    const nav = section.createEl('nav');
    /* All / Last 7 Days / Favorites / Trash read as one card on a phone; CSS
       cannot group siblings, so they get a container of their own there. */
    const utilities = this.isPhoneLayout() ? nav.createDiv({ cls: 'ms-utility-card' }) : nav;
    const root = this.plugin.settings.notesFolder;
    const all = groups.find((group) => group.path === root);
    const byGroup = this.filtersByGroup(null);
    const rootFilters = byGroup.get(root) ?? [];
    const globalFilters = rootFilters.filter(rule => !rule.notesOnly);
    // Desktop context menus. Phone destinations use the sheet-list menu.
    const bindUtilityMenu = (target: HTMLElement, build: (menu: Menu) => void): void => {
      this.bindRowMenu(target, anchor => {
        const menu = new Menu();
        build(menu);
        this.showMenu(menu, anchor);
      });
    };
    if (all) this.renderNoteGroupRow(
      utilities,
      all,
      0,
      globalFilters.length > 0,
      this.plugin.t('全部', 'All'),
      /* All and Archive carried the same icon — they were both the
         archive box, on the desktop as well as the phone, so the top row of
         the library and a Project's archive carried the same mark. All is the
         whole tray, which is also the family Inbox already belongs to; the box
         with a lid stays with Archive, where the metaphor is putting things
         away. */
      'x-tray_full',
      false,
      root,
      'ms-utility-row',
      undefined,
      true,
    );
    // The mocks have no HTMLElement global, so detect capability, not class.
    const allRow = all ? utilities.lastElementChild as HTMLElement | null : null;
    if (allRow && typeof allRow.addEventListener === 'function') {
      this.bindFilterDrop(allRow, null, root, true);
      bindUtilityMenu(allRow, (menu) => {
        this.addFilterItem(menu,null,root,true);
        this.appendSortSubmenu(menu, root, nav);
      });
    }

    if (all) this.renderFilters(utilities,globalFilters,1);
    const recent = utilities.createDiv({
      cls: `ms-group-row ms-virtual-group ms-utility-row${this.notesRecentOnly === true ? ' is-active' : ''}`,
      attr: { style: '--ms-depth:0' },
    });
    const recentButton = recent.createEl('button', { cls: 'ms-group-main' });
    const recentIcon = recentButton.createSpan({ cls: 'ms-group-icon' });
    setIcon(recentIcon, 'f7-clock-3');
    recentButton.createSpan({ text: this.plugin.t('最近 7 天', 'Last 7 Days') });
    bindUtilityMenu(recent, (menu) => {
      this.appendSortSubmenu(menu, root, recent);
    });
    recentButton.addEventListener('click', () => {
      this.resetShortcut();
      this.selectedGroupPath = root;
      this.notesRecentOnly = true;
      this.filter = 'all';
      this.sheetPage = 0;
      this.mobilePane = 'sheets';
      void this.run(() => this.browseFolder());
    });

    const favorites = utilities.createDiv({
      cls: `ms-group-row ms-virtual-group ms-utility-row${this.isNotesFavoritesView(root) ? ' is-active' : ''}`,
      attr: { style: '--ms-depth:0' },
    });
    const favoritesButton = favorites.createEl('button', { cls: 'ms-group-main' });
    const favoritesIcon = favoritesButton.createSpan({ cls: 'ms-group-icon' });
    setIcon(favoritesIcon, 'f7-star');
    favoritesButton.createSpan({ text: this.plugin.t('最爱', 'Favorites') });
    bindUtilityMenu(favorites, (menu) => {
      this.appendSortSubmenu(menu, root, favorites);
    });
    favoritesButton.addEventListener('click', () => {
      this.resetShortcut();
      this.selectedGroupPath = root;
      this.filter = 'favorite';
      this.sheetPage = 0;
      this.mobilePane = 'sheets';
      void this.run(() => this.browseFolder());
    });

    const trashPath = this.plugin.notesRepository.trashPath;
    const trash = utilities.createDiv({
      cls: `ms-group-row ms-virtual-group ms-utility-row${!this.notesRecentOnly && this.selectedGroupPath === trashPath ? ' is-active' : ''}`,
      attr: { style: '--ms-depth:0' },
    });
    const trashButton = trash.createEl('button', { cls: 'ms-group-main' });
    const trashIcon = trashButton.createSpan({ cls: 'ms-group-icon' });
    setIcon(trashIcon, 'odyssey-trash');
    trashButton.createSpan({ text: this.plugin.t('废纸篓', 'Trash') });
    trashButton.addEventListener('click', () => void this.openNotesTrash());
    bindUtilityMenu(trash, (menu) => {
      menu.addItem((item) => item
        .setTitle(this.plugin.t('清倒废纸篓…', 'Empty Trash…'))
        .setIcon('f7-trash-2')
        .onClick(() => void this.emptyNotesTrash()));
    });

    const hasVisibleProjects = projects.some(project => !project.archived || this.plugin.settings.showArchivedProjects);
    if (hasVisibleProjects) {
      const projectsSection = nav.createDiv({ cls: 'ms-structure-section' });
      const projectsHeading = projectsSection.createDiv({ cls: 'ms-project-structure-label ms-structure-heading' });
      const projectsLabel = projectsHeading.createSpan({ text: this.plugin.t('项目', 'Projects') });
      const projectActions = projectsHeading.createSpan({ cls: 'ms-structure-heading-actions' });
      const projectsMenuTitle = this.plugin.t('项目列表菜单', 'Projects menu');
      const openProjectsMenu = (button: HTMLElement) => {
        const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
        menu.addItem(item => item.setTitle(this.plugin.t('显示已归档的项目', 'Show archived projects'))
          .setIcon('odyssey-archive').setChecked(this.plugin.settings.showArchivedProjects)
          .onClick(() => void this.run(() => this.plugin.setArchiveVisibilityFromUi(!this.plugin.settings.showArchivedProjects))));
        this.showMenu(menu, button);
      };
      if (this.isPhoneLayout()) {
        // The phone heading has no visible ellipsis. Keep its disclosure independent.
        projectsLabel.setAttribute('role', 'button');
        projectsLabel.setAttribute('aria-haspopup', 'menu');
        projectsLabel.setAttribute('aria-label', projectsMenuTitle);
        projectsLabel.tabIndex = 0;
        projectsLabel.addEventListener('click', () => openProjectsMenu(projectsHeading));
        projectsLabel.addEventListener('keydown', event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          openProjectsMenu(projectsHeading);
        });
        phoneActions(projectsHeading, {icon:'ellipsis', title:projectsMenuTitle, run:openProjectsMenu, holdOnly:true});
      } else {
        projectActions.append(this.sectionMenuButton(projectsMenuTitle, openProjectsMenu));
      }
      this.appendStructureSectionToggle(projectActions, projectsSection, 'projects');
      const projectsContent = projectsSection.createDiv({ cls: 'ms-structure-section-content' });
      const orderedProjects = this.orderNavigationItems(
        'projects',
        projects.filter((project) => !project.archived),
        (project) => project.rootPath,
      );
      for (const project of orderedProjects) this.renderProjectLibraryRow(projectsContent, project);
      const archivedProjects = projects.filter((project) => project.archived);
      if (archivedProjects.length > 0 && this.plugin.settings.showArchivedProjects) {
        const archivePath = joinPath(this.plugin.settings.rootFolder, 'Archive');
        const collapsed = this.collapsedGroupPaths.has(archivePath);
        const archiveRow = projectsContent.createDiv({
          cls: 'ms-group-row ms-project-archive-row',
          attr: {
            style: '--ms-depth:0',
            'data-group-path': archivePath,
            'data-group-depth': '0',
            'data-has-children': 'true',
          },
        });
        const disclosure = archiveRow.createEl('button', {
          cls: 'ms-group-disclosure',
          attr: {
            type: 'button',
            'aria-expanded': String(!collapsed),
            'aria-label': collapsed
              ? this.plugin.t('展开归档', 'Expand Archive')
              : this.plugin.t('折叠归档', 'Collapse Archive'),
          },
        });
        setIcon(disclosure, collapsed ? 'f7-chevron-right' : 'f7-chevron-down');
        /* The archive is the last disclosure on this screen that rebuilt the
           whole navigator to open — its rows were rendered CONDITIONALLY and it
           carried no `data-group-path`, so the helper that hides rows did not own
           them. Rendered unconditionally and marked like every other group, it
           collapses the same way they do: same helper, same slide, same quarter
           turn on the chevron. */
        disclosure.addEventListener('click', () => {
          const nextCollapsed = !this.collapsedGroupPaths.has(archivePath);
          if (nextCollapsed) this.collapsedGroupPaths.add(archivePath);
          else this.collapsedGroupPaths.delete(archivePath);
          this.saveFolds();
          setIcon(disclosure, nextCollapsed ? 'f7-chevron-right' : 'f7-chevron-down');
          disclosure.setAttribute('aria-expanded', String(!nextCollapsed));
          disclosure.setAttribute('aria-label', nextCollapsed
            ? this.plugin.t('展开归档', 'Expand Archive')
            : this.plugin.t('折叠归档', 'Collapse Archive'));
          this.animateGroupCollapse(projectsContent, nav, disclosure, archivePath, nextCollapsed);
        });
        const label = archiveRow.createDiv({ cls: 'ms-group-main is-static' });
        const archiveIcon = label.createSpan({ cls: 'ms-group-icon' });
        setIcon(archiveIcon, 'odyssey-archive');
        label.createSpan({ text: this.plugin.t('归档', 'Archive') });
        label.addEventListener('click', () => disclosure.click());
        for (const project of archivedProjects) {
          const archivedRow = this.renderProjectLibraryRow(projectsContent, project, 1);
          archivedRow.setAttribute('data-group-path', project.rootPath);
          archivedRow.setAttribute('data-group-depth', '1');
          archivedRow.setAttribute('data-has-children', 'false');
        }
      }
    }

    const notesSection = nav.createDiv({ cls: 'ms-structure-section' });
    const notesHeading = notesSection.createDiv({ cls: 'ms-project-structure-label ms-structure-heading' });
    this.bindFilterDrop(notesHeading, null, root);
    notesHeading.createSpan({ text: this.plugin.t('笔记', 'Notes') });
    const notesActions = notesHeading.createSpan({ cls: 'ms-structure-heading-actions' });
    notesActions.append(this.sectionMenuButton(this.plugin.t('笔记菜单', 'Notes menu'), (button) => {
      const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
      this.addGroupItems(menu, undefined, root);
      this.showMenu(menu, button);
    }));
    this.appendStructureSectionToggle(notesActions, notesSection, 'notes');
    const notesContent = notesSection.createDiv({ cls: 'ms-structure-section-content' });
    const legacyTrashPath = joinPath(root, 'Trash');
    const legacyTrash = this.app.vault.getAbstractFileByPath(legacyTrashPath);
    const globalTrash = this.app.vault.getAbstractFileByPath(trashPath);
    const keepConflictingLegacyTrash = legacyTrash instanceof TFolder
      && globalTrash instanceof TFolder
      && legacyTrashPath !== trashPath;
    this.renderNoteTree(notesContent, groups.filter((group) => (
      group.path !== root
      && (keepConflictingLegacyTrash || !isWithinPath(group.path, legacyTrashPath))
    )), root, 1, undefined, 'notes', byGroup);
    this.renderFilters(notesContent, rootFilters.filter(r => r.notesOnly), 0);

    const desktopFolders = Platform.isDesktopApp && !Platform.isMobile && !this.isPhoneLayout();
    if (externalTrees.length || desktopFolders) {
      const externalSection = nav.createDiv({ cls: 'ms-structure-section' });
      const externalHeading = externalSection.createDiv({ cls: 'ms-project-structure-label ms-structure-heading' });
      externalHeading.createSpan({ text: this.plugin.t('其他文件夹', 'Other Folders') });
      const externalActions = externalHeading.createSpan({ cls: 'ms-structure-heading-actions' });
      if (desktopFolders) {
        externalActions.append(this.sectionMenuButton(this.plugin.t('其他文件夹菜单', 'Other Folders menu'), button => {
          const menu = new Menu();
          menu.addItem(item => item.setTitle(this.plugin.t('新建文件夹…', 'New Folder…'))
            .setIcon('f7-folder').onClick(() => void this.run(() => this.plugin.createExternalFolderFromUi())));
          this.showMenu(menu, button);
        }));
      }
      if (externalTrees.length) this.appendStructureSectionToggle(externalActions, externalSection, 'external');
      const externalContent = externalSection.createDiv({ cls: 'ms-structure-section-content' });
      const orderedExternalTrees = this.orderNavigationItems(
        'external-roots',
        externalTrees,
        (tree) => tree.root.path,
      );
      const names = new Set<string>(), duplicates = new Set<string>();
      for (const {root} of orderedExternalTrees) {
        if (names.has(root.name)) duplicates.add(root.name);
        names.add(root.name);
      }
      for (const tree of orderedExternalTrees) {
        const rows = duplicates.has(tree.root.name)
          ? tree.groups.map(g => g.path === tree.root.path ? {...g, name: g.path} : g)
          : tree.groups;
        this.renderNoteTree(externalContent, rows, tree.root.path, 0, 'external-roots', 'external', byGroup);
      }
    }

    this.applyCollapsedGroupVisibility(nav);
  }

  private appendStructureSectionToggle(
    actions: HTMLElement,
    section: HTMLElement,
    key: string,
  ): void {
    const collapsed = this.collapsedStructureSections.has(key);
    section.toggleClass('is-collapsed', collapsed);
    const toggle = actions.createEl('button', {
      cls: 'clickable-icon ms-structure-section-toggle',
      attr: {
        type: 'button',
        'aria-label': collapsed
          ? this.plugin.t('展开小节', 'Expand Section')
          : this.plugin.t('折叠小节', 'Collapse Section'),
        'aria-expanded': String(!collapsed),
      },
    });
    setIcon(toggle, collapsed ? 'f7-chevron-right' : 'f7-chevron-down');
    toggle.addEventListener('click', () => {
      const nextCollapsed = !this.collapsedStructureSections.has(key);
      if (nextCollapsed) this.collapsedStructureSections.add(key);
      else this.collapsedStructureSections.delete(key);
      this.saveFolds();
      this.animateSectionCollapse(
        section.querySelector<HTMLElement>(':scope > .ms-structure-section-content'),
        toggle,
        nextCollapsed,
        () => section.toggleClass('is-collapsed', nextCollapsed),
      );
      setIcon(toggle, nextCollapsed ? 'f7-chevron-right' : 'f7-chevron-down');
      toggle.setAttribute('aria-expanded', String(!nextCollapsed));
      toggle.setAttribute(
        'aria-label',
        nextCollapsed
          ? this.plugin.t('展开小节', 'Expand Section')
          : this.plugin.t('折叠小节', 'Collapse Section'),
      );
    });
  }

  private async enterLibraryProject(root: string): Promise<void> {
    this.rememberLibrary(root);
    const phone = this.isPhoneLayout();
    if (phone) this.plugin.keepPhoneLibraryLocation?.();
    await this.plugin.projectMode.enter(root, phone ? this : undefined);
  }

  private renderProjectLibraryRow(
    container: HTMLElement,
    project: ProjectRecord,
    depth = 0,
  ): HTMLElement {
    const row = container.createDiv({
      cls: `ms-group-row ms-notes-project-row${project.archived ? ' is-archived' : ''}`,
      attr: { style: `--ms-depth:${depth}` },
    });
    if (!project.archived) this.bindFilterDrop(row, project.rootPath, project.rootPath);
    if (!project.archived) this.bindNavigationDrag(row, 'projects', project.rootPath);
    row.createSpan({ cls: 'ms-group-disclosure-spacer' });
    const open = row.createEl('button', { cls: 'ms-group-main' });
    const appearance = this.plugin.getFolderAppearance(project.rootPath);
    const icon = open.createSpan({ cls: 'ms-group-icon' });
    setIcon(icon, appearanceIcon(projectIcon(appearance.icon)));
    if (appearance.color) icon.style.color = appearance.color;
    open.createSpan({ cls: 'ms-project-name', text: project.name });
    if (project.archived) {
      const lock = open.createSpan({
        cls: 'ms-inline-icon ms-project-lock',
        attr: { 'aria-label': this.plugin.t('只读', 'Read-Only') },
      });
      setIcon(lock, 'f7-lock');
    }
    open.addEventListener('click', () => void this.enterLibraryProject(project.rootPath));
    if (!project.archived) {
      open.addEventListener('dblclick', (event) => {
        event.preventDefault();
        this.plugin.openProjectEditor(project);
      });
    }
    row.setAttribute('data-ms-row-menu', 'project');
    row.append(this.menuButton(this.plugin.t(`${project.name}菜单`, `${project.name} menu`), (button) => {
      this.showProjectMenu(button, project, true);
    }));
    this.bindRowMenu(row, target => this.showProjectMenu(target,project,true),
      project.archived ? {} : {edit:() => this.plugin.openProjectEditor(project)});
    return row;
  }


  // Only translate built-in locations. User groups can share these names.
  private groupDisplayName(path: string, name: string, project?: string): string {
    if (project) {
      if (path === joinPath(project, 'Extras', 'Templates')) return this.plugin.t('模板', 'Templates');
      if (path === joinPath(project, 'Extras', 'Trash')) return this.plugin.t('废纸篓', 'Trash');
    } else {
      if (path === joinPath(this.plugin.settings.notesFolder, 'Inbox')) return this.plugin.t('收件箱', 'Inbox');
      if (path === this.plugin.notesRepository.trashPath) return this.plugin.t('废纸篓', 'Trash');
    }
    return name;
  }

  private renderNoteTree(
    container: HTMLElement,
    groups: GroupRecord[],
    libraryRoot: string,
    depthOffset: number,
    rootOrderKey?: string,
    treeKind: NoteTreeKind = 'notes',
    byGroup = this.filtersByGroup(null),
  ): void {
    const orderedGroups = this.orderNoteTree(groups, libraryRoot);
    for (const [index, group] of orderedGroups.entries()) {
      const filters = byGroup.get(group.path) ?? [];
      const hasChildren = filters.length > 0 || (orderedGroups[index + 1]?.depth ?? -1) > group.depth;
      const orderKey = group.path === libraryRoot && rootOrderKey
        ? rootOrderKey
        : this.navigationFolderOrderKey(dirname(group.path));
      this.renderNoteGroupRow(
        container,
        group,
        Math.max(0, group.depth - depthOffset),
        hasChildren,
        this.groupDisplayName(group.path, group.name),
        group.path === libraryRoot ? 'f7-folder-open' : treeKind === 'notes' ? 'files' : 'f7-folder',
        true,
        libraryRoot,
        '',
        orderKey,
        false,
        treeKind,
      );
      this.renderFilters(container,filters,Math.max(0,group.depth-depthOffset)+1);
    }
  }

  private renderNoteGroupRow(
    container: HTMLElement,
    group: GroupRecord,
    depth: number,
    hasChildren: boolean,
    displayName = group.name,
    defaultIcon = 'f7-folder',
    allowMenu = true,
    libraryRoot = this.plugin.settings.notesFolder,
    rowClass = '',
    orderKey?: string,
    forceDefaultIcon = false,
    treeKind: NoteTreeKind = 'notes',
  ): void {
    const active = !this.smart && !this.notesRecentOnly
      && group.path === this.selectedGroupPath
      && !this.isNotesFavoritesView(libraryRoot);
    const row = container.createDiv({
      cls: `ms-group-row${active ? ' is-active' : ''}${rowClass ? ` ${rowClass}` : ''}`,
      attr: {
        style: `--ms-depth:${depth}`,
        'data-group-path': group.path,
        'data-group-depth': String(depth),
        'data-has-children': hasChildren ? 'true' : 'false',
      },
    });
    if (allowMenu) this.bindFilterDrop(row, null, group.path);
    if (orderKey) this.bindNavigationDrag(row, orderKey, group.path);
    if (hasChildren) {
      const disclosure = row.createEl('button', {
        cls: 'clickable-icon ms-group-disclosure',
        attr: {
          'aria-label': this.collapsedGroupPaths.has(group.path)
            ? this.plugin.t('展开组', 'Expand Group')
            : this.plugin.t('折叠组', 'Collapse Group'),
        },
      });
      disclosure.setAttribute('aria-expanded',String(!this.collapsedGroupPaths.has(group.path)));
      setIcon(disclosure, this.collapsedGroupPaths.has(group.path) ? 'f7-chevron-right' : 'f7-chevron-down');
      disclosure.addEventListener('click', (event) => {
        event.stopPropagation();
        if (this.collapsedGroupPaths.has(group.path)) this.collapsedGroupPaths.delete(group.path);
        else this.collapsedGroupPaths.add(group.path);
        this.saveFolds();
        setIcon(disclosure, this.collapsedGroupPaths.has(group.path) ? 'f7-chevron-right' : 'f7-chevron-down');
        disclosure.setAttribute('aria-expanded',String(!this.collapsedGroupPaths.has(group.path)));
        disclosure.setAttribute('aria-label', this.collapsedGroupPaths.has(group.path)
          ? this.plugin.t('展开组', 'Expand Group')
          : this.plugin.t('折叠组', 'Collapse Group'));
        const nav = row.closest('nav');
        this.animateGroupCollapse(
          row.closest<HTMLElement>('.ms-structure-section-content, .ms-utility-card')
            ?? (domType(nav, HTMLElement) ? nav : null),
          domType(nav, HTMLElement) ? nav : null,
          disclosure,
          group.path,
          this.collapsedGroupPaths.has(group.path),
        );
      });
    } else {
      row.createSpan({ cls: 'ms-group-disclosure-spacer' });
    }
    const open = row.createEl('button', { cls: 'ms-group-main' });
    const appearance = this.plugin.getFolderAppearance(group.path);
    const icon = open.createSpan({ cls: 'ms-group-icon' });
    setIcon(icon, appearanceIcon(forceDefaultIcon ? defaultIcon
      : group.path === joinPath(this.plugin.settings.notesFolder, 'Inbox') && (!appearance.icon || appearance.icon === 'folder')
        ? 'inbox' : appearance.icon ?? defaultIcon));
    if (!forceDefaultIcon && appearance.color) tintGroupIcon(icon, appearance.color);
    open.createSpan({ text: displayName });
    /* The desktop shows that count in the reference too — it badges
       its Inbox in the macOS sidebar too. 1.3.13 removed it from the desktop
       because it shipped with no styling there and the label read "Inbox14";
       the fix for that was never "phone only", it was "give it a margin". It
       has one on both now, so the guard goes and the badge follows the
       reference on both surfaces. */
    const inboxPath = joinPath(this.plugin.settings.notesFolder, 'Inbox');
    const inboxCount = group.path === inboxPath ? this.noteCountsByGroup.get(group.path) ?? 0 : 0;
    if (inboxCount > 0) {
      row.addClass('ms-counted');
      open.createSpan({ cls: 'ms-group-count', text: String(inboxCount) });
    }
    open.addEventListener('click', () => {
      this.resetShortcut();
      this.selectedGroupPath = group.path;
      this.sheetPage = 0;
      this.mobilePane = 'sheets';
      void this.run(() => this.browseFolder());
    });
    if (allowMenu && (group.path !== libraryRoot || treeKind === 'external')) {
      open.addEventListener('dblclick', (event) => {
        event.preventDefault();
        this.plugin.openGroupEditor(group.path, { libraryRoot });
      });
    }
    if (allowMenu) {
      row.setAttribute('data-ms-row-menu', 'group');
      row.append(this.menuButton(`${displayName} menu`, (button) => {
        this.showNoteGroupMenu(button, group, libraryRoot, orderKey, treeKind);
      }));
      this.bindRowMenu(row, event => this.showNoteGroupMenu(event, group, libraryRoot, orderKey, treeKind),
        group.path !== libraryRoot || treeKind === 'external'
          ? {edit:() => this.plugin.openGroupEditor(group.path, { libraryRoot })} : {});
    }
  }

  private showNoteGroupMenu(
    target: HTMLElement | MouseEvent,
    group: GroupRecord,
    libraryRoot: string,
    orderKey?: string,
    treeKind: NoteTreeKind = 'notes',
  ): void {
    const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
    this.addDocumentCreationItems(menu, 'notes', null, group.path);
    if (!this.isPhoneLayout()) menu.addSeparator();
    this.addGroupItems(menu, undefined, group.path, true);
    menu.addSeparator();
    if (treeKind === 'external' && group.path === libraryRoot) {
      const included = this.plugin.settings.globalExternalFolders?.includes(group.path) ?? false;
      menu.addItem(item => item.setTitle(this.plugin.t('加入「全部」和全局筛选','Include in All and Global Filters'))
        .setIcon('library').setChecked(included)
        .onClick(() => void this.run(() => this.plugin.setGlobalExternalFolder(group.path,!included))));
    }
    if (group.path !== libraryRoot || treeKind === 'external') {
      menu.addItem((item) => item
        .setTitle(this.plugin.t('编辑组…', 'Edit Group…'))
        .setIcon('f7-pencil')
        .onClick(() => this.plugin.openGroupEditor(group.path, { libraryRoot })));
    }
    if (orderKey) this.addNavigationOrderMenuItems(menu, orderKey, group.path);
    if (treeKind === 'external') {
      menu.addSeparator();
      menu.addItem((item) => item
        .setTitle(this.plugin.t('将文件夹移到废纸篓…', 'Move Folder to Trash…'))
        .setIcon('f7-trash-2')
        .onClick(() => void this.trashExternalFolder(group)));
    } else if (group.path !== libraryRoot) {
      menu.addSeparator();
      menu.addItem((item) => item
        .setTitle(this.plugin.t('将组移动到废纸篓…', 'Move Group to Trash…'))
        .setIcon('f7-trash-2')
        .onClick(() => void this.moveNoteGroupToTrash(group, libraryRoot)));
    }
    this.showMenu(menu, target);
  }

  // A longer query can leave exactly the same rows. Preserve those mounted
  // nodes and their scroll position. Full refreshes, mode changes and clears
  // must rebuild the rows, especially the manual drag handles.
  private updateVisibleDocuments(visible: LibraryDocumentRecord[], local: boolean): boolean {
    const query = Boolean(this.searchTerm.trim());
    const keep = local && !this.phoneSearching && this.pendingListCrossfade === 'search' && this.hasRenderedQuery && query
      && visible.length > 0 && visible.length === this.currentVisibleDocuments.length
      && visible.every((doc, i) => doc === this.currentVisibleDocuments[i]
        && this.snippets.get(doc) === this.renderedSnippets.get(doc));
    this.renderedSnippets = this.snippets;
    this.currentVisibleDocuments = visible;
    this.hasRenderedQuery = query;
    return keep;
  }

  private showPhoneSettings(target: HTMLElement): void {
    const menu = new PhoneMenu();
    menu.addItem(item => item.setTitle(this.plugin.t('写作','Writing')).setIcon('pen-tool')
      .onClick(() => this.plugin.openSettings('writing')));
    menu.addItem(item => item.setTitle(this.plugin.t('历史版本','Version History')).setIcon('history')
      .onClick(() => this.plugin.openSettings('history')));
    menu.addItem(item => item.setTitle(this.plugin.t(...privacyLockLabel)).setIcon('lock')
      .onClick(() => this.plugin.openSettings('privacy')));
    menu.addSeparator();
    menu.addItem(item => item.setTitle(this.plugin.t('文库','Library')).setIcon('library')
      .onClick(() => this.plugin.openSettings('library')));
    menu.addItem(item => item.setTitle(this.plugin.t('全部设置','All Settings')).setIcon('f7-gear')
      .onClick(() => this.plugin.openSettings()));
    this.showMenu(menu,target);
  }

  private renderPhoneListActions(actions: HTMLElement, trash: boolean, project?: ProjectRecord): void {
    if (this.searchVisible) return;
    const more = this.iconButton('ellipsis', this.plugin.t('更多', 'More'),
      event => this.showPhoneListMenu(event.currentTarget as HTMLElement, trash, project));
    more.addClass('ms-phone-list-more');
    more.setAttribute('aria-haspopup', 'menu');
    actions.append(more);
  }

  private showPhoneListMenu(target: HTMLElement, trash: boolean, project?: ProjectRecord): void {
    const menu = new PhoneMenu();
    const root = project?.rootPath ?? this.plugin.settings.notesFolder;
    const path = this.selectedGroupPath ?? root;
    if (trash) {
      if (!project?.archived) {
        menu.addItem(item => item.setTitle(this.plugin.t('清倒废纸篓…','Empty Trash…')).setIcon('f7-trash-2')
          .setDisabled(project ? !this.projectTrashEntries(project).length : !this.notesTrashHasFiles())
          .onClick(() => void (project ? this.emptyTrash(project) : this.emptyNotesTrash())));
      }
    } else if (!project && this.notesRecentOnly === 'opened') {
      menu.addItem(item => item.setTitle(this.plugin.t('清除最近打开记录…','Clear Recents…')).setIcon('history')
        .onClick(() => void this.plugin.clearRecent()));
    } else if (!project && this.notesRecentOnly) {
      // Last 7 Days always uses modification time. Keep its direction local:
      // editing the All sort would leave this list unchanged.
      for (const oldest of [false,true]) {
        menu.addItem(item => item.setTitle(oldest ? this.plugin.t('从旧到新','Oldest First')
          : this.plugin.t('从新到旧','Newest First')).setIcon(oldest ? 'arrow-up' : 'arrow-down').setChecked(this.weekOldestFirst === oldest)
          .onClick(() => {
            this.weekOldestFirst = oldest;
            this.sheetPage = 0;
            this.pendingListCrossfade = 'sort';
            this.currentSheetRerender?.();
          }));
      }
    } else {
      if (!this.smart && !project && path === root && !this.isNotesFavoritesView()) {
        this.addFilterItem(menu, null, root, true);
      }
      if (path !== root && !this.smart && !project?.archived && !this.projectFavoritesOnly
        && (!project || !isWithinPath(path, joinPath(root, 'Extras')))
        && this.app.vault.getAbstractFileByPath(path) instanceof TFolder) {
        menu.addItem(item => item.setTitle(this.plugin.t('编辑组…', 'Edit Group…')).setIcon('f7-pencil')
          .onClick(() => this.plugin.openGroupEditor(path, project
            ? { projectRoot: root } : { libraryRoot: this.notesLibraryRootFor(path) })));
      }
      menu.addItem(item => {
        const sort = item.setSubmenu();
        this.appendNotesSortItems(sort, path);
        const active = sort.items.find(choice => choice !== 'separator' && choice.checked);
        item.setTitle(this.plugin.t('排列方式','Sort By')).setIcon('arrow-up-down');
        if (active && active !== 'separator') item.setDetail(active.title);
      });
    }
    menu.addSeparator();
    menu.addItem(item => {
      const display = item.setTitle(this.plugin.t('自定义文稿列表', 'Customize Sheet List'))
        .setIcon('f7-gear').setSubmenu();
      display.addItem(choice => {
        const dates = choice.setTitle(this.plugin.t('显示日期', 'Show Dates')).setIcon('calendar-days').setSubmenu();
        choice.setDetail(this.appendDateChoices(dates));
      });
      display.addItem(choice => choice.setTitle(this.plugin.t('显示关键字', 'Show Keywords')).setIcon('f7-tag')
        .setChecked(this.phoneListDisplay.keywords)
        .onClick(() => {
          this.phoneListDisplay.keywords = !this.phoneListDisplay.keywords;
          this.saveFolds();
          this.currentSheetRerender?.();
        }));
      display.addSeparator();
      display.addItem(choice => choice.setTitle(this.plugin.t('通用设置', 'General Settings'))
        .setIcon('sliders-horizontal').onClick(() => this.plugin.openSettings('general')));
    });
    this.showMenu(menu,target);
  }

  private notesListKey(): string {
    return [
      'notes',
      this.smart?.id ?? (this.notesRecentOnly ? String(this.notesRecentOnly) : this.selectedGroupPath ?? ''),
      (this.phoneSearching || (this.searchVisible && this.searchTerm)) ? 'search' : 'browse',
      this.searchTerm,
      this.filter,
      this.searchTerm ? this.searchScope : '',
      this.keywordFilter ?? '',
    ].join(':');
  }

  private renderNoteSheets(
    container: HTMLElement,
    sourceDocuments: LibraryDocumentRecord[],
    local = false,
    prepared?: LibraryDocumentRecord[],
  ): void {
    const section = container.createEl('section', { cls: 'ms-sheets ms-note-sheets' });
    const candidates: LibraryDocumentRecord[] = [];
    const previews = this.phoneIndexes.get(sourceDocuments);
    const token = this.renderToken;
    const filtered = prepared ?? this.filteredDocuments(sourceDocuments, candidates);
    const visible = prepared ?? (this.phoneSearching ? this.phoneSearchOrder(filtered)
      : this.prioritizePins(this.sortNotesDocuments(filtered),
        !this.notesRecentOnly && this.selectedGroupPath !== this.plugin.settings.notesFolder));
    const shouldRevealActive = this.revealActiveSheet && !!this.activeSheetPath
      && visible.some(document => document.file.path === this.activeSheetPath);
    this.revealActiveSheet = false;
    section.dataset.msListKey = this.notesListKey();
    const keepRows = this.updateVisibleDocuments(visible, local);
    this.currentSheetRerender = () => this.rerenderNoteSheets(container, sourceDocuments);
    const selected = this.selectedGroupPath
      ? this.app.vault.getAbstractFileByPath(this.selectedGroupPath)
      : null;
    const selectedName = this.smart?.name ?? (this.notesRecentOnly === 'opened'
      ? this.plugin.t('最近打开', 'Recently Opened')
      : this.notesRecentOnly
      ? this.plugin.t('最近 7 天', 'Last 7 Days')
      : this.isNotesFavoritesView()
        ? this.plugin.t('最爱', 'Favorites')
        : this.selectedGroupPath === this.plugin.settings.notesFolder
          ? this.plugin.t('全部', 'All')
          : selected ? this.groupDisplayName(selected.path, selected.name) : this.plugin.t('笔记', 'Notes'));
    const primaryGroupPath = this.selectedGroupPath ?? this.plugin.settings.notesFolder;
    // "All" is the flat set of every sheet, exactly as Ulysses shows it — the
    // group captions belong to a group's own list, not to the whole library.
    const isAllScope = primaryGroupPath === this.plugin.settings.notesFolder;
    const showsSubgroupHeadings = !this.notesRecentOnly
      && !isAllScope && !this.phoneSearching
      && visible.some((document) => document.groupPath !== primaryGroupPath);
    // Ulysses inserts the active search field above the list title. Keeping it
    // below the title made the whole column jump and broke the visual order.
    if (this.searchVisible && !this.isPhoneLayout()) {
      this.renderSearchAndFilters(section, () => this.rerenderCurrentSheets(), candidates);
    }
    const heading = section.createDiv({ cls: 'ms-section-heading' });
    heading.toggleClass('has-subgroup-headings', showsSubgroupHeadings);
    const headingTitle = heading.createDiv({ cls: 'ms-sheet-heading-title' });
    const structureBack = this.iconButton('f7-chevron-left', this.plugin.t('返回组', 'Back to Groups'), () => {
      this.setStructureCollapsed(false, 'groups');
    });
    structureBack.addClass('ms-mobile-structure-button');
    headingTitle.append(structureBack);
    headingTitle.createSpan({
      text: selectedName,
      attr: {
        'data-ms-sheet-count': String(visible.length),
        'data-ms-sheet-name': selectedName,
        'aria-label': `${selectedName} · ${visible.length}`,
      },
    });
    const actions = heading.createDiv({ cls: 'ms-sheet-heading-actions' });
    const isTrashList = !this.notesRecentOnly
      && this.selectedGroupPath === this.plugin.notesRepository.trashPath;
    if (this.isPhoneLayout()) {
      this.renderPhoneListActions(actions, isTrashList);
    } else {
      actions.append(this.sheetFilterButton());
      if (!this.notesRecentOnly) {
        actions.append(this.sheetSortButton());
      }
    }
    if (isTrashList && !this.isPhoneLayout()) {
      const emptyButton = this.iconButton('f7-trash-2', this.plugin.t('清倒废纸篓', 'Empty Trash'), () => {
        void this.emptyNotesTrash();
      });
      /* The red disc used to be selected by aria-label, in two spellings, one
         of which ('Empty trash') never matched the label the code produces
         ('Empty Trash') — so the disc was unstyled for every English reader.
         A class cannot fall out of step with a translation. */
      emptyButton.addClass('ms-sheet-toolbar-action', 'ms-empty-trash-button');
      emptyButton.disabled = !this.notesTrashHasFiles();
      actions.append(emptyButton);
    } else if (!isTrashList && !(this.isPhoneLayout() && (local || this.searchVisible))) {
      const createButton = this.iconButton('f7-square-pen', this.plugin.t('新建文件', 'New File'), (event) => {
        this.showDocumentCreateMenu(event.currentTarget as HTMLElement, 'notes', null, this.noteCreationFolder());
      });
      createButton.addClass('ms-sheet-toolbar-action', 'ms-phone-bar-trail');
      actions.append(createButton);
    }
    if (keepRows) return;
    const list = section.createDiv({
      cls: `ms-sheet-list${showsSubgroupHeadings ? ' has-group-headings' : ''}`,
    });
    this.renderRetry(list);
    const results = this.renderPhoneSearchResults(list, visible.length);
    if (visible.length === 0 && !this.unavailableSheets && !list.querySelector('.ms-search-group')) {
      this.renderEmptyList(list);
    }
    const fixedRows = this.usesFixedDesktopRows(list);
    let previousGroupPath: string | null = null;
    // Only desktop drag handles need sibling counts. Phone actions have
    // their own menu and never bind a drag handle.
    const groupSizes = this.isPhoneLayout() || isAllScope ? null : new Map<string, number>();
    if (groupSizes) {
      for (const doc of visible) groupSizes.set(doc.groupPath, (groupSizes.get(doc.groupPath) ?? 0) + 1);
    }
    const phoneList = this.isPhoneLayout() && !this.phoneSearching && results === list;
    let rowHost = results;
    this.paintDocumentRows(list, visible, (fixedRows || phoneList) && !showsSubgroupHeadings, document => {
      if (showsSubgroupHeadings && document.groupPath !== previousGroupPath) {
        previousGroupPath = document.groupPath;
        const primary = document.groupPath === primaryGroupPath;
        rowHost = results;
        if (!primary) {
          const groupPath = document.groupPath;
          // A sticky phone caption stops at the end of its own rows. Keep
          // the original list as the only scroller and owner of the row index.
          if (phoneList) rowHost = list.createDiv({ cls: 'ms-phone-sheet-group' });
          const subheading = rowHost.createDiv({
            cls: 'ms-sheet-group-heading',
            attr: { 'data-group-path': groupPath },
          });
          syncSheetDivider((phoneList ? rowHost : subheading).previousElementSibling);
          subheading.createSpan({ text: this.noteGroupLabel(groupPath) });
          if (!this.isPhoneLayout()) {
            subheading.append(this.sheetSortButton(groupPath, true));
          }
        }
      }
      const row = rowHost.createDiv({
        cls: `ms-sheet-row ms-document-row is-${document.documentType}${document.documentType === 'markdown' ? '' : ' is-native-document'}${document.documentType === 'markdown' && document.sheet.hasExplicitTitle === false ? ' is-body-led' : ''}${document.file.path === this.activeSheetPath ? ' is-active' : ''}`,
        attr: {
          'data-sheet-path': document.file.path,
          'aria-selected': String(document.file.path === this.activeSheetPath),
        },
      });
      if (document.file.path === this.activeSheetPath) row.setAttribute('aria-current', 'page');
      this.indexSheetRow(list, document.file.path, row, fixedRows);
      const open = row.createEl('button', { cls: 'ms-sheet-main' });
      if (groupSizes && this.canReorderNoteDocument(document, visible, groupSizes)) {
        this.bindNoteDocumentDrag(row, open, document);
      }
      const paint = (document: LibraryDocumentRecord, complete: boolean) => {
        this.renderSheetStamp(open, document.file, isAllScope);
        this.renderSheetLead(open, document);
        this.renderPhoneSearchLocation(open, document);
        this.renderSheetKeywords(open, document);
        if (complete && !fixedRows && document.documentType === 'markdown') {
          const meta = open.createDiv({ cls: 'ms-sheet-meta' });
          const words = formatCount(document.words);
          meta.createSpan({ text: this.plugin.t(`${words} 字`, `${words} words`) });
          if (document.sheet.goalWords > 0) {
            const percent = Math.min(100, Math.round((document.words / document.sheet.goalWords) * 100));
            const goal = formatCount(document.sheet.goalWords);
            meta.createSpan({ text: this.plugin.t(`目标 ${goal} · ${percent}%`, `Goal ${goal} · ${percent}%`) });
          }
        }
      };
      let displayed = previews ? previews.ready(document) : document;
      let loading: Promise<void> | undefined;
      paint(displayed ?? document, !!displayed);
      if (previews && !displayed) {
        const wanted = () => list.contains(row) && this.currentVisibleDocuments === visible;
        loading = this.run(async () => {
          try {
            const full = await previews.read(document, wanted);
            if (!full || !wanted() || token !== this.renderToken) return;
            displayed = full;
            open.empty();
            open.removeClass('ms-no-body');
            paint(full, true);
          } catch (error) {
            if (wanted()) await this.retryPhoneAll(token, error);
          }
        });
      }
      open.addEventListener('click', event => this.openVisibleDocument(document.file, event.detail === 0));
      this.bindSheetActions(row, document, target => {
        const show = () => {
          if (!displayed) return;
          if (displayed.documentType === 'markdown') this.showNoteMenu(target, displayed.sheet);
          else this.showNativeDocumentMenu(target, displayed);
        };
        if (displayed) show();
        else void loading?.then(() => {
          if (row.isConnected && token === this.renderToken && this.currentVisibleDocuments === visible) show();
        });
      });
      return row;
    });
    if (shouldRevealActive) this.revealActiveRow(list);
  }

  private shouldReveal(file: TFile): boolean {
    const scope = this.selectedGroupPath;
    if (!scope || isWithinPath(file.path, this.plugin.notesRepository.trashPath)) return false;
    const root = this.renderedProjectRoot;
    if (root && isWithinPath(file.path,joinPath(root,'Extras','Trash'))) return false;
    return !!(this.smart || this.searchVisible || this.keywordFilter || this.notesRecentOnly
      || this.projectFavoritesOnly || this.filter !== 'all' || (!root && scope === this.plugin.settings.notesFolder));
  }

  /** Navigate the drawer only. The editor, file location and metadata stay put. */
  private async revealSheetFolder(file: TFile): Promise<void> {
    if (this.closed || this.app.vault.getAbstractFileByPath(file.path) !== file) return;
    await this.openPhoneFolder(dirname(file.path), this.projectOwnerOf(file)?.rootPath, file);
  }

  private async openPhoneFolder(path: string, project?: string, file?: TFile): Promise<void> {
    if (this.closed || !(this.app.vault.getAbstractFileByPath(path) instanceof TFolder)) return;
    const show = async (root?: string) => {
      if (this.closed) return;
      this.resetShortcut();
      this.syncProjectSession(root ?? null);
      this.selectedProjectRoot = root ?? null;
      this.selectedGroupPath = path;
      this.activeSheetPath = file?.path ?? null;
      this.mobilePane = 'sheets';
      this.revealActiveSheet = !!file;
      if (file) await this.refresh(root, file.path);
      else await this.browseFolder();
      if (!file || this.closed || this.activeSheetPath !== file.path) return;
      const list = this.sheetContentRoot().querySelector<HTMLElement>('.ms-sheet-list');
      if (list) this.ensureSheetRow(list, file.path);
      const row = Array.from(this.sheetContentRoot().querySelectorAll<HTMLElement>('.ms-sheet-row'))
        .find(el => el.dataset.sheetPath === file.path);
      if (!row) return;
      row.scrollIntoView({block:'center'});
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        row.animate?.([{backgroundColor:'rgba(10,132,255,.26)'},{backgroundColor:'transparent'}], 1100);
      }
    };
    if (project && !this.renderedProjectRoot) {
      this.rememberLibrary(project, file);
      await this.plugin.projectMode.enter(project, {refresh: show});
    } else await show(this.renderedProjectRoot ?? undefined);
  }

  private bindSheetActions(row: HTMLElement, document: LibraryDocumentRecord,
    open: (target: HTMLElement | MouseEvent) => void, archived = false): void {
    if (this.isPhoneLayout()) {
      const reveal = this.shouldReveal(document.file);
      const movable = !reveal && !archived
        && this.plugin.canMoveWritingFile?.(document.file);
      phoneActions(row, {icon:'f7-circle-ellipsis',title:this.plugin.t('更多','More'),run:open},
        reveal ? {icon:'folder-search',title:this.plugin.t('定位','Reveal'),
          run:() => void this.run(() => this.revealSheetFolder(document.file))}
        : movable ? {icon:'f7-folder',title:this.plugin.t('移动','Move'),
          run:() => void this.plugin.moveWritingFileFromUi(document.file,row)} : undefined);
      return;
    }
    if (Platform.isMobile) {
      const actions = row.createDiv({cls:'ms-sheet-actions'});
      const label = document.sheet?.hasPreviewText === false ? this.plugin.t('空白文稿', 'Empty Sheet') : document.title;
      actions.append(this.menuButton(this.plugin.t(label + '菜单', label + ' menu'), open));
    }
    row.addEventListener('contextmenu', event => {
      event.preventDefault();
      open(event);
    });
  }

  private addPhoneMove(menu: Menu | PhoneMenu, file: TFile, target: HTMLElement | MouseEvent): void {
    if (!(menu instanceof PhoneMenu) || !(domType(target, HTMLElement))) return;
    if (this.shouldReveal(file)) menu.addItem(item => item.setTitle(this.plugin.t('在文件夹中定位','Reveal in Folder'))
      .setIcon('folder-search').onClick(() => void this.run(() => this.revealSheetFolder(file))));
    if (!this.plugin.canMoveWritingFile?.(file)) return;
    const row = target.closest<HTMLElement>('.ms-sheet-row');
    menu.addItem(item => item.setTitle(this.plugin.t('移动','Move')).setIcon('f7-folder')
      .onClick(() => void this.plugin.moveWritingFileFromUi(file,row ?? target)));
  }

  private rerenderNoteSheets(container: HTMLElement, documents: LibraryDocumentRecord[]): void {
    if (this.phoneIndexes.has(documents) && (this.searchVisible || this.searchTerm || this.smart)) {
      void this.run(() => this.refresh());
      return;
    }
    const staging = createDetachedEl(container.ownerDocument ?? this.owner, 'div');
    this.renderNoteSheets(staging, documents, Boolean(container.querySelector('.ms-sheet-list')));
    this.commitLocalSheetRender(container, staging);
    this.currentSheetRerender = () => this.rerenderNoteSheets(container, documents);
  }

  private rerenderCurrentSheets(): void {
    this.currentSheetRerender?.();
  }

  private keywordAnchor(target: HTMLElement | MouseEvent): HTMLElement | undefined {
    if (Platform.isMobile) return;
    const element = 'closest' in target ? target : target.target as HTMLElement | null;
    return element?.closest<HTMLElement>('.ms-sheet-row') ?? undefined;
  }

  private showNoteMenu(target: HTMLElement | MouseEvent, note: SheetRecord): void {
    const document = this.documentForNote(note);
    const menu = this.createSheetMenu();
    const isTrash = isWithinPath(note.file.path, this.plugin.notesRepository.trashPath);
    if (isTrash) {
      this.addNotesTrashMenuItems(menu, document);
      this.showMenu(menu, target);
      return;
    }

    this.plugin.addPinAction?.(menu, note.file);
    menu.addItem((item) => item
      .setTitle(note.favorite
        ? this.plugin.t('从最爱中移除', 'Remove from Favorites')
        : this.plugin.t('添加到最爱', 'Add to Favorites'))
      .setIcon(note.favorite ? 'f7-star-off' : 'f7-star')
      .onClick(() => void this.toggleNoteFavorite(note)));
    menu.addItem((item) => item
      .setTitle(note.kind === 'material'
        ? this.plugin.t('从素材中移除', 'Remove from Material')
        : this.plugin.t('标记为素材', 'Mark as Material'))
      .setIcon(note.kind === 'material' ? 'f7-file-text' : 'odyssey-material')
      .onClick(() => void this.toggleNoteKind(note)));
    if (!(menu instanceof PhoneMenu)) menu.addSeparator();
    menu.addItem((item) => item
      .setTitle(this.plugin.t('关键字…', 'Keywords…'))
      .setIcon('f7-tag')
      .onClick(() => void this.plugin.editWritingFileKeywords(note.file, this.keywordAnchor(target))));
    if (!(menu instanceof PhoneMenu)) {
      menu.addItem((item) => item
        .setTitle(this.plugin.t('目标…', 'Goal…'))
        .setIcon('odyssey-goal')
        .setDisabled(note.kind === 'material')
        .onClick(() => void this.plugin.setWritingFileGoal(note.file)));
      menu.addItem((item) => item
        .setTitle(this.plugin.t('统计…', 'Statistics…'))
        .setIcon('odyssey-statistics')
        .onClick(() => void this.plugin.showWritingStatistics(note.file)));
    }
    if (this.plugin.canUseHistory?.(note.file)) menu.addItem(item => item
      .setTitle(this.plugin.t('历史版本…', 'Versions…'))
      .setIcon('history').onClick(() => this.plugin.showSheetHistory(note.file)));
    menu.addSeparator();
    this.addPhoneMove(menu,note.file,target);
    menu.addItem((item) => item
      .setTitle(this.plugin.t('复制文稿', 'Duplicate'))
      .setIcon('f7-copy-plus')
      .onClick(() => void this.duplicateNoteAndOpen(note)));
    this.addSheetOpenMenuItems(menu, note.file);
    if (!(menu instanceof PhoneMenu)) {
      menu.addSeparator();
      menu.addItem((item) => item
        .setTitle(this.plugin.t('导出…', 'Export…'))
        .setIcon('odyssey-export')
        .onClick(() => void this.plugin.exportWritingFile(note.file)));
      menu.addItem((item) => item
        .setTitle(this.plugin.t('共享正文…', 'Share Text…'))
        .setIcon('f7-share-2')
        .onClick(() => void this.plugin.shareWritingFile(note.file)));
    }
    if (Platform.isMobile) this.addNotesDocumentOrderMenuItems(menu, document);
    menu.addSeparator();
    this.addNotesTrashMenuItems(menu, document);
    this.showMenu(menu, target);
  }

  private showNativeDocumentMenu(
    target: HTMLElement | MouseEvent,
    document: LibraryDocumentRecord,
    project?: ProjectRecord,
  ): void {
    const file = document.file;
    const owner = this.plugin.repository.findProjectRoot(file);
    if (document.documentType !== file.extension.toLowerCase()
      || (project && project.rootPath !== owner) || (!owner && !this.plugin.isNotesLibraryPath(file.path))) return;
    const trash = owner ? joinPath(owner, 'Extras', 'Trash') : this.plugin.notesRepository.trashPath;
    const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
    const source = file.path;
    const current = () => !this.closed && !this.plugin.lock?.isLocked()
      && (owner || this.plugin.isNotesLibraryPath(source))
      && file.path === source && this.app.vault.getAbstractFileByPath(source) === file
      && this.plugin.repository.findProjectRoot(file) === owner;
    menu.addItem(item => item.setTitle(this.plugin.t('打开文件', 'Open File'))
      .setIcon(this.documentTypeIcon(document.documentType))
      .onClick(() => { if (current()) this.openVisibleDocument(file); }));
    if (project?.archived || (owner && this.plugin.repository.isArchivedProjectRoot(owner))) {
      this.showMenu(menu, target);
      return;
    }
    const edit = (action: () => Promise<void>) => this.run(async () => {
      if (!current() || (owner && this.plugin.repository.isArchivedProjectRoot(owner))) return;
      await action();
    });
    menu.addSeparator();
    if (isWithinPath(source, trash)) {
      const origin = this.nativeRestoreFolder(file, owner);
      const title = origin ? this.plugin.t('恢复到原组', 'Restore to Original Group')
        : owner ? this.plugin.t('恢复到主组', 'Restore to Main Group')
        : this.plugin.t('恢复到收件箱', 'Restore to Inbox');
      menu.addItem(item => item.setTitle(title).setIcon('f7-rotate-ccw')
        .onClick(() => void edit(() => this.restoreNativeDocument(file, owner, origin))));
      menu.addItem(item => item.setTitle(this.plugin.t('删除…', 'Delete…'))
        .setIcon('f7-trash-2')
        .onClick(() => void edit(() => owner ? this.deleteProjectNativeDocument(document, owner)
          : this.trashLibraryDocument(document))));
      this.showMenu(menu, target);
      return;
    }
    menu.addItem(item => item.setTitle(this.plugin.t('重命名…', 'Rename…')).setIcon('f7-pencil')
      .onClick(() => void edit(() => this.plugin.renameNativeDocument(file))));
    if (this.plugin.canMoveWritingFile(file)) {
      menu.addItem(item => item.setTitle(this.plugin.t('移动到…', 'Move to…')).setIcon('f7-folder-input')
        .onClick(() => void edit(() => this.plugin.moveWritingFileFromUi(file))));
    }
    if (this.isPhoneLayout() && this.shouldReveal(file)) {
      menu.addItem(item => item.setTitle(this.plugin.t('在文件夹中定位', 'Reveal in Folder')).setIcon('folder-search')
        .onClick(() => void edit(() => this.revealSheetFolder(file))));
    }
    menu.addItem(item => item.setTitle(this.plugin.t('创建副本', 'Duplicate')).setIcon('f7-copy')
      .onClick(() => void edit(async () => {
        await this.app.vault.copy(file, this.plugin.repository.uniqueFilePath(file.path));
        await this.refresh(this.renderedProjectRoot ?? undefined);
      })));
    menu.addSeparator();
    if (!owner) this.addNotesDocumentOrderMenuItems(menu, document);
    menu.addItem(item => item.setTitle(this.plugin.t('移动到废纸篓', 'Move to Trash')).setIcon('f7-trash')
      .onClick(() => void edit(() => this.moveLibraryDocumentToNotesTrash(document))));
    this.showMenu(menu, target);
  }

  private nativeRestoreFolder(file: TFile, owner: string | null): TFolder | null {
    const origin = this.plugin.settings.nativeTrashOrigins?.[file.path];
    if (typeof origin !== 'string' || !origin) return null;
    const folder = this.app.vault.getAbstractFileByPath(origin);
    if (!(folder instanceof TFolder) || folder.path !== origin
      || this.plugin.repository.findProjectRoot(folder) !== owner) return null;
    if (owner) return isWithinPath(origin, joinPath(owner, 'Extras', 'Trash')) ? null : folder;
    return !isWithinPath(origin, this.plugin.notesRepository.trashPath)
      && this.plugin.isNotesLibraryPath(origin) ? folder : null;
  }

  private async restoreNativeDocument(file: TFile, owner: string | null, origin: TFolder | null): Promise<void> {
    const removal = new RemovalPlan([file]);
    if (origin && this.nativeRestoreFolder(file, owner) !== origin) {
      throw new Error(this.plugin.t('原组已变更，请重新打开菜单。', 'Original group changed. Reopen the menu.'));
    }
    const target = origin?.path ?? (owner ? await this.plugin.repository.defaultMainGroup(owner)
      : joinPath(this.plugin.settings.notesFolder, 'Inbox'));
    if (this.closed || this.plugin.lock?.isLocked()) return;
    await this.plugin.repository.moveDocument(file, target, removal, !owner && !origin);
    delete this.plugin.settings.nativeTrashOrigins[file.path];
    await this.plugin.saveSettings();
    this.resetShortcut();
    this.selectedGroupPath = target;
    this.sheetPage = 0;
    this.mobilePane = 'sheets';
    await this.plugin.openFile(file, undefined, 'preview');
    await this.refresh(owner ?? undefined, file.path);
  }

  private documentForNote(note: SheetRecord): LibraryDocumentRecord {
    return {
      id: note.id,
      title: note.title,
      excerpt: note.excerpt,
      file: note.file,
      groupPath: note.groupPath,
      documentType: 'markdown',
      order: note.order,
      words: note.words,
      sheet: note,
    };
  }

  private addNotesTrashMenuItems(menu: Menu | PhoneMenu, document: LibraryDocumentRecord): void {
    if (isWithinPath(document.file.path, this.plugin.notesRepository.trashPath)) {
      menu.addItem((item) => item
        .setTitle(this.plugin.t('恢复到收件箱', 'Restore to Inbox'))
        .setIcon('f7-rotate-ccw')
        .onClick(() => void this.restoreNotesTrashDocument(document)));
      menu.addItem((item) => item
        .setTitle(this.plugin.t('删除…', 'Delete…'))
        .setIcon('f7-trash')
        .onClick(() => void this.trashLibraryDocument(document)));
      return;
    }
    menu.addItem((item) => item
      .setTitle(this.plugin.t('移动到废纸篓', 'Move to Trash'))
      .setIcon('f7-trash-2')
      .onClick(() => void this.moveLibraryDocumentToNotesTrash(document)));
  }

  private async openNotesTrash(): Promise<void> {
    await this.run(async () => {
      const token = this.renderToken;
      await this.plugin.repository.ensureFolder(this.plugin.notesRepository.trashPath);
      if (this.closed || token !== this.renderToken) return;
      this.resetShortcut();
      this.selectedGroupPath = this.plugin.notesRepository.trashPath;
      this.sheetPage = 0;
      this.mobilePane = 'sheets';
      await this.browseFolder();
    });
  }

  /**
   * The one row action that did NOT throw on a project sheet, which is what
   * made it the dangerous one: it would rename a chapter into `Ulysses/Trash`
   * with no origin stamp, and `restoreNotesTrashDocument` hardcodes
   * `Notes/Inbox`, so the chapter could never go back to its book — under a
   * confirmation that promises it can. A project sheet goes to ITS OWN trash,
   * through the repository that stamps the origin the restore needs.
   */
  private async moveLibraryDocumentToNotesTrash(document: LibraryDocumentRecord): Promise<void> {
    const removal = new RemovalPlan([document.file]);
    const originalPath = document.file.path;
    const owner = this.plugin.repository.findProjectRoot(document.file);
    const trashPath = owner
      ? joinPath(owner, 'Extras', 'Trash')
      : this.plugin.notesRepository.trashPath;
    const confirmed = await promptForConfirmation(
      this.app,
      this.plugin.t('移动到废纸篓？', 'Move to trash?'),
      this.plugin.t('稍后可从废纸篓恢复。', 'You can restore it from Trash.'),
      this.plugin.t('移动到废纸篓', 'Move to Trash'),
      (zh, en) => this.plugin.t(zh, en),
    );
    if (!confirmed) return;
    await this.run(async () => {
      removal.check(this.app, document.file);
      if (this.closed || this.plugin.lock?.isLocked() || owner !== this.plugin.repository.findProjectRoot(document.file)) return;
      if (document.documentType !== 'markdown') {
        if (!owner && trashPath !== this.plugin.notesRepository.trashPath) return;
        await this.plugin.moveNativeToTrash(document.file, removal);
      } else if (owner) {
        await this.plugin.repository.moveSheetToTrash(document.file, owner);
      } else {
        if (trashPath !== this.plugin.notesRepository.trashPath) return;
        await this.plugin.repository.moveDocument(document.file, trashPath, removal, true);
      }
      await this.refreshAfterRemoval(document.file, originalPath);
    });
  }

  private async refreshAfterRemoval(file: TFile, originalPath: string): Promise<void> {
    // Rename events can have updated the selected path while the move awaited I/O.
    if (this.activeSheetPath !== originalPath && this.activeSheetPath !== file.path) return this.refresh();
    this.activeSheetPath = null;
    await this.browseFolder();
  }

  private async restoreNotesTrashDocument(document: LibraryDocumentRecord): Promise<void> {
    const notesRoot = this.plugin.settings.notesFolder;
    const inboxPath = joinPath(notesRoot, 'Inbox');
    const targetPath = this.app.vault.getAbstractFileByPath(inboxPath) instanceof TFolder
      ? inboxPath
      : notesRoot;
    await this.run(async () => {
      if (!isWithinPath(document.file.path, this.plugin.notesRepository.trashPath)) return;
      await this.plugin.repository.moveDocument(document.file, targetPath, new RemovalPlan([document.file]), true);
      this.resetShortcut();
      this.selectedGroupPath = targetPath;
      this.sheetPage = 0;
      this.mobilePane = 'sheets';
      await this.plugin.openFile(document.file, undefined, 'preview');
      await this.refresh(undefined, document.file.path);
    });
  }

  private validTrash(path: string): boolean {
    return safeRoots(this.plugin.settings) && libraryTrash(this.plugin.settings) === path
      && this.plugin.notesRepository.trashPath === path && !this.closed && !this.plugin.lock?.isLocked();
  }

  private async confirmHostRemoval(
    plan: RemovalPlan,
    action: { kind: 'empty' } | { kind: 'item'; heading: string; target: string },
    review?: TrashReview,
  ): Promise<string | null> {
    const t = (zh: string, en: string) => this.plugin.t(zh, en);
    const epoch = this.plugin.privacyEpoch;
    const destination = plan.captureDestination(this.app);
    if (!destination) {
      new Notice(t('无法确认删除方式。请在 Obsidian 中检查删除设置。', 'Could not determine where files will go. Check deletion settings in Obsidian.'));
      return null;
    }
    const valid = () => !this.closed && !this.plugin.lock?.isLocked() && epoch === this.plugin.privacyEpoch
      && (!review || review.valid());
    const details: string[] = [];
    try {
      if (review) await review.verify();
      await plan.captureContents(this.app,valid);
      if (review) {
        const empty = action.kind === 'empty';
        details.push(review.target);
        if (empty) details.push(plan.summary(t));
        const title = empty ? t('核对废纸篓', 'Review Trash') : t('核对文件', 'Check File');
        const message = empty
          ? t('清空废纸篓时，列表中未显示的文件也会一并移除。',
            'Emptying Trash removes all files, even those not shown in the list.')
          : t('请确认这是你要删除的文件。', 'Is this the file you want to delete?');
        if (!valid() || !await promptForConfirmation(this.app,
          title, [...details, '', message].join('\n'),
          t('继续', 'Continue'), t, 'primary') || !valid()) return null;
        await review.verify();
        await plan.captureContents(this.app, valid);
      }
    } catch {
      if (valid()) new Notice(t('无法核对文件，已停止删除。请稍后重试。','Could not verify the files. Deletion stopped. Try again later.'));
      return null;
    }
    if (!valid()) return null;
    const heading = action.kind === 'empty' ? t('清倒废纸篓？', 'Empty Trash?') : action.heading;
    const copy = trashCopy(destination, action.kind === 'empty' ? 'empty' : 'delete', t);
    if (!review && action.kind !== 'empty') details.push(action.target);
    details.push(copy.message);
    if (!await promptForConfirmation(this.app, heading, details.join('\n'), copy.button, t)) return null;
    if (!valid()) return null;
    if (!plan.captureDestination(this.app)) {
      new Notice(t('删除设置已更改，请重新确认。', 'Deletion settings changed. Please confirm again.'));
      return null;
    }
    return copy.done;
  }

  private async emptyNotesTrash(): Promise<void> {
    const trashPath = this.plugin.notesRepository.trashPath;
    const trash = this.app.vault.getAbstractFileByPath(trashPath);
    const epoch = this.plugin.privacyEpoch;
    if (trash instanceof TFolder && !this.notesTrashHasFiles()) {
      new Notice(this.plugin.t('废纸篓已空。', 'Trash is empty.'));
      return;
    }
    const removal = new RemovalPlan(this.notesTrashEntries());
    const review = this.plugin.canEmptyLibraryTrash() ? undefined : this.plugin.reviewLibraryTrash(removal);
    const safe = () => this.validTrash(trashPath) && epoch === this.plugin.privacyEpoch
      && trash instanceof TFolder && this.app.vault.getAbstractFileByPath(trashPath) === trash
      && (review ? review.valid() : this.plugin.canEmptyLibraryTrash());
    if (!safe()) {
      new Notice(this.plugin.t('无法确认废纸篓的位置。请在 Obsidian 中核对，未删除任何内容。','Ulixes could not verify this trash folder. Nothing was deleted. Check the folder in Obsidian.'));
      return;
    }
    const confirmed = await this.confirmHostRemoval(removal, { kind: 'empty' }, review);
    if (!confirmed || !safe()) return;
    await this.run(async () => {
      if (this.activeSheetPath && isWithinPath(this.activeSheetPath, trashPath)) {
        this.activeSheetPath = null;
      }
      await removal.checkEditors(this.app);
      removal.checkRoots(this.app, this.notesTrashEntries());
      let countStarted = false;
      const count = await removal.removeConfirmedFiles(this.app, async () => {
        if (review) await (countStarted ? review.afterFile() : review.verify());
        else await this.plugin.verifySettingsCurrent?.();
        if (!countStarted) removal.checkRoots(this.app, this.notesTrashEntries());
        countStarted = true;
      }, safe);
      new Notice(count ? confirmed : this.plugin.t('废纸篓已空。','Trash is empty.'));
      await this.refresh();
    });
  }

  // Empty Trash removes confirmed files only. An empty directory left
  // behind to protect late sync arrivals must not enable another deletion.
  private notesTrashHasFiles(): boolean {
    const trash = this.app.vault.getAbstractFileByPath(this.plugin.notesRepository.trashPath);
    if (!(trash instanceof TFolder)) return false;
    const pending = [trash];
    while (pending.length) {
      for (const entry of pending.pop()!.children) {
        if (entry instanceof TFile) return true;
        if (entry instanceof TFolder) pending.push(entry);
      }
    }
    return false;
  }

  private notesTrashEntries(): TAbstractFile[] {
    const trash = this.app.vault.getAbstractFileByPath(this.plugin.notesRepository.trashPath);
    return trash instanceof TFolder ? [...trash.children] : [];
  }

  private async trashExternalFolder(group: GroupRecord): Promise<void> {
    const folder = this.app.vault.getAbstractFileByPath(group.path);
    if (!(folder instanceof TFolder)) {
      new Notice(this.plugin.t('其他文件夹已不存在。', 'The folder no longer exists.'));
      return;
    }
    const root = this.plugin.notesRepository.externalRootFor(group.path);
    const epoch = this.plugin.privacyEpoch;
    const trash = this.plugin.notesRepository.trashPath;
    const safe = () => !!root && !isWithinPath(group.path, trash) && root.path === group.projectRoot && folder.path === group.path
      && this.plugin.notesRepository.externalRootFor(group.path) === root
      && this.validTrash(trash) && this.plugin.privacyEpoch === epoch;
    if (!root || !safe()) return;
    const plan = new RemovalPlan([folder]);
    const t = (zh: string, en: string) => this.plugin.t(zh, en);
    const confirmed = await promptForConfirmation(this.app,
      t(`将“${folder.name}”移到废纸篓？`, `Move “${folder.name}” to Trash?`),
      t('其中的文件和子文件夹将一同移入 Ulixes 废纸篓。', 'Files and subfolders will move with it to Ulixes Trash.'),
      t('移动到废纸篓', 'Move to Trash'), t);
    if (!confirmed || !safe()) return;
    await this.run(async () => {
      await this.plugin.verifySettingsCurrent?.();
      if (!safe()) return;
      await plan.checkEditors(this.app);
      if (!safe()) return;
      plan.check(this.app, folder);
      await this.plugin.notesRepository.moveGroupToTrash(group.path, root.path, safe);
      if (this.selectedGroupPath && isWithinPath(this.selectedGroupPath, group.path)) {
        this.selectedGroupPath = this.plugin.settings.notesFolder;
        this.resetShortcut();
      }
      if (this.activeSheetPath && isWithinPath(this.activeSheetPath, group.path)) this.activeSheetPath = null;
      this.collapsedGroupPaths.delete(group.path);
      this.saveFolds();
      await this.refresh();
    });
  }

  private async trashLibraryDocument(document: LibraryDocumentRecord): Promise<void> {
    const removal = new RemovalPlan([document.file]);
    const trash = this.plugin.notesRepository.trashPath;
    const epoch = this.plugin.privacyEpoch;
    const originalPath = document.file.path;
    if (!isWithinPath(originalPath, trash)) return;
    const review = this.plugin.canEmptyLibraryTrash() ? undefined : this.plugin.reviewLibraryTrash(removal, document.file);
    const safe = () => this.validTrash(trash) && this.plugin.privacyEpoch === epoch && document.file.path === originalPath
      && (review ? review.valid() : this.plugin.canEmptyLibraryTrash());
    if (!safe()) {
      new Notice(this.plugin.t('无法确认废纸篓的位置。请在 Obsidian 中核对此文件。','Ulixes could not verify this trash folder. Check the file in Obsidian.'));
      return;
    }
    const confirmed = await this.confirmHostRemoval(removal, {
      kind: 'item', heading: this.plugin.t('删除此文件？', 'Delete file?'), target: document.file.name,
    }, review);
    if (!confirmed || !safe()) return;
    // Cancel any repository scan that started before this delete. Its TFile
    // references may be mutated in place by Obsidian's trash operation.
    this.renderToken += 1;
    const visibleIndex = this.currentVisibleDocuments.findIndex((candidate) => (
      candidate.id === document.id || candidate.file.path === originalPath
    ));
    const sheetContent = this.sheetContentRoot();
    const rows = Array.from(sheetContent.querySelectorAll<HTMLElement>('.ms-document-row'));
    const rowIndex = rows.findIndex((row) => row.dataset.sheetPath === originalPath);
    const fallbackPath = visibleIndex >= 0
      ? this.currentVisibleDocuments[visibleIndex + 1]?.file.path
        ?? this.currentVisibleDocuments[visibleIndex - 1]?.file.path
      : rowIndex >= 0
        ? rows[rowIndex + 1]?.dataset.sheetPath ?? rows[rowIndex - 1]?.dataset.sheetPath
        : undefined;
    const activeFile = typeof this.app.workspace.getActiveFile === 'function'
      ? this.app.workspace.getActiveFile()
      : null;
    const wasActive = this.activeSheetPath === originalPath || activeFile?.path === originalPath;
    const row = rowIndex >= 0 ? rows[rowIndex] : null;
    row?.addClass('is-pending');
    row?.setAttribute('aria-busy', 'true');
    this.locallyRemovedPaths.add(originalPath);
    this.locallyRemovedDocumentIds.add(document.id);
    await this.run(async () => {
      try {
        if (document.documentType !== 'markdown') await this.plugin.closeNativeForDeletion(document.file, removal);
        await removal.checkEditors(this.app);
        if (review) await review.verify();
        else await this.plugin.verifySettingsCurrent?.();
        if (!safe()) throw new Error('删除已停止。');
        await removal.moveToHostTrash(this.app, document.file, true, safe);
      } catch (error) {
        this.locallyRemovedPaths.delete(originalPath);
        this.locallyRemovedDocumentIds.delete(document.id);
        row?.removeClass('is-pending');
        row?.removeAttribute('aria-busy');
        throw error;
      }
      if (this.activeSheetPath === originalPath) this.activeSheetPath = null;
      if (this.currentSheetRerender) this.currentSheetRerender();
      else this.removeVisibleDocument(originalPath);
      if (wasActive && fallbackPath) {
        const fallback = this.app.vault.getAbstractFileByPath(fallbackPath);
        if (fallback instanceof TFile) await this.plugin.openFile(fallback, undefined, 'preview');
      } else if (wasActive && !Platform.isMobile && !this.isPhoneLayout() && this.plugin.clearFolderEditor) {
        await this.plugin.clearFolderEditor();
      } else if (wasActive) {
        await this.app.workspace.getLeaf(false).setViewState({ type: 'empty', active: true });
      }
    });
  }

  private renderEmptyList(list: HTMLElement): void {
    list.createEl('p', { text: this.emptyListMessage(), cls: 'ms-list-empty' });
    if (list.childElementCount === 1) list.dataset.msEmpty = '';
  }

  private removeVisibleDocument(path: string): void {
    const sheetContent = this.sheetContentRoot();
    const row = Array.from(sheetContent.querySelectorAll<HTMLElement>('.ms-document-row'))
      .find((candidate) => candidate.dataset.sheetPath === path);
    const group = row?.parentElement;
    const target = group?.classList.contains('ms-phone-sheet-group') && group.childElementCount === 2
      ? group : row;
    const previous = target?.previousElementSibling;
    target?.remove();
    syncSheetDivider(previous);
    const remaining = sheetContent.querySelectorAll('.ms-document-row').length;
    const countLabel = sheetContent.querySelector<HTMLElement>('[data-ms-sheet-count]');
    if (countLabel) {
      const name = countLabel.dataset.msSheetName ?? '';
      countLabel.dataset.msSheetCount = String(remaining);
      countLabel.setAttribute('aria-label', `${name} · ${remaining}`);
      countLabel.setText(name);
    }
    const list = sheetContent.querySelector<HTMLElement>('.ms-sheet-list');
    if (list && remaining === 0 && !list.querySelector('.ms-list-empty')) {
      this.renderEmptyList(list);
    }
  }

  private reconcileLocallyRemovedPaths(documents: LibraryDocumentRecord[]): void {
    if (!this.locallyRemovedPaths.size && !this.locallyRemovedDocumentIds.size) return;
    const livePaths = new Set(documents.map((document) => document.file.path));
    const liveIds = new Set(documents.map((document) => document.id));
    for (const path of this.locallyRemovedPaths) {
      if (!livePaths.has(path)) this.locallyRemovedPaths.delete(path);
    }
    for (const id of this.locallyRemovedDocumentIds) {
      if (!liveIds.has(id)) this.locallyRemovedDocumentIds.delete(id);
    }
  }

  private async createNoteGroup(parentPath?: string): Promise<void> {
    const root = this.plugin.settings.notesFolder;
    const externalRoots = this.plugin.notesRepository.listExternalRoots();
    const selectedParent = !this.notesRecentOnly && this.selectedGroupPath
      && (isWithinPath(this.selectedGroupPath, root)
        || externalRoots.some((externalRoot) => isWithinPath(this.selectedGroupPath!, externalRoot.path)))
      ? this.selectedGroupPath
      : root;
    const folder = await this.plugin.createNoteGroupFromUi(parentPath ?? selectedParent);
    if (!folder) return;
    this.resetShortcut();
    this.revealLocation(filterLocation(null, parentPath ?? selectedParent, root));
    this.selectedGroupPath = folder.path;
    await this.refresh();
  }

  /** Where a new sheet goes when nothing names a group: the Inbox. */
  private notesInboxFolder(): string {
    const root = this.plugin.settings.notesFolder;
    const inbox = joinPath(root, 'Inbox');
    return this.app.vault.getAbstractFileByPath(inbox) instanceof TFolder ? inbox : root;
  }

  /**
   * The rule: creating a sheet, base or canvas from the library page defaults
   * to Inbox; creating inside a group puts it in that group.
   *
   * The old test was `isWithinPath(selectedGroupPath, root)`, and isWithinPath
   * is INCLUSIVE — so "the Notes root is selected" counted as "a group is
   * selected" and the sheet landed loose in the root instead of the Inbox.
   * That is the state All and Favorites both leave behind (each sets
   * `selectedGroupPath = root`), and the state of a cold start, so the common
   * case was the broken one. A root is not a group.
   *
   * The Trash is excluded for the same reason it is not offered a create
   * button: with a notesFolder whose parent differs from the Projects parent,
   * `trashPath` sits INSIDE the Notes root and passed the containment test.
   */
  private noteCreationFolder(): string {
    const root = this.plugin.settings.notesFolder;
    const selected = this.selectedGroupPath;
    if (this.notesRecentOnly || !selected) return this.notesInboxFolder();
    if (isWithinPath(selected, this.plugin.notesRepository.trashPath)) {
      return this.notesInboxFolder();
    }
    const insideNotes = isWithinPath(selected, root) && selected !== joinPath(root);
    const insideExternal = this.plugin.notesRepository.listExternalRoots()
      .some((externalRoot) => isWithinPath(selected, externalRoot.path));
    return insideNotes || insideExternal ? selected : this.notesInboxFolder();
  }

  private notesLibraryRootFor(path: string): string {
    const root = this.plugin.settings.notesFolder;
    if (isWithinPath(path, root)) return root;
    return this.plugin.notesRepository.listExternalRoots()
      .find((externalRoot) => isWithinPath(path, externalRoot.path))?.path ?? root;
  }

  private revealActiveRow(list: HTMLElement): void {
    if (this.revealFrame !== null) window.cancelAnimationFrame(this.revealFrame);
    const path = this.activeSheetPath;
    this.revealFrame = window.requestAnimationFrame(() => {
      this.revealFrame = null;
      if (this.closed || !list.isConnected || this.activeSheetPath !== path) return;
      if (path) this.ensureSheetRow(list, path);
      const activeRow = this.rowIndexes.get(list)?.selected ?? list.querySelector<HTMLElement>('.ms-sheet-row.is-active');
      if (activeRow && list.contains(activeRow)) activeRow.scrollIntoView({ block: 'nearest' });
    });
  }

  private renderProjectHeader(container: HTMLElement, project: ProjectRecord | null, frame = container): void {
    const header = container.createDiv({ cls: 'ms-library-header' });
    if (project && !project.archived) this.bindFilterDrop(header, project.rootPath, project.rootPath);
    const identity = header.createDiv({ cls: 'ms-project-identity' });
    const titleWrap = identity.createDiv({ cls: 'ms-project-title' });
    titleWrap.createEl('h2', { text: project?.name ?? this.plugin.t('项目', 'Project') });
    if (project?.archived) {
      // Ulysses states the two conditions on their own lines, each with its own
      // icon, rather than joining them with a separator.
      const status = titleWrap.createDiv({ cls: 'ms-project-archive-status' });
      const archived = status.createDiv({ cls: 'ms-project-archive-line' });
      setIcon(archived.createSpan(), 'f7-lock');
      archived.createSpan({ text: this.plugin.t('已归档', 'Archived') });
      const readOnly = status.createDiv({ cls: 'ms-project-archive-line' });
      setIcon(readOnly.createSpan(), 'f7-pencil-off');
      readOnly.createSpan({ text: this.plugin.t('只读', 'Read-Only') });
    }

    if (project && this.isPhoneLayout()) {
      // Fixed controls are siblings of the page, never descendants of an
      // animated containing block. A transform must not change their origin.
      const tools = frame.createDiv({cls:'ms-phone-library-tools'});
      if (project.archived) tools.addClass('ms-single-tool');
      if (!project.archived) {
        tools.append(this.iconButton('f7-folder-plus', this.plugin.t('新建', 'New'),
          event => this.showAddMenu(event.currentTarget as HTMLElement, project)));
      }
      tools.append(this.iconButton('ellipsis', this.plugin.t('项目菜单', 'Project menu'),
        event => this.showProjectMenu(event.currentTarget as HTMLButtonElement, project)));
      return;
    }
    const actions = header.createDiv({ cls: 'ms-header-actions' });
    if (project) {
      // Desktop keeps the read-only actions available in archived projects.
      const statistics = this.iconButton(
        'odyssey-statistics',
        this.plugin.t('项目统计', 'Project statistics'),
        (event) => void this.showProjectStatistics(event.currentTarget as HTMLButtonElement, project),
      );
      statistics.addClass('ms-project-statistics-button');
      actions.append(statistics);

      actions.append(this.iconButton('odyssey-export', this.plugin.t('导出 Markdown', 'Export Markdown'),
        () => void this.run(() => this.plugin.exportMarkdown({project: project.rootPath}))));

      actions.append(this.menuButton(this.plugin.t('项目菜单', 'Project menu'), (button) => this.showProjectMenu(button, project)));
    }
  }

  private async showProjectStatistics(
    anchor: HTMLButtonElement,
    project: ProjectRecord,
  ): Promise<void> {
    const request = ++this.statsRequest;
    this.dismissStatistics?.();
    const current = () => !this.closed && anchor.isConnected && request === this.statsRequest && !this.plugin.lock?.isLocked();
    let aggregate;
    try {
      aggregate = await this.plugin.repository.projectStatistics(project.rootPath, current);
    } catch {
      if (current()) {
        new Notice(this.plugin.t('部分文稿暂时无法读取，请稍后重试。', 'Some sheets could not be read. Please try again.'));
      }
      return;
    }
    if (!aggregate || !current()) return;
    const owner = anchor.ownerDocument ?? this.owner;
    const win = owner.defaultView ?? window;
    const popover = owner.body.createDiv({ cls: 'ms-project-statistics-popover' });
    const heading = popover.createDiv({ cls: 'ms-project-statistics-heading' });
    heading.createEl('strong', { text: project.name });
    const close = heading.createEl('button', {
      cls: 'clickable-icon',
      attr: { type: 'button', 'aria-label': this.plugin.t('关闭', 'Close') },
    });
    setIcon(close, 'odyssey-close');
    const rows: Array<[string, string]> = [
      [this.plugin.t('文稿', 'Sheets'), formatCount(aggregate.count)],
      [this.plugin.t('字符', 'Characters'), formatCount(aggregate.characters)],
      [this.plugin.t('不含空格', 'Without Spaces'), formatCount(aggregate.charactersWithoutSpaces)],
      [this.plugin.t('字数', 'Words'), formatCount(aggregate.words)],
      [this.plugin.t('句子', 'Sentences'), formatCount(aggregate.sentences)],
      [this.plugin.t('段落', 'Paragraphs'), formatCount(aggregate.paragraphs)],
      [this.plugin.t('页数', 'Pages'), formatStatisticDecimal(aggregate.pages)],
      [this.plugin.t('慢速', 'Slow'), formatReadingDuration(aggregate.slowSeconds, (zh, en) => this.plugin.t(zh, en))],
      [this.plugin.t('平均', 'Average'), formatReadingDuration(aggregate.averageSeconds, (zh, en) => this.plugin.t(zh, en))],
      [this.plugin.t('快速', 'Fast'), formatReadingDuration(aggregate.fastSeconds, (zh, en) => this.plugin.t(zh, en))],
      [this.plugin.t('朗读', 'Aloud'), formatReadingDuration(aggregate.aloudSeconds, (zh, en) => this.plugin.t(zh, en))],
    ];
    rows.forEach(([label, value], index) => {
      const row = popover.createDiv({ cls: `ms-project-statistics-row${index === 7 ? ' is-reading-start' : index === 1 || index === 3 ? ' is-block-start' : ''}` });
      row.createSpan({ text: label });
      row.createEl('strong', { text: value });
    });
    if (!this.isPhoneLayout()) {
      const rect = anchor.getBoundingClientRect();
      const box = popover.getBoundingClientRect();
      popover.style.left = `${Math.max(12, Math.min(win.innerWidth - box.width - 12, rect.left - 36))}px`;
      popover.style.top = `${Math.max(12, Math.min(win.innerHeight - box.height - 12, rect.bottom + 10))}px`;
    }
    const dismiss = (event?: Event) => {
      if (event && domType(event.target, Node) && popover.contains(event.target)) return;
      popover.remove();
      this.dismissStatistics = null;
      owner.removeEventListener('pointerdown', dismiss, true);
      owner.removeEventListener('keydown', onKeydown, true);
    };
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss();
    };
    close.addEventListener('click', () => dismiss());
    this.dismissStatistics = dismiss;
    owner.addEventListener('pointerdown', dismiss, true);
    owner.addEventListener('keydown', onKeydown, true);
  }

  private renderMissingProject(container: HTMLElement): void {
    const empty = container.createDiv({ cls: 'ms-empty-state' });
    empty.createDiv({ text: this.plugin.t('找不到此项目。', 'Project not found.'), cls: 'ms-empty-title' });
    empty.createEl('p', {
      text: this.plugin.t(
        '正在返回文库…',
        'Returning to the library…',
      ),
    });
    // Restoring an archived Project moves its folder, so the open Project view
    // is left pointing at a path that no longer exists. Without a way out this
    // state could only be escaped by restarting Obsidian, so leave it
    // automatically — and still offer a button in case the return fails.
    const back = empty.createEl('button', {
      cls: 'ms-empty-action',
      text: this.plugin.t('返回文库', 'Back to Library'),
    });
    back.addEventListener('click', () => void this.plugin.openNotesFromLibrary());
    if (this.returningFromMissingProject) return;
    this.returningFromMissingProject = true;
    window.setTimeout(() => {
      void this.plugin.openNotesFromLibrary().finally(() => {
        this.returningFromMissingProject = false;
      });
    }, 400);
  }

  private clearKeywordFilter(): void {
    this.keywordFilter = null;
    this.keywordStripVisible = false;
  }

  private cancelSearchTimer(): void {
    if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
    this.searchTimer = null;
  }

  private toggleSheetSearch(): void {
    this.cancelSearchTimer();
    this.searchVisible = !this.searchVisible;
    this.restoreSearchFocus = this.searchVisible;
    if (this.searchVisible) {
      this.rerenderCurrentSheets();
      return;
    }
    this.restoreGroupSearch();
    this.searchTerm = '';
    this.sheetPage = 0;
    this.clearKeywordFilter();
    void this.refresh();
  }

  private renderSearchAndFilters(
    container: HTMLElement,
    onChange: () => void,
    sourceDocuments: LibraryDocumentRecord[],
  ): void {
    const controls = container.createDiv({ cls: 'ms-library-controls' });
    const searchWrap = controls.createDiv({ cls: 'ms-library-search' });
    const scopeLabels = filterScopeLabels((zh,en) => this.plugin.t(zh,en));
    const scopeButton = searchWrap.createEl('button', {
      cls: 'ms-library-search-scope',
      attr: {
        type: 'button',
        'aria-label': this.plugin.t('选择搜索范围', 'Choose search scope'),
      },
    });
    scopeButton.createSpan({ text: scopeLabels[this.searchScope] });
    const scopeChevron = scopeButton.createSpan({ cls: 'ms-library-search-scope-chevron' });
    setIcon(scopeChevron, 'f7-chevron-down');
    scopeButton.addEventListener('click', (event) => {
      event.preventDefault();
      this.showSearchScopeMenu(scopeButton, onChange);
    });
    const search = searchWrap.createEl('input', {
      type: 'search',
      placeholder: this.plugin.t('搜索', 'Search'),
      attr: { 'aria-label': this.plugin.t('搜索文稿', 'Search Sheets') },
    });
    search.title = this.plugin.t('空格组合，双引号匹配短语，-排除，#标签，标题:词，路径:词，状态:未完成',
      'Combine words, "exact phrase", -exclude, #tag, title:word, path:folder, is:unfinished');
    search.value = this.searchTerm;
    if (this.restoreSearchFocus) {
      this.searchFocusFrame = window.requestAnimationFrame(() => {
        this.searchFocusFrame = null;
        if (this.closed || !search.isConnected) return;
        if (!this.restoreSearchFocus || !this.searchVisible) return;
        search.focus({ preventScroll: true });
        search.setSelectionRange(search.value.length, search.value.length);
      });
    }
    let composing = false;
    const update = () => {
      if (composing || !search.isConnected) return;
      this.searchTerm = search.value;
      this.sheetPage = 0;
      this.restoreSearchFocus = true;
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => {
        this.searchTimer = null;
        /* Armed here rather than in the commit, which is re-entered on every
           keystroke: the debounce is already what decides that a result set is
           worth showing, so it is the honest place to say "fade this one". */
        this.pendingListCrossfade = 'search';
        onChange();
      }, 160);
    };
    search.addEventListener('compositionstart', () => {
      composing = true;
      this.cancelSearchTimer();
    });
    search.addEventListener('compositionend', () => { composing = false; update(); });
    search.addEventListener('input', (event) => {
      if (!(event as InputEvent | undefined)?.isComposing) update();
    });
    search.addEventListener('blur', () => { this.restoreSearchFocus = false; });
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || isCompositionKey(event) || composing || !this.searchVisible) return;
      event.preventDefault();
      event.stopPropagation();
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      this.searchTimer = null;
      this.searchVisible = false;
      this.restoreSearchFocus = false;
      this.searchTerm = '';
      this.sheetPage = 0;
      this.clearKeywordFilter();
      if (this.expandedSearchFrom) {
        this.restoreGroupSearch();
        void this.refresh();
        return;
      }
      this.rerenderCurrentSheets();
      this.sheetContentRoot().querySelector<HTMLButtonElement>('.ms-sheet-filter-toggle')?.focus({ preventScroll: true });
    });
    // Obsidian always supplies the browser DOM. Keeping the guard lets the
    // repository's logic-only debounce test exercise the search input without
    // constructing an unrelated document implementation.
    if (typeof document !== 'undefined') {
      const filterButton = this.iconButton(
        'f7-tag',
        this.plugin.t('按关键字筛选', 'Filter by keyword'),
        (event) => {
          event.preventDefault();
          this.keywordStripVisible = !this.keywordStripVisible;
          if (!this.keywordStripVisible) this.keywordFilter = null;
          void this.refresh();
        },
      );
      filterButton.addClass('ms-library-filter-button');
      if (this.keywordFilter || this.keywordStripVisible) {
        filterButton.addClass('is-active');
        // Ulysses fills the tag while it is engaged and outlines it otherwise.
        setIcon(filterButton, 'f7-tag-fill');
      }
      if (this.keywordFilter) {
        filterButton.setAttribute(
          'aria-label',
          this.plugin.t(`关键字：${this.keywordFilter}`, `Keyword: ${this.keywordFilter}`),
        );
      }
      controls.append(filterButton);
    }
    if (this.keywordStripVisible) {
      const byName = new Map<string, string>();
      for (const tag of sourceDocuments.flatMap((document) => document.sheet?.keywords ?? [])) {
        if (tag && !byName.has(tag.toLocaleLowerCase())) byName.set(tag.toLocaleLowerCase(), tag);
      }
      const keywords = [...byName.values()].sort((a, b) => a.localeCompare(b));
      const strip = container.createDiv({ cls: 'ms-keyword-strip' });
      if (this.keywordFilter && !byName.has(this.keywordFilter.toLocaleLowerCase())) {
        const clear = strip.createEl('button', {
          cls: 'ms-keyword-chip is-active ms-clear-keyword',
          text: '#' + this.keywordFilter + ' ×',
          attr: { type: 'button', 'aria-label': this.plugin.t('移除关键字筛选', 'Clear keyword filter') },
        });
        clear.addEventListener('click', () => {
          this.keywordFilter = null;
          this.sheetPage = 0;
          onChange();
        });
      }
      if (keywords.length === 0) {
        strip.createSpan({
          cls: 'ms-keyword-chip',
          text: this.plugin.t('没有关键字', 'No keywords'),
        });
      }
      for (const keyword of keywords) {
        const active = this.keywordFilter?.toLocaleLowerCase() === keyword.toLocaleLowerCase();
        const chip = strip.createEl('button', {
          cls: `ms-keyword-chip${active ? ' is-active' : ''}`,
          text: `#${keyword}`,
          attr: { type: 'button', 'aria-pressed': String(active) },
        });
        chip.addEventListener('click', () => {
          this.keywordFilter = active ? null : keyword;
          this.sheetPage = 0;
          onChange();
        });
      }
    }
  }

  private renderGroups(
    container: HTMLElement,
    groups: Awaited<ReturnType<ManuscriptStudioPlugin['repository']['listGroups']>>,
    project: ProjectRecord,
    rootHasDocuments: boolean,
  ): void {
    const section = container.createEl('section', { cls: 'ms-groups' });
    const nav = section.createEl('nav');
    const extrasPath = joinPath(project.rootPath, 'Extras');
    const extrasRoot = groups.find((group) => group.path === extrasPath);
    const extrasGroups = groups.filter((group) => group.path !== extrasPath && isWithinPath(group.path, extrasPath));
    const mainGroups = groups.filter((group) => (
      group.path !== project.rootPath
      && !isWithinPath(group.path, extrasPath)
    ));

    // Clip the whole visible run like Library. Active and hidden rows cannot change its silhouette.
    const phone = this.isPhoneLayout();
    const main = phone ? nav.createDiv({cls: 'ms-structure-section-content ms-project-card'}) : nav;
    if (rootHasDocuments) {
      const root = groups.find((group) => group.path === project.rootPath);
      if (root) this.renderGroupRow(main, root, project, 0, false, this.plugin.t('未分类', 'Unfiled'), 'inbox');
    }

    const byGroup = this.filtersByGroup(project.rootPath);
    this.renderProjectTree(main, mainGroups, project, 1, 'main', byGroup);
    this.renderFilters(main,byGroup.get(project.rootPath) ?? [],0,false,!!project.archived);

    if (phone && !main.childElementCount) {
      if (project.archived) main.remove();
      else {
        const create = main.createEl('button', {cls:'ms-project-first-group', attr:{type:'button'},
          text:this.plugin.t('新建组', 'New Group')});
        create.addEventListener('click', () => void this.run(() => this.createGroup(project, project.rootPath)));
      }
    }

    nav.toggleClass('is-extras-collapsed', this.extrasCollapsed);
    if (extrasRoot) {
      // The Extras caption reads exactly like the main library's section
      // labels: title on the left, menu and collapse controls on the right,
      // revealed on hover — never a leading chevron.
      const extrasHeading = nav.createDiv({
        cls: 'ms-project-structure-label ms-structure-heading is-extras',
        attr: { 'data-zone': 'extras' },
      });
      if (!project.archived) this.bindFilterDrop(extrasHeading, project.rootPath, extrasPath);
      extrasHeading.createSpan({ text: this.plugin.t('附加内容', 'Extras') });
      const extrasActions = extrasHeading.createSpan({ cls: 'ms-structure-heading-actions' });
      if (!project.archived) {
        extrasActions.append(this.sectionMenuButton(this.plugin.t('附加内容菜单', 'Extras menu'), (button) => {
          const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
          this.addGroupItems(menu, project, extrasPath);
          this.showMenu(menu, button);
        }));
      }
      const extrasToggle = extrasActions.createEl('button', {
        cls: 'clickable-icon ms-structure-section-toggle',
        attr: {
          type: 'button',
          'aria-label': this.extrasCollapsed
            ? this.plugin.t('展开附加内容', 'Expand Extras')
            : this.plugin.t('折叠附加内容', 'Collapse Extras'),
          'aria-expanded': String(!this.extrasCollapsed),
        },
      });
      setIcon(extrasToggle, this.extrasCollapsed ? 'f7-chevron-right' : 'f7-chevron-down');
      extrasToggle.addEventListener('click', (event) => {
        event.stopPropagation();
        void this.toggleExtras(extrasToggle, !this.extrasCollapsed);
      });
      if (this.extrasCollapsed) return this.applyCollapsedGroupVisibility(nav);
      const extras = phone ? nav.createDiv({cls: 'ms-structure-section-content ms-project-card'}) : nav;
      const favoritesRow = extras.createDiv({
        cls: `ms-group-row ms-virtual-group is-extras-group${this.projectFavoritesOnly ? ' is-active' : ''}`,
        attr: { style: '--ms-depth:0', 'data-zone': 'extras' },
      });
      favoritesRow.createSpan({ cls: 'ms-group-disclosure-spacer' });
      const favoritesButton = favoritesRow.createEl('button', { cls: 'ms-group-main' });
      const favoritesAppearancePath = joinPath(project.rootPath, 'Extras', '.odyssey-favorites');
      const defaults = { icon: 'star', color: '#6f5bd4' };
      const favoritesAppearance = this.plugin.getVirtualFolderAppearance(favoritesAppearancePath, defaults);
      const favoritesIcon = favoritesButton.createSpan({ cls: 'ms-group-icon' });
      setIcon(favoritesIcon, appearanceIcon(favoritesAppearance.icon ?? 'star'));
      // Route the saved accent through the row. The final stylesheet applies
      // it only while the row is inactive, so the icon remains legible on the
      // blue selected state and host themes cannot replace the user colour.
      if (favoritesAppearance.color) {
        favoritesRow.style.setProperty('--ms-group-accent', favoritesAppearance.color);
        // Back leaves the row active on the phone, without the desktop blue fill.
        if (this.isPhoneLayout()) favoritesIcon.style.setProperty('color', favoritesAppearance.color, 'important');
      }
      favoritesButton.createSpan({ text: this.plugin.t('最爱', 'Favorites') });
      favoritesButton.addEventListener('click', () => {
        this.resetShortcut();
        this.projectFavoritesOnly = true;
        this.filter = 'favorite';
        this.selectedGroupPath = project.rootPath;
        this.sheetPage = 0;
        this.mobilePane = 'sheets';
        void this.run(() => this.browseFolder());
      });
      const editFavoritesAppearance = (): void => {
        this.plugin.openVirtualFolderAppearance(
          favoritesAppearancePath,
          this.plugin.t('最爱', 'Favorites'),
          defaults,
          project.rootPath,
        );
      };
      if (!project.archived) favoritesButton.addEventListener('dblclick', (event) => {
        event.preventDefault();
        editFavoritesAppearance();
      });
      if (!project.archived) this.bindRowMenu(favoritesRow, target => {
        const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
        menu.addItem((item) => item
          .setTitle(this.plugin.t('编辑最爱外观…', 'Edit Favorites Appearance…'))
          .setIcon('f7-pencil')
          .onClick(editFavoritesAppearance));
        this.showMenu(menu, target);
      }, {edit:editFavoritesAppearance});
      if (this.plugin.repository.hasDirectDocuments(extrasPath)) {
        this.renderGroupRow(extras, extrasRoot, project, 0, false, this.plugin.t('未分类', 'Unfiled'), 'archive', 'extras');
      }
      this.renderFilters(extras,byGroup.get(extrasPath) ?? [],0,true,!!project.archived);
      this.renderProjectTree(extras, extrasGroups, project, 2, 'extras', byGroup);
    }
    this.applyCollapsedGroupVisibility(nav);
  }

  private renderProjectTree(
    container: HTMLElement,
    groups: GroupRecord[],
    project: ProjectRecord,
    depthOffset: number,
    zone: 'main' | 'extras',
    byGroup: Map<string, SmartFolder[]>,
  ): void {
    for (const [index, group] of groups.entries()) {
      const filters = byGroup.get(group.path) ?? [];
      const hasChildren = filters.length > 0 || (groups[index + 1]?.depth ?? -1) > group.depth;
      const groupIcon = group.path === joinPath(project.rootPath, 'Extras', 'Trash') ? 'trash-2'
        : group.path === joinPath(project.rootPath, 'Extras', 'Templates') ? 'copy'
        : 'files';
      this.renderGroupRow(
        container,
        group,
        project,
        Math.max(0, group.depth - depthOffset),
        hasChildren,
        this.groupDisplayName(group.path, group.name, project.rootPath),
        groupIcon,
        zone,
      );
      this.renderFilters(container,filters,Math.max(0,group.depth-depthOffset)+1,zone === 'extras',!!project.archived);
    }
  }

  private renderGroupRow(
    container: HTMLElement,
    group: GroupRecord,
    project: ProjectRecord,
    depth: number,
    hasChildren: boolean,
    displayName = group.name,
    defaultIcon = 'f7-folder',
    zone: 'main' | 'extras' = 'main',
  ): void {
    const row = container.createDiv({
      cls: `ms-group-row${!this.smart && group.path === this.selectedGroupPath ? ' is-active' : ''}${zone === 'extras' ? ' is-extras-group' : ''}`,
      attr: {
        style: `--ms-depth:${depth}`,
        'data-zone': zone,
        'data-group-path': group.path,
        'data-group-depth': String(depth),
        'data-has-children': hasChildren ? 'true' : 'false',
      },
    });
    if (!project.archived) this.bindFilterDrop(row, project.rootPath, group.path);
    // groups reorder by drag inside their parent, exactly like the note
    // tree; Extras' fixed rows and archived Projects stay put.
    if (!project.archived && zone === 'main' && group.path !== project.rootPath) {
      this.bindNavigationDrag(row, this.navigationFolderOrderKey(dirname(group.path)), group.path);
    }
    if (hasChildren) {
      const disclosure = row.createEl('button', {
        cls: 'clickable-icon ms-group-disclosure',
        attr: {
          'aria-label': this.collapsedGroupPaths.has(group.path)
            ? this.plugin.t('展开组', 'Expand Group')
            : this.plugin.t('折叠组', 'Collapse Group'),
        },
      });
      setIcon(disclosure, this.collapsedGroupPaths.has(group.path) ? 'f7-chevron-right' : 'f7-chevron-down');
      disclosure.addEventListener('click', (event) => {
        event.stopPropagation();
        if (this.collapsedGroupPaths.has(group.path)) this.collapsedGroupPaths.delete(group.path);
        else this.collapsedGroupPaths.add(group.path);
        this.saveFolds();
        setIcon(disclosure, this.collapsedGroupPaths.has(group.path) ? 'f7-chevron-right' : 'f7-chevron-down');
        disclosure.setAttribute('aria-label', this.collapsedGroupPaths.has(group.path)
          ? this.plugin.t('展开组', 'Expand Group')
          : this.plugin.t('折叠组', 'Collapse Group'));
        const nav = row.closest('nav');
        this.animateGroupCollapse(
          row.closest<HTMLElement>('.ms-structure-section-content, .ms-utility-card')
            ?? (domType(nav, HTMLElement) ? nav : null),
          domType(nav, HTMLElement) ? nav : null,
          disclosure,
          group.path,
          this.collapsedGroupPaths.has(group.path),
        );
      });
    } else {
      row.createSpan({ cls: 'ms-group-disclosure-spacer' });
    }
    const open = row.createEl('button', { cls: 'ms-group-main' });
    const appearance = this.plugin.getFolderAppearance(group.path);
    const icon = open.createSpan({ cls: 'ms-group-icon' });
    setIcon(icon, appearanceIcon(group.path === project.rootPath ? defaultIcon : appearance.icon ?? defaultIcon));
    const isProjectTrash = isWithinPath(group.path,joinPath(project.rootPath, 'Extras', 'Trash'));
    // Trash is fixed by location, but its appearance is user owned. Do not
    // overwrite the colour saved by Edit Appearance with the Project colour.
    const iconColor = appearance.color;
    if (this.isPhoneLayout() && isProjectTrash) {
      icon.style.setProperty('color', iconColor ?? extrasTint, 'important');
    }
    if (iconColor && group.path !== project.rootPath) {
      row.style.setProperty('--ms-group-accent', iconColor);
      // Back restores a plain phone row. Desktop still uses a white glyph
      // against its selected background, and Trash keeps its own fallback.
      if (this.isPhoneLayout() && !isProjectTrash) tintGroupIcon(icon, iconColor);
    }
    open.createSpan({ text: displayName });
    open.addEventListener('click', () => {
      this.resetShortcut();
      this.selectedGroupPath = group.path;
      this.sheetPage = 0;
      this.mobilePane = 'sheets';
      void this.run(() => this.browseFolder());
    });
    if (!project.archived && group.path !== project.rootPath) {
      open.addEventListener('dblclick', (event) => {
        event.preventDefault();
        if (isProjectTrash) this.plugin.openFolderAppearance(group.path);
        else this.plugin.openGroupEditor(group.path, { projectRoot: project.rootPath });
      });
    }
    if (!project.archived) {
      row.setAttribute('data-ms-row-menu', 'group');
      row.append(this.menuButton(
        this.plugin.t(`${displayName}菜单`, `${displayName} menu`),
        (button) => this.showGroupMenu(button, group, project),
      ));
    }
    this.bindRowMenu(row, target => this.showGroupMenu(target,group,project),
      project.archived ? undefined : group.path === project.rootPath ? {} : {
        edit:() => isProjectTrash ? this.plugin.openFolderAppearance(group.path)
          : this.plugin.openGroupEditor(group.path, { projectRoot: project.rootPath }),
      });

  }

  private renderSheets(
    container: HTMLElement,
    sourceDocuments: LibraryDocumentRecord[],
    project: ProjectRecord,
    local = false,
  ): void {
    const section = container.createEl('section', { cls: 'ms-sheets' });
    const heading = section.createDiv({ cls: 'ms-section-heading' });
    /* A Project group's list should offer the same sort the Notes list
       does. It can, and through the same comparator — the "manual" branch of
       compareNotesDocuments already falls back to `left.order - right.order`
       when no drag rank exists for a path, and a Project sheet's `order` IS
       its `writer-order`. So manual here resolves to exactly the repository
       order this list has always shown, and the other modes were never
       path-dependent. One sorter for both libraries rather than a second one. */
    const sortPreference = this.listSortPreference(this.selectedGroupPath ?? project.rootPath);
    const rank = this.manualRanks(this.selectedGroupPath ?? project.rootPath, sortPreference);
    const candidates: LibraryDocumentRecord[] = [];
    const filtered = this.filteredDocuments(sourceDocuments, candidates);
    const collator = this.sheetCollator;
    const visible = this.phoneSearching ? this.phoneSearchOrder(filtered)
      : this.prioritizePins(filtered.sort((left, right) =>
        this.compareNotesDocuments(left, right, sortPreference, collator, rank)), false);
    const shouldRevealActive = this.revealActiveSheet && !!this.activeSheetPath
      && visible.some(document => document.file.path === this.activeSheetPath);
    this.revealActiveSheet = false;
    const selectedFolder = this.selectedGroupPath
      ? this.plugin.app.vault.getAbstractFileByPath(this.selectedGroupPath)
      : null;
    const selectedName = this.smart?.name ?? (this.projectFavoritesOnly
      ? this.plugin.t('最爱', 'Favorites') : this.expandedSearchFrom
      ? this.plugin.t('整个项目', 'Entire Project') : this.selectedGroupPath === project.rootPath
      ? this.plugin.t('收件箱', 'Inbox')
      : selectedFolder ? this.groupDisplayName(selectedFolder.path, selectedFolder.name, project.rootPath) : this.plugin.t('文稿', 'Sheets'));
    const trashPath = joinPath(project.rootPath, 'Extras', 'Trash');
    const templatesPath = joinPath(project.rootPath, 'Extras', 'Templates');
    const selectedPath = this.selectedGroupPath ?? project.rootPath;
    section.dataset.msListKey = [
      'project',
      project.rootPath,
      selectedPath,
      this.smart?.id ?? (this.projectFavoritesOnly ? 'favorites' : 'group'),
      this.expandedSearchFrom ? 'project-wide' : this.phoneSearchOrigin ?? ((this.phoneSearching || (this.searchVisible && this.searchTerm)) ? 'search' : 'browse'),
      this.searchTerm,
      this.filter,
      this.searchTerm ? this.searchScope : '',
      this.keywordFilter ?? '',
    ].join(':');
    const keepRows = this.updateVisibleDocuments(visible, local);
    this.currentSheetRerender = () => this.rerenderProjectSheets(container, sourceDocuments, project);
    const selectedIsTrash = isWithinPath(selectedPath, trashPath);
    const selectedIsTemplates = isWithinPath(selectedPath, templatesPath);
    const headingTitle = heading.createDiv({ cls: 'ms-sheet-heading-title' });
    const structureBack = this.iconButton('f7-chevron-left', this.plugin.t('返回组与附加内容', 'Back to Groups and Extras'), () => {
      this.setStructureCollapsed(false, 'groups');
    });
    structureBack.addClass('ms-mobile-structure-button');
    headingTitle.append(structureBack);
    headingTitle.createSpan({
      text: selectedName,
      attr: {
        'data-ms-sheet-count': String(visible.length),
        'data-ms-sheet-name': selectedName,
        'aria-label': `${selectedName} · ${visible.length}`,
      },
    });
    const headingActions = heading.createDiv({ cls: 'ms-sheet-heading-actions' });
    if (this.isPhoneLayout()) {
      this.renderPhoneListActions(headingActions, selectedIsTrash, project);
    } else {
      if (!selectedIsTrash) {
        headingActions.append(this.sheetSortButton(this.selectedGroupPath ?? project.rootPath));
      }
      headingActions.append(this.sheetFilterButton());
    }
    if (!project.archived && selectedIsTrash && !this.isPhoneLayout()) {
      const emptyButton = this.iconButton(
        'f7-trash-2',
        this.plugin.t('清倒废纸篓', 'Empty Trash'),
        () => void this.emptyTrash(project),
      );
      emptyButton.addClass('ms-sheet-toolbar-action', 'ms-empty-trash-button');
      headingActions.append(emptyButton);
    } else if (!project.archived && !selectedIsTrash && !(this.isPhoneLayout() && (local || this.searchVisible))) {
      const label = selectedIsTemplates
        ? this.plugin.t(`在${selectedName}中新建模板`, `Create template in ${selectedName}`)
        : this.plugin.t(`在${selectedName}中新建文件`, `Create file in ${selectedName}`);
      const createButton = this.iconButton('f7-square-pen', label, (event) => {
        this.showDocumentCreateMenu(
          event.currentTarget as HTMLElement,
          'project',
          project.rootPath,
          this.selectedGroupPath ?? project.rootPath,
        );
      });
      createButton.addClass('ms-sheet-toolbar-action', 'ms-phone-bar-trail');
      headingActions.append(createButton);
    }
    if (this.searchVisible && !this.isPhoneLayout()) {
      this.renderSearchAndFilters(section, () => this.rerenderCurrentSheets(), candidates);
    }

    if (keepRows) return;
    const list = section.createDiv({ cls: 'ms-sheet-list' });
    this.renderRetry(list);
    const results = this.renderPhoneSearchResults(list, visible.length);
    if (visible.length === 0 && !this.unavailableSheets && !list.querySelector('.ms-search-group')) {
      this.renderEmptyList(list);
      return;
    }

    const visibleSheets: SheetRecord[] = [];
    const sheetIndices = new Map<string, number>();
    for (const document of visible) {
      if (document.documentType !== 'markdown') continue;
      sheetIndices.set(document.sheet.file.path, visibleSheets.length);
      visibleSheets.push(document.sheet);
    }
    /* A drag writes `writer-order`, which only the manual mode reads back. Under
       a date or title sort the row would spring straight back to where the
       sort puts it, so the handle goes away instead of lying. */
    const canReorder = !this.smart && !this.pinnedGroups.size && !this.unavailableSheets && !project.archived && !selectedIsTrash && !this.keywordFilter
      && !this.expandedSearchFrom && this.phoneSearchOrigin !== 'project' && sourceDocuments.every((document) => document.documentType === 'markdown')
      && this.selectedGroupPath !== project.rootPath
      && !this.searchTerm.trim()
      && this.filter === 'all'
      && sortPreference.mode === 'manual'
      && visible.length === sourceDocuments.length;
    const fixedRows = this.usesFixedDesktopRows(list);
    const phoneList = this.isPhoneLayout() && !this.phoneSearching && results === list;
    this.paintDocumentRows(list, visible, fixedRows || phoneList, document => {
      const sheet = document.documentType === 'markdown' ? document.sheet : null;
      const sheetIndex = sheet ? sheetIndices.get(sheet.file.path) ?? -1 : -1;
      const isActive = document.file.path === this.activeSheetPath;
      const row = results.createDiv({
        cls: `ms-sheet-row ms-document-row is-${document.documentType}${document.documentType === 'markdown' ? '' : ' is-native-document'}${sheet?.hasExplicitTitle === false ? ' is-body-led' : ''}${sheet?.kind === 'material' ? ' is-material' : ''}${isActive ? ' is-active' : ''}`,
        attr: { 'aria-selected': String(isActive) },
      });
      row.dataset.sheetId = document.id;
      row.dataset.sheetPath = document.file.path;
      if (isActive) row.setAttribute('aria-current', 'page');
      this.indexSheetRow(list, document.file.path, row, fixedRows);
      const open = row.createEl('button', { cls: 'ms-sheet-main' });
      this.renderSheetStamp(open, document.file);
      if (sheet && canReorder && !this.isPhoneLayout()) this.bindDrag(row, open, visibleSheets, sheet);
      this.renderSheetLead(open, document);
      this.renderPhoneSearchLocation(open, document);
      this.renderSheetKeywords(open, document);
      if (sheet && !fixedRows) {
        const meta = open.createDiv({ cls: 'ms-sheet-meta' });
        const words = formatCount(sheet.words);
        meta.createSpan({ text: this.plugin.t(`${words} 字`, `${words} words`) });
        if (sheet.goalWords > 0) {
          const percent = Math.min(100, Math.round((sheet.words / sheet.goalWords) * 100));
          meta.createSpan({ text: String(percent) + '%' });
        }
      }
      open.addEventListener('click', event => this.openVisibleDocument(document.file, event.detail === 0));

      this.bindSheetActions(row, document, target => {
        if (sheet) this.showSheetMenu(target, project, visibleSheets, visibleSheets.length, sheet, sheetIndex, canReorder);
        else this.showNativeDocumentMenu(target, document, project);
      }, project.archived);
      return row;
    });
    if (shouldRevealActive) this.revealActiveRow(list);
  }

  private rerenderProjectSheets(
    container: HTMLElement,
    documents: LibraryDocumentRecord[],
    project: ProjectRecord,
  ): void {
    const staging = createDetachedEl(container.ownerDocument ?? this.owner, 'div');
    this.renderSheets(staging, documents, project, Boolean(container.querySelector('.ms-sheet-list')));
    this.commitLocalSheetRender(container, staging);
    this.currentSheetRerender = () => this.rerenderProjectSheets(container, documents, project);
  }

  /**
   * Search and filter keep the mounted sheet section (and the focused search
   * input) alive. Only the heading and results are reconciled from an
   * off-screen render, so Cupertino never sees a whole pane disappear and
   * re-enter while the user types.
   */
  private commitLocalSheetRender(container: HTMLElement, staging: HTMLElement): void {
    const nextSection = staging.querySelector<HTMLElement>('.ms-sheets');
    if (!nextSection) return;
    const currentSection = container.querySelector<HTMLElement>('.ms-sheets');
    if (!currentSection) {
      container.replaceChildren(nextSection);
      if (this.isPhoneLayout()) this.syncPhonePaper();
      return;
    }
    const oldKey = currentSection.dataset.msListKey;
    if (nextSection.dataset.msListKey !== undefined) {
      currentSection.dataset.msListKey = nextSection.dataset.msListKey;
    } else {
      delete currentSection.dataset.msListKey;
    }

    const currentHeading = currentSection.querySelector<HTMLElement>(':scope > .ms-section-heading');
    const nextHeading = nextSection.querySelector<HTMLElement>(':scope > .ms-section-heading');
    const mountedColumn = container.closest?.('.ms-project-sheets-column') as HTMLElement | null | undefined;
    const toolbar = mountedColumn?.querySelector<HTMLElement>(':scope > .ms-sheet-list-toolbar');
    const nextActions = nextHeading?.querySelector?.(
      ':scope > .ms-sheet-heading-actions',
    );
    // Full renders promote list-wide controls into SheetListView's real
    // toolbar. Search/sort renders reconcile only the mounted list section, so
    // move the newly rendered controls into that same toolbar before replacing
    // the heading; otherwise the buttons jump back beside the group title.
    if (toolbar && nextActions) {
      const toolbarActions = Array.from(
        nextActions.querySelectorAll<HTMLElement>(':scope > .ms-sheet-toolbar-action'),
      );
      // When the native library split is collapsed, SheetListView owns one
      // leading restore control in this toolbar. A filter/search rerender only
      // replaces list-wide actions; it must not strand the user by deleting
      // that independent navigation control.
      const navigationReveal = toolbar.querySelector?.<HTMLElement>(
        ':scope > .ms-sheet-list-navigation-reveal',
      ) ?? null;
      toolbar.replaceChildren(
        ...(navigationReveal ? [navigationReveal] : []),
        ...toolbarActions,
      );
      if (toolbar.dataset) toolbar.dataset.actionCount = String(toolbarActions.length);
    }
    if (currentHeading && nextHeading) currentHeading.replaceWith(nextHeading);

    const currentControls = currentSection.querySelector<HTMLElement>(':scope > .ms-library-controls');
    const nextControls = nextSection.querySelector<HTMLElement>(':scope > .ms-library-controls');
    if (!currentControls && nextControls) {
      // Ulysses reveals search above the list title. Keeping this DOM order is
      // also important during the focused-input partial rerender; appending it
      // after the heading caused the controls to jump below the title.
      nextHeading?.before(nextControls);
    } else if (currentControls && !nextControls) {
      currentControls.remove();
    }
    // If both controls exist, retain only the mounted input and its IME/focus
    // state. Scope and keyword controls come from the fresh render so their
    // visible state cannot lag behind the actual filter state.
    if (currentControls && nextControls) {
      const currentScope = currentControls.querySelector?.<HTMLElement>('.ms-library-search-scope');
      const nextScope = nextControls.querySelector?.<HTMLElement>('.ms-library-search-scope');
      if (currentScope && nextScope) currentScope.replaceWith(nextScope);
      const currentFilter = currentControls.querySelector?.<HTMLElement>('.ms-library-filter-button');
      const nextFilter = nextControls.querySelector?.<HTMLElement>('.ms-library-filter-button');
      if (currentFilter && nextFilter) currentFilter.replaceWith(nextFilter);
    }

    const strip = currentSection.querySelector<HTMLElement>('.ms-keyword-strip');
    const nextStrip = nextSection.querySelector<HTMLElement>('.ms-keyword-strip');
    if (strip && nextStrip) strip.replaceWith(nextStrip);
    else if (strip) strip.remove();
    else if (nextStrip) (currentControls ?? nextControls)?.after(nextStrip);

    const currentList = currentSection.querySelector<HTMLElement>(':scope > .ms-sheet-list');
    const nextList = nextSection.querySelector<HTMLElement>(':scope > .ms-sheet-list');
    if (currentList && nextList) {
      const positions = this.isPhoneLayout() ? this.phoneScroll : this.desktopScroll;
      if (oldKey) rememberListTop(positions, 'list:' + oldKey, currentList);
      currentList.replaceWith(nextList);
      const nextKey = nextSection.dataset.msListKey;
      if (nextKey) {
        const top = positions.get('list:' + nextKey) ?? 0;
        if (this.isPhoneLayout()) this.restorePhoneScroll(nextList, top);
        else restoreDesktopListTop(nextList, top);
      }
    }
    if (this.isPhoneLayout()) this.syncPhonePaper();
    this.crossfadePendingList(nextList);
  }

  /**
   * A re-sort or a search result rewrites the whole list in one frame — the
   * loudest single change on the sheets screen. The fade is ARMED by whichever
   * action asked for it and never baked in here: this function is re-entered on
   * every keystroke, and animating that is how a list starts strobing.
   *
   * Sorting gets a small rise with the fade, because the rows genuinely moved.
   * Searching gets opacity only, and shorter: the rows did not move, the set
   * changed, and a typist who outruns the animation must not land an older
   * frame on top of a newer one — hence the identity guard.
   */
  private crossfadePendingList(list: HTMLElement | null): void {
    const kind = this.pendingListCrossfade;
    this.pendingListCrossfade = null;
    if (!kind || !list || typeof list.animate !== 'function') return;
    if (!this.phoneCollapseMotion()) return;
    this.phoneListAnimation?.cancel();
    const animation = list.animate(
      kind === 'sort'
        ? [{ opacity: .62, translate: '0 4px' }, { opacity: 1, translate: '0 0' }]
        : [{ opacity: .8 }, { opacity: 1 }],
      { duration: kind === 'sort' ? 160 : 100, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
    );
    this.phoneListAnimation = animation;
    const settle = (): void => {
      if (this.phoneListAnimation === animation) this.phoneListAnimation = null;
    };
    animation.addEventListener('finish', settle);
    animation.addEventListener('cancel', settle);
  }

  private showProjectMenu(
    target: HTMLElement | MouseEvent,
    project: ProjectRecord,
    includeOrdering = false,
  ): void {
    const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
    const header = this.isPhoneLayout() && !includeOrdering && !(target instanceof MouseEvent);
    const addExports = () => {
      if (header || includeOrdering) {
        menu.addItem(item => item.setTitle(this.plugin.t('导出 Markdown', 'Export Markdown')).setIcon('odyssey-export')
          .onClick(() => void this.run(() => this.plugin.exportMarkdown({project: project.rootPath}))));
      }
      menu.addItem(item => item.setTitle(this.plugin.t('共享项目…', 'Share Project…'))
        .setIcon('f7-share-2').onClick(() => void this.run(() => this.plugin.shareProject(project))));
    };
    if (header) {
      menu.addItem(item => item.setTitle(this.plugin.t('编辑项目', 'Edit Project')).setIcon('f7-pencil')
        .setDisabled(!!project.archived).onClick(() => { if (!project.archived) this.plugin.openProjectEditor(project); }));
      if (!project.archived) {
        menu.addItem(item => item.setTitle(project.goalWords > 0 ? this.plugin.t('编辑目标', 'Edit Goal') : this.plugin.t('添加目标', 'Add Goal'))
          .setIcon('odyssey-goal').onClick(() => void this.plugin.setProjectGoalFromUi(project)));
      }
      menu.addSeparator();
      addExports();
      menu.addItem(item => item.setTitle(this.plugin.t('统计', 'Statistics')).setIcon('odyssey-statistics')
        .onClick(() => void this.showProjectStatistics(target as HTMLButtonElement, project)));
    }
    if (project.archived) {
      if (!this.isPhoneLayout()) addExports();
      if (header || !this.isPhoneLayout()) menu.addSeparator();
      menu.addItem(item => item.setTitle(this.plugin.t('从归档恢复', 'Restore from Archive'))
        .setIcon('f7-archive-restore').onClick(() => void this.plugin.restoreProjectFromUi(project)));
    }
    if (header || project.archived) {
      this.showMenu(menu, target);
      return;
    }
    this.addGroupItems(menu, project, project.rootPath);
    menu.addSeparator();
    menu.addItem((item) => item
      .setTitle(this.plugin.t('编辑项目', 'Edit Project'))
      .setIcon('f7-pencil')
      .onClick(() => this.plugin.openProjectEditor(project)));
    menu.addItem((item) => item
      .setTitle(project.goalWords > 0
        ? this.plugin.t('编辑目标', 'Edit Goal')
        : this.plugin.t('添加目标', 'Add Goal'))
      .setIcon('odyssey-goal')
      .onClick(() => void this.plugin.setProjectGoalFromUi(project)));
    if (includeOrdering) this.addNavigationOrderMenuItems(menu, 'projects', project.rootPath);
    if (!this.isPhoneLayout()) {
      menu.addSeparator();
      addExports();
    }
    menu.addSeparator();
    menu.addItem((item) => item
      .setTitle(this.plugin.t('归档项目', 'Archive Project'))
      .setIcon('f7-archive')
      .onClick(() => void this.plugin.archiveProjectFromUi(project)));
    this.showMenu(menu, target);
  }

  /** Sort is a hover submenu where the API allows; a click item otherwise. */
  private appendSortSubmenu(menu: Menu, groupPath: string, fallbackAnchor: HTMLElement): void {
    menu.addItem((item) => {
      item.setTitle(this.plugin.t('排列方式', 'Sort By')).setIcon(odysseyIcon('arrow-up-down'));
      const withSubmenu = item as { setSubmenu?: () => Menu };
      if (typeof withSubmenu.setSubmenu === 'function') {
        this.appendNotesSortItems(withSubmenu.setSubmenu(), groupPath);
      } else {
        item.onClick(() => this.showNotesSortMenu(fallbackAnchor, groupPath));
      }
    });
  }

  private sheetFilterButton(): HTMLButtonElement {
    const button = this.iconButton('f7-list-filter', this.plugin.t('筛选文稿', 'Filter Sheets'),
      () => this.toggleSheetSearch());
    button.addClass('ms-sheet-toolbar-action', 'ms-sheet-filter-toggle');
    const active = this.searchVisible || Boolean(this.searchTerm || this.keywordFilter);
    button.toggleClass('is-active', active);
    button.setAttribute('aria-pressed', String(active));
    return button;
  }

  // Sort opens a menu. Only its checked menu items represent the saved
  // preference. Obsidian reserves is-active for toggles such as Filter.
  private sheetSortButton(path?: string, subgroup = false): HTMLButtonElement {
    const button = this.iconButton(odysseyIcon('arrow-up-down'), this.plugin.t('排列方式', 'Sort By'), event => {
      event.preventDefault();
      this.showNotesSortMenu(button, path);
    });
    button.addClass(subgroup ? 'ms-sheet-group-sort' : 'ms-sheet-heading-action');
    return button;
  }

  private showNotesSortMenu(target: HTMLElement | MouseEvent, forGroupPath?: string): void {
    const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
    this.appendNotesSortItems(menu, forGroupPath);
    if (this.remembersDesktopFolds()) {
      menu.addSeparator();
      menu.addItem(item => {
        item.setTitle(this.plugin.t('显示日期', 'Show Dates')).setIcon('calendar-days');
        const submenu = (item as {setSubmenu?: () => Menu}).setSubmenu?.();
        if (submenu) this.appendDateChoices(submenu);
        else item.onClick(() => {
          const dates = new Menu();
          this.appendDateChoices(dates);
          this.showMenu(dates, target);
        });
      });
    }
    this.showMenu(menu, target);
  }

  private appendNotesSortItems(menu: Menu | PhoneMenu, forGroupPath?: string): void {
    const groupPath = forGroupPath ?? this.selectedGroupPath ?? this.plugin.settings.notesFolder;
    const preference = this.listSortPreference(groupPath);
    const sortKey = this.listSortKey(groupPath);
    /* A virtual list has no order of its own to hold, so Manual Order is shown
       and dimmed exactly as the reference dims it. */
    const manualPossible = sortKey === groupPath && !this.notesRecentOnly
      && groupPath !== this.plugin.settings.notesFolder
      && groupPath !== this.plugin.notesRepository.trashPath;
    const modes: Array<[NotesSortMode, string, string]> = [
      ['manual', '手动', 'Manually'],
      ['modified', '按修改日期', 'By Modification Date'],
      ['created', '按创建日期', 'By Creation Date'],
      ['title', '按标题', 'By Title'],
    ];
    const icons: Record<NotesSortMode, string> = {
      manual: 'hand', modified: 'calendar-clock', created: 'calendar-plus', title: 'case-sensitive',
    };
    for (const [mode, chinese, english] of modes) {
      menu.addItem((item) => {
        item
          .setTitle(this.plugin.t(chinese, english))
          .setChecked(preference.mode === mode)
          .onClick(() => void this.setNotesSortPreference(sortKey, {
            mode,
            reverse: mode === 'manual' ? false : preference.reverse,
          }));
        if (!this.isPhoneLayout()) item.setIcon(odysseyIcon(icons[mode]));
        if (mode === 'manual' && !manualPossible) item.setDisabled(true);
      });
    }
    if (preference.mode === 'manual') return;
    menu.addSeparator();
    const byTitle = preference.mode === 'title';
    const directions: Array<[boolean, string, string]> = byTitle
      ? [[false, 'A 到 Z', 'A to Z'], [true, 'Z 到 A', 'Z to A']]
      : [[false, '从新到旧', 'Newest First'], [true, '从旧到新', 'Oldest First']];
    for (const [reverse, chinese, english] of directions) {
      menu.addItem((item) => item
        .setTitle(this.plugin.t(chinese, english))
        .setIcon(byTitle ? (reverse ? 'arrow-down-z-a' : 'arrow-down-a-z') : (reverse ? 'arrow-up' : 'arrow-down'))
        .setChecked(preference.reverse === reverse)
        .onClick(() => void this.setNotesSortPreference(sortKey, { ...preference, reverse })));
    }
  }

  /**
   * the reference's empty list is two words, centred in the space
   * the sheets would have filled — "No Sheets". Ours was a small sentence
   * pinned to the top-left, which reads as a caption for a list that is about
   * to appear rather than as the answer to "what is in here".
   */
  private emptyListMessage(): string {
    const filtered = Boolean(this.searchTerm.trim() || this.keywordFilter);
    if (this.phoneSearching && !this.searchTerm.trim()) return this.plugin.t('还没有最近打开的文稿', 'No recently opened sheets');
    return filtered || this.smart || this.filter !== 'all' || this.projectFavoritesOnly || this.notesRecentOnly
      ? this.plugin.t('未找到匹配项', 'No Matches Found')
      : this.plugin.t('没有文稿', 'No Sheets');
  }

  private restoreGroupSearch(): void {
    if (this.expandedSearchFrom) this.selectedGroupPath = this.expandedSearchFrom;
    this.expandedSearchFrom = undefined;
  }

  private get searchingProject(): boolean {
    return this.phoneSearchOrigin === 'project' || (!!this.expandedSearchFrom && !!this.renderedProjectRoot);
  }

  private canExpandSearch(): boolean {
    if (!this.searchVisible || this.phoneSearchOrigin || this.notesRecentOnly || this.smart
      || this.projectFavoritesOnly || this.filter !== 'all') return false;
    const group = this.expandedSearchFrom ?? this.selectedGroupPath;
    if (!group) return false;
    return this.renderedProjectRoot
      ? !isWithinPath(group, joinPath(this.renderedProjectRoot, 'Extras'))
      : group !== this.plugin.settings.notesFolder && !isWithinPath(group, this.plugin.notesRepository.trashPath);
  }

  private switchSearchLocation(expanded: boolean): void {
    if (!this.canExpandSearch() || expanded === !!this.expandedSearchFrom) return;
    this.cancelSearchTimer();
    if (expanded) {
      this.expandedSearchFrom = this.selectedGroupPath!;
      if (!this.renderedProjectRoot) this.selectedGroupPath = this.plugin.settings.notesFolder;
    } else this.restoreGroupSearch();
    this.keywordFilter = null;
    this.sheetPage = 0;
    void this.refresh();
  }

  private addSearchLocations(menu: Menu | PhoneMenu): void {
    const origin = this.expandedSearchFrom ?? this.selectedGroupPath;
    const local = origin === this.renderedProjectRoot ? this.plugin.t('收件箱', 'Inbox') : origin?.split('/').pop();
    menu.addItem(item => item.setTitle(this.plugin.t('当前组 · ', 'Group · ') + local)
      .setIcon('folder').setChecked(!this.expandedSearchFrom).onClick(() => this.switchSearchLocation(false)));
    menu.addItem(item => item.setTitle(this.renderedProjectRoot
      ? this.plugin.t('整个项目', 'Entire Project') : this.plugin.t('整个文库', 'Entire Library'))
      .setIcon('library').setChecked(!!this.expandedSearchFrom).onClick(() => this.switchSearchLocation(true)));
  }

  private showSearchScopeMenu(target: HTMLElement | MouseEvent, onChange: () => void): void {
    const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
    if (this.canExpandSearch()) {
      this.addSearchLocations(menu);
      menu.addSeparator();
    }
    const labels = filterScopeLabels((zh,en) => this.plugin.t(zh,en));
    const icons: Record<SearchScope, string> = {
      'anywhere': 'scan-search',
      'title': 'heading',
      'keywords': 'tags',
      'headings': 'list-tree',
      'heading-1': 'heading-1',
      'heading-2': 'heading-2',
      'heading-3': 'heading-3',
      'heading-4': 'heading-4',
      'heading-5': 'heading-5',
      'heading-6': 'heading-6',
      'divider': 'minus',
      'strong': 'bold',
      'emphasis': 'italic',
      'highlight': 'highlighter',
      'quote': 'quote',
      'dashed-list': 'list',
      'numbered-list': 'list-ordered',
      'link': 'link',
      'image': 'image',
      'footnote': 'asterisk',
      'equation': 'sigma',
      'table': 'table-2',
      'annotation': 'message-square-text',
      'comment': 'message-circle',
      'code': 'code-2',
    };
    for (const value of searchScopes) {
      menu.addItem((item) => item
        .setTitle(labels[value])
        .setIcon(odysseyIcon(icons[value]))
        .setChecked(this.searchScope === value)
        .onClick(() => {
          this.searchScope = value;
          this.sheetPage = 0;
          onChange();
        }));
    }
    this.showMenu(menu, target);
  }

  private showGroupMenu(target: HTMLElement | MouseEvent, group: GroupRecord, project: ProjectRecord): void {
    const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
    if (project.archived) {
      menu.addItem((item) => item
        .setTitle(this.plugin.t('已归档项目只读', 'Archived Project is read-only'))
        .setIcon('f7-lock')
        .setDisabled(true));
      this.showMenu(menu, target);
      return;
    }
    const trashPath = joinPath(project.rootPath, 'Extras', 'Trash');
    const templatesPath = joinPath(project.rootPath, 'Extras', 'Templates');
    if (isWithinPath(group.path, trashPath)) {
      menu.addItem((item) => item
        .setTitle(this.plugin.t('编辑废纸篓外观…', 'Edit Trash Appearance…'))
        .setIcon('f7-pencil')
        .onClick(() => this.plugin.openFolderAppearance(group.path)));
      // Empty Trash remains in the Trash sheet list, away from appearance edits.
      this.showMenu(menu, target);
      return;
    }
    const isTemplates = isWithinPath(group.path, templatesPath);
    this.addDocumentCreationItems(menu, 'project', project.rootPath, group.path);
    if (!this.isPhoneLayout()) menu.addSeparator();
    this.addGroupItems(menu, project, group.path, true);
    menu.addSeparator();
    menu.addItem((item) => item
      .setTitle(this.plugin.t('编辑组…', 'Edit Group…'))
      .setIcon('f7-pencil')
      .onClick(() => this.plugin.openGroupEditor(group.path, { projectRoot: project.rootPath })));
    if (!isTemplates) {
      menu.addSeparator();
      menu.addItem((item) => item
        .setTitle(this.plugin.t('在文库中创建组的合并稿', 'Merge Group into a Draft in Vault'))
        .setIcon('f7-combine')
        .onClick(() => void this.compileScope(group.path, project)));
    }
    const relativePath = group.path.slice(project.rootPath.length + 1);
    const extrasPath = joinPath(project.rootPath, 'Extras');
    if (relativePath && !isWithinPath(group.path, extrasPath)) {
      this.addNavigationOrderMenuItems(menu, this.navigationFolderOrderKey(dirname(group.path)), group.path);
    }
    const canMove = Boolean(relativePath)
      && relativePath !== 'Extras'
      && relativePath !== 'Extras/Templates'
      && relativePath !== 'Extras/Trash';
    if (canMove) {
      menu.addItem((item) => {
        item.setTitle(this.plugin.t('移动到…', 'Move to…')).setIcon('f7-folder-input');
        const withSubmenu = item as { setSubmenu?: () => Menu };
        const submenu = typeof withSubmenu.setSubmenu === 'function' ? withSubmenu.setSubmenu() : null;
        if (!submenu) { item.setDisabled(true); return; }
        const source = this.app.vault.getAbstractFileByPath(group.path);
        const moveTo = async (destinationParent: string): Promise<void> => {
          if (!(source instanceof TFolder) || source.path !== group.path ||
              this.app.vault.getAbstractFileByPath(group.path) !== source ||
              !(this.app.vault.getAbstractFileByPath(destinationParent) instanceof TFolder) ||
              !isWithinPath(destinationParent, project.rootPath) || isWithinPath(destinationParent, group.path) ||
              this.plugin.repository.isArchivedProjectRoot(project.rootPath)) {
            new Notice(this.plugin.t('项目已更改，请重新选择。','Project changed. Please select again.'));
            return;
          }
          const destination = this.plugin.repository.uniqueFolderPath(
            joinPath(destinationParent, group.name),
          );
          await this.app.fileManager.renameFile(source, destination);
          this.selectedGroupPath = destination;
          await this.refresh();
        };
        submenu.addItem((sub) => sub
          .setTitle(this.plugin.t('项目顶层', 'Top Level of Project'))
          .setIcon('odyssey-project')
          .setDisabled(dirname(group.path) === project.rootPath)
          .onClick(() => void moveTo(project.rootPath)));
        void this.plugin.repository.listGroups(project.rootPath).then((groups) => {
          for (const candidate of groups) {
            if (candidate.path === project.rootPath) continue;
            if (isWithinPath(candidate.path, extrasPath)) continue;
            if (candidate.path === group.path || isWithinPath(candidate.path, group.path)) continue;
            submenu.addItem((sub) => sub
              .setTitle(candidate.name)
              .setIcon('f7-folder')
              .setDisabled(candidate.path === dirname(group.path))
              .onClick(() => void moveTo(candidate.path)));
          }
        });
      });
    }
    const canDelete = Boolean(relativePath)
      && relativePath !== 'Extras'
      && relativePath !== 'Extras/Templates'
      && relativePath !== 'Extras/Trash';
    if (canDelete) {
      menu.addSeparator();
      menu.addItem((item) => item
        .setTitle(this.plugin.t('将组移动到废纸篓…', 'Move Group to Trash…'))
        .setIcon('f7-trash-2')
        .onClick(() => void this.moveProjectGroupToTrash(group, project)));
    }
    this.showMenu(menu, target);
  }

  private showSheetMenu(
    target: HTMLElement | MouseEvent,
    project: ProjectRecord,
    sheets: SheetRecord[],
    visibleCount: number,
    sheet: SheetRecord,
    sheetIndex: number,
    canReorder: boolean,
  ): void {
    const menu = this.createSheetMenu();
    if (project.archived) {
      this.addSheetOpenMenuItems(menu, sheet.file);
      menu.addSeparator();
      menu.addItem((item) => item
        .setTitle(this.plugin.t('导出…', 'Export…'))
        .setIcon('odyssey-export')
        .onClick(() => void this.plugin.exportWritingFile(sheet.file)));
      menu.addItem((item) => item
        .setTitle(this.plugin.t('共享正文…', 'Share Text…'))
        .setIcon('f7-share-2')
        .onClick(() => void this.plugin.shareWritingFile(sheet.file)));
      this.showMenu(menu, target);
      return;
    }
    const trashPath = joinPath(project.rootPath, 'Extras', 'Trash');
    const templatesPath = joinPath(project.rootPath, 'Extras', 'Templates');
    const isTrash = isWithinPath(sheet.file.path, trashPath);
    const isTemplate = isWithinPath(sheet.file.path, templatesPath);

    if (isTrash) {
      menu.addItem((item) => item
        .setTitle(this.plugin.t('恢复到原组', 'Restore to Original Group'))
        .setIcon('f7-rotate-ccw')
        .onClick(() => void this.restoreFromTrash(sheet, project)));
      menu.addItem((item) => item
        .setTitle(this.plugin.t('删除…', 'Delete…'))
        .setIcon('f7-trash-2')
        .onClick(() => void this.removeTrashedSheet(sheet, project)));
      this.showMenu(menu, target);
      return;
    }

    if (isTemplate) {
      menu.addItem((item) => item
        .setTitle(this.plugin.t('从模板新建到主组', 'Create in main Group from template'))
        .setIcon('f7-file-plus-2')
        .onClick(() => void this.createFromTemplateInDefaultGroup(sheet, project)));
      menu.addItem((item) => item
        .setTitle(this.plugin.t('复制模板', 'Duplicate template'))
        .setIcon('f7-copy')
        .onClick(() => void this.duplicateAndOpen(sheet, project, sheet.groupPath, 'material')));
      menu.addSeparator();
      menu.addItem((item) => item
        .setTitle(this.plugin.t('移动到废纸篓', 'Move to Trash'))
        .setIcon('f7-trash')
        .onClick(() => void this.moveToTrash(sheet, project)));
      this.showMenu(menu, target);
      return;
    }

    this.plugin.addPinAction?.(menu, sheet.file);
    menu.addItem((item) => item
      .setTitle(sheet.favorite
        ? this.plugin.t('从最爱中移除', 'Remove from Favorites')
        : this.plugin.t('添加到最爱', 'Add to Favorites'))
      .setIcon(sheet.favorite ? 'f7-star-off' : 'f7-star')
      .onClick(() => void this.toggleFavorite(sheet)));
    menu.addItem((item) => item
      .setTitle(sheet.kind === 'material'
        ? this.plugin.t('从素材中移除', 'Remove from Material')
        : this.plugin.t('标记为素材', 'Mark as Material'))
      .setIcon(sheet.kind === 'material' ? 'f7-file-text' : 'odyssey-material')
      .onClick(() => void this.toggleKind(sheet)));
    if (!(menu instanceof PhoneMenu)) menu.addSeparator();
    menu.addItem((item) => item
      .setTitle(this.plugin.t('关键字…', 'Keywords…'))
      .setIcon('f7-tag')
      .onClick(() => void this.plugin.editWritingFileKeywords(sheet.file, this.keywordAnchor(target))));
    if (!(menu instanceof PhoneMenu)) {
      menu.addItem((item) => item
        .setTitle(this.plugin.t('目标…', 'Goal…'))
        .setIcon('odyssey-goal')
        .setDisabled(sheet.kind === 'material')
        .onClick(() => void this.plugin.setSheetGoalFromUi(sheet)));
      menu.addItem((item) => item
        .setTitle(this.plugin.t('统计…', 'Statistics…'))
        .setIcon('odyssey-statistics')
        .onClick(() => void this.plugin.showWritingStatistics(sheet.file)));
    }
    if (this.plugin.canUseHistory?.(sheet.file)) menu.addItem(item => item
      .setTitle(this.plugin.t('历史版本…', 'Versions…'))
      .setIcon('history').onClick(() => this.plugin.showSheetHistory(sheet.file)));
    menu.addSeparator();
    this.addPhoneMove(menu,sheet.file,target);
    menu.addItem((item) => item
      .setTitle(this.plugin.t('复制文稿', 'Duplicate'))
      .setIcon('f7-copy-plus')
      .onClick(() => void this.duplicateAndOpen(sheet, project, sheet.groupPath)));
    menu.addItem((item) => item
      .setTitle(this.plugin.t('存为模板', 'Save as template'))
      .setIcon('f7-copy-plus')
      .onClick(() => void this.saveAsTemplate(sheet, project, templatesPath)));
    this.addSheetOpenMenuItems(menu, sheet.file);
    if (!(menu instanceof PhoneMenu)) {
      menu.addSeparator();
      menu.addItem((item) => item
        .setTitle(this.plugin.t('导出…', 'Export…'))
        .setIcon('odyssey-export')
        .onClick(() => void this.plugin.exportWritingFile(sheet.file)));
      menu.addItem((item) => item
        .setTitle(this.plugin.t('共享正文…', 'Share Text…'))
        .setIcon('f7-share-2')
        .onClick(() => void this.plugin.shareWritingFile(sheet.file)));
    }
    if (canReorder && Platform.isMobile) {
      menu.addSeparator();
      menu.addItem((item) => item
        .setTitle(this.plugin.t('上移', 'Move up'))
        .setIcon('f7-arrow-up')
        .setDisabled(sheetIndex === 0)
        .onClick(() => void this.moveSheet(sheets, sheet, sheetIndex - 1)));
      menu.addItem((item) => item
        .setTitle(this.plugin.t('下移', 'Move down'))
        .setIcon('f7-arrow-down')
        .setDisabled(sheetIndex === visibleCount - 1)
        .onClick(() => void this.moveSheet(sheets, sheet, sheetIndex + 1)));
    }
    menu.addSeparator();
    menu.addItem((item) => item
      .setTitle(this.plugin.t('移动到废纸篓', 'Move to Trash'))
      .setIcon('f7-trash')
      .onClick(() => void this.moveToTrash(sheet, project)));
    this.showMenu(menu, target);
  }

  private createSheetMenu(): Menu | PhoneMenu {
    if (this.isPhoneLayout()) return new PhoneMenu();
    const menu = new Menu();
    if (Platform.isDesktopApp && Platform.isMacOS) menu.setUseNativeMenu(true);
    return menu;
  }

  private async deleteProjectNativeDocument(
    document: LibraryDocumentRecord,
    root: string,
  ): Promise<void> {
    const removal = new RemovalPlan([document.file]);
    const confirmed = await this.confirmHostRemoval(removal, {
      kind: 'item', heading: this.plugin.t('删除此文件？', 'Delete file?'), target: document.file.name,
    });
    if (!confirmed) return;
    await this.run(async () => {
      if (this.closed || this.plugin.lock?.isLocked()) return;
      await this.plugin.closeNativeForDeletion(document.file, removal);
      const path = document.file.path;
      await this.plugin.repository.removeFromProjectTrash(document.file, root, removal);
      await this.refreshAfterRemoval(document.file, path);
    });
  }

  /**
   * Ulixes opens a sheet in ITS editor. Splitting the pane or stacking tabs
   * produced editors the app has no way to close — one misclick and the
   * workspace was stuck with them — so only the new-window route survives,
   * which is a real window with a real close button.
   */
  private addSheetOpenMenuItems(menu: Menu | PhoneMenu, file: TFile): void {
    if (this.isPhoneLayout()) return;
    menu.addSeparator();
    menu.addItem((item) => item
      .setTitle(this.plugin.t('在新窗口中打开', 'Open in New Window'))
      .setIcon('f7-app-window')
      .setDisabled(!Platform.isDesktopApp)
      .onClick(() => void this.plugin.openFileIn(file, 'window')));
  }

  private showMenu(menu: Menu | PhoneMenu, target: HTMLElement | MouseEvent): void {
    if (menu instanceof PhoneMenu) {
      const anchor = target instanceof MouseEvent ? target.currentTarget : target;
      if (!(domType(anchor, HTMLElement))) return;
      this.dismissLibraryMenu?.();
      const epoch = this.plugin.privacyEpoch;
      const project = this.renderedProjectRoot;
      const group = this.selectedGroupPath;
      this.dismissLibraryMenu = menu.show(anchor,this.plugin.t('返回','Back'), () =>
        !this.closed && this.contentEl.isConnected && !this.plugin.lock?.isLocked()
        && this.plugin.privacyEpoch === epoch && this.renderedProjectRoot === project && this.selectedGroupPath === group);
      return;
    }
    if (target instanceof MouseEvent) {
      menu.showAtMouseEvent(target);
      return;
    }
    const rect = target.getBoundingClientRect();
    menu.showAtPosition({ x: rect.right, y: rect.bottom + 4, left: true });
  }

  private showDocumentCreateMenu(
    target: HTMLElement | MouseEvent,
    scope: 'notes' | 'project',
    rootPath: string | null,
    groupPath: string,
  ): void {
    const menu = this.isPhoneLayout() ? new PhoneMenu() : new Menu();
    this.addDocumentCreationItems(menu, scope, rootPath, groupPath);
    this.showMenu(menu, target);
  }

  private addDocumentCreationItems(
    menu: Menu | PhoneMenu,
    scope: 'notes' | 'project',
    rootPath: string | null,
    groupPath: string,
  ): void {
    const options: Array<[LibraryDocumentType, string, string]> = [
      ['markdown', this.plugin.t('新建文稿', 'New Sheet'), 'file-text'],
      ['canvas', this.plugin.t('新建 Canvas', 'New Canvas'), 'layout-dashboard'],
      ['base', this.plugin.t('新建 Base', 'New Base'), 'table-properties'],
    ];
    for (const [documentType, title, icon] of options) {
      menu.addItem((item) => item
        .setTitle(title)
        .setIcon(odysseyIcon(icon))
        .onClick(() => void this.plugin.createLibraryDocumentFromUi(
          scope,
          rootPath,
          groupPath,
          documentType,
        )));
    }
  }

  private documentTypeIcon(documentType: LibraryDocumentType): string {
    if (documentType === 'canvas') return 'f7-layout-dashboard';
    if (documentType === 'base') return 'f7-table-properties';
    return 'f7-file-text';
  }

  private renderDocumentTypeBadge(container: HTMLElement, documentType: 'canvas' | 'base'): void {
    const type = documentType === 'canvas' ? 'Canvas' : 'Base';
    const badge = container.createSpan({
      cls: 'ms-document-type-badge',
      attr: { role: 'img', 'aria-label': type, title: type },
    });
    const icon = badge.createSpan({ cls: 'ms-document-type-icon', attr: { 'aria-hidden': 'true' } });
    setIcon(icon, this.documentTypeIcon(documentType));
  }

  private sheetPreviewLabel(document: LibraryDocumentRecord, bodyLed: boolean): string {
    if (document.documentType === 'markdown' && document.sheet.hasPreviewText === false) {
      return this.plugin.t('空白文稿', 'Empty Sheet');
    }
    if (bodyLed && this.snippets.has(document)) return this.snippets.get(document)!;
    return bodyLed
      ? [document.title, document.excerpt].filter(Boolean).join('\n')
      : document.title;
  }

  private navigationFolderOrderKey(parentPath: string): string {
    return `folder:${parentPath}`;
  }

  private orderNavigationItems<T>(
    key: string,
    items: T[],
    pathFor: (item: T) => string,
  ): T[] {
    const saved = this.plugin.settings.navigationOrders?.[key] ?? [];
    if (!saved.length || items.length < 2) {
      this.navigationOrderItems.set(key, items.map(pathFor));
      return items;
    }
    const rank = new Map(saved.map((path, index) => [path, index]));
    const ordered = items
      .map((item, index) => ({ item, index, rank: rank.get(pathFor(item)) }))
      .sort((left, right) => {
        if (left.rank !== undefined && right.rank !== undefined) return left.rank - right.rank;
        if (left.rank !== undefined) return -1;
        if (right.rank !== undefined) return 1;
        return left.index - right.index;
      })
      .map(({ item }) => item);
    this.navigationOrderItems.set(key, ordered.map(pathFor));
    return ordered;
  }

  // Register just the movable siblings before choosing the first folder.
  // A main group can carry children with it, but cannot displace Extras.
  private orderProjectTree(groups: GroupRecord[], root: string): GroupRecord[] {
    const extras = joinPath(root, 'Extras');
    const main = groups.filter(group => !isWithinPath(group.path, extras));
    return this.orderNoteTree(main, root).concat(groups.filter(group => isWithinPath(group.path, extras)));
  }

  private orderNoteTree(groups: GroupRecord[], libraryRoot: string): GroupRecord[] {
    const root = groups.find((group) => group.path === libraryRoot);
    const children = new Map<string, GroupRecord[]>();
    for (const group of groups) {
      if (group.path === libraryRoot) continue;
      const parentPath = dirname(group.path);
      const siblings = children.get(parentPath) ?? [];
      siblings.push(group);
      children.set(parentPath, siblings);
    }
    const ordered: GroupRecord[] = root ? [root] : [];
    const visit = (parentPath: string): void => {
      const siblings = this.orderNavigationItems(
        this.navigationFolderOrderKey(parentPath),
        children.get(parentPath) ?? [],
        (group) => group.path,
      );
      for (const group of siblings) {
        ordered.push(group);
        visit(group.path);
      }
    };
    visit(libraryRoot);
    return ordered;
  }

  private bindNavigationDrag(row: HTMLElement, key: string, path: string): void {
    row.draggable = true;
    row.addClass('ms-reorderable-row');
    row.addEventListener('dragstart', (event) => {
      this.clearNavigationDropTargets();
      this.draggedNavigationItem = { key, path };
      row.addClass('is-dragging');
      row.setAttribute('aria-grabbed', 'true');
      event.dataTransfer?.setData('text/plain', path);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragend', () => {
      row.removeClass('is-dragging');
      row.removeAttribute('aria-grabbed');
      this.clearNavigationDropTargets();
      this.draggedNavigationItem = null;
    });
    row.addEventListener('dragover', (event) => {
      const dragged = this.draggedNavigationItem;
      if (!dragged || dragged.key !== key || dragged.path === path) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      this.clearNavigationDropTargets();
      const bounds = row.getBoundingClientRect();
      row.addClass(event.clientY > bounds.top + bounds.height / 2 ? 'is-drop-after' : 'is-drop-before');
    });
    row.addEventListener('dragleave', () => {
      row.removeClass('is-drop-before');
      row.removeClass('is-drop-after');
    });
    row.addEventListener('drop', (event) => {
      const dragged = this.draggedNavigationItem;
      this.clearNavigationDropTargets();
      if (!dragged || dragged.key !== key || dragged.path === path) return;
      event.preventDefault();
      const bounds = row.getBoundingClientRect();
      const insertAfter = event.clientY > bounds.top + bounds.height / 2;
      void this.run(() => this.moveNavigationItem(key, dragged.path, path, insertAfter));
    });
  }

  private clearNavigationDropTargets(): void {
    const targets = this.contentEl.querySelectorAll?.<HTMLElement>(
      '.ms-reorderable-row.is-drop-before, .ms-reorderable-row.is-drop-after',
    );
    for (const target of Array.from(targets ?? [])) {
      target.removeClass('is-drop-before');
      target.removeClass('is-drop-after');
    }
  }

  private addNavigationOrderMenuItems(menu: Menu | PhoneMenu, key: string, path: string): void {
    const items = this.navigationOrderItems.get(key) ?? [];
    const index = items.indexOf(path);
    if (index < 0 || items.length < 2) return;
    menu.addSeparator();
    menu.addItem((item) => item
      .setTitle(this.plugin.t('上移', 'Move up'))
      .setIcon('f7-arrow-up')
      .setDisabled(index <= 0)
      .onClick(() => {
        const target = items[index - 1];
        if (target) void this.run(() => this.moveNavigationItem(key, path, target, false));
      }));
    menu.addItem((item) => item
      .setTitle(this.plugin.t('下移', 'Move down'))
      .setIcon('f7-arrow-down')
      .setDisabled(index < 0 || index >= items.length - 1)
      .onClick(() => {
        const target = items[index + 1];
        if (target) void this.run(() => this.moveNavigationItem(key, path, target, true));
      }));
  }

  private async moveNavigationItem(
    key: string,
    path: string,
    targetPath: string,
    insertAfter: boolean,
  ): Promise<void> {
    const current = [...(this.navigationOrderItems.get(key) ?? [])];
    if (path === targetPath || !current.includes(path) || !current.includes(targetPath)) return;
    const next = current.filter((item) => item !== path);
    const targetIndex = next.indexOf(targetPath);
    next.splice(targetIndex + (insertAfter ? 1 : 0), 0, path);
    if (next.every((item, index) => item === current[index])) return;
    if (!this.plugin.settings.navigationOrders) this.plugin.settings.navigationOrders = {};
    this.plugin.settings.navigationOrders[key] = next;
    this.navigationOrderItems.set(key, next);
    await this.plugin.saveSettings();
    await this.refresh();
  }

  private defaultNotesSortPreference(groupPath: string): NotesSortPreference {
    if (groupPath === this.plugin.settings.notesFolder
      || groupPath === this.plugin.notesRepository.trashPath) {
      return { mode: 'modified', reverse: false };
    }
    return { mode: 'manual', reverse: false };
  }

  private notesSortPreference(groupPath: string): NotesSortPreference {
    return this.plugin.settings.notesSorts?.[groupPath]
      ?? this.defaultNotesSortPreference(groupPath);
  }

  // A filter may point to a manually arranged folder. Its sort is independent
  // and must not overwrite that folder's preference (or All's).
  private listSortKey(path: string): string {
    if (this.smart && this.smart.group === path) return 'filter:' + this.smart.id;
    if ((this.projectFavoritesOnly && path === this.renderedProjectRoot)
      || (path === this.plugin.settings.notesFolder && this.isNotesFavoritesView())) return 'favorites:' + path;
    return path;
  }

  private listSortPreference(path: string): NotesSortPreference {
    const key = this.listSortKey(path);
    const stored = this.plugin.settings.notesSorts?.[key] ?? this.notesSortPreference(path);
    if (stored.mode === 'manual' && (key !== path || path === this.plugin.settings.notesFolder
      || path === this.plugin.notesRepository.trashPath)) return { mode: 'modified', reverse: false };
    return stored;
  }

  private async setNotesSortPreference(
    groupPath: string,
    preference: NotesSortPreference,
  ): Promise<void> {
    if (!this.plugin.settings.notesSorts) this.plugin.settings.notesSorts = {};
    this.plugin.settings.notesSorts[groupPath] = preference;
    this.sheetPage = 0;
    this.pendingListCrossfade = 'sort';
    await this.plugin.saveSettings();
    this.currentSheetRerender?.();
  }

  private sortNotesDocuments(documents: LibraryDocumentRecord[]): LibraryDocumentRecord[] {
    if (this.notesRecentOnly === 'opened') return documents;
    // Resolve the current language once for this synchronous sort. A later
    // refresh still picks up a language change, including in automatic mode.
    const collator = this.sheetCollator;
    if (this.notesRecentOnly) {
      return [...documents].sort((left, right) => (
        (this.weekOldestFirst ? -1 : 1) * (right.file.stat.mtime - left.file.stat.mtime)
        || collator.compare(left.title,right.title)
      ));
    }
    const selectedPath = this.selectedGroupPath ?? this.plugin.settings.notesFolder;
    if (selectedPath === this.plugin.settings.notesFolder) {
      /* Sorting by created and by modified did not run newest to oldest —
         and this branch is why. ALL sorted by GROUP first and only then by the
         chosen mode, so the dates walked up and down the list as the folders
         changed: 2/18/22, 12/29/15, 8/31/23, 11/25/17… The tree order is a
         desktop affordance that goes with the subgroup headings; on a phone the
         list is flat and the reference is strictly descending by date across
         the whole library.

         And it is not a phone problem. Checked on the desktop as well:
         it does. `showsSubgroupHeadings` is explicitly `!isAllScope`
         (renderNoteSheets, where isAllScope is `primaryGroupPath ===
         settings.notesFolder`), so ALL never draws the headings that would
         explain a group-first order — on either surface it was a flat list
         whose dates walked, with nothing on screen saying why. One rule for
         both: All sorts by what the sort menu names. */
      const preference = this.listSortPreference(selectedPath);
      return [...documents].sort(
        (left, right) => this.compareNotesDocuments(left, right, preference, collator),
      );
    }
    const chosen = this.isPhoneLayout() || this.smart || selectedPath === this.plugin.notesRepository.trashPath
      ? this.listSortPreference(selectedPath) : undefined;
    const sectionOrder = chosen?.mode === 'manual' ? undefined : chosen;
    // Compute preferences (including Trash paths) and manual ranks once per
    // section, not during every comparison. Separate equal collation keys
    // so names like "01" and "1" cannot interleave their rows.
    const sections = new Map<string, LibraryDocumentRecord[]>();
    for (const row of documents) {
      const group = sections.get(row.groupPath);
      if (group) group.push(row);
      else sections.set(row.groupPath, [row]);
    }
    const saved = new Map<string, Map<string, number>>();
    const paths = [...sections.keys()].sort((a, b) => this.compareNoteGroupPaths(a, b, selectedPath, saved, collator));
    const ordered: LibraryDocumentRecord[] = [];
    for (const path of paths) {
      const rows = sections.get(path)!;
      if (rows.length > 1) {
        const preference = sectionOrder ?? this.notesSortPreference(path);
        const rank = this.manualRanks(path, preference);
        rows.sort((a, b) => this.compareNotesDocuments(a, b, preference, collator, rank));
      }
      for (const row of rows) ordered.push(row);
    }
    return ordered;
  }

  private manualRanks(path: string, preference: NotesSortPreference): Map<string, number> | undefined {
    const order = this.plugin.settings.notesDocumentOrders?.[path];
    if (preference.mode === 'manual' && order) return new Map(order.map((item, index) => [item, index]));
    return undefined;
  }

  private compareNotesDocuments(
    left: LibraryDocumentRecord,
    right: LibraryDocumentRecord,
    preference: NotesSortPreference,
    collator: Intl.Collator,
    rank?: ReadonlyMap<string, number>,
  ): number {
    let comparison = 0;
    if (preference.mode === 'title') {
      comparison = collator.compare(left.title, right.title);
    } else if (preference.mode === 'modified') {
      comparison = right.file.stat.mtime - left.file.stat.mtime;
    } else if (preference.mode === 'created') {
      comparison = right.file.stat.ctime - left.file.stat.ctime;
    } else {
      const leftRank = rank?.get(left.file.path);
      const rightRank = rank?.get(right.file.path);
      if (leftRank !== undefined && rightRank !== undefined) comparison = leftRank - rightRank;
      // A path the saved order has never seen belongs to a document created
      // after the last drag. Ulysses puts a new sheet at the top of the list,
      // so it sorts above the remembered order rather than below it.
      else if (leftRank !== undefined) comparison = 1;
      else if (rightRank !== undefined) comparison = -1;
      else {
        const leftOrder = left.order;
        const rightOrder = right.order;
        comparison = leftOrder - rightOrder;
      }
    }
    comparison ||= right.file.stat.mtime - left.file.stat.mtime;
    if (!comparison && preference.mode !== 'title') comparison = collator.compare(left.title, right.title);
    return preference.mode !== 'manual' && preference.reverse ? -comparison : comparison;
  }

  /**
   * Aggregated Notes follow the visible folder hierarchy: direct sheets first,
   * then each descendant folder as one uninterrupted section. Saved navigator
   * order wins at every level, with a stable localized name fallback.
   */
  private compareNoteGroupPaths(left: string, right: string, root: string,
    ranks: Map<string, Map<string, number>>, collator: Intl.Collator): number {
    if (left === right) return 0;
    if (left === root) return -1;
    if (right === root) return 1;
    const orders = this.plugin.settings.navigationOrders;
    if (!left.startsWith(root + '/') || !right.startsWith(root + '/')) {
      return collator.compare(left, right);
    }
    let start = root.length + 1;
    for (;;) {
      const a = left.indexOf('/', start);
      const b = right.indexOf('/', start);
      const leftPath = a < 0 ? left : left.slice(0, a);
      const rightPath = b < 0 ? right : right.slice(0, b);
      if (leftPath !== rightPath) {
        const parent = left.slice(0, start - 1);
        const saved = orders?.[this.navigationFolderOrderKey(parent)];
        if (saved?.length) {
          let rank = ranks.get(parent);
          if (!rank) {
            rank = new Map(saved.map((path, i) => [path, i]));
            ranks.set(parent, rank);
          }
          const diff = (rank.get(leftPath) ?? saved.length) - (rank.get(rightPath) ?? saved.length);
          if (diff) return diff;
        }
        return collator.compare(leftPath.slice(start), rightPath.slice(start))
          || (leftPath < rightPath ? -1 : 1);
      }
      if (a < 0 || b < 0) return left.length - right.length;
      start = a + 1;
    }
  }

  private noteGroupLabel(groupPath: string): string {
    const group = this.app.vault.getAbstractFileByPath(groupPath);
    if (group instanceof TFolder) return group.name || this.plugin.t('笔记', 'Notes');
    return groupPath.split('/').pop() || this.plugin.t('笔记', 'Notes');
  }

  private canReorderNoteDocument(
    document: LibraryDocumentRecord,
    visible: LibraryDocumentRecord[],
    groupSizes?: ReadonlyMap<string, number>,
  ): boolean {
    return !this.smart && !this.pinnedGroups.has(document.groupPath)
      && !this.unavailableSheets && Boolean(this.selectedGroupPath)
      && this.selectedGroupPath !== this.plugin.settings.notesFolder
      && isWithinPath(document.file.path, this.selectedGroupPath ?? '')
      && !isWithinPath(document.file.path, this.plugin.notesRepository.trashPath)
      && !this.notesRecentOnly
      && !this.keywordFilter
      && !this.searchTerm.trim()
      && this.filter === 'all'
      && this.notesSortPreference(document.groupPath).mode === 'manual'
      && (groupSizes ? (groupSizes.get(document.groupPath) ?? 0) > 1 : visible.some((candidate) => (
        candidate.groupPath === document.groupPath
        && candidate.file.path !== document.file.path
      )));
  }

  private bindNoteDocumentDrag(
    row: HTMLElement,
    handle: HTMLElement,
    document: LibraryDocumentRecord,
  ): void {
    row.addClass('ms-reorderable-row');
    handle.draggable = true;
    handle.addEventListener('dragstart', (event) => {
      this.draggedNotesDocumentPath = document.file.path;
      row.addClass('is-dragging');
      event.dataTransfer?.setData('text/plain', document.file.path);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    handle.addEventListener('dragend', () => {
      row.removeClass('is-dragging');
      row.removeClass('is-drop-before');
      row.removeClass('is-drop-after');
      this.draggedNotesDocumentPath = null;
    });
    row.addEventListener('dragover', (event) => {
      const movedPath = this.draggedNotesDocumentPath;
      const moved = this.currentVisibleDocuments.find((candidate) => candidate.file.path === movedPath);
      if (!moved || moved.groupPath !== document.groupPath || moved.file.path === document.file.path) return;
      event.preventDefault();
      const bounds = row.getBoundingClientRect();
      row.removeClass('is-drop-before');
      row.removeClass('is-drop-after');
      row.addClass(event.clientY > bounds.top + bounds.height / 2 ? 'is-drop-after' : 'is-drop-before');
    });
    row.addEventListener('dragleave', () => {
      row.removeClass('is-drop-before');
      row.removeClass('is-drop-after');
    });
    row.addEventListener('drop', (event) => {
      const movedPath = this.draggedNotesDocumentPath ?? event.dataTransfer?.getData('text/plain');
      row.removeClass('is-drop-before');
      row.removeClass('is-drop-after');
      if (!movedPath || movedPath === document.file.path) return;
      event.preventDefault();
      const bounds = row.getBoundingClientRect();
      void this.moveNotesDocument(
        movedPath,
        document.file.path,
        event.clientY > bounds.top + bounds.height / 2,
      );
    });
  }

  private addNotesDocumentOrderMenuItems(menu: Menu | PhoneMenu, document: LibraryDocumentRecord): void {
    if (!this.canReorderNoteDocument(document, this.currentVisibleDocuments)) return;
    const siblings = this.currentVisibleDocuments
      .filter((candidate) => candidate.groupPath === document.groupPath);
    const index = siblings.findIndex((candidate) => candidate.file.path === document.file.path);
    if (siblings.length < 2 || index < 0) return;
    menu.addItem((item) => item
      .setTitle(this.plugin.t('上移', 'Move up'))
      .setIcon('f7-arrow-up')
      .setDisabled(index === 0)
      .onClick(() => {
        const target = siblings[index - 1];
        if (target) void this.moveNotesDocument(document.file.path, target.file.path, false);
      }));
    menu.addItem((item) => item
      .setTitle(this.plugin.t('下移', 'Move down'))
      .setIcon('f7-arrow-down')
      .setDisabled(index === siblings.length - 1)
      .onClick(() => {
        const target = siblings[index + 1];
        if (target) void this.moveNotesDocument(document.file.path, target.file.path, true);
      }));
    menu.addSeparator();
  }

  private async moveNotesDocument(
    path: string,
    targetPath: string,
    insertAfter: boolean,
  ): Promise<void> {
    const moved = this.currentVisibleDocuments.find((document) => document.file.path === path);
    const target = this.currentVisibleDocuments.find((document) => document.file.path === targetPath);
    if (!moved || !target || moved.groupPath !== target.groupPath || path === targetPath) return;
    if (!this.canReorderNoteDocument(moved, this.currentVisibleDocuments)) return;
    const groupPath = moved.groupPath;
    const current = this.currentVisibleDocuments
      .filter((document) => document.groupPath === groupPath)
      .map((document) => document.file.path);
    const next = current.filter((item) => item !== path);
    const targetIndex = next.indexOf(targetPath);
    if (targetIndex < 0) return;
    next.splice(targetIndex + (insertAfter ? 1 : 0), 0, path);
    if (!this.plugin.settings.notesDocumentOrders) this.plugin.settings.notesDocumentOrders = {};
    this.plugin.settings.notesDocumentOrders[groupPath] = next;
    await this.plugin.saveSettings();
    this.currentSheetRerender?.();
  }

  private filteredDocuments(documents: LibraryDocumentRecord[], candidates?: LibraryDocumentRecord[]): LibraryDocumentRecord[] {
    const terms = parseSearch(this.searchTerm);
    this.highlightValues = this.phoneSearching
      ? terms.filter(t => !t.exclude && t.field !== 'is').map(t => t.value) : [];
    const matches = this.smart?.conditions ? compileFilter(this.smart) : undefined;
    const saved = !matches && this.smart ? parseSearch(this.smart.query) : undefined;
    const savedKeyword = this.smart?.keyword?.toLocaleLowerCase();
    const imageLabel = this.plugin.t?.('图片文件名','Image filename');
    const hideMaterials = !this.phoneSearchOrigin && !this.plugin.settings.showMaterialsInLibrary;
    const material = this.filter === 'material' || this.smart?.filter === 'material';
    this.snippets = new Map();
    const keywordFilter = this.keywordFilter?.toLocaleLowerCase();
    // The rail is a facet of the matching results, before pagination and
    // before only the temporary chip filter. The saved filter stays in force.
    const include = (doc: LibraryDocumentRecord): boolean => {
      if (this.keywordStripVisible) candidates?.push(doc);
      return !keywordFilter || !!doc.sheet?.keywords?.some(k => k.toLocaleLowerCase() === keywordFilter);
    };
    return documents.filter((document) => {
      if (this.locallyRemovedPaths.has(document.file.path)
        || this.locallyRemovedDocumentIds.has(document.id)) return false;
      const sheet = document.documentType === 'markdown' ? document.sheet : null;
      if (hideMaterials && sheet?.kind === 'material' && !material && !requestsMaterial(this.smart)) return false;
      if (matches && !matches(document)) return false;
      if ((this.smart?.filter === 'favorite' || this.filter === 'favorite') && !sheet?.favorite) return false;
      if (material && sheet?.kind !== 'material') return false;
      if (savedKeyword && !sheet?.keywords?.some(keyword => keyword.toLocaleLowerCase() === savedKeyword)) return false;
      if (!terms.length && !saved?.length) return include(document);
      const body = (scope: string) => this.searchBody(document,scope);
      const base = saved && this.smart ? matchSearch(document, saved, this.smart.scope, body, imageLabel) : '';
      if (base === false) return false;
      const result = matchSearch(document, terms, this.searchScope, body, imageLabel);
      if (result === false) return false;
      if (result || base) this.snippets.set(document, result || base);
      return include(document);
    });
  }

  private bindDrag(
    row: HTMLElement,
    handle: HTMLElement,
    sheets: SheetRecord[],
    sheet: SheetRecord,
  ): void {
    row.addClass('ms-reorderable-row');
    handle.draggable = true;
    handle.addEventListener('dragstart', (event) => {
      this.draggedId = sheet.id;
      row.addClass('is-dragging');
      event.dataTransfer?.setData('text/plain', sheet.id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    handle.addEventListener('dragend', () => {
      row.removeClass('is-dragging');
      this.draggedId = null;
    });
    const clearDrop = () => row.removeClass('is-drop-before', 'is-drop-after');
    row.addEventListener('dragover', (event) => {
      if (!this.draggedId || this.draggedId === sheet.id) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      const bounds = row.getBoundingClientRect();
      clearDrop();
      row.addClass(event.clientY > bounds.top + bounds.height / 2 ? 'is-drop-after' : 'is-drop-before');
    });
    row.addEventListener('dragleave', clearDrop);
    row.addEventListener('drop', (event) => {
      clearDrop();
      const movedId = this.draggedId;
      if (!movedId || movedId === sheet.id) return;
      event.preventDefault();
      const movedIndex = sheets.findIndex((candidate) => candidate.id === movedId);
      const index = sheets.findIndex((candidate) => candidate.id === sheet.id);
      if (index < 0 || movedIndex < 0) return;
      const bounds = row.getBoundingClientRect();
      const after = event.clientY > bounds.top + bounds.height / 2;
      const finalIndex = index + Number(after) - Number(movedIndex < index);
      if (movedIndex !== finalIndex) void this.moveSheet(sheets, sheets[movedIndex]!, finalIndex);
    });
  }

  private async moveSheet(sheets: SheetRecord[], sheet: SheetRecord, targetIndex: number): Promise<void> {
    await this.run(async () => {
      await this.plugin.repository.reorderSheets(sheets, sheet.id, targetIndex);
      await this.refresh();
    });
  }

  private async createGroup(project: ProjectRecord, parentPath?: string): Promise<void> {
    if (project.archived) return;
    const parent = parentPath ?? this.selectedGroupPath ?? project.rootPath;
    const folder = await this.plugin.createGroupFromUi(project.rootPath, parent);
    if (folder) {
      this.resetShortcut();
      this.revealLocation(filterLocation(project.rootPath, parent, this.plugin.settings.notesFolder));
      this.selectedGroupPath = folder.path;
      await this.refresh();
    }
  }

  private async renameProjectGroup(project: ProjectRecord, group: GroupRecord): Promise<void> {
    const folder = await this.plugin.renameProjectGroupFromUi(project.rootPath, group.path);
    if (!folder) return;
    if (this.selectedGroupPath === group.path || (this.selectedGroupPath && isWithinPath(this.selectedGroupPath, group.path))) {
      const suffix = this.selectedGroupPath.slice(group.path.length);
      this.selectedGroupPath = `${folder.path}${suffix}`;
    }
    await this.refresh();
  }

  private async renameProject(project: ProjectRecord): Promise<void> {
    const renamed = await this.plugin.renameProjectFromUi(project);
    if (!renamed) return;
    this.selectedProjectRoot = renamed.path;
    if (this.selectedGroupPath && isWithinPath(this.selectedGroupPath, project.rootPath)) {
      this.selectedGroupPath = `${renamed.path}${this.selectedGroupPath.slice(project.rootPath.length)}`;
    }
    if (!this.plugin.projectMode.isActive()) await this.refresh(renamed.path);
  }

  private async renameNoteGroup(group: GroupRecord, libraryRoot: string): Promise<void> {
    const renamed = await this.plugin.renameNoteGroupFromUi(group.path, libraryRoot);
    if (!renamed) return;
    if (this.selectedGroupPath === group.path
      || (this.selectedGroupPath && isWithinPath(this.selectedGroupPath, group.path))) {
      this.selectedGroupPath = `${renamed.path}${this.selectedGroupPath.slice(group.path.length)}`;
    }
    await this.refresh();
  }

  private async moveProjectGroupToTrash(group: GroupRecord, project: ProjectRecord): Promise<void> {
    const folder = this.app.vault.getAbstractFileByPath(group.path);
    if (!(folder instanceof TFolder)) return;
    const removal = new RemovalPlan([folder]);
    const confirmed = await promptForConfirmation(
      this.app,
      this.plugin.t('将组移动到废纸篓？', 'Move group to trash?'),
      this.plugin.t(
        `“${group.name}”及全部内容将移到废纸篓。`,
        `“${group.name}” and its contents will move to Trash.`,
      ),
      this.plugin.t('移动到废纸篓', 'Move to Trash'),
      (zh, en) => this.plugin.t(zh, en),
    );
    if (!confirmed) return;
    await this.run(async () => {
      const previousPath = group.path;
      if (this.closed || this.plugin.lock?.isLocked()) return;
      removal.check(this.app, folder);
      await this.plugin.repository.moveGroupToTrash(group.path, project.rootPath, removal);
      if (this.selectedGroupPath && isWithinPath(this.selectedGroupPath, previousPath)) {
        this.selectedGroupPath = await this.plugin.repository.defaultMainGroup(project.rootPath);
      }
      if (this.activeSheetPath && isWithinPath(this.activeSheetPath, previousPath)) {
        this.activeSheetPath = null;
      }
      this.collapsedGroupPaths.delete(previousPath);
      this.saveFolds();
      await this.refresh(project.rootPath);
    });
  }

  private async moveNoteGroupToTrash(group: GroupRecord, libraryRoot: string): Promise<void> {
    const folder = this.app.vault.getAbstractFileByPath(group.path);
    if (!(folder instanceof TFolder)) return;
    const removal = new RemovalPlan([folder]);
    const confirmed = await promptForConfirmation(
      this.app,
      this.plugin.t('将组移动到废纸篓？', 'Move group to trash?'),
      this.plugin.t(
        `“${group.name}”及全部内容将移到废纸篓。`,
        `“${group.name}” and its contents will move to Trash.`,
      ),
      this.plugin.t('移动到废纸篓', 'Move to Trash'),
      (zh, en) => this.plugin.t(zh, en),
    );
    if (!confirmed) return;
    await this.run(async () => {
      const previousPath = group.path;
      if (this.closed || this.plugin.lock?.isLocked()) return;
      removal.check(this.app, folder);
      await this.plugin.notesRepository.moveGroupToTrash(group.path, libraryRoot, () => !this.closed && !this.plugin.lock?.isLocked());
      if (this.selectedGroupPath && isWithinPath(this.selectedGroupPath, previousPath)) {
        this.selectedGroupPath = libraryRoot;
      }
      if (this.activeSheetPath && isWithinPath(this.activeSheetPath, previousPath)) {
        this.activeSheetPath = null;
      }
      this.collapsedGroupPaths.delete(previousPath);
      this.saveFolds();
      await this.refresh();
    });
  }

  private async createFromTemplateInDefaultGroup(sheet: SheetRecord, project: ProjectRecord): Promise<void> {
    const targetGroup = await this.plugin.repository.defaultMainGroup(project.rootPath);
    await this.duplicateAndOpen(sheet, project, targetGroup, 'draft');
  }

  private async compileScope(scope: string, project: ProjectRecord): Promise<void> {
    await this.run(async () => {
      const file = await this.plugin.repository.compile(scope, project.rootPath);
      new Notice(this.plugin.t('已生成合并稿。', 'Compiled draft created.'));
      await this.plugin.openFile(file);
    });
  }

  private async toggleFavorite(sheet: SheetRecord): Promise<void> {
    await this.run(async () => {
      await this.plugin.repository.updateSheet(sheet.file, { favorite: !sheet.favorite });
      await this.refresh();
    });
  }

  /** The Project a Notes-list row belongs to, or null when Notes owns it. */
  private projectOwnerOf(file: TFile): ProjectRecord | null {
    return this.noteProjectOwners.get(file.path) ?? null;
  }

  private async toggleNoteFavorite(note: SheetRecord): Promise<void> {
    await this.run(async () => {
      const patch = { favorite: !note.favorite };
      if (this.projectOwnerOf(note.file)) await this.plugin.repository.updateSheet(note.file, patch);
      else await this.plugin.notesRepository.updateSheet(note.file, patch);
      await this.refresh(undefined, note.file.path);
    });
  }

  private async toggleKind(sheet: SheetRecord): Promise<void> {
    await this.run(async () => {
      await this.plugin.repository.updateSheet(sheet.file, { kind: sheet.kind === 'material' ? 'draft' : 'material' });
      await this.refresh();
    });
  }

  private async toggleNoteKind(note: SheetRecord): Promise<void> {
    await this.run(async () => {
      const patch: {kind: WriterKind} = { kind: (note.kind === 'material' ? 'draft' : 'material') };
      if (this.projectOwnerOf(note.file)) await this.plugin.repository.updateSheet(note.file, patch);
      else await this.plugin.notesRepository.updateSheet(note.file, patch);
      await this.refresh(undefined, note.file.path);
    });
  }

  private async duplicateNoteAndOpen(note: SheetRecord): Promise<void> {
    await this.run(async () => {
      const owner = this.projectOwnerOf(note.file);
      /* A project sheet duplicates INTO its own book: the notes copy would both
         refuse the path and stamp a Notes order key into the project's order
         space, where 1000/2000/3000 mean something else. */
      const created = owner
        ? await this.plugin.repository.duplicateSheetToGroup(
          note.file,
          owner.rootPath,
          dirname(note.file.path),
          note.kind,
          this.plugin.getLiveMarkdown(note.file),
        )
        : await this.plugin.notesRepository.duplicateNote(
          note.file,
          this.plugin.getLiveMarkdown(note.file),
        );
      this.selectedGroupPath = dirname(created.path);
      this.mobilePane = 'sheets';
      await this.plugin.openFile(created);
      await this.refresh(undefined, created.path);
    });
  }

  private async duplicateAndOpen(
    sheet: SheetRecord,
    project: ProjectRecord,
    targetGroup: string,
    kind?: SheetRecord['kind'],
  ): Promise<void> {
    await this.run(async () => {
      const created = await this.plugin.repository.duplicateSheetToGroup(
        sheet.file,
        project.rootPath,
        targetGroup,
        kind,
        this.plugin.getLiveMarkdown(sheet.file),
      );
      this.selectedGroupPath = dirname(created.path);
      this.mobilePane = 'sheets';
      await this.plugin.openFile(created);
      await this.refresh(project.rootPath, created.path);
    });
  }

  private async saveAsTemplate(sheet: SheetRecord, project: ProjectRecord, templatesPath: string): Promise<void> {
    await this.run(async () => {
      await this.plugin.repository.duplicateSheetToGroup(
        sheet.file,
        project.rootPath,
        templatesPath,
        'material',
        this.plugin.getLiveMarkdown(sheet.file),
      );
      new Notice(this.plugin.t('已存为模板。', 'Saved as template.'));
      await this.refresh();
    });
  }

  private async moveToTrash(sheet: SheetRecord, project: ProjectRecord): Promise<void> {
    await this.run(async () => {
      const originalPath = sheet.file.path;
      await this.plugin.repository.moveSheetToTrash(sheet.file, project.rootPath);
      new Notice(this.plugin.t('文稿已移到废纸篓。', 'Sheet moved to Trash.'));
      await this.refreshAfterRemoval(sheet.file, originalPath);
    });
  }

  private async restoreFromTrash(sheet: SheetRecord, project: ProjectRecord): Promise<void> {
    await this.run(async () => {
      const restored = await this.plugin.repository.restoreSheetFromTrash(sheet.file, project.rootPath);
      this.resetShortcut();
      this.selectedGroupPath = dirname(restored.path);
      this.mobilePane = 'sheets';
      await this.plugin.openFile(restored, undefined, 'preview');
      await this.refresh(project.rootPath, restored.path);
    });
  }

  private async removeTrashedSheet(sheet: SheetRecord, project: ProjectRecord): Promise<void> {
    const removal = new RemovalPlan([sheet.file]);
    const confirmed = await this.confirmHostRemoval(removal, {
      kind: 'item', heading: this.plugin.t('删除此文稿？', 'Delete sheet?'), target: sheet.file.name,
    });
    if (!confirmed) return;
    await this.run(async () => {
      const path = sheet.file.path;
      await this.plugin.repository.removeFromProjectTrash(sheet.file, project.rootPath, removal);
      await this.refreshAfterRemoval(sheet.file, path);
    });
  }

  private projectTrashEntries(project: ProjectRecord): TAbstractFile[] {
    const trash = this.app.vault.getAbstractFileByPath(joinPath(project.rootPath, 'Extras', 'Trash'));
    return trash instanceof TFolder ? [...trash.children] : [];
  }

  private async emptyTrash(project: ProjectRecord): Promise<void> {
    const epoch = this.plugin.privacyEpoch;
    const trashPath = joinPath(project.rootPath, 'Extras', 'Trash');
    const folder = this.app.vault.getAbstractFileByPath(trashPath);
    const removal = new RemovalPlan(this.projectTrashEntries(project));
    if (!removal.postorder.length) {
      new Notice(this.plugin.t('废纸篓已空。', 'Trash is empty.'));
      return;
    }
    const confirmed = await this.confirmHostRemoval(removal, { kind: 'empty' });
    if (!confirmed) return;
    await this.run(async () => {
      if (this.plugin.privacyEpoch !== epoch || this.app.vault.getAbstractFileByPath(trashPath) !== folder
        || trashPath !== joinPath(project.rootPath, 'Extras', 'Trash')) return;
      if (this.activeSheetPath && isWithinPath(this.activeSheetPath, trashPath)) {
        this.activeSheetPath = null;
      }
      await this.plugin.verifySettingsCurrent?.();
      if (!safeRoots(this.plugin.settings) || this.closed || this.plugin.lock?.isLocked()) return;
      const count = await this.plugin.repository.emptyProjectTrash(project.rootPath, removal);
      new Notice(count > 0
        ? confirmed
        : this.plugin.t('废纸篓已空。', 'Trash is empty.'));
      await this.refresh();
    });
  }

  private applyCollapsedGroupVisibility(nav: HTMLElement): void {
    let hiddenBelowDepth: number | null = null;
    const rows = Array.from(nav.querySelectorAll<HTMLElement>('.ms-group-row[data-group-path], .ms-saved-filter-row[data-filter-id]'));
    for (const row of rows) {
      const depth = Number(row.dataset.groupDepth ?? 0);
      if (hiddenBelowDepth !== null && depth > hiddenBelowDepth) {
        row.hidden = true;
        continue;
      }
      hiddenBelowDepth = null;
      row.hidden = false;
      const path = row.dataset.groupPath;
      if (path
        && row.dataset.hasChildren === 'true'
        && this.collapsedGroupPaths.has(path)) {
        hiddenBelowDepth = depth;
      }
    }
  }

  private structureToggleButton(): HTMLButtonElement {
    const button = this.iconButton('f7-panel-left', '', () => {
      this.setStructureCollapsed(!this.structureCollapsed, 'sheets');
    });
    button.addClass('ms-structure-toggle-button');
    this.updateStructureToggleButton(button);
    return button;
  }

  private renderStructureCornerToggle(
    container: HTMLElement,
    addGroup?: (event: MouseEvent) => void,
  ): void {
    // This is real window chrome, not a pair of absolutely-positioned corner
    // buttons. Project Mode mirrors Ulysses with Close Project at the leading
    // edge and Toggle Sidebar at the trailing edge. Notes keeps its uncommon
    // Add Group action beside the trailing visibility control.
    const toolbar = createDetachedEl(this.owner, 'div');
    toolbar.className = 'ms-library-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', this.plugin.t('文库工具栏', 'Library toolbar'));
    container.insertBefore(toolbar, container.firstChild);

    /* A phone screen names itself. Ulysses puts "Library" at the top of its
       phone library as a large title; the desktop already has the window for
       that, so this is phone-only. */
    /* iOS large titles collapse into the nav bar as you scroll, and three of the
       reference frames are exactly that: "Library" centred on a blurred bar
       once the first card has gone under it. The large title itself lives in
       the scroller (see renderNotesGroups) and scrolls away; this is the bar it
       hands off to. Same words, two elements — one cannot be in two places. */
    if (this.isPhoneLayout() && !this.plugin.projectMode.isActive()) {
      const navTitle = createDetachedEl(this.owner, 'div');
      navTitle.className = 'ms-phone-nav-title';
      navTitle.textContent = this.plugin.t('文库', 'Library');
      navTitle.setAttribute('aria-hidden', 'true');
      toolbar.insertAdjacentElement('afterend', navTitle);
    }

    if (this.plugin.projectMode.isActive()) {
      /* On a phone this is the screen's Back, and every other Back on the
         phone is a single chevron — the desktop's double chevron reads there
         as "collapse the pane", which is a thing the phone does not have. */
      const closeProject = this.iconButton(
        this.isPhoneLayout() ? 'f7-chevron-left' : 'odyssey-exit',
        this.plugin.t('关闭项目', 'Close Project'),
        () => void this.plugin.projectMode.exit(),
      );
      closeProject.addClass('ms-project-close-corner');
      toolbar.append(closeProject);
      toolbar.dataset.msCorners = 'close';
    }
    if (addGroup) {
      const add = this.iconButton(
        'f7-folder-plus',
        this.plugin.t('新建', 'New'),
        addGroup,
      );
      add.addClass('ms-structure-corner-add');
      toolbar.append(add);
      toolbar.dataset.msCorners = toolbar.dataset.msCorners ? 'close add' : 'add';
    }
    const toggle = this.structureToggleButton();
    toggle.addClass('ms-structure-corner-toggle');
    toolbar.append(toggle);
  }

  private updateStructureToggleButton(button: HTMLButtonElement): void {
    const collapsed = this.structureCollapsed;
    button.empty();
    // Ulysses uses one sidebar glyph for both states. Directional arrows made
    // the same control look like two unrelated commands after the pane moved.
    setIcon(button, 'f7-panel-left');
    button.setAttribute('aria-label', collapsed
      ? this.plugin.t('展开文库栏', 'Show Library sidebar')
      : this.plugin.t('收起文库栏', 'Hide Library sidebar'));
    button.toggleClass('ms-structure-expand-button', collapsed);
    button.toggleClass('ms-structure-collapse-button', !collapsed);
  }

  /**
   * Collapse is a local layout state. Re-querying the repository here used to
   * empty both navigator columns before rebuilding them, which made the sheet
   * list flash or disappear under animated Obsidian themes such as Cupertino.
   */
  private setStructureCollapsed(collapsed: boolean, mobilePane: 'groups' | 'sheets', updateSplit = true): void {
    this.structureCollapsed = collapsed;
    this.mobilePane = mobilePane;
    if (this.isPhoneLayout() && mobilePane === 'groups') this.plugin.keepPhoneLibraryLocation?.();
    // On a phone this is not a collapse but a navigation: the two panes are two
    // screens of one view, so going back means rendering the other one. The
    // left split is Obsidian's drawer and has nothing to do with it.
    if (this.isPhoneLayout()) {
      void this.refresh();
      return;
    }
    if (typeof document !== 'undefined') {
      if (collapsed) this.owner.body.addClass('manuscript-studio-structure-collapsed');
      else this.owner.body.removeClass('manuscript-studio-structure-collapsed');
    }
    const leftSplit = this.app.workspace.leftSplit;
    this.saveFolds();
    if (updateSplit && leftSplit.collapsed !== collapsed && 'collapse' in leftSplit && 'expand' in leftSplit) {
      if (collapsed) leftSplit.collapse();
      else leftSplit.expand();
    }
    this.plugin.getSheetListView()?.setNavigationCollapsed(collapsed);
    const toggleButtons = Array.from(
      this.contentEl.querySelectorAll?.<HTMLButtonElement>('.ms-structure-toggle-button') ?? [],
    );
    for (const button of toggleButtons) {
      this.updateStructureToggleButton(button);
    }
  }

  /**
   * Library and Project share a full-width search field and compose button.
   * Sheet lists also supply a leading sort control.
   *
   * The two discs are ADOPTED from the screen's own header rather than rebuilt:
   * `append` reparents the live nodes, so the sort menu and the create menu
   * keep the listeners and the state (`is-active`, `disabled`) they were built
   * with, and there is no second copy of that wiring to drift.
   */
  private renderPhoneBottomBar(
    host: HTMLElement,
    options: {
      trail?: HTMLElement | null;
      onSearch: () => void;
    },
  ): void {
    if (!this.isPhoneLayout()) return;
    const bar = host.createDiv({ cls: 'ms-phone-bottom-bar' });
    if (nativePhoneUI(bar.ownerDocument)) bar.addClass('ms-ios-dock');
    else if (iosPhoneInterface()) bar.addClass('ms-classic-ios-bar');
    // Use the theme's material variables directly. The iOS raised overlay
    // can otherwise span the whole bar when backdrop blur is disabled.
    /* Searching is a MODE, not a row that appears above the list.
       The reference drops the nav bar, drops both discs, and turns the pill
       itself into the field with an ✕ beside it. Ours put a second search row
       under the nav bar and left the pill saying "Search" underneath it — two
       fields on one screen, and neither of them where the finger already was. */
    if (this.searchVisible) {
      bar.addClass('is-searching');
      this.renderPhoneSearchField(bar);
      return;
    }
    const search = bar.createEl('button', {
      cls: 'ms-phone-bar-search',
      attr: { 'aria-label': this.plugin.t('搜索', 'Search') },
    });
    setIcon(search.createSpan({ cls: 'ms-phone-bar-search-icon' }), odysseyIcon('f7-search'));
    search.createSpan({ text: this.plugin.t('搜索', 'Search') });
    search.addEventListener('click', () => options.onSearch());
    const trail = bar.createDiv({ cls: 'ms-phone-bar-slot is-trail' });
    if (options.trail) trail.append(options.trail);
  }

  /** The pill, while searching: a live field and the ✕ that leaves the mode. */
  private renderPhoneSearchField(bar: HTMLElement): void {
    const field = bar.createDiv({ cls: 'ms-phone-bar-search is-field' });
    setIcon(field.createSpan({ cls: 'ms-phone-bar-search-icon' }), odysseyIcon('f7-search'));
    const input = field.createEl('input', {
      cls: 'ms-phone-bar-search-input',
      attr: {
        type: 'search',
        placeholder: this.plugin.t('搜索', 'Search'),
        'aria-label': this.plugin.t('搜索', 'Search'),
        enterkeyhint: 'search',
      },
    });
    input.value = this.searchTerm;
    const clear = field.createEl('button', {cls:'ms-search-clear', attr:{
      type:'button', 'aria-label':this.plugin.t('清除搜索内容', 'Clear search'),
    }});
    setIcon(clear, 'x-circle');
    clear.hidden = !input.value;
    clear.addEventListener('pointerdown', event => event.preventDefault());
    clear.addEventListener('click', () => {
      input.value = '';
      update();
      input.focus({preventScroll:true});
    });
    field.addEventListener('click', () => input.focus({ preventScroll: true }));
    let composing = false;
    const update = () => {
      if (composing || !input.isConnected || !this.searchVisible) return;
      this.searchTerm = input.value;
      clear.hidden = !input.value;
      this.sheetPage = 0;
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => {
        this.searchTimer = null;
        this.pendingListCrossfade = 'search';
        this.rerenderCurrentSheets();
      }, 32);
    };
    input.addEventListener('compositionstart', () => {
      composing = true;
      this.cancelSearchTimer();
      input.dataset.composing = 'true';
    });
    input.addEventListener('compositionend', () => {
      composing = false;
      delete input.dataset.composing;
      update();
    });
    input.addEventListener('input', (event) => {
      if (!isComposingInput(event)) update();
    });
    input.addEventListener('keydown', (event) => {
      if (isCompositionKey(event) || composing) return;
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Enter') {
        if (this.searchTimer !== null) {
          window.clearTimeout(this.searchTimer);
          this.searchTimer = null;
          this.rerenderCurrentSheets();
        }
        input.blur();
      }
      else this.closePhoneSearch();
    });
    const trail = bar.createDiv({ cls: 'ms-phone-bar-slot is-trail' });
    const close = this.iconButton('f7-x', this.plugin.t('关闭搜索', 'Close search'), () => {
      this.closePhoneSearch();
    });
    close.addClass('ms-phone-search-close');
    trail.append(close);
  }

  private appendMatch(host: HTMLElement, text: string): void {
    if (!this.phoneSearching || !this.highlightValues.length) {
      if (host.hasClass('ms-sheet-body-preview')) host.append(text);
      else host.textContent = text;
      return;
    }
    appendHighlightedText(host, text, this.highlightValues);
  }

  private matchingPhoneFolders() {
    const terms = parseSearch(this.searchTerm);
    if (!terms.some(t => !t.exclude) || terms.some(t => t.field && t.field !== 'path')) return [];
    // Compare in the device locale. Only normalize fields used by this query,
    // once per folder even when the search includes multiple terms.
    return this.phoneFolders.filter(({group}) => {
      let name: string | undefined;
      let path: string | undefined;
      return terms.every(t => {
        const text = t.field ? (path ??= normalizeSearch(group.path)) : (name ??= normalizeSearch(group.name));
        return text.includes(t.value) !== t.exclude;
      });
    }).sort((a,b) => folderCollator.compare(a.group.name, b.group.name));
  }

  private renderPhoneSearchLocation(host: HTMLElement, doc: LibraryDocumentRecord): void {
    if (!this.phoneSearching || !this.searchTerm.trim()) return;
    const owner = this.projectOwnerOf(doc.file);
    const project = this.renderedProjectRoot ?? owner?.rootPath;
    const notes = this.plugin.settings.notesFolder;
    const base = project ?? (isWithinPath(doc.groupPath,notes) ? notes : '');
    const name = project ? (this.renderedProjectRoot ? this.quickProjectName : owner?.name) || project.split('/').pop()
      : base ? this.plugin.t('笔记','Notes') : this.plugin.t('其他文件夹','Other Folders');
    const parts = [name, ...doc.groupPath.slice(base.length).split('/').filter(Boolean)];
    if (project && !this.renderedProjectRoot) parts.unshift(this.plugin.t('项目','Projects'));
    const location = parts.join(' › ');
    host.createDiv({cls:'ms-search-sheet-location',text:location,attr:{title:location}});
  }

  private phoneSearchOrder(rows: LibraryDocumentRecord[]): LibraryDocumentRecord[] {
    this.pinnedGroups.clear();
    const opened = this.plugin.shortcuts?.opened().map(entry => entry.file) ?? [];
    return searchOrder(rows, opened, !this.searchTerm.trim());
  }

  private renderPhoneSearchResults(list: HTMLElement, count: number): HTMLElement {
    if (!this.phoneSearching) return list;
    list.addClass('ms-search-results');
    const t = this.plugin.t.bind(this.plugin);
    if (this.canExpandSearch()) {
      const caption = list.createDiv({cls:'ms-phone-search-caption ms-search-scope'});
      const scope = this.searchingProject ? t('整个项目', 'Entire Project')
        : this.expandedSearchFrom ? t('文库', 'Library') : t('当前列表', 'Current list');
      const location = caption.createEl('button', { cls: 'ms-search-location', text: scope,
        attr: { type: 'button', 'aria-haspopup': 'menu' } });
      setIcon(location.createSpan(), 'chevron-down');
      location.addEventListener('click', () => {
        const menu = new PhoneMenu();
        this.addSearchLocations(menu);
        this.showMenu(menu, location);
      });
    }
    const groups = this.matchingPhoneFolders();
    let first = true;
    const title = (text: string) => {
      const heading = list.createDiv({cls:'ms-search-heading', text, attr:{role:'status'}});
      if (first && this.phoneSearchOrigin) {
        const scope = this.phoneSearchOrigin === 'project'
          ? this.quickProjectName || this.renderedProjectRoot?.split('/').pop() || t('整个项目', 'Entire Project')
          : t('文库','Library');
        heading.addClass('ms-search-scope');
        heading.createSpan({cls:'ms-search-scope-label',text:scope});
      }
      first = false;
    };
    if (groups.length) {
      title(t(groups.length + ' 个组', groups.length + (groups.length === 1 ? ' Group' : ' Groups')));
      const card = list.createDiv({cls:'ms-search-card'});
      for (const {group, project} of groups) {
        const button = card.createEl('button', {cls:'ms-search-group', attr:{type:'button', title:group.name}});
        const appearance = this.plugin.getFolderAppearance(group.path);
        const icon = button.createSpan();
        setIcon(icon, appearanceIcon(group.path === project ? projectIcon(appearance.icon) : appearance.icon ?? 'files'));
        if (appearance.color) icon.style.color = appearance.color;
        button.createSpan({text:group.name});
        button.addEventListener('click', () => void this.run(() => group.path === project
          ? this.enterLibraryProject(project)
          : this.openPhoneFolder(group.path, project)));
      }
    }
    if (!count && groups.length) return list;
    title(this.searchTerm.trim() ? t(count + ' 篇文稿', count + (count === 1 ? ' sheet' : ' sheets'))
      : t('最近打开', 'Recently Opened'));
    return count ? list.createDiv({cls:'ms-search-card'}) : list;
  }

  private closePhoneSearch(): void {
    if (!this.searchVisible) return;
    const restore = this.returnFromPhoneSearch;
    this.resetShortcut();
    restore?.();
    void this.refresh();
  }

  // Search temporarily replaces the list. Closing it returns to the exact
  // folder or filter that launched it, even if it was inside an external tree.
  private openPhoneSearch(notesRoot?: string): void {
    if (this.searchVisible) return;
    this.plugin.keepPhoneLibraryLocation?.();
    const state = {
      mobilePane:this.mobilePane, selectedGroupPath:this.selectedGroupPath, sheetPage:this.sheetPage,
      smart:this.smart, notesRecentOnly:this.notesRecentOnly, projectFavoritesOnly:this.projectFavoritesOnly,
      keywordFilter:this.keywordFilter, keywordStripVisible:this.keywordStripVisible,
      filter:this.filter, searchScope:this.searchScope,
    };
    this.resetShortcut();
    this.returnFromPhoneSearch = () => Object.assign(this,state);
    this.phoneSearchOrigin = this.renderedProjectRoot ? 'project' : 'notes';
    this.selectedGroupPath = this.renderedProjectRoot ?? notesRoot ?? this.plugin.settings.notesFolder;
    this.mobilePane = 'sheets';
    this.searchVisible = true;
    // Mobile Safari needs focus during the tap, before repository I/O.
    const bar = this.contentEl.querySelector<HTMLElement>('.ms-phone-bottom-bar');
    if (bar) {
      bar.replaceChildren();
      bar.addClass('is-searching');
      syncPhoneDock(this.contentEl, bar);
      this.renderPhoneSearchField(bar);
      bar.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
    }
    void this.refresh();
  }

  private iconButton(icon: string, label: string, onClick: (event: MouseEvent) => void): HTMLButtonElement {
    const button = createDetachedEl(this.owner, 'button');
    button.className = 'clickable-icon ms-icon-button';
    button.setAttribute('aria-label', label);
    button.setAttribute('data-tooltip-position', 'top');
    setIcon(button, icon === 'f7-folder-plus' ? 'odyssey-add-group' : odysseyIcon(icon));
    button.addEventListener('click', onClick);
    return button;
  }

  private sectionMenuButton(label: string, onOpen: (button: HTMLButtonElement) => void): HTMLButtonElement {
    return this.menuButton(label, onOpen, 'odyssey-section-menu');
  }

  private menuButton(label: string, onOpen: (button: HTMLButtonElement) => void, glyph = 'f7-circle-ellipsis'): HTMLButtonElement {
    let button: HTMLButtonElement;
    button = this.iconButton(glyph, label, (event) => {
      event.preventDefault();
      event.stopPropagation();
      onOpen(button);
    });
    button.addClass('ms-more-button');
    return button;
  }

  private async run(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      const message = userMessage(error, this.plugin.t.bind(this.plugin));
      new Notice(message);
    }
  }
}
