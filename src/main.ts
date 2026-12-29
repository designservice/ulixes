import { observeWorkspaceLayout, syncWorkspaceLayout, observeFindState } from './views/workspace-layout';
import { observePhoneDrawers, syncPhoneDrawers, phoneDashboardInner } from './views/phone-drawers';
import { canCopyText, copyText } from './clipboard';
import {otherPlan,otherGroup,type OtherPlan} from './importer/other-folders';
import { hostTimers } from './yield';
import { isObjectRecord } from './record';
import { isOtherFolderPath, pathKey, validRoot, safeRoots, reservedChoice, libraryTrash } from './library-paths';
import { libraryEntries } from './library-index';
import { isCompositionKey } from './ime';
import { createDetachedEl, workspaceDocument, domType, focusedLeaf, elementTarget, watchPopouts } from './windows';
import { clearImportValue } from './import-properties';
import { DEFAULT_NOTES_FOLDER, DEFAULT_PROJECTS_FOLDER } from './constants';
import { WritingSync, preferenceFolder } from './writing-sync';
import { historyFolder, localKey, selectStorageProfile, refreshLegacyLibraryTitle } from './storage-profile';
import { presentHistoryExport } from './modals/history-result';
import { AttachmentSaveError, locationNotice } from './modals/result-notice';
import { scanDetails, importIssue, localizedRow, reportCell, reportName, importReport } from './importer/report';
import { userMessage } from './user-message';
import type { EditorState, Text as EditorText } from '@codemirror/state';
import { noteVaultChange, RemovalPlan, stamp } from './removal-plan';
import { reviewTrashOnce, type TrashReview } from './trash-review';
import { readProjectCopy, createProjectCopy } from './project-import';
import { buildProjectZip } from './project-share';
import { MobileExportReceipt, mobileShareFile } from './modals/mobile-export';
import { MarkdownBundle } from './markdown-bundle';
import { SheetVisits, type VisitDirection, type VisitIntent } from './sheet-visits';
import { syncSheetNavigation } from './views/sheet-navigation';
import { updateCaption } from './media-caption';
import { syncFormatBar } from './views/format-bar';
import { syncQuickSearchButton } from './views/quick-search-button';
import { KeywordManager, KeywordPopover } from './modals/desktop-keywords';
import { extractSheetKeywords } from './repository';
import { syncPhoneHeader } from './views/phone-sheet-nav';
import { observePhoneFind } from './views/phone-find';
import {
  addIcon,
  removeIcon,
  type Command,
  type Component,
  type Editor,
  FileView,
  ItemView,
  MarkdownView,
  Menu,
  normalizePath,
  Notice,
  Platform,
  Plugin,
  setIcon,
  TFile,
  TFolder,
  WorkspaceLeaf,
} from 'obsidian';
import {
  PROP_ID,
  PROP_GOAL,
  isInternalProjectFolder,
  isInternalNoteFolder,
  PROJECT_FILE,
  PROJECT_ARCHIVE_FOLDER,
  EXPORTS_FOLDER,
  PROP_ATTACHMENTS,
  PROP_NOTE,
  PROP_NOTES,
  PROP_PROJECT_SOURCE_ID,
  PROP_SOURCE_KEYWORDS,
  PROP_SOURCE_NOTE,
  PROP_SOURCE_NOTES,
  VIEW_TYPE_WRITER_LIBRARY,
  VIEW_TYPE_WRITER_SHEET_LIST,
} from './constants';
import { attachPaths, mediaFolder, mediaPaths, mediaReference, resolveMedia, newIdentity, propertiesOf, sheetId } from './sheet-model';
import { sourceIndex } from './importer/source-index';
import { AttachmentRepository, redundantUlyssesLines, unlinkAttachment, type AttachmentRecord } from './attachments';
import { localized } from './i18n';
import { OdysseyLock } from './lock';
import {
  scanUlyssesSources,
  sourceFiles,
  type ImportCandidate,
  type ImportScan,
  type ScanLimits,
} from './importer/textbundle';
import {
  isBackupTrashGroup,
  scanUlyssesBackupArchive,
  scanUlyssesBackupFiles,
  type BackupGroupAppearance,
  type BackupImportPlan,
} from './importer/ulysses-backup';
import {
  importCandidatesToNotes,
  importCandidatesToProject,
  restoreImportedFileDates,
  type ImportScanIssues,
  type RestoreImportedDatesResult,
} from './importer/vault-importer';
import { editStart, incomingDocument, SheetHistory, type Snapshot } from './sheet-history';
import { rememberOrigin, removeRestoreFooter, syncRestoreFooter } from './views/restore-footer';
import { guardPhoneSheetSwipe } from './views/phone-sheet-swipe';
import { SheetHistoryModal } from './modals/sheet-history-modal';
import { LibraryShortcuts } from './library-shortcuts';
import { SearchReveal, searchHighlight } from './search-reveal';
import type { SearchRequest } from './sheet-search';
import { ReadingPositions } from './reading-positions';
import { SheetReadCache, SheetReadError } from './sheet-read-cache';
import { editorOpening, SheetNamer, temporaryName } from './sheet-naming';
import { SheetNamesModal } from './modals/sheet-names-modal';
import { LibraryUpgradeModal } from './modals/library-upgrade-modal';
import type { UpgradeResult } from './importer/library-upgrade';
import { ThemeImportModal } from './modals/theme-import';
import { MigrationFlow, type ImportPage } from './modals/migration-modal';
import { enhanceOdysseyMedia } from './media-enhancer';
import {
  modifyPreservingDates,
  applyDatesIfCurrent, dateSnapshot, hasDivergingBuffer,
  processFrontMatterPreservingDates,
} from './metadata';
import { noteDraftKey } from './note-drafts';
import { NotebookNavigatorBridge } from './notebook-navigator';
import { NotesRepository } from './notes/notes-repository';
import {
  promptForConfirmation,
  promptForDateTime,
  promptForExportFormat,
  promptForGoal,
  promptForGroup,
  promptForGroupAppearance,
  promptForKeywords,
  promptForName,
  promptForProject,
} from './modals/prompts';
import { PhoneAppearanceModal } from './modals/phone-appearance';
import { FolderAppearanceModal } from './modals/folder-appearance-modal';
import { WritingRepository } from './repository';
import { ProjectModeController } from './project-mode';
import { MoveSheetModal } from './modals/move-sheet-modal';
import { iosPhoneInterface, nativePhoneUI, PhoneMenu } from './views/phone-menu';
import { ManuscriptStudioSettingTab } from './settings';
import {
  DEFAULT_SETTINGS,
  type FolderAppearance,
  type ImportRunResult,
  type LibraryDocumentType,
  type ManuscriptStudioSettings,
  type NotesSortPreference,
  type ProjectRecord,
  type SheetRecord,
} from './types';
import {
  clampGoal,
  countWords,
  createWriterId,
  dirname,
  formatCount,
  isWithinPath,
  isLibraryDocument,
  isNativeFile,
  joinPath,
  combineMarkdownBodies,
  rewriteRelativeMarkdownLinks,
  sanitizeName,
  stripFrontmatter,
  timestampForPath,
} from './utils';
import { WriterLibraryView } from './views/library-view';
import {
  VIEW_TYPE_WRITER_DASHBOARD,
  WriterDashboardView,
  PhoneInspector,
  extractNotes,
} from './views/dashboard-view';
import { WriterSheetListView } from './views/sheet-list-view';
import {
  formatReadingDuration,
  formatStatisticDecimal,
  writingStatistics,
} from './writing-statistics';
import {
  parseUlyssesTheme,
  themeCopy,
  themeNameLimit,
  type UlyssesMarkupStyle,
  type UlyssesThemeMode,
  type UlyssesThemePreset,
} from './themes/ulysses-theme';
import { ODYSSEY_F7_ICONS } from './icons';
import { extrasTint, projectIcon } from './appearance-icons';
import { WRITER_GLYPHS } from './writer-glyphs';
import { guideDefaultTheme, communityThemeName } from './views/default-theme-guide';
import { guideNativeInterface } from './views/native-interface-guide';
import { settingsHost } from './views/settings-guide';
import { applyWritingTheme, removeWritingTheme } from './themes/writing-appearance';
import { MATERIAL_ICON } from './material-icon';

export default class ManuscriptStudioPlugin extends Plugin {
  private get mainDocument(): Document { return workspaceDocument(this.app?.workspace); }

  settings: ManuscriptStudioSettings = {
    ...DEFAULT_SETTINGS,
    importedThemes: [],
    folderAppearances: {},
    folderAppearanceArchive: {},
    navigationOrders: {},
    notesSorts: {},
    notesDocumentOrders: {},
    nativeDocumentOrders: {},
    nativeTrashOrigins: {},
  };
  repository!: WritingRepository;
  notesRepository!: NotesRepository;
  notebookNavigator!: NotebookNavigatorBridge;
  projectMode!: ProjectModeController;
  /** Suspend pending actions when the page exits. */
  lock!: OdysseyLock;
  private odysseySettingsTab?: ManuscriptStudioSettingTab;
  private statusBarItem: HTMLElement | null = null;
  private drawerRepairTimer: number | null = null;
  private drawerRepairInFlight = false;
  private focusMode = false;
  private refreshTimer: number | null = null;
  private phoneInteraction = 0;
  get phoneNavigationEpoch(): number { return this.phoneInteraction; }
  history!: SheetHistory;
  shortcuts?: LibraryShortcuts;
  private readonly searchReveal = new SearchReveal();
  private trackingOpens = false;
  private visits = new WeakMap<WorkspaceLeaf, SheetVisits>();
  private readonly shownSheets = new WeakMap<WorkspaceLeaf, TFile>();
  private positions?: ReadingPositions;
  private statusTimer: number | null = null;
  private writingLeafSyncTimer: ReturnType<typeof setTimeout> | number | null = null;
  private statusUpdateToken = 0;
  private migrationModal: MigrationFlow | null = null;
  private migrationRun: Promise<ImportRunResult> | null = null;
  private migrationScan: Promise<ImportScan | BackupImportPlan> | null = null;
  private notebookNavigatorReady = false;
  private notebookNavigatorInit: Promise<void> | null = null;
  private fileFollowSequence = 0;
  private fileFollowQueue: Promise<void> = Promise.resolve();
  /**
   * The file selected in Ulixes's sheet list owns the whole navigation
   * transaction. Obsidian can announce an active-leaf change while
   * getActiveFile() still points at the previous sheet, so workspace events
   * must not be allowed to replace this destination until openFile settles.
   */
  private explicitNavigationPath: string | null = null;
  // Unlike fileFollowSequence, this token is not advanced by Obsidian's
  // own file-open event during a navigation.
  private navigationRequest = 0;
  private clearingRequest?: number;

  // During a slow native open the old file can still appear active. Choosing
  // its folder again must supersede the pending navigation or empty editor.
  get editorNavigationId(): number { return this.navigationRequest; }

  get editorNavigationPending(): boolean {
    return this.explicitNavigationPath !== null || this.clearingRequest === this.navigationRequest;
  }

  private readonly leafOpens = new WeakMap<WorkspaceLeaf, Promise<void>>();
  private readonly openingTargets = new Map<number, TFile>();
  private writingStatsPopover: {
    element: HTMLElement;
    close(): void;
  } | null = null;
  private writingGoalPopover: {
    element: HTMLElement;
    close(): void;
  } | null = null;
  private sheetListView: WriterSheetListView | null = null;
  // Undefined until the first document event, null after leaving a sheet.
  private lastWritingSheet: TFile | null | undefined;
  private repairingSheetList: Promise<void> | null = null;
  private unloading = false;
  private sheetNamer?: SheetNamer;
  private inspectorRefreshTimer: number | null = null;
  private openingInitialInspector = false;
  private inspectorInitialized = false;
  private inspectorIntent = 0;
  private lastDockInput = 0;
  private static get inspectorKey(): string { return localKey('desktop-inspector-initialized'); }
  // While the host restores its tabs, do not follow its editor into a Project.
  private readonly visibleProperties = new WeakMap<HTMLElement, TFile>();
  private phoneLaunchPending = false;
  private phoneRestoredPath: string | null | undefined;
  private allowingSheetListClose = false;

  async onload(): Promise<void> {
    if (Platform.isPhone && Platform.isIosApp) {
      this.deferRestoredEditor();
    }
    this.lock = new OdysseyLock(this);
    this.lock.protectStartup();
    // The Framework7 set (MIT) mirrors the SF Symbols the reference draws.
    for (const [id, svg] of Object.entries(ODYSSEY_F7_ICONS)) addIcon(id, svg);
    this.unloading = false;
    for (const [id, svg] of Object.entries(WRITER_GLYPHS)) addIcon(id, svg);
    addIcon('odyssey-material', MATERIAL_ICON);
    addIcon('odyssey-share', [
      '<path d="M12 3v12" />',
      '<path d="m7 8 5-5 5 5" />',
      '<path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />',
    ].join(''));
    this.register(() => {
      for (const id of [...Object.keys(ODYSSEY_F7_ICONS), ...Object.keys(WRITER_GLYPHS), 'odyssey-material','odyssey-share']) removeIcon(id);
    });
    try {
      if (this.guardMobileSettings()) {
        if (!await this.preparePhoneSettings()) {
          this.releaseRestoredEditor?.();
          return;
        }
      } else {
        await this.loadSettings();
      }
    } finally {
      // A failed settings read must not strand the user behind a blank curtain.
      if (!this.unloading) this.lock.start();
    }
    // Only the old desktop build persisted this field, even when disabled.
    selectStorageProfile(typeof this.settings.lockOnStart === 'boolean');
    if (this.unloading) return;
    const warn = (unverified=false) => new Notice(unverified ? this.t(
      '写作设置同步已暂停。请保留两份设置，核对同步服务中的版本后再试。',
      'Writing sync paused. Keep both copies and check the versions in your sync service before retrying.'
    ) : this.t('写作设置暂未同步，请检查文库同步和可用空间。',
      'Writing settings haven’t synced. Check vault sync and available space.'));
    try {
      this.writingSync = new WritingSync(this.app,this.settings,isStoredThemePreset,
        () => !this.unloading && !this.savingSettings && !this.lock?.isLocked() && !this.mainDocument.hidden,
        () => {
          this.applyAppearanceClass();
          this.refreshWritingAppearance();
          this.odysseySettingsTab?.refreshWritingSettings();
          if (this.externalSettingsPending) void this.reconcileWritingSettings();
        },warn,!this.newInstallation);
    } catch { warn(); }
    this.sheetNamer = new SheetNamer(this.app, () => new Notice(this.t(
      '请核对标题和文件名。自动改名或同步可能尚未完成。', 'Check the title and filename. Automatic renaming or syncing may be incomplete.',
    )), file => this.isOdysseyWritingFile(file), file => this.settings.followImportedTitles === true
      && (isWithinPath(file.path, this.settings.notesFolder) || isWithinPath(file.path, this.repository.rootPath)));
    this.repository = new WritingRepository(this.app, () => this.settings, {
      openSheets: () => this.projectReader(),
      verifyRemoval: () => this.verifySettingsCurrent(),
      allowed: () => !this.unloading && !this.lock?.isLocked() && !this.externalSettingsPending && safeRoots(this.settings),
    });
    this.notesRepository = new NotesRepository(
      this.app,
      () => this.settings.notesFolder,
      () => this.settings.rootFolder,
      () => this.settings.defaultGoalWords,
      () => this.settings.language,
    );
    this.notebookNavigator = new NotebookNavigatorBridge(this.app, {
      findProjectRoot: (file) => this.repository.findProjectRoot(file),
      enterProject: (projectRoot) => this.projectMode.enter(projectRoot).then(() => undefined),
    }, (chinese, english) => this.t(chinese, english));
    this.projectMode = new ProjectModeController(this);
    if (Platform.isPhone) this.register(observePhoneDrawers(this.mainDocument));
    this.observeDocumentSearch(this.mainDocument, this);
    this.applyAppearanceClass();

    this.registerView(
      VIEW_TYPE_WRITER_LIBRARY,
      (leaf) => new WriterLibraryView(leaf, this),
    );
    this.registerView(
      VIEW_TYPE_WRITER_SHEET_LIST,
      (leaf) => new WriterSheetListView(leaf, this),
    );
    this.registerView(
      VIEW_TYPE_WRITER_DASHBOARD,
      (leaf) => new WriterDashboardView(leaf, this),
    );

    this.addRibbonIcon('book-open', this.t('打开 Ulixes', 'Open Ulixes'), () => void this.activateLibrary());
    if (Platform.isDesktopApp) {
      this.statusBarItem = this.addStatusBarItem();
      this.statusBarItem.addClass('manuscript-studio-status');
    }

    this.history = new SheetHistory(this.app, file => this.canUseHistory(file),
      (zh, en) => this.t(zh, en), message => new Notice(message), undefined, this.settings.migratedLibraryAt,
      () => this.lock?.isLocked() ?? false, this.newInstallation);
    this.register(this.history.observeVersions(()=>{
      this.reviewRevision++;
      this.scheduleWritingLeafClassSync();
    }));
    this.shortcuts = new LibraryShortcuts(this.app, file => this.canUseHistory(file), () =>
      new Notice(this.t('本机无法保存文库快捷方式，仅本次会话有效。', 'Library shortcuts are only available for this session.')), this.history.owners);
    if (this.settings.migratedLibraryAt) this.shortcuts.move('Ulysses', 'Ulixes');
    this.shortcuts.enableFilters(() => !this.unloading && !this.lock?.isLocked(), () =>
      new Notice(this.t('部分过滤器暂时无法同步，已保留原有规则。', 'Some filters could not sync. Existing rules were kept.')));
    this.registerEditorExtension(searchHighlight);
    this.registerEditorExtension(incomingDocument);
    this.registerEditorExtension(editStart);
    this.odysseySettingsTab = new ManuscriptStudioSettingTab(this.app, this);
    this.addSettingTab(this.odysseySettingsTab);
    if (!safeRoots(this.settings)) {
      this.releaseRestoredEditor?.();
      new Notice(this.t('请检查设置中的笔记和项目文件夹，再重新加载 Ulixes。','Check the Notes and Projects folders in Settings, then reload Ulixes.'), 0);
      return;
    }
    this.registerCommands();
    this.phoneLaunchPending = Platform.isPhone;
    this.positions = new ReadingPositions(this.app, file => this.isOdysseyWritingFile(file));
    this.history.mount(this);
    this.positions.mount(this);
    this.registerWorkspaceEvents();
    this.registerMarkdownPostProcessor((element, context) => {
      enhanceOdysseyMedia(
        this.app,
        element,
        context.sourcePath,
        (file) => this.isOdysseyWritingFile(file),
      );
    });

    this.app.workspace.onLayoutReady(() => {
      if (this.unloading) return;
      this.app.workspace.iterateAllLeaves(leaf => {
        if (leaf.view instanceof MarkdownView && leaf.view.file) this.shownSheets.set(leaf, leaf.view.file);
      });
      this.trackingOpens = true;
      this.history.connect(this);
      this.watchWritingSync();
      this.watchFilters();
      this.shortcuts?.recoverIfNeeded();
      const restored = this.app.workspace.getActiveFile();
      this.sheetNamer?.focus(restored);
      if (restored) void this.history?.checkSavedAppend?.(restored);
      if (restored && this.isOdysseyWritingFile(restored)) this.lastWritingSheet = restored;
      const firstLibrary = this.isNewLibrary();
      void this.initializeLibraryFolders().then(async prepared => {
        if (prepared && !this.lock?.isLocked()) await this.openPhoneLibraryAtStartup().catch((error) => {
          this.leavePhoneStartup();
          new Notice(this.t(`无法打开文库：${userMessage(error, this.t.bind(this))}`, `Could not open Library: ${userMessage(error, this.t.bind(this))}`));
        });
        if (this.unloading) return;
        if (Platform.isMobile) {
          const workspace = this.app.workspace;
          for (const leaf of workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)) {
            void refreshLegacyLibraryTitle(leaf).then(changed => {
              if (changed && !this.unloading) workspace.requestSaveLayout();
            }).catch(() => { /* A closed drawer can be loaded on next reveal. */ });
          }
        }
        if (prepared) {
          this.pendingFirstEntry = {firstLibrary};
          await this.finishFirstEntry();
          if (this.phoneDrawerCheckUntil > Date.now()) this.schedulePhoneDrawerRepair();
        }
        void this.bindNotebookNavigator();
        await this.ensureEditorAfterSheetList();
        this.syncWritingLeafClasses();
        void this.updateStatusBar();
      }).finally(() => {
        this.phoneLaunchPending = false;
        if (this.phoneRestoredPath === undefined) this.releaseRestoredEditor?.();
      });
    });
    const navigatorBindTimer = window.setInterval(() => void this.bindNotebookNavigator(), 2500);
    this.registerInterval(navigatorBindTimer);
    this.mountPhoneBackSwipe();

  }


  private watchWritingSync(): void {
    const resume = () => {
      if (this.mainDocument.hidden) {
        this.stopSetupGuides();
        return;
      }
      if (this.unloading || this.lock?.isLocked()) return;
      this.recheckEntryTheme();
      void this.writingSync?.sync();
      this.history.resumeSharing();
    };
    this.registerDomEvent(this.mainDocument,'visibilitychange',resume);
    this.registerEvent(this.app.workspace.on('css-change', () => this.onHostStyleChange()));
    this.registerDomEvent(window,'focus',()=>void this.writingSync?.sync());
    if (Platform.isPhone && Platform.isIosApp) {
      const recheck = () => this.showNativeAdvice();
      this.registerDomEvent(window, 'focus', recheck);
      this.registerEvent(this.app.workspace.on('layout-change', recheck));
    }
    this.registerDomEvent(window,'pageshow',resume);
    this.registerInterval(window.setInterval(()=>void this.writingSync?.sync(false),15000));
    const incoming = (file:{path:string}) => {
      if (file.path.startsWith(preferenceFolder+'/')) this.writingSync?.request();
      if (this.history.sync?.active && file.path.startsWith(historyFolder+'/')) this.history.sync.request();
    };
    this.registerEvent(this.app.vault.on('create',incoming));
    this.registerEvent(this.app.vault.on('modify',incoming));
    this.registerEvent(this.app.vault.on('rename',incoming));
    void this.writingSync?.sync();
  }

  private watchFilters(): void {
    // JSON on iCloud may arrive without a Markdown metadata event.
    let fetchingFilters = false;
    const windows = new Set<Document>([this.mainDocument]);
    const loadFilters = async (force = true) => {
      if (fetchingFilters || this.unloading || this.lock?.isLocked() || ![...windows].some(doc => !doc.hidden)) return;
      fetchingFilters = true;
      try { if (await this.shortcuts?.refreshFilters(force) && !this.unloading) this.scheduleLibraryRefresh(); }
      finally { fetchingFilters = false; }
    };
    void loadFilters();
    this.registerDomEvent(this.mainDocument, 'visibilitychange', () => void loadFilters());
    this.registerDomEvent(window, 'focus', () => void loadFilters());
    watchPopouts(this, (doc, scope) => {
      windows.add(doc);
      scope.register(() => windows.delete(doc));
      scope.registerDomEvent(doc, 'visibilitychange', () => void loadFilters());
      if (doc.defaultView) scope.registerDomEvent(doc.defaultView, 'focus', () => void loadFilters());
      if (!doc.hidden) void loadFilters();
    });
    this.registerInterval(window.setInterval(() => void loadFilters(false), 15000));
  }

  onunload(): void {
    if (this.drawerRepairTimer !== null) window.clearTimeout(this.drawerRepairTimer);
    if (this.drawerRepairInFlight) this.mainDocument.body.removeClass('manuscript-studio-drawer-repair');
    if (Platform.isPhone) PhoneMenu.dismiss(this.mainDocument);
    this.searchReveal.cancel();
    this.writingSync?.dispose();
    this.history?.dispose();
    this.unloading = true;
    this.migrationModal?.close();
    this.cancelPrivateRequests();
    this.positions?.cancel();
    this.positions?.flush();
    this.sheetNamer?.dispose();
    if (this.inspectorRefreshTimer !== null) window.clearTimeout(this.inspectorRefreshTimer);
    this.phoneInspector?.close();
    this.closeWritingStatsPopover();
    this.closeWritingGoalPopover();
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    this.statusUpdateToken++;
    this.cancelScheduledStatusUpdate();
    if (this.writingLeafSyncTimer !== null) hostTimers().clearTimeout(this.writingLeafSyncTimer);
    this.projectMode?.dispose();
    this.notebookNavigator?.dispose();
    // These classes belong to the main workspace, even if a popout is focused.
    const body = this.mainDocument.body;
    body.querySelector(':scope > .ms-focus-tip')?.remove();
    body.removeClass('ms-native-workspace', 'manuscript-studio-focus', 'ms-focus-zone-library', 'ms-focus-zone-sheet-list',
      'ms-focus-zone-editor', 'manuscript-studio-document-active',
      'manuscript-studio-notes-mode', 'manuscript-studio-project-mode');
    removeWritingTheme(body);
    for (const doc of this.themedWindows) this.clearWindowTheme(doc);
    this.app.workspace.iterateAllLeaves((leaf) => {
      const host = leaf.view.containerEl;
      host.removeClass('ms-writing-leaf', 'ms-sheet-editor', 'ms-show-properties', 'ms-material-sheet', 'ms-archived-project',
        'ms-native-document-leaf', 'ms-find-open', 'ms-find-mounted', 'ms-find-visible',
        'ms-has-goal', 'ms-goal-mounted', 'is-focus-target');
      host.removeAttribute?.('data-ms-reviewing');
      if (host.ownerDocument?.body.hasClass('manuscript-studio-popout')) {
        host.ownerDocument.body.removeClass('manuscript-studio-popout', 'manuscript-studio-focus', 'manuscript-studio-project-mode');
      }
      // A reload reuses the leaf. No control may keep a listener bound to
      // the previous plugin instance, even if the next render finds it.
      const editor = host.querySelector<HTMLElement>('.cm-content');
      if (editor) this.syncArchiveReadOnly(editor, false);
      host.querySelector('.ms-hide-interface-toggle')?.remove();
      host.querySelector('.ms-sheet-export-toggle')?.remove();
      host.querySelector('.ms-sheet-find-toggle')?.remove();
      host.querySelector('.ms-phone-empty')?.remove();
      host.querySelector('.ms-phone-editor-bar')?.remove();
      this.removeIosSheetNav(host);
      this.restorePhoneMenu(host);
      this.restorePhoneBackControl(host);
      leaf.view.containerEl.querySelector('.ms-visit-nav')?.remove();
      syncQuickSearchButton(host, false, '', () => {});
      leaf.view.containerEl.querySelector('.ms-format-bar')?.remove();
      leaf.view.containerEl.querySelector('.ms-return-to-sheet')?.remove();
      const tabs = leaf.view.containerEl.closest?.('.workspace-tabs') as HTMLElement | null | undefined;
      tabs?.removeClass('manuscript-studio-document-tabs', 'ms-native-front');
      leaf.view.containerEl.querySelector('.ms-writing-tracker')?.remove();
      leaf.view.containerEl.querySelector('.ms-review-edits')?.remove();
      removeRestoreFooter(host.querySelector('.ms-restore-origin'));
      leaf.view.containerEl.querySelector('.ms-writing-goal-indicator')?.remove();
      leaf.view.containerEl.querySelector('.ms-dashboard-toggle')?.remove();
    });
  }

  private missingLibrarySettings = false;
  private newInstallation = false;

  private writingSync?: WritingSync;
  private persistedSettings?: string;
  private savingSettings = 0;
  private settingsWrites: Promise<void> = Promise.resolve();
  private externalSettingsPending = false;

  // The first layout can still be tablet-width when the mobile app
  // restores its plugins. Never use viewport width to decide data safety.
  private guardMobileSettings(): boolean {
    return Platform.isMobileApp || Platform.isMobile || Platform.isPhone;
  }

  private phoneSettingsPaused = false;

  private phoneDataPath(): string {
    const dir = this.manifest.dir || (this.app.vault.configDir + '/plugins/' + this.manifest.id);
    return normalizePath(dir + '/data.json');
  }

  private markPhoneSettings(path: string): void {
    try { this.app.saveLocalStorage('ulixes:settings-seen:' + path, true); }
    catch { /* The file check still runs if storage is unavailable. */ }
  }

  // Null can mean either a first installation or unreadable settings.
  private async checkedSettings(): Promise<unknown> {
    if (!this.guardMobileSettings()) return this.loadData();
    if (this.phoneSettingsPaused) throw this.settingsConflict();
    const path = this.phoneDataPath();
    const adapter = this.app.vault.adapter;
    const raw: unknown = await this.loadData();
    if (raw == null) {
      if (await adapter.exists(path) || this.app.loadLocalStorage('ulixes:settings-seen:' + path) === true) {
        throw this.settingsConflict();
      }
      return null;
    }
    // Protect against a cached loadData result while sync replaces the file.
    const disk: unknown = JSON.parse(await adapter.read(path));
    if (!isObjectRecord(disk) || JSON.stringify(disk) !== JSON.stringify(raw)) throw this.settingsConflict();
    this.markPhoneSettings(path);
    return raw;
  }

  private async preparePhoneSettings(): Promise<boolean> {
    for (const delay of [0, 300, 950]) {
      if (delay) await new Promise<void>(resolve => window.setTimeout(resolve, delay));
      if (this.unloading) return false;
      try {
        await this.loadSettings();
        return !this.unloading;
      } catch { /* A partial file may become readable on the next attempt. */ }
    }
    if (this.unloading) return false;
    this.phoneSettingsPaused = this.externalSettingsPending = true;
    const message = this.t('暂时无法读取 Ulixes 设置。请等同步完成后重新打开 Obsidian。',
      'Ulixes settings are unavailable. Let sync finish, then reopen Obsidian.');
    // Keep restored tabs legible without starting repositories with default paths.
    for (const type of [VIEW_TYPE_WRITER_LIBRARY, VIEW_TYPE_WRITER_SHEET_LIST, VIEW_TYPE_WRITER_DASHBOARD]) {
      this.registerView(type, leaf => new class extends ItemView {
        getViewType(): string { return type; }
        getDisplayText(): string { return 'Ulixes'; }
        async onOpen(): Promise<void> {
          this.contentEl.createDiv({cls:'ms-settings-unavailable', text:message, attr:{role:'status'}});
        }
      }(leaf));
    }
    new Notice(message, 0);
    return false;
  }

  async loadSettings(): Promise<void> {
    const raw: unknown = await this.checkedSettings();
    if (raw != null && (!isObjectRecord(raw)
      || ('notesFolder' in raw && !validRoot(raw.notesFolder))
      || ('rootFolder' in raw && !validRoot(raw.rootFolder))
      || ('importedThemes' in raw && !Array.isArray(raw.importedThemes)))) {
      const message = this.t('设置格式异常，已停止加载。请检查同步和设置备份。',
        'Invalid settings. Loading stopped. Check sync and your settings backup.');
      if (!this.guardMobileSettings()) new Notice(message);
      throw new Error(message);
    }
    const stored = raw as Partial<ManuscriptStudioSettings> | null;
    this.persistedSettings = JSON.stringify(stored ?? null);
    this.externalSettingsPending = false;
    this.newInstallation = stored == null;
    this.missingLibrarySettings = !stored?.notesFolder || !stored.rootFolder;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(stored ?? {}),
      // Previous versions treated a missing preference as off. Do not opt an
      // existing library into file renames on upgrade.
      followImportedTitles: stored == null ? DEFAULT_SETTINGS.followImportedTitles : stored.followImportedTitles === true,
      importedThemes: [...(stored?.importedThemes ?? [])],
      folderAppearances: { ...(stored?.folderAppearances ?? {}) },
      folderAppearanceArchive: { ...(stored?.folderAppearanceArchive ?? {}) },
      navigationOrders: { ...(stored?.navigationOrders ?? {}) },
      notesSorts: { ...(stored?.notesSorts ?? {}) },
      notesDocumentOrders: { ...(stored?.notesDocumentOrders ?? {}) },
      nativeDocumentOrders: { ...(stored?.nativeDocumentOrders ?? {}) },
      nativeTrashOrigins: { ...(stored?.nativeTrashOrigins ?? {}) },
    };
    const favorites = this.settings.favoriteKeywords;
    if (favorites !== undefined) this.settings.favoriteKeywords = Array.isArray(favorites)
      ? [...new Set(favorites.filter(word => typeof word === 'string' && word.trim()))] : [];
    this.settings.defaultGoalWords = Math.max(0, Math.round(Number(this.settings.defaultGoalWords) || 0));
    this.settings.focusLineWidth = Math.max(560, Math.min(980, Number(this.settings.focusLineWidth) || 760));
    if (!['default','serif','sans','mono'].includes(this.settings.writingFont ?? '')) this.settings.writingFont = 'default';
    if (!['default','compact','loose'].includes(this.settings.writingSpacing ?? '')) this.settings.writingSpacing = 'default';
    this.settings.manuscriptLight = this.settings.manuscriptLight !== false;
    this.settings.showArchivedProjects = this.settings.showArchivedProjects !== false;
    this.settings.includeProjectsInGlobalFilters = this.settings.includeProjectsInGlobalFilters !== false;
    const included = this.settings.globalExternalFolders;
    this.settings.globalExternalFolders = Array.isArray(included)
      ? [...new Set(included.filter(path => typeof path === 'string' && isOtherFolderPath(path, this.settings)))]
      : [];
    this.settings.importedDateRepairVersion = Math.max(
      0,
      Math.round(Number(this.settings.importedDateRepairVersion) || 0),
    );
    this.settings.language = ['auto', 'zh-CN', 'en'].includes(this.settings.language)
      ? this.settings.language
      : 'auto';
    this.settings.importedThemes = Array.isArray(this.settings.importedThemes)
      ? this.settings.importedThemes.filter(isStoredThemePreset)
      : [];
    this.settings.editorTheme = typeof this.settings.editorTheme === 'string'
      ? this.settings.editorTheme
      : 'freestraction';
    if (!['freestraction', 'simple'].includes(this.settings.editorTheme)
      && !this.settings.importedThemes.some((theme) => theme.id === this.settings.editorTheme)) {
      this.settings.editorTheme = 'freestraction';
    }
    this.settings.folderAppearances = this.settings.folderAppearances
      && typeof this.settings.folderAppearances === 'object'
      ? this.settings.folderAppearances
      : {};
    this.settings.folderAppearanceArchive = this.settings.folderAppearanceArchive
      && typeof this.settings.folderAppearanceArchive === 'object'
      ? {
        ...this.settings.folderAppearanceArchive,
        ...this.settings.folderAppearances,
      }
      : { ...this.settings.folderAppearances };
    this.settings.navigationOrders = this.settings.navigationOrders
      && typeof this.settings.navigationOrders === 'object'
      ? Object.fromEntries(Object.entries(this.settings.navigationOrders)
        .filter(([, paths]) => Array.isArray(paths))
        .map(([key, paths]) => [key, [...new Set(paths.filter((path): path is string => typeof path === 'string'))]]))
      : {};
    this.settings.notesSorts = this.settings.notesSorts
      && typeof this.settings.notesSorts === 'object'
      ? Object.fromEntries(Object.entries(this.settings.notesSorts)
        .filter((entry): entry is [string, NotesSortPreference] => {
          const value = entry[1];
          return Boolean(value)
            && typeof value === 'object'
            && ['manual', 'title', 'modified', 'created'].includes(value.mode)
            && typeof value.reverse === 'boolean';
        }))
      : {};
    this.settings.notesDocumentOrders = this.settings.notesDocumentOrders
      && typeof this.settings.notesDocumentOrders === 'object'
      ? Object.fromEntries(Object.entries(this.settings.notesDocumentOrders)
        .filter(([, paths]) => Array.isArray(paths))
        .map(([key, paths]) => [key, [...new Set(paths.filter((path): path is string => typeof path === 'string'))]]))
      : {};
    this.settings.rootFolder = normalizePath(this.settings.rootFolder.trim() || DEFAULT_PROJECTS_FOLDER);
    this.settings.notesFolder = normalizePath(this.settings.notesFolder.trim() || DEFAULT_NOTES_FOLDER);
  }

  private settingsConflict(): Error {
    return new Error(this.t('其他设备已更改设置。请等待同步完成后重启 Obsidian，未覆盖设置。',
      'Settings changed elsewhere. Wait for sync and restart Obsidian. Settings were not overwritten.'));
  }

  // Reject stale writes instead of merging dependent roots, orders and origins.
  // Obsidian has no cross-device compare-and-swap. Serialize our own writers.
  async verifySettingsCurrent(): Promise<void> {
    if (this.phoneSettingsPaused) throw this.settingsConflict();
    if (this.persistedSettings === undefined) return;
    let current: unknown;
    try { current = await this.checkedSettings(); }
    catch { this.externalSettingsPending = true; throw this.settingsConflict(); }
    if (JSON.stringify(current ?? null) !== this.persistedSettings) {
      this.externalSettingsPending = true;
      throw this.settingsConflict();
    }
    this.externalSettingsPending = false;
  }

  // The host can also copy data.json. Acknowledge only fields already
  // received independently. Never merge roots, orders, locks or trash origins.
  private async reconcileWritingSettings(): Promise<boolean> {
    const before = this.persistedSettings;
    if (!before || !this.writingSync || this.unloading || this.lock?.isLocked()) return false;
    try {
      const current:unknown = await this.checkedSettings();
      if (before!==this.persistedSettings || this.unloading || this.lock?.isLocked()
          || !this.writingSync.matchesExternal(JSON.parse(before) as unknown,current)) return false;
      this.persistedSettings = JSON.stringify(current);
      this.externalSettingsPending = false;
      return true;
    } catch { return false; }
  }

  async onExternalSettingsChange(): Promise<void> {
    await this.settingsWrites;
    if (this.unloading) return;
    try { await this.verifySettingsCurrent(); }
    catch {
      this.externalSettingsPending = true;
      await this.writingSync?.sync();
      if (!await this.reconcileWritingSettings()) new Notice(this.settingsConflict().message);
    }
  }

  private persistSettings(): Promise<void> {
    if (this.phoneSettingsPaused || !safeRoots(this.settings)) return Promise.reject(this.settingsConflict());
    const serialized = JSON.stringify(this.settings);
    this.savingSettings++;
    const write = this.settingsWrites.then(async () => {
      await this.verifySettingsCurrent();
      if (this.externalSettingsPending) throw this.settingsConflict();
      const saved = JSON.parse(serialized) as ManuscriptStudioSettings;
      await this.saveData(saved);
      if (this.guardMobileSettings()) this.markPhoneSettings(this.phoneDataPath());
      this.writingSync?.committed(saved);
      if (this.persistedSettings !== undefined) this.persistedSettings = serialized;
    }).finally(() => { this.savingSettings--; });
    this.settingsWrites = write.catch(() => undefined);
    return write;
  }

  async saveSettings(): Promise<void> {
    this.settings.folderAppearanceArchive = {
      ...(this.settings.folderAppearanceArchive ?? {}),
      ...this.settings.folderAppearances,
    };
    await this.persistSettings();
    this.applyAppearanceClass();
    this.refreshWritingAppearance();
  }

  /** Rebind theme variables to Markdown views that are already mounted. */
  private refreshWritingAppearance(): void {
    const workspace = this.app?.workspace as (typeof this.app.workspace & {
      trigger?: (event: string) => void;
    }) | undefined;
    if (!workspace) return;
    this.syncWritingLeafClasses();
    this.scheduleWritingLeafClassSync();
    workspace.trigger?.('css-change');
  }

  async setLibraryRoot(kind: 'projects' | 'notes', nextPath: string): Promise<void> {
    if (this.migrationRun || this.migrationScan || this.upgradingSheets || this.migrationModal?.isActive()) {
      throw new Error(this.t('请先完成导入或文库修复。','Finish importing or repairing the library first.'));
    }
    const next = normalizePath(nextPath);
    if (!validRoot(nextPath) || reservedChoice(next, this.settings)) {
      throw new Error(this.t('此位置由 Ulixes 保留，请选择其他文件夹。', 'Ulixes reserves this location. Choose another folder.'));
    }
    const previous = kind === 'projects' ? this.settings.rootFolder : this.settings.notesFolder;
    if (next === previous) return;
    // Selecting another library does not move any existing files or their preferences.
    const key = kind === 'projects' ? 'rootFolder' : 'notesFolder';
    const proposed = {...this.settings, [key]: next};
    const trash = libraryTrash(proposed);
    const existing = this.app.vault.getAbstractFileByPath(trash);
    const changingTrash = trash !== libraryTrash(this.settings);
    if (!safeRoots(proposed) || (changingTrash && existing && (!(existing instanceof TFolder) || existing.children.length))) {
      throw new Error(this.t('文库位置冲突，或新废纸篓已有内容。请检查文件夹。','Conflicting library paths or a nonempty new trash folder. Check the folders.'));
    }
    // A first move (including a whole group) would otherwise create a nonempty
    // directory before we ever see it empty. Never infer ownership afterwards.
    const epoch = this.lockEpoch;
    let prepared: TFolder | undefined;
    if (changingTrash) {
      const {notesFolder, rootFolder} = this.settings;
      const current = () => this.settings.notesFolder === notesFolder && this.settings.rootFolder === rootFolder
        && !this.unloading && !this.externalSettingsPending && !this.lock?.isLocked() && this.lockEpoch === epoch;
      await this.settingsWrites;
      await this.verifySettingsCurrent();
      if (!current()) throw this.settingsConflict();
      prepared = existing instanceof TFolder ? existing : await this.repository.ensureFolder(trash);
      const listing = await this.app.vault.adapter.list(trash);
      if (!current() || prepared.path !== trash || this.app.vault.getAbstractFileByPath(trash) !== prepared
        || prepared.children.length || listing.files.length || listing.folders.length) {
        throw new Error(this.t('新废纸篓已变化，请核对后重试。', 'The new trash folder changed. Check it and try again.'));
      }
    }
    this.settings[key] = next;
    try {
      await this.saveSettings();
    } catch (error) {
      if (this.settings[key] === next) this.settings[key] = previous;
      throw error;
    }
    if (libraryTrash(this.settings) === trash) {
      if (prepared) this.trashBinding = undefined;
      await this.observeTrash(prepared, epoch);
    }
    await this.rescanNotebookNavigator();
    await this.refreshLibraryViews();
  }

  // A folder name is not evidence of ownership. Bind only after seeing an
  // empty directory, and remember that decision locally, never through sync.
  private trashBinding?: {path:string; folder:TFolder};
  private async observeTrash(prepared?: TFolder, epoch = this.lockEpoch): Promise<void> {
    const path = libraryTrash(this.settings);
    const {vault} = this.app;
    const folder = vault.getAbstractFileByPath(path);
    if (!(folder instanceof TFolder) || !safeRoots(this.settings) || (prepared && folder !== prepared)) return;
    const key = localKey('verified-trash');
    try {
      if (prepared) await this.verifySettingsCurrent();
      const stat = await vault.adapter?.stat?.(path);
      if (prepared && stat?.type !== 'folder') return;
      const ctime = stat?.type === 'folder' && stat.ctime > 0 ? stat.ctime : undefined;
      const empty = !folder.children.length;
      if (empty && vault.adapter?.list) {
        const listing = await vault.adapter.list(path);
        if (listing.files.length || listing.folders.length) return;
      }
      if (vault.getAbstractFileByPath(path) !== folder || folder.path !== path
        || libraryTrash(this.settings) !== path || !safeRoots(this.settings) || this.unloading) return;
      // On a switch, only the exact directory checked before saving is eligible.
      // A previous local record must never override a failed empty check.
      if (prepared && (!empty || folder.children.length || this.lock?.isLocked()
        || this.lockEpoch !== epoch || this.externalSettingsPending)) return;
      if (empty && !folder.children.length) {
        this.trashBinding = {path,folder};
        if (ctime) this.app.saveLocalStorage(key,{path,ctime});
      } else if (!this.trashBinding && ctime) {
        // A provider may have replaced the directory while Obsidian was
        // closed. Without a matching creation time, leave its contents alone.
        const saved: unknown = this.app.loadLocalStorage(key);
        if (isObjectRecord(saved) && saved.path === path && saved.ctime === ctime) this.trashBinding = {path,folder};
      }
    } catch { /* Unavailable evidence never authorizes existing files. */ }
  }

  canEmptyLibraryTrash(): boolean {
    const path = libraryTrash(this.settings);
    const binding = this.trashBinding;
    return !!binding && binding.path === path && binding.folder.path === path && this.libraryPathsReady()
      && this.app.vault.getAbstractFileByPath(path) === binding.folder;
  }

  // A fresh device may first see a populated bin. Never adopt it or
  // reinterpret a binding invalidated by a replacement in this session.
  reviewLibraryTrash(plan: RemovalPlan, item?: TFile): TrashReview | undefined {
    const { vault } = this.app;
    const settings = this.settings;
    const { notesFolder, rootFolder } = settings;
    const notes = vault.getAbstractFileByPath(notesFolder);
    const projects = vault.getAbstractFileByPath(rootFolder);
    const folder = vault.getAbstractFileByPath(libraryTrash(settings));
    if (!(folder instanceof TFolder) || !folder.children.length
      || !(notes instanceof TFolder) || !(projects instanceof TFolder)) return;
    const epoch = this.lockEpoch;
    const writes = this.settingsWrites;
    const saved = this.persistedSettings;
    const current = () => !this.trashBinding && !this.unloading && !this.lock?.isLocked() && epoch === this.lockEpoch
      && !this.phoneSettingsPaused
      && !this.migrationRun && !this.migrationScan && !this.upgradingSheets
      && settings === this.settings && settings.notesFolder === notesFolder && settings.rootFolder === rootFolder
      && notes.path === notesFolder && projects.path === rootFolder
      && vault.getAbstractFileByPath(notesFolder) === notes && vault.getAbstractFileByPath(rootFolder) === projects
      && this.notesRepository.trashPath === folder.path && this.libraryPathsReady(() => undefined);
    if (!current()) return;
    return reviewTrashOnce(this.app, folder, plan, current, async afterFile => {
      // After a host move, a Base or Canvas origin cleanup can save settings.
      // Wait for that write before checking the next file against disk.
      await this.settingsWrites;
      await this.verifySettingsCurrent();
      if (!afterFile && (writes !== this.settingsWrites || saved !== this.persistedSettings)) throw this.settingsConflict();
    }, item);
  }

  handleThemeDrop(event: DragEvent): void {
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.some(file => /\.ultheme$/i.test(file.name))) return;
    // Do not let the editor insert a dropped theme as an attachment.
    event.preventDefault();
    event.stopImmediatePropagation();
    if (files.length === 1) void this.importUlyssesTheme(files[0]!);
    else new Notice(this.t('请每次拖入一个主题文件。','Drop one theme file at a time.'));
  }

  private themePreview?: ThemeImportModal;
  private importingTheme = false;

  async importUlyssesTheme(file: File): Promise<UlyssesThemePreset | null> {
    const epoch = this.lockEpoch;
    const allowed = () => !this.unloading && !this.lock?.isLocked() && this.lockEpoch === epoch;
    if (this.importingTheme || !allowed()) return null;
    this.importingTheme = true;
    try {
      const incoming = await parseUlyssesTheme(file);
      if (!allowed()) return null;
      if (!incoming.displayName.trim() || incoming.displayName.length > themeNameLimit) {
        new Notice(this.t('请将主题名称改为 1 至 512 个字符后再导入。','Use a theme name of 1 to 512 characters, then import again.'));
        return null;
      }
      const match = () => this.settings.importedThemes.find(item => item.id === incoming.id);
      const existing = match();
      this.themePreview = new ThemeImportModal(this.app, incoming, existing, this.t.bind(this), !this.settings.manuscriptLight);
      const choice = await this.themePreview.choose();
      if (!choice || !allowed()) return null;
      if (match() !== existing || (existing ? choice === 'apply' : choice !== 'apply')) {
        new Notice(this.t('主题已变更，请重新导入。','Themes changed. Please import again.'));
        return null;
      }
      const saved = this.settings.importedThemes;
      const theme = choice === 'copy' ? themeCopy(incoming, saved) : incoming;
      const previous = { importedThemes: saved, editorTheme: this.settings.editorTheme, manuscriptLight: this.settings.manuscriptLight };
      this.settings.importedThemes = choice === 'replace'
        ? saved.map(item => item === existing ? theme : item) : [...saved, theme];
      this.settings.editorTheme = theme.id;
      this.settings.manuscriptLight = true;
      try {
        await this.saveSettings();
      } catch (error) {
        Object.assign(this.settings, previous);
        throw error;
      }
      if (this.odysseySettingsTab?.containerEl.isConnected && this.odysseySettingsTab.containerEl.isShown()) {
        this.odysseySettingsTab.renderOverview();
      }
      new Notice(this.t(
        `已导入并应用主题：${theme.displayName}`,
        `Imported and applied theme: ${theme.displayName}`,
      ));
      return theme;
    } catch (error) {
      new Notice(this.t(
        `无法导入主题：${userMessage(error, this.t.bind(this))}`,
        `Could not import the theme: ${userMessage(error, this.t.bind(this))}`,
      ));
      return null;
    } finally {
      this.themePreview = undefined;
      this.importingTheme = false;
    }
  }

  async removeImportedTheme(themeId: string): Promise<void> {
    const theme = this.settings.importedThemes.find((item) => item.id === themeId);
    if (!theme) return;
    const { importedThemes, editorTheme, themeRemovals } = this.settings;
    this.settings.importedThemes = importedThemes.filter((item) => item.id !== themeId);
    if (editorTheme === themeId) this.settings.editorTheme = 'freestraction';
    try {
      this.writingSync?.recordRemoval(themeId);
      await this.saveSettings();
    } catch (error) {
      Object.assign(this.settings, { importedThemes, editorTheme, themeRemovals });
      throw error;
    }
    new Notice(this.t(
      `已移除主题：${theme.displayName}`,
      `Removed theme: ${theme.displayName}`,
    ));
  }

  t(chinese: string, english: string): string {
    return localized(this.settings.language, chinese, english);
  }

  /**
   * Swiping left in the Library also arrived at a blank page.
   *
   * Same leaf as the blank launch screen, reached the other way: swiping left
   * closes Obsidian's drawer, and behind the drawer is the main pane, which
   * holds nothing when no sheet is open.
   *
   * It reads as a dead screen because we made it one. `styles.css` hides
   * Obsidian's own call-to-action there — deliberately, and right for the
   * DESKTOP, where "closing a Project closes its book" leaves a quiet column
   * framed by the library and the Inspector. On a phone that same leaf is the
   * whole screen, so hiding its contents leaves a black rectangle.
   *
   * Unhiding the host's version is not the answer either: its "Create new
   * note" writes outside the Notes and Projects roots, which is the one thing
   * the library is built to guarantee. So the phone gets a line saying what is
   * true and the one action that is useful from here.
   */
  /**
   * A sheet could be swiped right back to the list, but the list could not be
   * swiped back to the level above it — and neither could a Project screen.
   *
   * The half that already worked was never ours: on a phone the library lives
   * in Obsidian's left drawer, so swiping right out of a sheet is the drawer
   * being pulled open. Inside the drawer there is no second drawer, so every
   * step below that had nobody listening.
   *
   * The first attempt hung the gesture off the library view and got Notes only
   * — measured, the Project screen's back chevron lives in the SHEET LIST
   * view, a different leaf. Rather than mount a second copy and keep them in
   * step, the swipe presses whatever back control the screen is already
   * showing. One rule, every screen, including any added later; and when no
   * back control is on screen there is nowhere to go, so the gesture stays out
   * of the way.
   *
   * Edge-only, so a swipe that starts on a row still belongs to the row. All
   * four listeners are passive and none calls preventDefault: whether or not
   * a touch turns out to be a back, Obsidian's drawer gesture and the list's
   * scrolling are left exactly as they were.
   */
  private mountPhoneBackSwipe(): void {
    if (!Platform.isPhone || typeof document === 'undefined') return;
    if (this.app?.workspace && this.mainDocument.defaultView) {
      this.register(guardPhoneSheetSwipe(this.mainDocument, this.app.workspace, () => {
        if (!this.unloading && !this.lock?.isLocked()) this.returnToLibraryOnPhone();
      }));
    }
    const EDGE = 24;
    const DISTANCE = 56;
    let startX = 0;
    let startY = 0;
    let gesture: { id: number; control: HTMLElement } | null = null;

    // A drawer translated off screen still has a nonzero width. Only the
    // library actually touched can own this swipe, never an editor or modal.
    const backControl = (target: EventTarget | null): HTMLElement | null => {
      if (!(domType(target, Element)) || target.closest('input, textarea, [contenteditable="true"]')) return null;
      const library = target.closest('.manuscript-studio-library');
      const control = library?.querySelector<HTMLElement>('.ms-phone-search-close')
        ?? library?.querySelector<HTMLElement>('.ms-mobile-structure-button, .ms-project-close-corner');
      if (!control) return null;
      const rect = control.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < window.innerWidth
        && rect.bottom > 0 && rect.top < window.innerHeight ? control : null;
    };

    this.registerDomEvent(this.mainDocument, 'touchstart', (event: TouchEvent) => {
      gesture = null;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || !touch || touch.clientX > EDGE) return;
      const control = backControl(event.target);
      if (!control) return;
      startX = touch.clientX;
      startY = touch.clientY;
      gesture = { id: touch.identifier, control };
    }, { passive: true });

    this.registerDomEvent(this.mainDocument, 'touchmove', (event: TouchEvent) => {
      if (!gesture) return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || !touch || touch.identifier !== gesture.id
        || touch.clientX < startX - 8
        || Math.abs(touch.clientY - startY) > Math.max(8, Math.abs(touch.clientX - startX) * 0.7)) gesture = null;
    }, { passive: true });

    this.registerDomEvent(this.mainDocument, 'touchcancel', () => { gesture = null; }, { passive: true });
    this.registerDomEvent(this.mainDocument, 'touchend', (event: TouchEvent) => {
      const started = gesture;
      gesture = null;
      const touch = event.changedTouches[0];
      if (!started || !touch || touch.identifier !== started.id || event.touches.length) return;
      const dx = touch.clientX - startX;
      const dy = Math.abs(touch.clientY - startY);
      if (dx < DISTANCE || dy > dx * 0.7) return;
      if (backControl(event.target) === started.control) started.control.click();
    }, { passive: true });
  }

  private readonly workbenchLeaves = new WeakSet<WorkspaceLeaf>();

  private dressPhoneEmptyLeaves(): void {
    if (!Platform.isPhone || typeof document === 'undefined') return;
    const empties = this.mainDocument.querySelectorAll<HTMLElement>(
      ".workspace-leaf-content.ms-writing-leaf[data-type='empty']",
    );
    for (const state of Array.from(empties)) {
      if (state.querySelector('.ms-phone-empty')) continue;
      const card = state.createDiv({ cls: 'ms-phone-empty' });
      card.createDiv({
        cls: 'ms-phone-empty-line',
        text: this.t('没有打开的文稿', 'No sheet open'),
      });
      const back = card.createEl('button', {
        cls: 'ms-phone-empty-action',
        text: this.t('返回文库', 'Back to Library'),
        attr: { type: 'button' },
      });
      back.addEventListener('click', () => void this.activateLibrary());
    }
  }

  private releaseRestoredEditor?: () => void;
  private phoneDrawerCheckUntil = 0;

  // Also applies on re-enable with an empty root. The drawer may already
  // be open at the previous tab's width when Library mounts.
  private deferRestoredEditor(): void {
    const doc = this.mainDocument;
    const win = doc.defaultView!;
    // Closing Settings may outlive the initial paint guard. Validate
    // geometry independently, without blocking subsequent navigation.
    this.phoneDrawerCheckUntil = Date.now() + 3000;
    // The host can mount Markdown before loading the plugin stylesheet.
    // Scope the early rule to this window and remove it even on load failure.
    const early = createDetachedEl(doc, 'style');
    early.textContent = 'body.ms-restoring-phone-library :is(.workspace-split.mod-root,.mobile-navbar) { opacity:0!important;transition:none!important }';
    doc.head.append(early);
    doc.body.classList.add('ms-restoring-phone-library');
    let frame = 0;
    const release = () => {
      win.clearTimeout(timeout);
      win.cancelAnimationFrame(frame);
      early.remove();
      doc.body.classList.remove('ms-restoring-phone-library');
      this.releaseRestoredEditor = undefined;
    };
    // Fail open even if settings are invalid or layout never becomes ready.
    const timeout = win.setTimeout(release, 3000);
    this.releaseRestoredEditor = release;
    this.register(release);
    const check = () => {
      const drawer = doc.querySelector('.workspace-drawer.mod-left');
      if (drawer?.querySelector('.workspace-drawer-active-tab-container .ms-library-shell')) {
        const bounds = drawer.getBoundingClientRect();
        // The moving editor can still cover an already full-width drawer.
        const edge = doc.elementFromPoint(win.innerWidth - 1, win.innerHeight / 2);
        // A settings overlay can cover the right edge during re-enable.
        // Check the split itself even when the hit test cannot see it.
        if (this.phoneRestoredPath !== undefined && this.drawerRepairTimer === null
          && this.app.workspace.leftSplit?.collapsed === false) this.schedulePhoneDrawerRepair();
        if (bounds.left >= -1 && bounds.left <= 1 && bounds.right >= win.innerWidth - 1
          && edge && drawer.contains(edge)) return release();
      }
      frame = win.requestAnimationFrame(check);
    };
    frame = win.requestAnimationFrame(check);
  }

  private async openPhoneLibraryAtStartup(): Promise<void> {
    if (!Platform.isPhone || !this.phoneLaunchPending || this.unloading) return;
    const workspace = this.app.workspace;
    const launchLeaf = focusedLeaf(workspace);
    const type = launchLeaf?.view.getViewType();
    let file = workspace.getActiveFile();
    if (!file && (type === 'markdown' || type === 'canvas' || type === 'bases')) {
      const path = launchLeaf?.getViewState()?.state?.file;
      const restored = typeof path === 'string' ? this.app.vault.getAbstractFileByPath(path) : null;
      if (restored instanceof TFile) file = restored;
    }
    this.phoneLaunchPending = false;
    if (file && (!isLibraryDocument(file) || !this.isOdysseyFile(file))) return this.releaseRestoredEditor?.();
    if (!file && type && type !== 'empty' && type !== VIEW_TYPE_WRITER_LIBRARY) return this.releaseRestoredEditor?.();
    if (type === 'empty' && launchLeaf) this.workbenchLeaves.add(launchLeaf);
    if (iosPhoneInterface() && !file) {
      // The drawer can own focus while a restored root leaf is empty.
      for (const leaf of workspace.getLeavesOfType('empty')) {
        if (leaf.getRoot() === workspace.rootSplit) this.workbenchLeaves.add(leaf);
      }
    }
    this.phoneRestoredPath = file?.path ?? null;
    ++this.fileFollowSequence;
    // Capture the root editor before the drawer takes focus. A discarded
    // blank sheet can otherwise be restored before plugins start on iOS.
    const editor = iosPhoneInterface() && file && isWithinPath(file.path, this.notesRepository.trashPath)
      ? workspace.getMostRecentLeaf(workspace.rootSplit) : null;
    const home = await this.activateProjectNavigator();
    if (home && iosPhoneInterface() && !this.unloading) this.schedulePhoneDrawerRepair();
    if (!this.unloading && !this.projectMode.isActive() && this.phoneRestoredPath !== undefined) {
      await home?.showHome();
      if (home && editor && file) await this.releaseDiscardedBlank(editor, file);
    }
  }

  private async releaseDiscardedBlank(leaf: WorkspaceLeaf, file: TFile): Promise<void> {
    const ws = this.app.workspace;
    const view = leaf.view;
    const path = file.path;
    if (!(view instanceof MarkdownView) || !isWithinPath(path, this.notesRepository.trashPath)) return;
    const unchanged = () => !this.unloading && !this.lock?.isLocked() && this.phoneRestoredPath === path
      && file.path === path && view.file === file && leaf.view === view && !leaf.getViewState().pinned
      && !this.leafOpens.has(leaf) && leaf.getRoot() === ws.rootSplit
      && ws.getMostRecentLeaf(ws.rootSplit) === leaf && ws.leftSplit.collapsed === false;
    if (!unchanged()) return;
    try {
      const raw = view.getViewData();
      if (stripFrontmatter(raw).trim() || !sheetId(propertiesOf(raw)?.[PROP_ID])) return;
      // Do not change the tab for an unsaved edit, a file still arriving
      // from iCloud, or an intervening navigation. Never write the file.
      if (await this.app.vault.read(file) !== raw || !unchanged() || view.getViewData() !== raw) return;
      await leaf.setViewState({type: 'empty'});
      if (this.unloading || leaf.view.getViewType() !== 'empty') return;
      this.workbenchLeaves.add(leaf);
      if (this.lastWritingSheet === file) this.lastWritingSheet = null;
      if (this.phoneRestoredPath === path) this.phoneRestoredPath = null;
      ws.requestSaveLayout();
    } catch {
      // A missing or unreadable Trash entry must not interrupt Library startup.
    }
  }

  private leavePhoneStartup(): void {
    this.releaseRestoredEditor?.();
    this.phoneLaunchPending = false;
    this.phoneRestoredPath = undefined;
  }

  // A file can finish opening behind the phone drawer after Back. Keep
  // browsing independent until a new document is actually requested.
  private phoneBackgroundFile?: TFile;

  keepPhoneLibraryLocation(): void {
    if (!Platform.isPhone) return;
    this.phoneInteraction++;
    this.phoneBackgroundFile = this.explicitNavigationFile() ?? this.app.workspace.getActiveFile() ?? undefined;
  }

  private isPhoneRestoration(file: TFile | null): boolean {
    if (!Platform.isPhone) return false;
    if (file && this.phoneBackgroundFile === file) return true;
    if (file) this.phoneBackgroundFile = undefined;
    if (this.phoneLaunchPending) return true;
    if (!file || this.phoneRestoredPath === undefined) return false;
    if (this.phoneRestoredPath === null && isLibraryDocument(file) && this.isOdysseyFile(file)) this.phoneRestoredPath = file.path;
    if (file.path === this.phoneRestoredPath) return true;
    this.leavePhoneStartup();
    return false;
  }

  // A native viewer can replace the editor without changing the sheet that
  // owns the navigator. Never use an asset directory as a group.
  private previewSource(file: TFile | null): TFile | null {
    if (!file || isLibraryDocument(file)) return null;
    const library = this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)[0]?.view;
    if (!(library instanceof WriterLibraryView)) return null;
    const path = this.lastWritingSheet === undefined ? library.selectedSheetPath : this.lastWritingSheet?.path;
    if (!path) return null;
    const sheet = this.app.vault.getAbstractFileByPath(path);
    if (!(sheet instanceof TFile) || !this.isOdysseyWritingFile(sheet)) return null;
    const root = this.projectMode.getProjectRoot();
    return (root ? isWithinPath(sheet.path, root) : this.isNotesLibraryPath(sheet.path)) ? sheet : null;
  }

  private async returnToSheet(): Promise<void> {
    const sheet = this.previewSource(this.app.workspace.getActiveFile());
    if (!sheet) {
      await this.restoreSheetList();
      return;
    }
    const content = this.getSheetListView()?.getContentRoot();
    const list = content?.querySelector<HTMLElement>('.ms-sheet-list');
    const scroll = list?.scrollTop;
    const existing = this.app.workspace.getLeavesOfType('markdown').find(
      leaf => leaf.view instanceof MarkdownView && leaf.view.file === sheet,
    );
    if (existing) await this.app.workspace.revealLeaf(existing);
    else await this.openFile(sheet);
    this.showManuscriptOnPhone();
    await this.repairSheetList();
    if (list?.isConnected && scroll !== undefined && this.app.workspace.getActiveFile() === sheet) {
      list.scrollTop = scroll;
    }
  }

  // Preserve the current group, filters and selected row. Reopening Notes
  // via showNotes() here would reset all three. Coalesce file-open and close.
  private async repairSheetList(): Promise<void> {
    if (Platform.isPhone || this.unloading || this.allowingSheetListClose) return;
    if (this.repairingSheetList) return this.repairingSheetList;
    const workspace = this.app.workspace;
    if (!workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY).length) return;
    const list = workspace.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST)[0];
    const active = focusedLeaf(workspace);
    const sharesTabs = list && active && active !== list && active.parent && active.parent === list.parent
      && !this.isOdysseyAuxiliaryLeaf(active);
    if (list && !sharesTabs) return;
    this.repairingSheetList = (async () => {
      if (sharesTabs && active && typeof workspace.createLeafBySplit === 'function') {
        // The list tab strip is hidden. A file in its tab group covers it
        // permanently. Move only our own list into a fresh split.
        const fresh = workspace.createLeafBySplit(active, 'vertical', true);
        await fresh.setViewState({ type: VIEW_TYPE_WRITER_SHEET_LIST, active: false });
        list.detach();
      } else {
        await this.activateSheetList();
      }
      if (!this.unloading) await this.refreshLibraryViews();
    })();
    try {
      await this.repairingSheetList;
    } catch (error) {
      new Notice(this.t(`文稿列表恢复失败：${userMessage(error, this.t.bind(this))}`, `Could not restore sheet list: ${userMessage(error, this.t.bind(this))}`));
    } finally {
      this.repairingSheetList = null;
    }
  }

  // Explicit recovery only. Normal navigation never closes another editor.
  async restoreWritingLayout(): Promise<void> {
    if (Platform.isMobile || Platform.isPhone || this.unloading || this.lock?.isLocked()) return;
    const workspace = this.app.workspace;
    if (this.repairingSheetList) await this.repairingSheetList;
    const list = workspace.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST)[0];
    const active = focusedLeaf(workspace);
    // If the current manuscript itself covers Sheets, move the list, not
    // the manuscript. This preserves the editor's scroll and undo history.
    const covering = active?.parent && active.parent === list?.parent && active.view instanceof MarkdownView
      ? active : null;
    let editor = covering ?? this.preferredWritingLeaf()
      ?? (list && workspace.getLeavesOfType('markdown').find(leaf => leaf.parent === list.parent))
      ?? null;
    const file = editor?.view instanceof MarkdownView ? editor.view.file : null;
    const extras = new Map<WorkspaceLeaf, TFile>();
    if (editor && file && this.isOdysseyWritingFile(file)) {
      for (const leaf of workspace.getLeavesOfType('markdown')) {
        const view = leaf.view;
        if (leaf === editor || leaf.parent === editor.parent || leaf.parent === list?.parent
          || this.isPopoutLeaf(leaf) || leaf.getViewState().pinned || !(view instanceof MarkdownView)
          || !view.file || !this.isOdysseyWritingFile(view.file)
          || view.containerEl.closest('.mod-left-split, .mod-right-split')
          || view.containerEl.closest<HTMLElement>('.workspace-leaf')?.style.display === 'none') continue;
        extras.set(leaf, view.file);
      }
    }
    this.exitFocusMode();
    if (list && editor?.parent !== list.parent) await workspace.revealLeaf(list);
    this.rememberInspectorChoice();
    const root = this.projectMode.getProjectRoot() ?? undefined;
    const source = file && this.isOdysseyWritingFile(file) && (!root || isWithinPath(file.path, root))
      ? file : undefined;
    const library = await this.activateProjectNavigator(root, source?.path, true);
    if (!library || this.unloading) return;
    workspace.leftSplit.expand();
    if (editor) await this.ensureEditorAfterSheetList({ quiet: true, editor });
    else editor = this.newWritingLeaf();
    const inspector = workspace.getLeavesOfType(VIEW_TYPE_WRITER_DASHBOARD)[0];
    if (inspector) {
      ++this.inspectorIntent;
      workspace.rightSplit.expand();
      await workspace.revealLeaf(inspector);
    } else {
      await this.toggleDashboard();
    }
    if (this.unloading || this.lock?.isLocked()) return;
    await workspace.revealLeaf(editor);
    for (const [leaf, previousFile] of extras) {
      if (await this.canCloseSheet(leaf,previousFile) && leaf.view.containerEl.isConnected
        && leaf !== focusedLeaf(workspace)) leaf.detach();
    }
    this.getSheetListView()?.fitInitialSplit(true, true);
    await this.syncDashboardSource(source);
    this.syncWritingLeafClasses();
  }

  private async restoreSheetList(): Promise<void> {
    const workspace = this.app.workspace;
    const library = workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)[0];
    if (!library) {
      await this.activateProjectNavigator(this.projectMode.getProjectRoot() ?? undefined);
      return;
    }
    this.exitFocusMode();
    await this.repairSheetList();
    const list = workspace.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST)[0];
    if (list && !Platform.isPhone) await workspace.revealLeaf(list);
    await workspace.revealLeaf(library);
    // A restored leaf can exist before the library has painted its rows.
    if (list && !Platform.isPhone && !this.getSheetListView()?.getContentRoot().querySelector('.ms-sheets')) {
      await this.refreshLibraryViews();
    }
  }

  // A restored list or inspector can have the focus while the editor is
  // already visible. A deferred editor exposes its file in the view state.
  editorForLibrary(): TFile | null {
    const workspace = this.app.workspace;
    const active = workspace.getActiveFile?.() ?? null;
    if (active || Platform.isMobile || Platform.isPhone) return active;
    const editor = this.preferredWritingLeaf();
    if (!editor || editor.view.containerEl.closest<HTMLElement>('.workspace-leaf')?.style.display === 'none') return null;
    const path = editor.getViewState().state?.file;
    const file = typeof path === 'string' ? this.app.vault.getAbstractFileByPath(path) : null;
    return file instanceof TFile && isLibraryDocument(file) && file.name !== PROJECT_FILE ? file : null;
  }

  get restoreDesktopWriting(): boolean {
    return !this.seenHere('keep-native-startup');
  }

  setRestoreDesktopWriting(enabled: boolean): void {
    this.app.saveLocalStorage(localKey('keep-native-startup'), !enabled);
  }

  private desktopEntry?: Promise<void>;

  async activateLibrary(returningFrom?: string): Promise<void> {
    if (returningFrom || Platform.isMobile || Platform.isPhone || !Platform.isDesktopApp || this.focusMode) {
      await this.revealLibrary(returningFrom);
      if (!returningFrom) this.recheckEntryTheme();
      return;
    }
    if (this.unloading || this.lock?.isLocked()) return;
    if (this.desktopEntry) return this.desktopEntry;
    const task = this.enterDesktopWriting();
    this.desktopEntry = task;
    try { await task; }
    finally { if (this.desktopEntry === task) this.desktopEntry = undefined; }
    this.recheckEntryTheme();
  }

  private async enterDesktopWriting(): Promise<void> {
    const ws = this.app.workspace;
    const anchor = this.preferredWritingLeaf();
    // getActiveFile() can still refer to the previous tab while a sidebar
    // owns focus. The visible central editor is authoritative on entry.
    const previous = ws.getActiveFile();
    const file = anchor?.view instanceof MarkdownView ? anchor.view.file : this.editorForLibrary();
    if (file && !isLibraryDocument(file)) return this.revealLibrary();
    const input = this.lastDockInput;
    const request = this.navigationRequest;
    const intent = this.inspectorIntent;
    const live = () => !this.unloading && !this.lock?.isLocked() && !this.focusMode
      && input === this.lastDockInput && intent === this.inspectorIntent;
    const restoreInspector = !ws.rightSplit.collapsed;
    await this.revealLibrary(undefined, file);
    if (!live() || request !== this.navigationRequest) return;
    const library = ws.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)[0]?.view;
    if (!(library instanceof WriterLibraryView)) return;
    ws.leftSplit.expand();
    let editor = anchor;
    let target = file;
    if (!file || !this.isOdysseyFile(file)) {
      const current = ws.getActiveFile();
      if (current && current !== file && current !== previous) return;
      const recent = [...(ws.getLastOpenFiles?.() ?? [])];
      if (previous && previous !== file) recent.unshift(previous.path);
      const next = library.desktopEntrySheet(recent);
      if (!next || !this.isOdysseyWritingFile(next)) return;
      // A native note may be dirty, pinned, or still loading. Never open
      // into that tab, even when the native note was restored on startup.
      const existing = ws.getLeavesOfType('markdown').find(leaf =>
        leaf.parent === anchor?.parent && leaf.view instanceof MarkdownView && leaf.view.file === next);
      editor = existing ?? (anchor
        ? anchor.view.getViewType() === 'empty' && !anchor.getViewState().pinned
          ? anchor : this.adjacentEditor(anchor)
        : this.newWritingLeaf());
      target = next;
      await this.openFile(next, undefined, 'preview', editor);
      if (!live() || request + 1 !== this.navigationRequest) return;
    }
    if (!editor || (editor.view instanceof MarkdownView && editor.view.file !== target)) return;
    if (editor.view.containerEl.closest<HTMLElement>('.workspace-leaf')?.style.display === 'none') {
      await ws.revealLeaf(editor);
      if (!live()) return;
    }
    const list = this.getSheetListView();
    if (list && restoreInspector) await this.openInitialInspector(list, true);
    if (this.unloading || this.lock?.isLocked() || input !== this.lastDockInput
      || !editor.view.containerEl.isConnected) return;
    const active = focusedLeaf(ws);
    if (active !== editor) ws.setActiveLeaf(editor, {focus:false});
    this.syncWritingLeafClasses();
    ws.requestSaveLayout();
  }

  private async revealLibrary(returningFrom?: string, activeFile = this.editorForLibrary()): Promise<void> {
    if (returningFrom && !this.projectMode.isActive()) {
      const previous = this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)[0]?.view;
      if (previous instanceof WriterLibraryView && previous.resumeLibrary(returningFrom)) {
        await this.activateProjectNavigator();
        return;
      }
    }
    if (activeFile && !isLibraryDocument(activeFile)) return this.restoreSheetList();
    if (!Platform.isMobile && !Platform.isPhone && !returningFrom && !this.projectMode.isActive()
      && activeFile instanceof TFile && activeFile.name !== PROJECT_FILE
      && this.app.vault.getAbstractFileByPath(activeFile.path) === activeFile) {
      const owner = this.repository.findProjectRoot(activeFile);
      if (owner) this.projectMode.restoreEditorProject(owner, activeFile);
    }
    const projectRoot = this.projectMode.getProjectRoot();
    const activeSheetPath = projectRoot && activeFile instanceof TFile && isWithinPath(activeFile.path, projectRoot)
      ? activeFile.path
      : undefined;
    if (projectRoot) {
      await this.activateProjectNavigator(projectRoot, activeSheetPath, true);
      return;
    }
    const view = await this.activateProjectNavigator();
    // A freshly mounted navigator may have restored the editor's project.
    if (this.projectMode.isActive()) return;
    const sheet = activeFile instanceof TFile && isLibraryDocument(activeFile) && this.isNotesLibraryPath(activeFile.path)
      ? activeFile : undefined;
    await view?.showNotes(sheet, !Platform.isPhone);
  }

  attachSheetListView(view: WriterSheetListView): void {
    this.sheetListView = view;
    if (Platform.isMobile || Platform.isPhone || !Platform.isDesktopApp) return;
    this.app.workspace.onLayoutReady(() => {
      window.requestAnimationFrame(() => {
        if (this.unloading || this.sheetListView !== view || !view.containerEl.isConnected) return;
        void this.openInitialInspector(view)
          .catch(error => { new Notice(userMessage(error, this.t.bind(this))); })
          .then(opened => {
            const fit = () => {
              if (this.unloading || this.sheetListView !== view || !view.containerEl.isConnected) return;
              view.fitInitialSplit(false, opened === true);
            };
            // The first expansion can animate past revealLeaf and restore the
            // host's original width on its final frame.
            if (opened) window.setTimeout(fit, 320);
            else window.requestAnimationFrame(fit);
          });
      });
    });
  }

  private rememberInspectorChoice(): void {
    if (Platform.isPhone || Platform.isMobile) return;
    this.inspectorInitialized = true;
    try {
      this.app.saveLocalStorage?.(ManuscriptStudioPlugin.inspectorKey, true);
    } catch {
      // Unavailable device preferences must never block the close button.
    }
  }

  private async openInitialInspector(view: WriterSheetListView, restore = false): Promise<true | void> {
    const workspace = this.app.workspace;
    const key = ManuscriptStudioPlugin.inspectorKey;
    if (this.openingInitialInspector || (!restore && (this.inspectorInitialized || this.app.loadLocalStorage?.(key)))
      || this.unloading || this.sheetListView !== view || this.focusMode) return;
    this.openingInitialInspector = true;
    try {
      const existing = workspace.getLeavesOfType(VIEW_TYPE_WRITER_DASHBOARD)[0];
      const leaf = existing ?? workspace.getRightLeaf(false);
      if (!leaf) return;
      const previous = focusedLeaf(workspace);
      if (!existing) await leaf.setViewState({ type: VIEW_TYPE_WRITER_DASHBOARD, active: false });
      if (this.unloading || this.lock?.isLocked() || this.sheetListView !== view || (!restore && this.inspectorInitialized)
        || (restore && workspace.rightSplit.collapsed)) return;
      const intent = ++this.inspectorIntent;
      workspace.rightSplit.expand();
      await workspace.revealLeaf(leaf);
      if (this.unloading || this.sheetListView !== view || intent !== this.inspectorIntent) return;
      this.rememberInspectorChoice();
      if (previous && focusedLeaf(workspace) === leaf && previous !== leaf) {
        workspace.setActiveLeaf(previous, { focus: false });
      }
      await this.syncDashboardSource();
      this.syncWritingLeafClasses();
      return true;
    } finally {
      this.openingInitialInspector = false;
    }
  }

  detachSheetListView(view: WriterSheetListView): void {
    if (this.sheetListView === view) this.sheetListView = null;
  }

  handleSheetListViewClosed(view: WriterSheetListView): void {
    this.detachSheetListView(view);
    if (this.unloading || this.allowingSheetListClose) return;
    window.setTimeout(() => {
      if (this.unloading || this.allowingSheetListClose) return;
      void this.repairSheetList();
    }, 0);
  }

  async activateSheetList(anchor?: WorkspaceLeaf | null): Promise<WriterSheetListView | null> {
    // A phone renders every leaf as a TAB, so a sheet-list leaf shows up in the
    // tab switcher next to the manuscript — closable, confusing, and not a
    // thing Ulysses has. There, the list lives inside the library view instead.
    if (Platform.isPhone) {
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST)) leaf.detach();
      return null;
    }
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST)[0];
    if (!leaf) {
      const editorAnchor = anchor && !this.isOdysseyAuxiliaryLeaf(anchor)
        ? anchor
        : this.preferredWritingLeaf();
      leaf = editorAnchor && typeof this.app.workspace.createLeafBySplit === 'function'
        ? this.app.workspace.createLeafBySplit(editorAnchor, 'vertical', true)
        : this.app.workspace.getLeaf('split', 'vertical');
      await leaf.setViewState({ type: VIEW_TYPE_WRITER_SHEET_LIST, active: false });
    }
    const view = leaf.view instanceof WriterSheetListView
      ? leaf.view
      : this.sheetListView;
    if (view) {
      view.containerEl.addClass('ms-sheet-list-leaf');
      return view;
    }
    return null;
  }

  getSheetListView(): WriterSheetListView | null {
    return this.sheetListView
      ?? this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST)
        .map((leaf) => leaf.view)
        .find((view): view is WriterSheetListView => view instanceof WriterSheetListView)
      ?? null;
  }

  private isOdysseyAuxiliaryLeaf(leaf: WorkspaceLeaf): boolean {
    const type = leaf.view?.getViewType?.();
    return type === VIEW_TYPE_WRITER_LIBRARY
      || type === VIEW_TYPE_WRITER_SHEET_LIST
      || type === VIEW_TYPE_WRITER_DASHBOARD;
  }

  /**
   * The sheet list sits to the LEFT of the manuscript. When that is not what
   * the saved layout says, rebuild the LIST on the correct side rather than
   * moving the editor: the list is ours and costs nothing to recreate, while
   * the editor holds a file, a scroll position and an undo history.
   *
   * Runs on every load. It reports what it did, because two releases in a row
   * "fixed" this without the fix ever running.
   */
  async ensureEditorAfterSheetList(options: { quiet?: boolean; editor?: WorkspaceLeaf } = {}): Promise<boolean> {
    const inMainWindow = (leaf: WorkspaceLeaf): boolean =>
      leaf.view?.containerEl?.ownerDocument === this.mainDocument;
    const list = this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST).find(inMainWindow);
    if (!list) return false;
    const editors = this.app.workspace.getLeavesOfType('markdown')
      .filter(leaf => inMainWindow(leaf) && !leaf.view.containerEl.closest('.mod-left-split, .mod-right-split'));
    const editor = options.editor ?? editors.find(leaf => leaf.parent !== list.parent) ?? editors[0];
    if (!editor) return false;
    if (typeof this.app.workspace.createLeafBySplit !== 'function') return false;

    const position = editor.view.containerEl.compareDocumentPosition(list.view.containerEl);
    const listIsBeforeEditor = (position & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
    if (listIsBeforeEditor && list.parent !== editor.parent) return false;

    const fresh = this.app.workspace.createLeafBySplit(editor, 'vertical', true);
    await fresh.setViewState({ type: VIEW_TYPE_WRITER_SHEET_LIST, active: false });
    list.detach();
    await this.activateSheetList(editor);
    await this.refreshLibraryViews();
    if (!options.quiet) {
      new Notice(this.t('文稿列表已移回编辑器左侧。', 'The sheet list is back to the left of the editor.'));
    }
    return true;
  }

  // Only close an unchanged, saved sheet in a managed root. A native view
  // or unrelated editor can have independent pending changes.
  async canCloseSheet(leaf:WorkspaceLeaf, file:TFile): Promise<boolean> {
    const view = leaf.view;
    const path = file.path;
    const revision = stamp(file);
    const epoch = this.lockEpoch;
    const eligible = () => leaf.view === view && view instanceof MarkdownView && view.file === file
      && !this.unloading && !this.lock?.isLocked() && epoch === this.lockEpoch
      && !leaf.isDeferred && !leaf.getViewState().pinned && !this.isPopoutLeaf(leaf)
      && file.path === path && stamp(file) === revision && this.app.vault.getAbstractFileByPath(path) === file
      && (isWithinPath(path,this.settings.notesFolder) || isWithinPath(path,this.settings.rootFolder))
      && !(view.editor as {cm?:{composing?:boolean}} | undefined)?.cm?.composing;
    try {
      if (!(view instanceof MarkdownView) || !eligible()) return false;
      const disk = await this.app.vault.read(file);
      return eligible() && view.getViewData() === disk;
    } catch { return false; }
  }

  async closeExtraEditors(options: { quiet?: boolean } = {}): Promise<number> {
    const keep = this.preferredWritingLeaf();
    if (!keep) return 0;
    let count = 0;
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      if (leaf === keep || this.isOdysseyAuxiliaryLeaf(leaf) || !(leaf.view instanceof MarkdownView)
        || !leaf.view.file || leaf.view.containerEl.closest('.mod-left-split, .mod-right-split')) continue;
      if (await this.canCloseSheet(leaf,leaf.view.file) && keep === this.preferredWritingLeaf()
        && leaf !== focusedLeaf(this.app.workspace)) {
        leaf.detach();
        count++;
      }
    }
    if (options.quiet && !count) return 0;
    new Notice(!count
      ? this.t('没有可安全关闭的多余编辑器。', 'No extra editors can be safely closed.')
      : this.t(`已关闭 ${count} 个多余的编辑器。`, `Closed ${count} extra editor${count === 1 ? '' : 's'}.`));
    return count;
  }

  private pinnedElsewhere(leaf: WorkspaceLeaf, file: TFile): boolean {
    return !!leaf.getViewState?.().pinned && (leaf.view as { file?: TFile }).file !== file;
  }

  private targetForFile(leaf: WorkspaceLeaf, file: TFile): WorkspaceLeaf {
    if (!this.pinnedElsewhere(leaf, file)) return leaf;
    return this.adjacentEditor(leaf);
  }

  private adjacentEditor(leaf: WorkspaceLeaf): WorkspaceLeaf {
    const workspace = this.app.workspace;
    // Keep the sheet list in its own pane even when it has keyboard focus.
    const group = leaf.parent;
    const index = (group as {children?: WorkspaceLeaf[]})?.children?.indexOf(leaf) ?? -1;
    return index >= 0 && workspace.createLeafInParent
      ? workspace.createLeafInParent(group, index + 1)
      : workspace.getLeaf('tab');
  }

  private preferredWritingLeaf(): WorkspaceLeaf | null {
    const workspace = this.app.workspace;
    const desktop = Platform.isDesktopApp && !Platform.isMobile && !Platform.isPhone;
    // The first markdown tab can be hidden behind Sheets in the same tab
    // group. Reusing it on a row click removes the only visible navigator.
    const listParent = desktop ? workspace.getLeavesOfType?.(VIEW_TYPE_WRITER_SHEET_LIST)[0]?.parent : null;
    const usable = (leaf: WorkspaceLeaf): boolean => {
      if (this.isOdysseyAuxiliaryLeaf(leaf) || (listParent && leaf.parent === listParent)) return false;
      const el = leaf.view.containerEl;
      if (desktop && el.ownerDocument && this.isPopoutLeaf(leaf)) return false;
      return !el.closest('.mod-left-split, .mod-right-split');
    };
    const active = focusedLeaf(workspace);
    if (active && usable(active)) return active;
    let candidate: WorkspaceLeaf | null = null;
    let fallback: WorkspaceLeaf | null = null;
    workspace.iterateAllLeaves((leaf) => {
      if (candidate && (!desktop || !this.lastWritingSheet
        || (candidate.view instanceof MarkdownView && candidate.view.file === this.lastWritingSheet))) return;
      if (!usable(leaf)) return;
      fallback ??= leaf;
      if (desktop && leaf.view.containerEl.closest<HTMLElement>('.workspace-leaf')?.style.display === 'none') return;
      if (!candidate || (desktop && this.lastWritingSheet && leaf.view instanceof MarkdownView
        && leaf.view.file === this.lastWritingSheet)) candidate = leaf;
    });
    return candidate ?? fallback;
  }

  private newWritingLeaf(): WorkspaceLeaf {
    const workspace = this.app.workspace;
    const list = Platform.isDesktopApp && !Platform.isMobile && !Platform.isPhone
      ? workspace.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST)[0] : null;
    return list ? workspace.createLeafBySplit(list, 'vertical', false) : workspace.getLeaf('tab');
  }

  /**
   * The blank Project screen, traced to its source: it is the host's race, not
   * ours. Entering a Project makes Obsidian focus the project's leaf, and on
   * mobile `focusLeaf` COLLAPSES the drawer; ~46ms later its own reveal EXPANDS
   * it. The collapse animation is still running, so when it finishes it lands
   * `display: none` on a drawer the app already believes is open — collapsed
   * false, nothing on screen — and no further `expand()` helps, because as far
   * as Obsidian is concerned it is expanded.
   *
   * Measured stacks:
   *   collapse @248840  <- t.focusLeaf <- t.setActiveLeaf
   *   expand   @248886  <- t.<anonymous>            (46ms later)
   *   end: display=none collapsed=false
   *
   * The check has to run AFTER the animation lands, which is why it is a timer
   * and not an immediate call: at the moment of the expand the drawer is still
   * visibly mid-collapse and looks fine. Putting the two back in step means
   * going through a real collapse and letting it finish before expanding.
   */
  schedulePhoneDrawerRepair(): void {
    /* The repair COLLAPSES, which raises another layout-change, which lands
       back here. Without the in-flight flag that second call cancels the
       pending expand and re-checks against a drawer that is now legitimately
       collapsed — so it returns happy and leaves the drawer shut. The first
       cut did exactly that, which is why it never fixed anything. */
    if (!Platform.isPhone || this.unloading || this.drawerRepairInFlight) return;
    // Repeated layout events must not postpone the first pending check.
    if (this.drawerRepairTimer !== null) return;
    this.drawerRepairTimer = window.setTimeout(() => {
      this.drawerRepairTimer = null;
      this.repairPhoneDrawer();
    }, 320);
  }

  private repairPhoneDrawer(): void {
    const leftSplit = this.app.workspace.leftSplit as {
      collapsed?: boolean;
      collapse?: () => void;
      expand?: () => void;
    } | null;
    if (!leftSplit || leftSplit.collapsed !== false) return;
    if (typeof leftSplit.collapse !== 'function' || typeof leftSplit.expand !== 'function') return;
    /* Never judge a pinned drawer: the pin is what is making it look laid out. */
    if (this.mainDocument.body.hasClass('manuscript-studio-drawer-repair')) {
      this.schedulePhoneDrawerRepair();
      return;
    }
    const drawer = this.mainDocument.querySelector<HTMLElement>('.workspace-drawer.mod-left');
    if (!drawer || this.unloading) return;
    if (drawer.offsetParent !== null) {
      // On re-enable Obsidian may leave the editor translated by the
      // stock drawer width (84%) even after Library grows to full width.
      // Avoid touching other tabs, native sidebar windows and live swipes.
      if (Date.now() >= this.phoneDrawerCheckUntil || !iosPhoneInterface() || nativePhoneUI(this.mainDocument)
        || !drawer.querySelector('.workspace-drawer-active-tab-container .ms-library-shell')) return;
      const root = this.mainDocument.querySelector<HTMLElement>('.workspace-split.mod-root');
      const width = this.mainDocument.defaultView!.innerWidth;
      const left = root?.getBoundingClientRect().left ?? 0;
      if (!root || Math.abs(left - width * .84) > 2 || drawer.getBoundingClientRect().width < width - 1) return;
      if (root.getAnimations().some(a => a.playState === 'running')) {
        this.schedulePhoneDrawerRepair();
        return;
      }
      if (!/^translateX\([\d.]+px\)$/.test(root.style.transform)) return;
    }
    /* The screen bouncing on the way into an archived Project is this repair,
       seen. Putting the two back in step means a real collapse and a real
       expand, and the host animates both, so the correction reads as the screen
       bouncing. The cycle still has to happen; what it must not do is perform.
       A body class kills the drawer's transition for its length, which turns
       two visible slides into one instant correction. */
    this.drawerRepairInFlight = true;
    this.mainDocument.body.addClass('manuscript-studio-drawer-repair');
    leftSplit.collapse();
    /* Its own handle, not the scheduler's: nothing may cancel the half of the
       cycle that puts the drawer back. */
    /* 260, not 60: killing the CSS transition does not shorten the host's own
       hide, which runs on a 200ms JS timer. Expanding before it lands recreates
       the very race this repairs — measured, with collapsed=false and
       display:none surviving the cycle. Wait for the hide, then expand; the
       suppressed transition is what makes the pair invisible, not the speed. */
    this.drawerRepairTimer = window.setTimeout(() => {
      this.drawerRepairTimer = null;
      if (this.unloading) return;
      leftSplit.expand?.();
      this.drawerRepairTimer = window.setTimeout(() => {
        this.drawerRepairTimer = null;
        this.mainDocument.body.removeClass('manuscript-studio-drawer-repair');
        this.drawerRepairInFlight = false;
      }, 80);
    }, 260);
  }

  /** Phone, and the reader has not asked for stillness. */
  private phoneMotion(): boolean {
    return Platform.isPhone && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  }

  /**
   * The Inspector is a bottom sheet on a phone, and a bottom sheet rises.
   *
   * It was arriving fully placed on the first painted frame: Obsidian's own
   * expand tween moves the drawer by its own `offsetWidth`, and the phone
   * stylesheet pins that width to 0, so the host animation moves it nowhere.
   * The thing to slide is the fixed INNER, which is what the phone actually
   * draws as the sheet.
   */
  private slidePhoneInspector(direction: 'up' | 'down'): void {
    if (!this.phoneMotion()) return;
    const inner = this.phoneInspector?.modalEl ?? phoneDashboardInner(this.mainDocument);
    if (!inner || typeof inner.animate !== 'function') return;
    const frames = [{ translate: '0 100%' }, { translate: '0 0' }];
    inner.animate(
      direction === 'up' ? frames : [...frames].reverse(),
      /* Down is 200ms and runs WITH the collapse rather than before
         it: the host hides the drawer at exactly 200ms, so a longer fall is cut
         off in flight, and deferring the collapse fades the dim after the sheet
         has already gone — backwards. */
      { duration: direction === 'up' ? 190 : 200, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
    );
  }

  /**
   * The handle could not actually be grabbed. It was a `::before` — a picture
   * of a grab handle, and a pseudo-element cannot take a pointer of its own, so
   * there was nothing to grab even in principle. iOS sheets drag, the reference draws
   * the handle, so the affordance was promising something that did not exist.
   *
   * The host keeps drawing the bar. What this adds is an invisible strip over
   * it that catches the gesture, so nothing new is painted. It follows the
   * finger DOWNWARD only — an iOS sheet does not stretch upward — and on
   * release either finishes the fall or springs back, using the same translate
   * and the same curve `slidePhoneInspector` already animates.
   */
  private mountPhoneSheetHandle(): void {
    if (!Platform.isPhone) return;
    const inner = this.phoneInspector?.modalEl ?? phoneDashboardInner(this.mainDocument);
    if (!inner || typeof inner.createDiv !== 'function') return;
    if (inner.querySelector('.ms-phone-sheet-handle')) return;
    const handle = inner.createDiv({
      cls: 'ms-phone-sheet-handle',
      attr: { 'aria-label': this.t('向下拖动关闭', 'Drag down to close'), role: 'separator' },
    });
    inner.prepend(handle);

    const EASING = 'cubic-bezier(0.32, 0.72, 0, 1)';
    /* Far enough that a scroll's first stray pixels cannot close the sheet,
       near enough that the gesture does not feel like work. */
    const COMMIT = 88;
    let startY: number | null = null;
    let pointer: number | undefined;
    let rebound: Animation | undefined;
    let offset = 0;

    const settle = (): void => {
      handle.removeClass('is-dragging');
      startY = null;
      pointer = undefined;
      offset = 0;
    };

    handle.addEventListener('pointerdown', (event: PointerEvent) => {
      if (pointer !== undefined || event.button !== 0) return;
      rebound?.cancel();
      pointer = event.pointerId;
      startY = event.clientY;
      offset = 0;
      handle.addClass('is-dragging');
      handle.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    });
    handle.addEventListener('pointermove', (event: PointerEvent) => {
      if (startY === null || pointer !== event.pointerId) return;
      offset = Math.max(0, event.clientY - startY);
      inner.style.setProperty('translate', `0 ${offset}px`);
    });
    const release = (event: PointerEvent): void => {
      if (startY === null || pointer !== event.pointerId) return;
      const travelled = offset;
      inner.style.removeProperty('translate');
      settle();
      if (event.type === 'pointerup' && travelled >= COMMIT) {
        /* Already part-way down, so the standard slide would snap back to the
           top before falling. Finish from where the finger left it. */
        if (this.phoneMotion() && typeof inner.animate === 'function') inner.animate(
          [{ translate: `0 ${travelled}px` }, { translate: '0 100%' }],
          { duration: 180, easing: EASING },
        );
        this.inspectorSlideHandledByDrag = true;
        this.closeDashboard();
        return;
      }
      if (travelled > 0 && this.phoneMotion() && typeof inner.animate === 'function') {
        rebound = inner.animate(
          [{ translate: `0 ${travelled}px` }, { translate: '0 0' }],
          { duration: 180, easing: EASING },
        );
      }
    };
    handle.addEventListener('pointerup', release);
    handle.addEventListener('pointercancel', release);
    handle.addEventListener('lostpointercapture', release);
  }

  private phoneInspector: PhoneInspector | null = null;

  async toggleDashboard(): Promise<void> {
    if (Platform.isPhone) return this.openDashboardTab('overview');
    this.rememberInspectorChoice();
    const intent = ++this.inspectorIntent;
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_DASHBOARD)[0];
    if (existing) {
      if (this.app.workspace.rightSplit.collapsed) {
        this.app.workspace.rightSplit.expand();
      } else {
        this.closeDashboard();
        return;
      }
    }
    const leaf = existing ?? this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf(true);
    if (!existing) {
      await leaf.setViewState({ type: VIEW_TYPE_WRITER_DASHBOARD, active: true });
      if (this.unloading || intent !== this.inspectorIntent) return;
      this.app.workspace.rightSplit.expand();
    }
    await this.app.workspace.revealLeaf(leaf);
    if (this.unloading || intent !== this.inspectorIntent) return;
    this.slidePhoneInspector('up');
    this.mountPhoneSheetHandle();
    await this.syncDashboardSource();
    if (!this.unloading && intent === this.inspectorIntent) this.syncWritingLeafClasses();
  }

  /** Set for one call by the drag, which has already carried the sheet down. */
  private inspectorSlideHandledByDrag = false;

  closeDashboard(): void {
    this.rememberInspectorChoice();
    if (this.phoneInspector) {
      this.inspectorSlideHandledByDrag = false;
      this.phoneInspector.close();
      return;
    }
    // Keep the Ulixes Inspector leaf mounted and collapse the whole right
    // sidedock. Detaching only our leaf exposed whichever native Obsidian tab
    // happened to sit behind it, which made one click look like a tab switch
    // and required a second click to actually close the sidebar.
    // The drag has already carried the sheet most of the way down and is
    // finishing that fall itself; sliding again would snap it back up first.
    const draggedShut = this.inspectorSlideHandledByDrag;
    this.inspectorSlideHandledByDrag = false;
    if (!draggedShut) this.slidePhoneInspector('down');
    const intent = ++this.inspectorIntent;
    const input = this.lastDockInput;
    const split = this.app.workspace.rightSplit;
    const previous = focusedLeaf(this.app.workspace);
    this.app.workspace.rightSplit.collapse();
    const closed = split.collapsed;
    this.syncWritingLeafClasses();
    window.requestAnimationFrame(() => {
      // Retry only a failed collapse or late activation from this same press.
      // Native toolbar/key commands and new Ulixes opens own the next frame.
      if (this.unloading || intent !== this.inspectorIntent || input !== this.lastDockInput
        || this.app.workspace.rightSplit !== split || split.collapsed) return;
      const active = focusedLeaf(this.app.workspace);
      const lateActivation = active && active !== previous
        && active.view?.getViewType?.() === VIEW_TYPE_WRITER_DASHBOARD;
      if ((!closed || lateActivation) && this.app.workspace.rightSplit.collapsed === false) {
        split.collapse();
        this.syncWritingLeafClasses();
      }
    });
  }

  async setArchiveVisibilityFromUi(visible: boolean): Promise<void> {
    this.settings.showArchivedProjects = visible;
    await this.saveSettings();
    await this.refreshLibraryViews();
  }

  async openNotesLibrary(options: { quiet?: boolean; revealActiveFile?: boolean } = {}): Promise<boolean> {
    const activeFile = options.revealActiveFile === false
      ? null
      : this.app.workspace.getActiveFile();
    try {
      await this.repository.ensureFolder(this.settings.notesFolder);
    } catch (error) {
      if (!options.quiet) new Notice(this.t(`无法打开笔记：${userMessage(error, this.t.bind(this))}`, `Unable to open Notes: ${userMessage(error, this.t.bind(this))}`));
      return false;
    }
    const view = await this.activateProjectNavigator();
    if (!view) {
      if (!options.quiet) new Notice(this.t('无法打开笔记。', 'Unable to open Ulixes Notes.'));
      return false;
    }
    await view.showNotes(activeFile instanceof TFile && isLibraryDocument(activeFile) ? activeFile : undefined);
    return true;
  }

  async openNotesFromLibrary(): Promise<void> {
    if (this.projectMode.isActive()) {
      await this.projectMode.exit({
        destination: 'notes',
        notify: false,
        revealActiveFile: false,
      });
      return;
    }
    this.projectMode.cancelPendingTransition();
    await this.openNotesLibrary({ revealActiveFile: false });
  }

  async activateProjectNavigator(
    preferredProjectRoot?: string,
    activeSheetPath?: string,
    explicitReveal = false,
  ): Promise<WriterLibraryView | null> {
    const editorAnchor = this.preferredWritingLeaf();
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeftLeaf(false) ?? this.app.workspace.getLeaf(true);
      await leaf.setViewState({ type: VIEW_TYPE_WRITER_LIBRARY, active: true });
    }
    await this.activateSheetList(editorAnchor);
    // Following a restored project document must not reopen a hidden rail.
    if (explicitReveal || !preferredProjectRoot || !(leaf.view instanceof WriterLibraryView)
      || !leaf.view.isDesktopRailHidden()) {
      await this.app.workspace.revealLeaf(leaf);
    }
    if (leaf.view instanceof WriterLibraryView) {
      // Opening the first draft already follows it in a mounted navigator.
      // Reuse that paint only during entry and only if it actually committed.
      if (preferredProjectRoot && activeSheetPath && this.projectMode.isEntering?.()
        && leaf.view.hasMountedProjectSheet(preferredProjectRoot, activeSheetPath)) return leaf.view;
      await leaf.view.refresh(preferredProjectRoot, activeSheetPath);
      return leaf.view;
    }
    return null;
  }

  detachProjectNavigator(): void {
    this.allowingSheetListClose = true;
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)) leaf.detach();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST)) leaf.detach();
    window.setTimeout(() => { this.allowingSheetListClose = false; }, 0);
  }

  private upgradingSheets = false;

  async runSheetUpgrade(work: () => Promise<UpgradeResult>): Promise<UpgradeResult> {
    if (this.upgradingSheets || this.migrationRun || this.migrationScan) {
      throw new Error(this.t('已有导入或升级正在进行。', 'An import or upgrade is running.'));
    }
    this.upgradingSheets = true;
    try {
      const result = await work();
      for (const path of result.applied) {
        this.notesRepository.invalidateNote(path);
        this.repository.invalidateSheet(path);
      }
      await this.refreshLibraryViews();
      await this.refreshDashboards();
      return result;
    } finally {
      this.upgradingSheets = false;
    }
  }

  refreshImportedTitleTracking(): void {
    this.sheetNamer?.refreshImportSession();
  }

  openSheetNames(): void {
    new SheetNamesModal(this).open();
  }

  openMigration(preferredProjectRoot?: string, welcome = false,
    report: (message: string) => void = message => { new Notice(message); },
    page?: ImportPage, documentsOnly=false): MigrationFlow | undefined {
    if (this.unloading) return;
    if (this.lock?.isLocked()) {
      report(this.t('请先解锁 Ulixes。', 'Unlock Ulixes first.'));
      return;
    }
    // The assistant can still be open in another window, including mid-preview.
    if (this.migrationModal?.isActive()) {
      if (page) report(this.t('请先完成或关闭已打开的导入窗口。', 'Finish or close the open import first.'));
      this.migrationModal.bringToFront();
      return;
    }
    this.migrationModal?.close();
    this.migrationModal = null;
    if (this.upgradingSheets || this.migrationRun) {
      report(this.t('正在导入，请等导入完成后再试。', 'An import is already running. Please wait for it to finish.'));
      return;
    }
    if (this.migrationScan) {
      report(this.t('正在取消上次导入预览，请稍后再试。', 'Cancelling the previous preview. Try again shortly.'));
      return;
    }
    if (!this.libraryPathsReady(report)) return;
    const flow = new MigrationFlow(this, preferredProjectRoot, welcome, page,documentsOnly);
    this.migrationModal = flow;
    try {
      flow.open();
      if (!welcome && !page) flow.bringToFront();
      return flow;
    } catch (error) {
      flow.close();
      throw error;
    }
  }

  openSettings(section?: 'library' | 'general' | 'writing' | 'privacy' | 'touch' | 'history'): void {
    const setting = (this.app as typeof this.app & {
      setting: { open(): void; openTabById(id: string): void };
    }).setting;
    setting.open();
    setting.openTabById(this.manifest.id);
    this.odysseySettingsTab?.reveal(section);
  }

  onMigrationFlowClosed(modal: MigrationFlow): void {
    if (this.migrationModal === modal) {
      this.migrationModal = null;
      this.showNativeAdvice();
    }
  }

  async runMigration(
    project: ProjectRecord,
    candidates: ImportCandidate[],
    issues: ImportScanIssues,
  ): Promise<ImportRunResult> {
    if (this.upgradingSheets || this.migrationRun) throw new Error(this.t('正在导入，请等待完成。', 'An import is already running.'));
    const operation = importCandidatesToProject(
      this.app,
      this.repository,
      project,
      candidates,
      issues,
      (chinese, english) => this.t(chinese, english),
    ).finally(() => {
      if (this.migrationRun === operation) this.migrationRun = null;
    });
    this.migrationRun = operation;
    return operation;
  }

  planOtherImport(paths:string[]):OtherPlan {
    return otherPlan(paths,this.settings,(this.notesRepository.otherFolderContainer()?.children ?? []).map(item=>item.name),
      this.notesRepository.listExternalRoots().some(folder=>folder.name==='Imports'));
  }

  async runOtherImport(candidates:ImportCandidate[],issues:ImportScanIssues,plan:OtherPlan,paths:string[]) {
    if (this.upgradingSheets || this.migrationRun || this.lock?.isLocked() || this.unloading) {
      throw new Error(this.t('当前无法导入，请稍后重试。','Cannot import right now. Try again later.'));
    }
    const operation=(async()=>{
      const fresh=this.planOtherImport(paths);
      const changed=()=>new Error(this.t('导入位置已改变，请重新选择。','The destination changed. Please select it again.'));
      if (fresh.root!==plan.root || fresh.parent!==plan.parent || fresh.reuse!==plan.reuse) throw changed();
      const files=candidates.map(c=>({...c,groupPath:otherGroup(c.groupPath,fresh.parent)}));
      if (!fresh.reuse) await this.app.vault.createFolder(fresh.root);
      if (this.lock?.isLocked() || this.unloading || !this.notesRepository.listExternalRoots().some(folder=>folder.path===fresh.root)) throw changed();
      return importCandidatesToNotes(this.app,this.repository,fresh.root,files,issues,(zh,en)=>this.t(zh,en),true);
    })();
    this.migrationRun=operation;
    try {return await operation;}
    finally {if (this.migrationRun===operation) this.migrationRun=null;}
  }

  async runNotesMigration(
    candidates: ImportCandidate[],
    issues: ImportScanIssues,
  ): Promise<ImportRunResult> {
    if (this.upgradingSheets || this.migrationRun) throw new Error(this.t('正在导入，请等待完成。', 'An import is already running.'));
    const operation = (async () => {
      await this.repository.ensureFolder(this.settings.notesFolder);
      return importCandidatesToNotes(
        this.app,
        this.repository,
        this.settings.notesFolder,
        candidates,
        issues,
        (chinese, english) => this.t(chinese, english),
      );
    })().finally(() => {
      if (this.migrationRun === operation) this.migrationRun = null;
    });
    this.migrationRun = operation;
    return operation;
  }

  private trackPreview<T extends ImportScan | BackupImportPlan>(operation:Promise<T>,signal:AbortSignal):Promise<T> {
    // A provider read may never settle after cancellation. A preview cannot
    // write to the vault, and its stale result is ignored by MigrationFlow.
    const release=()=>{
      if (this.migrationScan===operation) this.migrationScan=null;
      signal.removeEventListener('abort',release);
    };
    this.migrationScan=operation;
    if (signal.aborted) release();
    else signal.addEventListener('abort',release,{once:true});
    return operation.finally(release);
  }

  async scanMigrationFiles(
    files: File[],
    limits: ScanLimits,
    isCancelled: () => boolean,
    signal: AbortSignal,
  ): Promise<ImportScan> {
    if (this.migrationScan) throw new Error(this.t('正在检查导入内容，请等待完成。', 'An import scan is already running.'));
    const operation = (async () => {
      const sources = await sourceFiles(files, limits, isCancelled);
      return scanUlyssesSources(sources, limits, isCancelled, signal);
    })();
    return this.trackPreview(operation,signal);
  }

  async scanBackupMigrationFiles(
    files: File[],
    signal: AbortSignal,
  ): Promise<BackupImportPlan> {
    if (this.migrationScan) throw new Error(this.t('正在检查导入内容，请等待完成。', 'An import scan is already running.'));
    const limits = Platform.isMobile
      ? { maxEntries: 20_000, maxEntryBytes: 64 * 1024 * 1024, maxReadBytes: 512 * 1024 * 1024 }
      : { maxEntries: 100_000, maxEntryBytes: 512 * 1024 * 1024, maxReadBytes: 2 * 1024 * 1024 * 1024 };
    const singleArchive = files.length === 1
      && !files[0]!.webkitRelativePath
      && files[0]!.name.toLocaleLowerCase('en-US').endsWith('.zip');
    const operation = (singleArchive
      ? scanUlyssesBackupArchive(files[0]!, { limits, signal })
      : scanUlyssesBackupFiles(files, { limits, signal })
    );
    return this.trackPreview(operation,signal);
  }

  async runBackupMigration(plan: BackupImportPlan): Promise<ImportRunResult> {
    if (this.upgradingSheets || this.migrationRun) throw new Error(this.t('正在导入，请等待完成。', 'An import is already running.'));
    const operation = this.performBackupMigration(plan).finally(() => {
      if (this.migrationRun === operation) this.migrationRun = null;
    });
    this.migrationRun = operation;
    return operation;
  }

  private async performBackupMigration(plan: BackupImportPlan): Promise<ImportRunResult> {
    const t = this.t.bind(this);
    const aggregate: ImportRunResult = {
      imported: 0,
      skipped: 0,
      warnings: 0,
      failed: 0,
      rows: [],
    };
    const merge = (result: ImportRunResult): void => {
      aggregate.imported += result.imported;
      aggregate.skipped += result.skipped;
      aggregate.warnings += result.warnings;
      aggregate.failed += result.failed;
      aggregate.rows.push(...result.rows);
    };
    const diagnostics = {warnings:plan.warnings, skipped:plan.skipped,
      ...(plan.unlistedStorages?.length && {unlistedStorages:plan.unlistedStorages})};
    let diagnosticsAssigned = false;

    const identities = plan.notes.some(c => c.sourceId)
      ? await sourceIndex(this.app, [this.settings.notesFolder, this.notesRepository.trashPath]) : undefined;
    const noteCandidates = plan.notes.filter((candidate) => !isBackupTrashGroup(candidate.groupPath));
    const trashCandidates = plan.notes.filter((candidate) => isBackupTrashGroup(candidate.groupPath));
    await this.repository.ensureFolder(this.settings.notesFolder);
    const notes = noteCandidates.map((candidate) => ({
      ...candidate,
      groupPath: normalizeBackupNotesGroup(candidate.groupPath),
    }));
    if (notes.length > 0) {
      merge(await importCandidatesToNotes(
        this.app,
        this.repository,
        this.settings.notesFolder,
        notes,
        { ...diagnostics, ...(identities && { identities }) },
        (chinese, english) => this.t(chinese, english),
      ));
      diagnosticsAssigned = true;
    }
    if (trashCandidates.length > 0) {
      const trashRoot = this.notesRepository.trashPath;
      await this.repository.ensureFolder(trashRoot);
      merge(await importCandidatesToNotes(
        this.app,
        this.repository,
        trashRoot,
        trashCandidates.map((candidate) => ({
          ...candidate,
          groupPath: normalizeBackupTrashGroup(candidate.groupPath),
        })),
        { ...(diagnosticsAssigned ? {} : diagnostics), ...(identities && { identities }) },
        (chinese, english) => this.t(chinese, english),
      ));
      diagnosticsAssigned = true;
    }

    let existingProjects = await this.repository.listProjects();
    const importedProjectRoots = new Map<string, string>();
    for (const projectPlan of plan.projects) {
      try {
      let project = projectPlan.sourceId
        ? existingProjects.find((item) => item.ulyssesSourceId === projectPlan.sourceId)
        : undefined;
      const matchedBySourceId = Boolean(project);
      project ??= existingProjects.find((item) => item.name === projectPlan.name
        && !(projectPlan.sourceId && item.ulyssesSourceId && item.ulyssesSourceId !== projectPlan.sourceId));
      if (project?.archived) {
        aggregate.skipped += projectPlan.candidates.length;
        aggregate.rows.push(localizedRow({
          sourcePath: projectPlan.name, status: 'skipped',
          detail: this.t('此项目已归档。请先取消归档再导入。', 'This project is archived. Unarchive it before importing.'),
        }, t));
        continue;
      }
      if (project && !matchedBySourceId) {
        const [hashes, documents] = await Promise.all([
          this.repository.getImportedHashes(project.rootPath),
          this.repository.listDocuments(project.rootPath, true),
        ]);
        const known = projectPlan.candidates.some(c => c.sourceId)
          ? await sourceIndex(this.app, [project.rootPath]) : null;
        const belongsToBackup = projectPlan.candidates.some((candidate) =>
          hashes.has(candidate.hash) || (candidate.sourceId && known?.has(candidate.sourceId)));
        if (!belongsToBackup && documents.length > 0) project = undefined;
      }
      if (!project) {
        project = await this.repository.createProject(projectPlan.name, projectPlan.goalWords);
        existingProjects = [...existingProjects, project];
      } else if (projectPlan.goalWords > 0 && project.goalWords === 0) {
        project.file ??= await this.repository.ensureProjectMetadata(project.rootPath);
        await this.repository.updateProjectGoal(project.file, projectPlan.goalWords, 0);
      }
      if (projectPlan.sourceId && project.ulyssesSourceId !== projectPlan.sourceId) {
        project.file ??= await this.repository.ensureProjectMetadata(project.rootPath);
        await this.app.fileManager.processFrontMatter(project.file, (properties: Record<string, unknown>) => {
          clearImportValue(properties, PROP_PROJECT_SOURCE_ID);
          properties[PROP_PROJECT_SOURCE_ID] = projectPlan.sourceId;
        });
        project.ulyssesSourceId = projectPlan.sourceId;
      }
      importedProjectRoots.set(projectPlan.name, project.rootPath);
      merge(await importCandidatesToProject(
        this.app,
        this.repository,
        project,
        projectPlan.candidates,
        diagnosticsAssigned ? {} : diagnostics,
        (chinese, english) => this.t(chinese, english),
      ));
      diagnosticsAssigned = true;
      } catch (error) {
        aggregate.failed += Math.max(1, projectPlan.candidates.length);
        aggregate.rows.push(localizedRow({
          sourcePath: `${plan.source.rootPath}/${projectPlan.name}`,
          status: 'failed',
          detail: importIssue(error, t, 'file'),
        }, t));
      }
    }

    await this.applyBackupGroupAppearances(plan.groupAppearances, importedProjectRoots);

    if (!diagnosticsAssigned) {
      const details = scanDetails(plan.skipped,plan.warnings,t,plan.unlistedStorages);
      aggregate.rows.push(...details.rows);
      aggregate.warnings += details.other.length;
      aggregate.skipped += plan.skipped.length;
      aggregate.rows.push(...details.other.map((detail) => localizedRow({
        sourcePath: plan.source.rootPath,
        status: 'warning' as const,
        detail: importIssue(detail, t),
      }, t)));
    }
    aggregate.reportPath = await this.writeBackupImportSummary(plan, aggregate).catch(() => undefined);
    await this.refreshLibraryViews();
    return aggregate;
  }

  private async writeBackupImportSummary(plan: BackupImportPlan, result: ImportRunResult): Promise<string> {
    const folder = joinPath(this.settings.notesFolder, '_Ulixes Import');
    await this.repository.ensureFolder(folder);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const path = this.repository.uniqueFilePath(joinPath(folder, `Ulixes Backup ${timestamp}.md`));
    const t = this.t.bind(this);
    const body = importReport(result.rows, result, [
      t('- 来源：', '- Source: ') + reportCell(reportName(plan.source.rootPath, t)),
      t('- 笔记：', '- Notes: ') + plan.notes.length,
      t('- 项目：', '- Projects: ') + plan.projects.length,
    ], t);
    await this.app.vault.create(path, body);
    return path;
  }

  async createProjectFromUi(options: { revealLibrary?: boolean } = {}): Promise<ProjectRecord | null> {
    const result = await promptForProject(this.app, this.repository.rootPath, (zh, en) => this.t(zh, en));
    if (!result) return null;
    try {
      const project = await this.repository.createProject(result.name, result.goalWords);
      await this.storeCreatedAppearance(project.rootPath, result.appearance);
      new Notice(this.t(`已创建项目：${project.name}`, `Project created: ${project.name}`));
      await this.notebookNavigator.decorateProject(project.rootPath);
      if (options.revealLibrary !== false) await this.projectMode.enter(project.rootPath);
      await this.refreshLibraryViews(project.rootPath);
      return project;
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
      return null;
    }
  }

  async createGroupFromUi(projectRoot: string, parentPath: string): Promise<TFolder | null> {
    const result = await promptForGroup(this.app, (zh, en) => this.t(zh, en));
    if (!result) return null;
    try {
      const folder = await this.repository.createGroup(projectRoot, parentPath, result.name);
      await this.storeCreatedAppearance(folder.path, result.appearance);
      await this.refreshLibraryViews(projectRoot);
      return folder;
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
      return null;
    }
  }

  async renameProjectGroupFromUi(projectRoot: string, groupPath: string): Promise<TFolder | null> {
    const folder = this.app.vault.getAbstractFileByPath(groupPath);
    if (!(folder instanceof TFolder)) {
      new Notice(this.t('没有找到这个组。', 'This group could not be found.'));
      return null;
    }
    const name = await promptForName(
      this.app,
      this.t('重命名组', 'Rename Group'),
      folder.name,
      (zh, en) => this.t(zh, en),
    );
    if (!name) return null;
    try {
      const renamed = await this.repository.renameGroup(projectRoot, groupPath, name);
      await this.refreshLibraryViews(projectRoot);
      return renamed;
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
      return null;
    }
  }

  async renameProjectFromUi(project: ProjectRecord): Promise<TFolder | null> {
    const name = await promptForName(
      this.app,
      this.t('重命名项目', 'Rename Project'),
      project.name,
      (zh, en) => this.t(zh, en),
    );
    if (!name) return null;
    const safeName = sanitizeName(name, project.name);
    if (safeName === project.name) {
      const current = this.app.vault.getAbstractFileByPath(project.rootPath);
      return current instanceof TFolder ? current : null;
    }
    const wasActive = this.projectMode.getProjectRoot() === project.rootPath;
    try {
      if (wasActive) {
        await this.projectMode.exit({ destination: 'none', notify: false });
      }
      const renamed = await this.repository.renameProject(project.rootPath, safeName);
      if (wasActive) await this.projectMode.enter(renamed.path);
      else await this.refreshLibraryViews();
      new Notice(this.t(`项目已重命名为“${renamed.name}”。`, `Project renamed to “${renamed.name}”.`));
      return renamed;
    } catch (error) {
      if (wasActive && !this.projectMode.isActive()) {
        await this.projectMode.enter(project.rootPath).catch(() => false);
      }
      new Notice(userMessage(error, this.t.bind(this)));
      return null;
    }
  }

  async deleteProjectFromUi(project: ProjectRecord): Promise<boolean> {
    return this.archiveProjectFromUi(project);
  }

  async archiveProjectFromUi(project: ProjectRecord): Promise<boolean> {
    const wasActive = this.projectMode.getProjectRoot() === project.rootPath;
    try {
      if (wasActive) await this.projectMode.exit({ destination: 'none', notify: false });
      const archived = await this.repository.archiveProject(project.rootPath);
      await this.moveFolderPreferences(project.rootPath, archived.path);
      await this.refreshLibraryViews();
      new Notice(this.t(`“${project.name}”已归档并设为只读。`, `“${project.name}” archived as read-only.`) +
        (this.settings.showArchivedProjects ? '' : this.t('可在 Ulixes 设置中开启“显示已归档的项目”。',
          ' Enable “Show archived projects” in Ulixes settings to find it.')));
      return true;
    } catch (error) {
      if (wasActive && !this.projectMode.isActive()) {
        await this.projectMode.enter(project.rootPath).catch(() => false);
      }
      new Notice(userMessage(error, this.t.bind(this)));
      return false;
    }
  }

  async restoreProjectFromUi(project: ProjectRecord): Promise<boolean> {
    try {
      const restored = await this.repository.restoreProject(project.rootPath);
      await this.moveFolderPreferences(project.rootPath, restored.path);
      await this.refreshLibraryViews();
      new Notice(this.t(`“${project.name}”已从归档恢复。`, `“${project.name}” restored from Archive.`));
      return true;
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
      return false;
    }
  }

  async renameNoteGroupFromUi(groupPath: string, libraryRoot: string): Promise<TFolder | null> {
    const folder = this.app.vault.getAbstractFileByPath(groupPath);
    if (!(folder instanceof TFolder)) {
      new Notice(this.t('找不到这个笔记组。', 'This Notes group could not be found.'));
      return null;
    }
    const name = await promptForName(
      this.app,
      this.t('重命名笔记组', 'Rename Notes Group'),
      folder.name,
      (zh, en) => this.t(zh, en),
    );
    if (!name) return null;
    try {
      const renamed = await this.notesRepository.renameGroup(groupPath, libraryRoot, name);
      await this.refreshLibraryViews();
      return renamed;
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
      return null;
    }
  }

  getFolderAppearance(folder: TFolder | string): FolderAppearance {
    const path = typeof folder === 'string' ? folder : folder.path;
    const owned = this.settings.folderAppearances[path];
    if (Object.prototype.hasOwnProperty.call(this.settings.folderAppearances, path)) {
      return { icon: owned?.icon ?? null, color: owned?.color ?? null };
    }
    const archived = this.settings.folderAppearanceArchive[path];
    if (Object.prototype.hasOwnProperty.call(this.settings.folderAppearanceArchive, path)) {
      return { icon: archived?.icon ?? null, color: archived?.color ?? null };
    }
    const recovered = this.findMovedFolderAppearance(path);
    if (recovered) {
      // Promote the recovered value immediately so every render in this
      // session agrees. The next settings save persists the repaired path.
      this.settings.folderAppearances[path] = recovered;
      this.settings.folderAppearanceArchive[path] = recovered;
      return recovered;
    }
    const current = this.notebookNavigator.getFolderAppearance(folder);
    if (current.icon || current.color) return current;
    const target = typeof folder === 'string' ? this.app.vault.getAbstractFileByPath(path) : folder;
    const project = target instanceof TFolder ? this.repository.findProjectRoot(target) : null;
    const group = !!project || isWithinPath(path, this.settings.notesFolder);
    return { icon: defaultFolderIcon(path, project === path, group), color: null };
  }

  /**
   * The colour and icon chosen while naming a Project or a group. Written the
   * same way Edit Group writes them, so there is one owner of the value and
   * Notebook Navigator gets its mirror either way. "Automatic" is a real
   * choice, not an absence — but storing an empty appearance would pin the
   * default against a later change, so nothing is written when nothing was
   * picked.
   */
  private async storeCreatedAppearance(
    path: string,
    appearance: FolderAppearance | undefined,
  ): Promise<void> {
    if (!appearance || (appearance.icon === null && appearance.color === null)) return;
    this.settings.folderAppearances[path] = { ...appearance };
    await this.saveSettings();
    const folder = this.app.vault.getAbstractFileByPath(path);
    if (folder instanceof TFolder) {
      void this.notebookNavigator.setFolderAppearance(folder, appearance).catch(() => undefined);
    }
  }

  openFolderAppearance(folder: TFolder | string): void {
    const target = typeof folder === 'string'
      ? this.app.vault.getAbstractFileByPath(folder)
      : folder;
    if (!(target instanceof TFolder)) {
      new Notice(this.t('没有找到这个组。', 'This group could not be found.'));
      return;
    }
    const current = this.getFolderAppearance(target);
    const Editor = Platform.isPhone ? PhoneAppearanceModal : FolderAppearanceModal;
    new Editor(this.app, target.name, { ...current, icon: current.icon ?? 'trash-2' }, async (_name, appearance) => {
      this.settings.folderAppearances[target.path] = appearance;
      await this.saveSettings();
      // Notebook Navigator remains an optional compatibility surface. Mirror
      // the appearance when available, but Ulixes owns the saved value.
      void this.notebookNavigator.setFolderAppearance(target, appearance).catch(() => undefined);
      await this.refreshLibraryViews(this.repository.findProjectRoot(target) ?? undefined);
    }, (chinese, english) => this.t(chinese, english), false, {
      title: ['编辑废纸篓外观', 'Edit Trash Appearance'], name: ['废纸篓', 'Trash'], automaticColor: extrasTint,
    }).open();
  }

  getVirtualFolderAppearance(
    path: string,
    defaults: FolderAppearance,
  ): FolderAppearance {
    const saved = this.settings.folderAppearances[path];
    if (!Object.prototype.hasOwnProperty.call(this.settings.folderAppearances, path)) {
      return { ...defaults };
    }
    return {
      icon: saved?.icon ?? defaults.icon,
      color: saved?.color ?? defaults.color,
    };
  }

  openVirtualFolderAppearance(
    path: string,
    label: string,
    defaults: FolderAppearance,
    projectRoot?: string,
  ): void {
    // Keep Automatic distinct from an explicit colour. The preview uses
    // exactly the same default tint as the row, without persisting that tint.
    const current = this.getVirtualFolderAppearance(path, { ...defaults, color: null });
    const Editor = Platform.isPhone ? PhoneAppearanceModal : FolderAppearanceModal;
    new Editor(this.app, label, current, async (_name, appearance) => {
      this.settings.folderAppearances[path] = appearance;
      await this.saveSettings();
      await this.refreshLibraryViews(projectRoot);
    }, (chinese, english) => this.t(chinese, english), false, {
      title: ['编辑最爱外观', 'Edit Favorites Appearance'], name: ['最爱', 'Favorites'], automaticColor: defaults.color,
    }).open();
  }

  openGroupEditor(
    folder: TFolder | string,
    context: { projectRoot?: string; libraryRoot?: string },
  ): void {
    const target = typeof folder === 'string'
      ? this.app.vault.getAbstractFileByPath(folder)
      : folder;
    if (!(target instanceof TFolder)) {
      new Notice(this.t('没有找到这个组。', 'This group could not be found.'));
      return;
    }
    const originalPath = target.path;
    const current = this.getFolderAppearance(target);
    const Editor = Platform.isPhone ? PhoneAppearanceModal : FolderAppearanceModal;
    new Editor(this.app, target.name, current, async (name, appearance) => {
      let destination = target;
      if (name !== target.name) {
        if (context.projectRoot) {
          destination = await this.repository.renameGroup(context.projectRoot, target.path, name);
        } else if (context.libraryRoot) {
          destination = await this.notesRepository.renameGroup(target.path, context.libraryRoot, name);
        }
      }
      if (destination.path !== originalPath) {
        this.moveFolderPreferencesInMemory(originalPath, destination.path);
      }
      this.settings.folderAppearances[destination.path] = appearance;
      await this.saveSettings();
      void this.notebookNavigator.setFolderAppearance(destination, appearance).catch(() => undefined);
      await this.refreshLibraryViews(context.projectRoot);
    }, (chinese, english) => this.t(chinese, english), true).open();
  }

  openProjectEditor(project: ProjectRecord): void {
    const target = this.app.vault.getAbstractFileByPath(project.rootPath);
    if (!(target instanceof TFolder)) {
      new Notice(this.t('没有找到这个项目。', 'This Project could not be found.'));
      return;
    }
    const originalPath = target.path;
    const current = this.getFolderAppearance(target);
    const Editor = Platform.isPhone ? PhoneAppearanceModal : FolderAppearanceModal;
    new Editor(this.app, target.name, { ...current, icon: projectIcon(current.icon) }, async (name, appearance) => {
      const wasActive = this.projectMode.getProjectRoot() === originalPath;
      let destination = target;
      if (name !== target.name) {
        if (wasActive) await this.projectMode.exit({ destination: 'none', notify: false });
        destination = await this.repository.renameProject(originalPath, name);
      }
      if (destination.path !== originalPath) {
        this.moveFolderPreferencesInMemory(originalPath, destination.path);
      }
      if (appearance.icon === 'book-closed' && current.icon === 'book-open') {
        appearance = { ...appearance, icon: current.icon };
      }
      this.settings.folderAppearances[destination.path] = appearance;
      await this.saveSettings();
      void this.notebookNavigator.setFolderAppearance(destination, appearance).catch(() => undefined);
      if (wasActive) await this.projectMode.enter(destination.path);
      else await this.refreshLibraryViews();
    }, (chinese, english) => this.t(chinese, english), true, {
      title: ['编辑项目', 'Edit Project'],
      name: ['项目名称', 'Project name'],
    }).open();
  }

  async createNoteFromUi(groupPath?: string): Promise<TFile | null> {
    const target = groupPath ?? joinPath(this.settings.notesFolder, 'Inbox');
    return this.createLibraryDocumentFromUi('notes', null, target, 'markdown');
  }

  async createNoteGroupFromUi(parentPath?: string): Promise<TFolder | null> {
    const result = await promptForGroupAppearance(
      this.app,
      this.t('新建组', 'New Group'),
      this.t('例如：随笔', 'For example: Essays'),
      (zh, en) => this.t(zh, en),
    );
    if (!result) return null;
    try {
      const folder = await this.notesRepository.createGroup(
        parentPath ?? this.settings.notesFolder,
        result.name,
      );
      await this.storeCreatedAppearance(folder.path, result.appearance);
      await this.refreshLibraryViews();
      return folder;
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
      return null;
    }
  }

  async createExternalFolderFromUi(): Promise<void> {
    const epoch = this.lockEpoch;
    const active = () => !this.unloading && !this.lock?.isLocked() && this.lockEpoch === epoch;
    if (!active() || !this.libraryPathsReady()) return;
    const value = await promptForName(this.app, this.t('新建文件夹', 'New Folder'),
      this.t('文库顶层的文件夹名称', 'Folder name at the vault root'), (zh, en) => this.t(zh, en));
    const path = value?.trim().normalize('NFC');
    if (!path || !active()) return;
    await this.verifySettingsCurrent();
    if (!active() || !this.libraryPathsReady()) return;
    if (/[\\/:*?"<>|]|\.$/.test(path) || Array.from(path).some(c => c.charCodeAt(0) < 32) || !isOtherFolderPath(path, this.settings)) {
      new Notice(this.t('名称无效或已保留，请换一个文件夹名。', 'Invalid or reserved folder name. Choose another name.'));
      return;
    }
    const vault = this.app.vault;
    if (vault.getRoot().children.some(entry => pathKey(entry.name) === pathKey(path))) {
      new Notice(this.t('文库顶层已有同名文件或文件夹。', 'This name is already in use at the vault root.'));
      return;
    }
    // Create exclusively. A folder arriving from sync must never be opted in by accident.
    const created = await vault.createFolder(path);
    if (!active() || vault.getAbstractFileByPath(path) !== created) return;
    try {
      await this.setGlobalExternalFolder(path, true);
    } catch {
      if (active()) {
        this.scheduleLibraryRefresh();
        new Notice(this.t('文件夹已创建，请在文件夹菜单中核对是否已加入「全部」。',
          'Folder created. Check Include in All and Global Filters in its menu.'));
      }
    }
  }

  async setGlobalExternalFolder(path: string, enabled: boolean): Promise<void> {
    if (!this.notesRepository.listExternalRoots().some(root => root.path === path)) {
      throw new Error(this.t('其他文件夹不可用。', 'Folder unavailable.'));
    }
    const previous = this.settings.globalExternalFolders;
    const paths = new Set(previous);
    if (enabled) paths.add(path);
    else paths.delete(path);
    const next = [...paths];
    this.settings.globalExternalFolders = next;
    try {
      await this.saveSettings();
    } catch (error) {
      if (this.settings.globalExternalFolders === next) this.settings.globalExternalFolders = previous;
      throw error;
    }
    await this.refreshLibraryViews();
  }

  async openWorkspaceCollection(kind: 'canvas' | 'base'): Promise<void> {
    await this.openNotesLibrary({ revealActiveFile: false });
    new Notice(this.t(
      `${kind === 'canvas' ? 'Canvas' : 'Base'} 现在可以直接在任意笔记或项目组中创建。`,
      `${kind === 'canvas' ? 'Canvas' : 'Base'} files can now be created inside any Notes or Project group.`,
    ));
  }

  async createLibraryDocumentFromUi(
    scope: 'notes' | 'project',
    projectRoot: string | null,
    groupPath: string,
    documentType: LibraryDocumentType,
  ): Promise<TFile | null> {
    const onPhone = Platform.isPhone;
    const interaction = this.phoneNavigationEpoch;
    const initialRequest = this.navigationRequest;
    const superseded = () => onPhone && (this.unloading || interaction !== this.phoneNavigationEpoch
      || initialRequest !== this.navigationRequest);
    const title = documentType === 'canvas'
      ? this.t('未命名 Canvas', 'Untitled Canvas')
      : documentType === 'base'
        ? this.t('未命名 Base', 'Untitled Base')
        : temporaryName();
    try {
      let file: TFile;
      if (scope === 'project') {
        if (!projectRoot) throw new Error(this.t('没有找到目标项目。', 'No destination Project was found.'));
        // Only materialize the default group on an explicit creation.
        if (groupPath === projectRoot && !this.repository.hasDirectDocuments(projectRoot)) {
          groupPath = await this.repository.defaultMainGroup(projectRoot);
        }
        const extras = joinPath(projectRoot, 'Extras');
        const kind = isWithinPath(groupPath, extras) ? 'material' : 'draft';
        file = await this.repository.createDocument(projectRoot, groupPath, title, documentType, kind);
      } else {
        file = await this.notesRepository.createDocument(groupPath, title, documentType);
      }
      // createDocument stamps a Canvas/Base order into settings; persist it so
      // the new file keeps its top-of-list place across restarts.
      if (documentType !== 'markdown') await this.saveSettings();
      else {
        await this.sheetNamer?.created(file);
        await this.waitForMetadata(file);
      }
      if (superseded()) return file;
      // Refresh before opening. Opening first made the navigator follow a file
      // the visible list had not rendered yet, so it fell back to jumping into
      // the destination group — the "new sheet drops you into Inbox" bug. Once
      // the list already contains the new document, the follow finds it in
      // place and the current group stays selected.
      await this.refreshLibraryViews(scope === 'project' ? projectRoot ?? undefined : undefined, file.path);
      if (superseded()) return file;
      // The phone list covers the editor. Keep it as the Back destination
      // until the new file is visible, then dismiss it once, unless the user
      // has already navigated elsewhere during the native open.
      const opening = this.openFile(file);
      const request = this.navigationRequest;
      await opening;
      if (onPhone && !this.unloading && interaction === this.phoneNavigationEpoch
        && request === this.navigationRequest) this.showManuscriptOnPhone();
      return file;
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
      return null;
    }
  }

  /** Resolve once MetadataCache has indexed the file, or after a short cap. */
  private waitForMetadata(file: TFile): Promise<void> {
    if (this.app.metadataCache.getFileCache(file)?.frontmatter) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = hostTimers().setTimeout(() => { this.app.metadataCache.offref(ref); resolve(); }, 900);
      const ref = this.app.metadataCache.on('changed', (changed) => {
        if (changed.path !== file.path) return;
        hostTimers().clearTimeout(timer);
        this.app.metadataCache.offref(ref);
        resolve();
      });
    });
  }

  async createSheetFromUi(projectRoot: string, groupPath: string): Promise<TFile | null> {
    return this.createLibraryDocumentFromUi('project', projectRoot, groupPath, 'markdown');
  }

  isArchivedFile(file: TFile): boolean {
    const root = this.repository?.rootPath;
    return !!root && isWithinPath(file.path, joinPath(root, PROJECT_ARCHIVE_FOLDER));
  }

  async setSheetGoalFromUi(sheet: SheetRecord): Promise<void> {
    if (this.isArchivedFile(sheet.file)) return;
    const goal = await promptForGoal(
      this.app,
      sheet.goalWords,
      this.t('文稿目标', 'Sheet goal'),
      (zh, en) => this.t(zh, en),
    );
    if (goal === null) return;
    try {
      await this.repository.updateSheet(sheet.file, { goalWords: goal }, sheet.goalWords);
      await this.updateStatusBar();
      await this.refreshLibraryViews(this.repository.findProjectRoot(sheet.file) ?? undefined);
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
    }
  }

  async setProjectGoalFromUi(project: ProjectRecord): Promise<void> {
    const goal = await promptForGoal(
      this.app,
      project.goalWords,
      this.t('项目目标', 'Project goal'),
      (zh, en) => this.t(zh, en),
    );
    if (goal === null) return;
    try {
      project.file ??= await this.repository.ensureProjectMetadata(project.rootPath);
      await this.repository.updateProjectGoal(project.file, goal, project.goalWords);
      await this.refreshLibraryViews(project.rootPath);
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
    }
  }

  async clearRecent(): Promise<void> {
    if (!await promptForConfirmation(this.app, this.t('清除最近打开记录？', 'Clear Recents?'),
      this.t('本机的前进和后退记录也会清除。',
        'This also clears navigation history on this device.'),
      this.t('清除记录', 'Clear Recents'), (zh, en) => this.t(zh, en))) return;
    this.shortcuts?.clearRecent();
    this.visits = new WeakMap();
    this.scheduleWritingLeafClassSync();
    await this.refreshLibraryViews();
  }

  private visitTarget(leaf: WorkspaceLeaf, direction: VisitDirection) {
    const shown = leaf.view instanceof MarkdownView ? leaf.view.file : null;
    return this.visits.get(leaf)?.destination(direction, shown, file =>
      this.app.vault.getAbstractFileByPath(file.path) === file && this.canUseHistory(file));
  }

  private async moveVisit(leaf: WorkspaceLeaf, direction: VisitDirection): Promise<void> {
    if (this.unloading || this.lock?.isLocked()) return;
    const target = this.visitTarget(leaf, direction);
    if (!target) { this.scheduleWritingLeafClassSync(); return; }
    try { await this.openFile(target.file, undefined, {leaf, index:target.index}); }
    catch (error) { new Notice(userMessage(error, this.t.bind(this))); }
  }

  private recordOpen(leaf: WorkspaceLeaf, file: TFile, intent: VisitIntent): void {
    this.shownSheets.set(leaf, file);
    if (intent === 'preview' || this.unloading || !this.shortcuts || file.extension !== 'md'
      || this.app.vault.getAbstractFileByPath(file.path) !== file || !this.canUseHistory(file)) return;
    if (!Platform.isMobile) {
      let visits = this.visits.get(leaf);
      if (!visits) this.visits.set(leaf, visits = new SheetVisits());
      if (intent === 'open') visits.visit(file);
      else visits.move(intent.index, file);
    }
    if (!this.shortcuts.remember(file)) return;
    if (this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY).some(
      leaf => leaf.view instanceof WriterLibraryView && leaf.view.showsRecentlyOpened,
    )) this.scheduleLibraryRefresh();
  }

  addPinAction(menu: Menu | PhoneMenu, file: TFile): void {
    const shortcuts = this.shortcuts;
    if (!shortcuts || !this.canUseHistory(file)) return;
    const pinned = shortcuts.isPinned(file);
    menu.addItem(item => item
      .setTitle(pinned ? this.t('取消置顶', 'Unpin sheet') : this.t('置顶文稿', 'Pin sheet'))
      .setIcon(pinned ? 'odyssey-pin-off' : 'odyssey-pin')
      .onClick(() => void this.changePin(file, !pinned)));
  }

  inspectorPin(file: TFile): boolean | undefined {
    return this.shortcuts && this.canUseHistory(file) ? this.shortcuts.isPinned(file) : undefined;
  }

  async changePin(file: TFile, desired: boolean): Promise<void> {
    if (!this.shortcuts || this.unloading) return;
    try {
      await this.shortcuts.setPin(file, desired);
    } catch {
      new Notice(this.t('未能更改置顶状态。请等文稿保存和同步完成后再试。',
        'Could not update the pin. Wait for the sheet to save and sync, then try again.'));
      return;
    }
    if (!this.unloading) await this.refreshLibraryViews();
  }

  /** Empty desktop folder: release only an Ulixes editor, never an
   * unrelated tab. Serialize with an in-flight native open on the same leaf. */
  async clearFolderEditor(): Promise<void> {
    if (Platform.isMobile || this.unloading || this.lock?.isLocked()) return;
    const leaf = this.preferredWritingLeaf();
    if (!leaf || leaf.getViewState().pinned) return;
    const request = ++this.navigationRequest;
    this.fileFollowSequence++;
    this.explicitNavigationPath = null;
    this.clearingRequest = request;
    this.searchReveal.cancel();
    const previous = this.leafOpens.get(leaf);
    const clearing = (async () => {
      if (previous) await previous.catch(() => undefined);
      if (request !== this.navigationRequest || this.unloading || this.lock?.isLocked()) return;
      const file = (leaf.view as {file?: TFile}).file;
      if (leaf.getViewState().pinned || !(file instanceof TFile) || !isLibraryDocument(file) || !this.isOdysseyFile(file)) return;
      if (leaf.view instanceof MarkdownView) this.positions?.capture(leaf.view);
      await leaf.setViewState({type:'empty'});
      if (request !== this.navigationRequest || this.unloading) return;
      this.lastWritingSheet = null;
      this.syncWritingLeafClasses();
      await this.syncDashboardSource(null);
      this.scheduleWritingLeafClassSync();
    })();
    this.leafOpens.set(leaf, clearing);
    try { await clearing; }
    finally {
      if (this.clearingRequest === request) this.clearingRequest = undefined;
      if (this.leafOpens.get(leaf) === clearing) this.leafOpens.delete(leaf);
    }
  }

  async openFile(file: TFile, search?: SearchRequest, intent: VisitIntent = 'open', destination?: WorkspaceLeaf): Promise<void> {
    this.searchReveal.cancel();
    this.returnToPhoneLibrary = false;
    this.leavePhoneStartup();
    this.phoneBackgroundFile = undefined;
    const request = ++this.navigationRequest;
    const phoneEpoch = this.phoneNavigationEpoch;
    const navigationPath = file.path;
    this.explicitNavigationPath = navigationPath;
    this.fileFollowSequence += 1;
    const candidate = typeof intent === 'object' ? intent.leaf : destination ?? this.preferredWritingLeaf() ?? this.newWritingLeaf();
    try {
      // A slow Inspector read must never hold the editor behind it.
      await this.syncVisibleLibrarySelection(file);
      if (request !== this.navigationRequest || this.unloading) return;
      const leaf = this.targetForFile(candidate, file);
      // Serialize the native side effect only. Slow metadata reads for A
      // must never delay B, but an already-running native open cannot be cancelled.
      const previous = this.leafOpens.get(leaf);
      const opening = (async () => {
        if (previous) await previous.catch(() => undefined);
        if (request !== this.navigationRequest || this.unloading) return;
        if (this.pinnedElsewhere(leaf, file)) return;
        this.openingTargets.set(request, file);
        try {
          const previousView = leaf.view;
          const sameSheet = previousView instanceof MarkdownView && previousView.file === file;
          if (!sameSheet && previousView instanceof MarkdownView) this.positions?.capture(previousView);
          this.positions?.begin(file);
          if (!sameSheet) await leaf.openFile(file);
          if (request === this.navigationRequest && !this.unloading && this.phoneBackgroundFile !== file) {
            await this.app.workspace.revealLeaf(leaf);
            if (request === this.navigationRequest && !this.unloading) {
              const current = () => request === this.navigationRequest && !this.unloading;
              // Revealing a pane can leave the library active. Bases then
              // evaluates this.file.folder against the wrong context.
              const workspace = this.app.workspace;
              const active = focusedLeaf(workspace);
              const type = leaf.view?.getViewType?.();
              if ((type === 'bases' || type === 'canvas')
                && (leaf.view as { file?: TFile }).file === file
                && (!active || this.isOdysseyAuxiliaryLeaf(active))
                && (!Platform.isPhone || phoneEpoch === this.phoneNavigationEpoch)) {
                workspace.setActiveLeaf(leaf, { focus: false });
              }
              let jumped = false;
              if (search && current()) {
                try { jumped = this.searchReveal.show(leaf, file, search, current); }
                catch { /* The native editor may not have mounted yet. */ }
              }
              if (jumped) this.positions?.cancel();
              else this.positions?.restore(leaf, file, current);
            }
          }
        } catch (error) {
          this.positions?.cancel();
          throw error;
        } finally {
          if (request !== this.navigationRequest) this.positions?.cancel();
          this.openingTargets.delete(request);
        }
      })();
      this.leafOpens.set(leaf, opening);
      // Start the native open first. Metadata loading runs alongside it and
      // cannot delay a later request for the same leaf.
      if (request === this.navigationRequest && !this.unloading) {
        void this.syncDashboardSource(file);
      }
      try {
        await opening;
      } catch (error) {
        if (request === this.navigationRequest && !this.unloading) {
          const current = (leaf.view as { file?: TFile } | undefined)?.file;
          this.explicitNavigationPath = null;
          if (current instanceof TFile) this.moveVisibleSheetSelection(current.path);
          void this.syncDashboardSource(current ?? null);
          if (this.phoneBackgroundFile !== file) {
            if (Platform.isPhone) this.returnToLibraryOnPhone();
            for (const pane of this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)) {
              if (pane.view instanceof WriterLibraryView) {
                await pane.view.reconcileFailedOpen(navigationPath, current instanceof TFile ? current : null);
              }
            }
          }
        }
        throw error;
      } finally {
        if (this.leafOpens.get(leaf) === opening) this.leafOpens.delete(leaf);
      }
      if (request !== this.navigationRequest || this.unloading) return;
      if (leaf.view instanceof MarkdownView && leaf.view.file === file) this.recordOpen(leaf, file, intent);
      this.sheetNamer?.focus(file);
      // A library-row click owns the complete navigation transaction. Obsidian's
      // `file-open` notification can trail the editor paint by a frame, so update
      // the navigator and Inspector from the file we just opened instead of
      // waiting for whichever workspace event happens to arrive next.
      void this.syncDashboardSource(file);
      await this.syncVisibleLibrarySelection(file);
      if (request !== this.navigationRequest || this.unloading) return;
      this.syncWritingLeafClasses();
      this.scheduleWritingLeafClassSync();
      // The row click is the source of truth for the word pill and goal ring
      // too — waiting for editor focus left them showing the previous sheet.
      void this.updateStatusBar(undefined, file);
    } finally {
      this.releaseExplicitNavigation(navigationPath, request);
    }
  }

  // Find lives in Sheet actions. Keep Outline and Dashboard in one trailing capsule.
  private mountPhoneEditorBar(
    leaf: WorkspaceLeaf,
    inspector: HTMLElement | null,
  ): void {
    const host = leaf.view.containerEl;
    if (!Platform.isPhone) {
      host.querySelector('.ms-phone-editor-bar')?.remove();
      this.removeIosSheetNav(host);
      this.restorePhoneMenu(host);
      this.restorePhoneBackControl(host);
      return;
    }
    if (typeof host.createDiv !== 'function') return;
    let bar = host.querySelector<HTMLElement>('.ms-phone-editor-bar');
    if (!bar) {
      bar = host.createDiv({ cls: 'ms-phone-editor-bar' });
      const capsule = bar.createDiv({ cls: 'ms-phone-bar-capsule' });
      const outline = capsule.createEl('button', {
        cls: 'clickable-icon ms-phone-outline-toggle',
        attr: { type: 'button', 'aria-label': this.t('大纲', 'Outline') },
      });
      // The same glyph the Inspector's own Outline tab carries.
      setIcon(outline, 'f7-list-tree');
      // Handle touch before iOS synthesizes a click or moves the toolbar
      // with the keyboard. Keep click for mouse, keyboard and VoiceOver.
      let pressed: { id: number; x: number; y: number; button: Element } | null = null;
      const show = (button: Element): void => {
        const file = leaf.view instanceof MarkdownView ? leaf.view.file : null;
        void this.openDashboardTab(button === outline ? 'outline' : 'overview', file);
      };
      capsule.addEventListener('pointerdown', (event) => {
        const button = (event.target as Element).closest('button');
        if (!button || event.pointerType !== 'touch' || !event.isPrimary) return;
        pressed = { id: event.pointerId, x: event.clientX, y: event.clientY, button };
        event.preventDefault();
        event.stopPropagation();
      });
      capsule.addEventListener('pointercancel', () => { pressed = null; });
      capsule.addEventListener('pointerup', (event) => {
        const start = pressed;
        pressed = null;
        if (!start || event.pointerId !== start.id || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12) return;
        event.preventDefault();
        event.stopPropagation();
        show(start.button);
      });
      capsule.addEventListener('click', (event) => {
        const button = (event.target as Element).closest('button');
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        if (!this.phoneInspector) show(button);
      }, true);
    }
    this.syncControlLabel(bar.querySelector('.ms-phone-outline-toggle'), this.t('大纲', 'Outline'));
    const capsule = bar.querySelector<HTMLElement>('.ms-phone-bar-capsule');
    if (inspector && capsule && inspector.parentElement !== capsule) capsule.append(inspector);

    this.dressPhoneBackControl(leaf);
    this.adoptPhoneMoreButton(leaf);
    if (!iosPhoneInterface()) return;
    const native = nativePhoneUI(host.ownerDocument);
    bar.toggleClass('ms-ios-editor', native);
    // A complete classic header already owns Back and More.
    if (!native && host.querySelector('.view-header [data-ms-phone-back]')
      && host.querySelector('.view-header .ms-sheet-more-toggle')) {
      this.removeIosSheetNav(host);
    } else this.mountIosSheetNav(leaf, native);
  }

  private removeIosSheetNav(host: HTMLElement): void {
    host.querySelector('.ms-ios-sheet-nav')?.remove();
    if (host.hasClass?.('ms-sheet-navigation')) syncPhoneHeader(host, false);
    host.toggleClass('ms-sheet-navigation', false);
  }

  // With native navigation the host owns both edges of the screen. Keep
  // the same actions reachable within the sheet, never over the native bar.
  private mountIosSheetNav(leaf: WorkspaceLeaf, native: boolean): void {
    const host = leaf.view.containerEl;
    const nav = host.querySelector<HTMLElement>('.ms-ios-sheet-nav') ?? host.createDiv({cls:'ms-ios-sheet-nav'});
    host.toggleClass('ms-sheet-navigation', true);
    syncPhoneHeader(host, true);
    if (nav.dataset.layout !== (native ? 'native' : 'classic')) {
      nav.replaceChildren();
      nav.dataset.layout = native ? 'native' : 'classic';
    }
    const action = (key: string, label: string, icon: string, run: (target: HTMLElement, file: TFile) => void): void => {
      const old = nav.querySelector<HTMLButtonElement>('.ms-ios-' + key);
      if (old) { this.syncControlLabel(old, label); return; }
      const button = nav.createEl('button', {cls:'clickable-icon ms-ios-' + key, attr:{type:'button', 'aria-label':label}});
      setIcon(button, icon);
      button.addEventListener('click', event => {
        event.stopPropagation();
        const current = this.activePhoneSheet();
        if (current?.file && current === leaf.view && button.isConnected && host === current.containerEl) {
          run(button, current.file);
        }
      });
    };
    action('back', this.t('返回文库','Back to Library'), 'chevron-left', () => this.returnToLibraryOnPhone());
    if (native) {
      action('outline', this.t('大纲','Outline'), 'f7-list-tree', (_, file) => void this.openDashboardTab('outline', file));
      action('inspector', this.t('显示操作面板','Show Dashboard'), 'f7-x-gauge', (_, file) => void this.openDashboardTab('overview', file));
    }
    action('more', this.t('文稿操作','Sheet actions'), 'ellipsis', button => this.showPhoneSheetMenu(leaf, button));
  }

  /**
   * Obsidian's split toggle is the way back to the library in a drawer layout,
   * and it wears a sidebar glyph — which on a phone reads as "show a panel",
   * not "go back". Every other Back on these screens is a single chevron; this
   * one says the same thing.
   *
   * A Canvas and a Base did not get the usual back control in the top left.
   * The reason was scope: this used to live inside
   * mountPhoneEditorBar, which only runs for a Markdown sheet. A Canvas or a
   * Base is opened from the same library, fills the same screen and needs the
   * same way out, but it is not a writing leaf — so it kept the host's glyph.
   * Only the BACK control is shared; the rest of that bar (Find, the Inspector,
   * the outline) is Markdown's and stays there.
   */
  private readonly phoneBackControls = new WeakMap<HTMLElement, { label: string | null; children: Node[] }>();

  private restorePhoneBackControl(host: HTMLElement): void {
    const back = host.querySelector<HTMLElement>('.view-header .mod-left-split-toggle');
    const saved = back && this.phoneBackControls.get(back);
    if (!back || !saved) return;
    back.replaceChildren(...saved.children);
    if (saved.label === null) back.removeAttribute('aria-label');
    else back.setAttribute('aria-label', saved.label);
    delete back.dataset.msPhoneBack;
    this.phoneBackControls.delete(back);
  }

  private dressPhoneBackControl(leaf: WorkspaceLeaf): void {
    if (!Platform.isPhone) return;
    const host = leaf.view.containerEl;
    const back = host.querySelector?.<HTMLElement>('.view-header .mod-left-split-toggle');
    if (!back) return;
    if (!this.phoneBackControls.has(back)) {
      this.phoneBackControls.set(back, {label: back.getAttribute('aria-label'), children: Array.from(back.childNodes)});
      back.dataset.msPhoneBack = 'true';
      setIcon(back, 'f7-chevron-left');
    }
    this.syncControlLabel(back, this.t('返回文库', 'Back to Library'));
  }

  /**
   * the reference's "…" opens the SHEET's actions — Find, Export, Move,
   * Duplicate, Trash. Obsidian's opens the host's file menu instead: Close,
   * Reading view, Source mode, Pin, Merge, Add file property. Same button, a
   * different app's vocabulary.
   *
   * The button itself stays the host's. Cloning it in place drops every
   * listener Obsidian bound to it — measured over CDP, they are `mousedown`,
   * `click`, `auxclick` and `contextmenu`, all directly on the node — while
   * keeping the markup, the glyph and the classes that already draw the disc.
   * Redrawing a control that looks right is how the bottom bar and the back
   * chevron went wrong twice.
   */
  private readonly originalPhoneMenus = new WeakMap<HTMLElement, HTMLElement>();

  private restorePhoneMenu(host: HTMLElement): void {
    const adopted = host.querySelector<HTMLElement>('.ms-sheet-more-toggle');
    const original = adopted && this.originalPhoneMenus.get(adopted);
    if (adopted && original) {
      adopted.replaceWith(original);
      this.originalPhoneMenus.delete(adopted);
    }
  }

  private adoptPhoneMoreButton(leaf: WorkspaceLeaf): void {
    const actions = leaf.view.containerEl.querySelector<HTMLElement>('.view-actions');
    if (!actions?.children) return;
    const existing = actions.querySelector('.ms-sheet-more-toggle');
    if (existing) {
      this.syncControlLabel(existing, this.t('更多操作', 'More actions'));
      return;
    }
    const host = Array.from(actions.children).find((child): child is HTMLElement => (
      domType(child, HTMLElement)
      && child.classList.contains('view-action')
      && !child.className.includes('ms-')
      && Boolean(child.querySelector('svg[class*="lucide-more-"]'))
    ));
    if (!host || typeof host.replaceWith !== 'function') return;
    const adopted = host.cloneNode(true) as HTMLElement;
    adopted.classList.add('ms-sheet-more-toggle');
    // The CSS that keeps this one button visible on a phone used to key off
    // the host's English `aria-label`; the class is now what it selects, so
    // the label can say what it means in the reader's language.
    adopted.setAttribute('aria-label', this.t('更多操作', 'More actions'));
    this.originalPhoneMenus.set(adopted, host);
    host.replaceWith(adopted);
    adopted.addEventListener('click', (event) => {
      event.preventDefault();
      this.showPhoneSheetMenu(leaf, adopted);
    });
  }

  canUseHistory(file: TFile): boolean {
    if (!this.history || this.lock?.isLocked() || !this.isOdysseyWritingFile(file)
      || file.name === PROJECT_FILE || this.isTrashedWritingFile(file)
      || /\/(?:_assets|_migration|_backups|_exports|_ulixes import|_odyssey import|_canvas|_bases)\//iu.test(file.path)) return false;
    const root = this.repository.findProjectRoot(file);
    if (!root) return this.isNotesLibraryPath(file.path);
    return !this.repository.isArchivedProjectRoot(root)
      && !isWithinPath(file.path, joinPath(root, 'Extras', 'Templates'));
  }

  showSheetHistory(file: TFile, review = false): void {
    if (!this.history || !this.canUseHistory(file)) return;
    new SheetHistoryModal(this.app, this.history, file, (zh, en) => this.t(zh, en), () => {
      this.notesRepository.invalidateNote(file.path);
      this.repository.invalidateSheet(file.path);
      this.scheduleLibraryRefresh();
      void this.refreshDashboards(file);
      void this.updateStatusBar();
    }, async (content,origin) => {
      if (!this.canUseHistory(file)) throw new Error(this.t('文稿不可用。', 'Sheet unavailable.'));
      await this.duplicateAndOpen(file, content, origin);
    }, expected => this.exportHistory({ file, expected }),review).open();
  }

  async exportHistory(source?: { file: TFile; expected: Snapshot }): Promise<void> {
    const epoch = this.privacyEpoch;
    const allowed = () => !this.unloading && !this.lock.isLocked() && this.privacyEpoch === epoch;
    if (!allowed()) return;
    const root = source ? this.repository.findProjectRoot(source.file) : null;
    const folder = joinPath(root ?? this.settings.notesFolder, '_exports');
    const confirmed = await promptForConfirmation(this.app,
      source ? this.t('导出这篇文稿的历史版本？', 'Export this sheet’s version history?')
        : this.t('导出本机全部历史版本？', 'Export all local versions?'),
      (source ? this.t('将本机保存的这篇文稿的全部版本导出为一个 Markdown 文件。', 'Export all versions of this sheet on this device to one Markdown file.')
        : this.t('将本机保存的所有文稿版本导出为一个 JSON 文件。', 'Export all versions of all sheets on this device to one JSON file.'))
        + this.t('\n仅含正文，不含附件。文件未加密，可能随文库同步。',
          '\nText only, without attachments. The file is unencrypted and may sync with your vault.'),
      this.t('导出', 'Export'), (zh, en) => this.t(zh, en), 'primary');
    if (!confirmed || !allowed()) return;
    try {
      const device = Platform.isIosApp ? 'iPhone' : Platform.isMacOS ? 'Mac' : this.t('本机','This device');
      const content = source ? await this.history.exportSheet(source, device) : await this.history.backup();
      if (!allowed()) return;
      await this.repository.ensureFolder(folder);
      const label = source ? sanitizeName(Array.from(source.file.basename).slice(0, 40).join(''), 'Sheet') : 'Vault';
      const path = this.repository.uniqueFilePath(joinPath(folder, `Ulixes-History-${label}-${timestampForPath()}.${source ? 'md' : 'json'}`));
      if (!allowed()) return;
      const saved = await this.app.vault.create(path, content);
      if (await this.app.vault.read(saved) !== content) {
        throw new Error(this.t(`导出文件校验失败，请勿使用 ${path}`, `Verification failed. Do not use ${path}`));
      }
      if (allowed()) await presentHistoryExport(this.app, saved.path, this.t.bind(this), allowed);
    } catch (error) { if (allowed()) new Notice(userMessage(error, this.t.bind(this))); }
  }

  private stepSheet(file: TFile, direction: -1 | 1, checking: boolean): boolean {
    if (this.lock?.isLocked() || !this.isOdysseyWritingFile(file)) return false;
    const library = this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)[0]?.view;
    return library instanceof WriterLibraryView && library.stepSheet(file, direction, checking);
  }

  // Navigation and history, output, file actions, then Trash.
  private showPhoneSheetMenu(leaf: WorkspaceLeaf, anchor: HTMLElement): void {
    const file = leaf.view instanceof FileView ? leaf.view.file : null;
    if (!(file instanceof TFile)) return;
    const menu = new PhoneMenu();
    menu.addItem((item) => item
      .setTitle(this.t('在文稿中查找', 'Find in Sheet'))
      .setIcon('f7-search')
      .onClick(() => this.openFindInSheet()));
    if (iosPhoneInterface() && anchor.ownerDocument.body.classList.contains('has-native-chrome')) {
      menu.addItem(item => item.setTitle(this.t('大纲', 'Outline')).setIcon('list-tree')
        .onClick(() => void this.openDashboardTab('outline', file)));
      menu.addItem(item => item.setTitle(this.t('操作面板', 'Dashboard')).setIcon('gauge')
        .onClick(() => void this.openDashboardTab('overview', file)));
    }
    const previous = this.stepSheet(file, -1, true);
    const next = this.stepSheet(file, 1, true);
    if (previous || next) {
      menu.addItem(item => item.setTitle(this.t('上一篇', 'Previous sheet'))
        .setIcon('arrow-up').setDisabled(!previous)
        .onClick(() => { this.stepSheet(file, -1, false); }));
      menu.addItem(item => item.setTitle(this.t('下一篇', 'Next sheet'))
        .setIcon('arrow-down').setDisabled(!next)
        .onClick(() => { this.stepSheet(file, 1, false); }));
    }
    if (this.canUseHistory(file)) menu.addItem(item => item.setTitle(this.t('历史版本…', 'Versions…'))
      .setIcon('history').onClick(() => this.showSheetHistory(file)));
    menu.addSeparator();
    menu.addItem((item) => item
      .setTitle(this.t('导出…', 'Export…'))
      .setIcon('odyssey-export')
      .onClick(() => void this.exportWritingFile(file)));
    menu.addItem(item => item.setTitle(this.t('共享正文…', 'Share Text…'))
      .setIcon('f7-share-2').onClick(() => void this.shareWritingFile(file)));
    menu.addSeparator();
    menu.addItem((item) => item
      .setTitle(this.t('移动到…', 'Move to…'))
      .setDisabled(!this.canMoveWritingFile(file))
      .setIcon('f7-folder-input')
      .onClick(() => void this.moveWritingFileFromUi(file,anchor)));
    menu.addItem((item) => item
      .setTitle(this.t('复制文稿', 'Duplicate'))
      .setIcon('f7-copy-plus')
      .setDisabled(this.isArchivedFile(file))
      .onClick(() => void this.duplicateWritingFileFromUi(file)));
    menu.addSeparator();
    menu.addItem((item) => item
      .setTitle(this.t('移动到废纸篓', 'Move to Trash'))
      .setIcon('f7-trash')
      .setWarning(true)
      .setDisabled(this.isArchivedFile(file) || this.isTrashedWritingFile(file))
      .onClick(() => void this.trashWritingFileFromUi(file, leaf)));
    const epoch = this.lockEpoch;
    const path = file.path;
    menu.show(anchor,this.t('返回','Back'), () => !this.unloading && !this.lock?.isLocked()
      && this.lockEpoch === epoch && anchor.isConnected && leaf.view instanceof FileView
      && leaf.view.file === file && this.app.workspace.getActiveFile() === file
      && this.app.vault.getAbstractFileByPath(path) === file && file.path === path);
  }

  private openFindInSheet(): void {
    const commands = (this.app as typeof this.app & {
      commands?: { executeCommandById(id: string): boolean };
    }).commands;
    commands?.executeCommandById('editor:open-search');
    // The search observer synchronizes the toolbar once after insertion.
  }

  /**
   * Which library owns an open sheet. A rendered row can be asked — the Notes
   * list keeps an owner map for exactly this — but the editor has no row, so
   * the answer comes from the PATH, the one thing an open file always has.
   * Everything below dispatches on it, because a Project chapter's Move,
   * Duplicate and Trash all belong to its own book.
   */
  private writingFileTrashPath(file: TFile): { projectRoot: string | null; trashPath: string } {
    const projectRoot = this.repository.findProjectRoot(file);
    return {
      projectRoot,
      trashPath: projectRoot
        ? joinPath(projectRoot, 'Extras', 'Trash')
        : this.notesRepository.trashPath,
    };
  }

  private isTrashedWritingFile(file: TFile): boolean {
    return isWithinPath(file.path, this.writingFileTrashPath(file).trashPath);
  }

  // Native files cannot store a writer-trash-origin property.
  async moveNativeToTrash(file: TFile, removal: RemovalPlan): Promise<void> {
    removal.check(this.app, file);
    const { projectRoot, trashPath } = this.writingFileTrashPath(file);
    if (this.unloading || this.lock?.isLocked() || isWithinPath(file.path, trashPath)
      || (projectRoot ? this.repository.isArchivedProjectRoot(projectRoot) : !this.isNotesLibraryPath(file.path))) {
      throw new Error(this.t('文件已移动或为只读。', 'File moved or is read-only.'));
    }
    if (!isNativeFile(file)) throw new Error(this.t('文件类型已变更。', 'File type changed.'));
    const origin = dirname(file.path);
    const navigation = this.navigationRequest;
    await this.repository.moveDocument(file, trashPath, removal, true);
    if (dirname(file.path) !== trashPath || this.app.vault.getAbstractFileByPath(file.path) !== file) return;
    // Store the actual collision-resolved path, never add YAML to a Canvas/Base.
    this.settings.nativeTrashOrigins[file.path] = origin;
    await this.saveSettings();
    // Let the host flush a Canvas while the file is still recoverable.
    // Don't leave its editor following the renamed file into Trash.
    if (navigation === this.navigationRequest && dirname(file.path) === trashPath) {
      await this.closeNativeTarget(file);
    }
  }

  // Only close the visible target after confirmation. A pending save while
  // closing invalidates the plan; other tabs and windows stay untouched.
  async closeNativeForDeletion(file: TFile, plan: RemovalPlan): Promise<void> {
    plan.check(this.app, file);
    await this.closeNativeTarget(file);
    plan.check(this.app, file);
    if (this.unloading || this.lock?.isLocked()) throw new Error(this.t('删除已停止。', 'Deletion stopped.'));
  }

  private async closeNativeTarget(file: TFile): Promise<void> {
    const leaf = this.preferredWritingLeaf();
    if (leaf && isNativeFile(file) && (leaf.view as { file?: TFile }).file === file
      && !leaf.getViewState().pinned && !this.leafOpens.has(leaf)) {
      await leaf.setViewState({ type: 'empty' });
    }
  }

  async trashWritingFileFromUi(file: TFile, leaf?: WorkspaceLeaf): Promise<void> {
    if (this.isArchivedFile(file)) return;
    const { projectRoot, trashPath } = this.writingFileTrashPath(file);
    if (isWithinPath(file.path, trashPath)) return;
    const removal = new RemovalPlan([file]);
    const confirmed = await promptForConfirmation(
      this.app,
      this.t('移动到废纸篓？', 'Move to trash?'),
      this.t('稍后可从废纸篓恢复。', 'You can restore it from Trash.'),
      this.t('移动到废纸篓', 'Move to Trash'),
      (zh, en) => this.t(zh, en),
    );
    if (!confirmed) return;
    try {
      removal.check(this.app, file);
      if (this.lock?.isLocked() || this.unloading || this.writingFileTrashPath(file).trashPath !== trashPath) return;
      if (isNativeFile(file)) await this.moveNativeToTrash(file, removal);
      else if (projectRoot) await this.repository.moveSheetToTrash(file, projectRoot);
      else await this.repository.moveDocument(file, trashPath, removal, true);
      /* Ulysses closes the sheet you just trashed, and so must this — not only
         for tidiness. Refreshing without the sheet's new path was not enough on
         its own: the vault's own `rename` event schedules a library refresh
         around `getActiveFile()`, so a trashed sheet left in the editor dragged
         the list into the Trash group a second later. Measured — the list
         landed on Finished and walked into Trash 1.2s afterwards. Closing it
         is what makes the list stay in the group the reader came from. */
      if (leaf?.view instanceof MarkdownView && leaf.view.file === file) await leaf.setViewState({ type: 'empty' });
      await this.refreshLibraryViews(projectRoot ?? undefined);
      this.returnToLibraryOnPhone();
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
    }
  }

  async duplicateWritingFileFromUi(file: TFile): Promise<void> {
    if (this.isArchivedFile(file)) return;
    try { await this.duplicateAndOpen(file, this.getLiveMarkdown(file)); }
    catch (error) { new Notice(userMessage(error, this.t.bind(this))); }
  }

  private async duplicateAndOpen(file: TFile, content?: string, origin?: Parameters<typeof rememberOrigin>[2]): Promise<void> {
    if (this.isArchivedFile(file)) return;
    const projectRoot = this.repository.findProjectRoot(file);
    // Use the owner's ordering and fresh identity. Keep the original links
    // relative to the same folder without copying attachment binaries.
    const created = projectRoot
      ? await this.repository.duplicateSheetToGroup(file, projectRoot, dirname(file.path), undefined, content)
      : await this.notesRepository.duplicateNote(file, content);
    if (origin && !this.unloading && !this.lock?.isLocked()) {
      try {
        const raw=await this.app.vault.cachedRead(created);
        const id=sheetId(propertiesOf(raw)?.[PROP_ID]);
        if (id && !this.unloading && !this.lock?.isLocked()) rememberOrigin(this.app,id,origin);
      } catch { /* The copy is already saved. An optional label must never cause a retry. */ }
    }
    try {
      await this.openFile(created);
      await this.refreshLibraryViews(projectRoot ?? undefined, created.path);
    } catch {
      new Notice(this.t(`已新建文稿，请手动打开 ${created.path}`, `Created the sheet. Open ${created.path} manually.`));
    }
  }

  canRenameNativeDocument(file: TFile): boolean {
    if (!isNativeFile(file) || this.unloading || this.lock?.isLocked()
      || this.app.vault.getAbstractFileByPath(file.path) !== file || this.isTrashedWritingFile(file)) return false;
    const project = this.repository.findProjectRoot(file);
    return project ? !this.repository.isArchivedProjectRoot(project) : this.isNotesLibraryPath(file.path);
  }

  async renameNativeDocument(file: TFile): Promise<void> {
    if (!this.canRenameNativeDocument(file)) return;
    const plan = new RemovalPlan([file]);
    try {
      const name = await promptForName(this.app, this.t('重命名文件', 'Rename File'),
        file.basename, (zh, en) => this.t(zh, en), true);
      if (!name || name === file.basename || this.unloading || this.lock?.isLocked()) return;
      plan.check(this.app, file);
      if (!this.canRenameNativeDocument(file)) return;
      const stem = name.trim().toLowerCase().endsWith('.' + file.extension.toLowerCase())
        ? name.trim().slice(0, -file.extension.length - 1) : name;
      const base = sanitizeName(stem, file.basename);
      if (base === file.basename) return;
      const path = joinPath(dirname(file.path), base + '.' + file.extension);
      const existing = this.app.vault.getAbstractFileByPath(path);
      if (existing && existing !== file) throw new Error(this.t('同名文件已存在。', 'A file with that name already exists.'));
      await this.app.fileManager.renameFile(file, path);
      await this.refreshLibraryViews(undefined, file.path);
    } catch (error) { new Notice(userMessage(error, this.t.bind(this))); }
  }

  /**
   * Ulysses' Move opens a destination browser. Ours is a second phone menu of
   * the groups this sheet's own library offers — the host draws it as the same
   * bottom sheet the first one used, so there is no second menu idiom to keep
   * in step. A Project's `Extras` is machinery, not a destination.
   */
  canMoveWritingFile(file: TFile): boolean {
    if (this.lock?.isLocked() || file.name === PROJECT_FILE) return false;
    const {projectRoot:project,trashPath} = this.writingFileTrashPath(file);
    if (isWithinPath(file.path,trashPath)) return false;
    if (project) return !this.repository.isArchivedProjectRoot(project)
      && !isWithinPath(file.path,joinPath(project, 'Extras', 'Templates'));
    return this.isNotesLibraryPath(file.path);
  }

  async moveWritingFileFromUi(file: TFile, anchor?: HTMLElement): Promise<void> {
    if (!this.canMoveWritingFile(file)) return;
    const native = isNativeFile(file);
    const plan = native ? new RemovalPlan([file]) : null;
    const source = file.path;
    const projectRoot = this.repository.findProjectRoot(file);
    const external = !projectRoot && !isWithinPath(file.path,this.settings.notesFolder)
      ? this.notesRepository.listExternalRoots().find(root => isWithinPath(file.path,root.path)) : undefined;
    const libraryRoot = projectRoot ?? external?.path ?? this.settings.notesFolder;
    if (!isWithinPath(source,libraryRoot)) return;
    const currentGroup = dirname(file.path);
    let groups: Array<{ name: string; path: string }>;
    try {
      groups = projectRoot
        ? (await this.repository.listGroups(projectRoot)).filter((group) => (
          group.path !== projectRoot
          && !isWithinPath(group.path, joinPath(projectRoot, 'Extras'))
        ))
        : (await this.notesRepository.listGroups()).filter(group =>
          !isWithinPath(group.path, this.notesRepository.trashPath));
      if (!projectRoot) {
        for (const root of this.notesRepository.listExternalRoots()) {
          const children = await this.notesRepository.listGroups(root.path);
          const destinations=children.filter(group => isWithinPath(group.path,root.path));
          if (external?.path===root.path) groups.unshift(...destinations);
          else groups.push(...destinations);
        }
      }
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
      return;
    }
    /* A one-group library would otherwise open a menu holding nothing but the
       group the sheet is already in, ticked and unpickable — a door that leads
       back into the room. Say so instead. */
    if (!groups.some((group) => group.path !== currentGroup)) {
      new Notice(this.t('没有其他组可以移动到。', 'There is no other group to move to.'));
      return;
    }
    if (source !== file.path || this.lock?.isLocked() || (anchor && !anchor.isConnected)) return;
    const destinations = native ? new Map(groups.map(group =>
      [group.path, this.app.vault.getAbstractFileByPath(group.path)])) : null;
    new MoveSheetModal(this.app, {
      native,
      t: (zh, en) => this.t(zh, en),
      root: projectRoot ?? this.settings.notesFolder,
      rootLabel: projectRoot ? undefined : this.t('笔记', 'Notes'),
      heading: projectRoot ? this.t('项目', 'Projects') + ' · ' + projectRoot.split('/').pop()
        : this.t('笔记与其他文件夹', 'Notes and Other Folders'),
      current: currentGroup,
      groups,
      appearance: path => this.getFolderAppearance(path),
      choose: path => {
        if (this.unloading || !this.canMoveWritingFile(file)) return;
        if (plan && destinations) {
          const target = destinations.get(path);
          try {
            plan.check(this.app, file);
            if (!(target instanceof TFolder) || target.path !== path
              || this.app.vault.getAbstractFileByPath(path) !== target
              || this.repository.findProjectRoot(file) !== projectRoot
              || (!projectRoot && (this.notesRepository.externalRootFor(source)?.path ?? this.settings.notesFolder) !== libraryRoot)) {
              throw new Error(this.t('目标组已变更，请重新选择。', 'Destination changed. Choose a group again.'));
            }
          } catch (error) { new Notice(userMessage(error, this.t.bind(this))); return; }
        }
        if (!groups.some(group => group.path===path)) return;
        if (!projectRoot && (!this.isNotesLibraryPath(source) || !this.isNotesLibraryPath(joinPath(path,file.name)))) return;
        if (file.path === source) void this.moveWritingFileToGroup(file, projectRoot, path);
      },
    }).open();
  }

  private async moveWritingFileToGroup(
    file: TFile,
    projectRoot: string | null,
    targetGroup: string,
  ): Promise<void> {
    try {
      if (projectRoot && !isNativeFile(file)) {
        await this.repository.moveSheetToGroup(file, projectRoot, targetGroup);
      } else {
        await this.repository.moveDocument(file, targetGroup);
      }
      await this.refreshLibraryViews(projectRoot ?? undefined, file.path);
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
    }
  }

  /**
   * What the back chevron does — the drawer IS the library on a phone. It is
   * the split rather than the button because the leaf whose header carried
   * that button has just been emptied, and a detached node takes no clicks.
   */
  private returnToLibraryOnPhone(): void {
    if (!Platform.isPhone) return;
    const leftSplit = this.app.workspace.leftSplit as {
      collapsed?: boolean;
      expand?: () => void;
    } | null;
    if (!leftSplit || typeof leftSplit.expand !== 'function') return;
    if (leftSplit.collapsed === false) return;
    this.sheetNamer?.focus(null);
    leftSplit.expand();
  }

  /**
   * the reference's find bar sits at the FOOT of the screen, above
   * the keyboard, and dismisses from a filled accent ✓ at its left — where our
   * own find disc already lives — with Previous/Next gathered into a capsule
   * at the right. The stylesheet does the moving; the one thing CSS cannot do
   * is swap a glyph, so the host's ✕ becomes the reference's ✓ here.
   *
   * Everything else about the control stays Obsidian's, including the search
   * itself.
   */
  private dressPhoneFindBar(container: HTMLElement): void {
    if (!Platform.isPhone) return;
    const close = container.querySelector<HTMLElement>('.document-search-close-button');
    if (!close || close.dataset.msPhoneFind === 'true') return;
    close.dataset.msPhoneFind = 'true';
    setIcon(close, 'f7-check');
    close.setAttribute('aria-label', this.t('完成查找', 'Done searching'));
  }

  /** Raise the Inspector sheet already showing the tab that was asked for. */
  async openDashboardTab(
    tab: 'overview' | 'stats' | 'outline' | 'attachments' | 'notes',
    file?: TFile | null,
  ): Promise<void> {
    if (Platform.isPhone) {
      const source = file ?? this.app.workspace.getActiveFile() ?? this.lastWritingSheet;
      if (!source) {
        new Notice(this.t('请先打开文稿。', 'Open a sheet first.'));
        return;
      }
      let opening = this.phoneInspector;
      try {
        if (!opening) {
          const modal = new PhoneInspector(this, () => {
            if (this.phoneInspector === modal) this.phoneInspector = null;
          });
          opening = this.phoneInspector = modal;
          modal.open();
          this.mountPhoneSheetHandle();
        }
        await opening.display(source, tab);
      } catch (error) {
        if (opening !== this.phoneInspector) return;
        opening?.close();
        new Notice(this.t(`无法打开操作面板：${userMessage(error, this.t.bind(this))}`, `Could not open Dashboard: ${userMessage(error, this.t.bind(this))}`));
      }
      return;
    }
    if (this.app.workspace.rightSplit.collapsed !== false) await this.toggleDashboard();
    if (this.unloading || this.app.workspace.rightSplit.collapsed) return;
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_DASHBOARD)
      .map((leaf) => leaf.view)
      .find((candidate): candidate is WriterDashboardView => candidate instanceof WriterDashboardView);
    view?.showTab(tab);
  }

  /**
   * A phone shows one screen at a time, and the library is Obsidian's left
   * drawer there. Opening a sheet without closing that drawer left the
   * manuscript BEHIND it: the reader tapped a row and, as far as the screen was
   * concerned, nothing happened. On a full-width drawer it is worse — the
   * manuscript is not even peeking out the side.
   *
   * Only tapping a row or creating a Sheet requests this. Entering a Project, restoring
   * from the trash and duplicating a sheet all open a file and all mean "stay
   * in the library, on the sheets screen"; collapsing there fought the reveal
   * that follows and left the screen blank.
   *
   * Only on a phone — a tablet and the desktop show the library beside the
   * manuscript, which is the whole point of having the room.
   */
  showManuscriptOnPhone(): void {
    if (!Platform.isPhone) return;
    const leftSplit = this.app.workspace.leftSplit;
    if (!leftSplit || typeof leftSplit.collapse !== 'function') return;
    const ticket = ++this.phoneInteraction;
    leftSplit.collapse();
    /* And again on the next frame. Opening the sheet runs a reveal chain that
       can re-open the drawer AFTER this collapse, and Obsidian's own close
       animation then finishes into that: `collapsed` reads false while the
       drawer element keeps `display: none` and the manuscript stays pushed a
       full screen width to the right. The result is a black screen with the
       reader's document off-stage — reproduced deterministically on the row
       tap, so the collapse gets the last word rather than the first. */
    window.requestAnimationFrame(() => {
      if (this.unloading || ticket !== this.phoneInteraction) return;
      const split = this.app.workspace.leftSplit;
      if (split && 'collapsed' in split && split.collapsed === false) split.collapse();
    });
  }

  async openFileIn(
    file: TFile,
    placement: 'split' | 'tab' | 'window',
  ): Promise<void> {
    const request = ++this.navigationRequest;
    const navigationPath = file.path;
    this.explicitNavigationPath = navigationPath;
    this.fileFollowSequence += 1;
    try {
      const leaf = placement === 'split'
        ? this.app.workspace.getLeaf('split', 'vertical')
        : this.app.workspace.getLeaf(placement);
      await this.syncVisibleLibrarySelection(file);
      if (request !== this.navigationRequest || this.unloading) return;
      void this.syncDashboardSource(file);
      if (placement === 'window') this.positions?.begin(file);
      try {
        await leaf.openFile(file);
      } catch (error) {
        if (request === this.navigationRequest) this.positions?.cancel();
        throw error;
      }
      if (placement === 'window') {
        this.dressPopoutWindow(leaf);
        this.positions?.restore(leaf, file, () => request === this.navigationRequest && !this.unloading);
      }
      if (request !== this.navigationRequest || this.unloading) return;
      await this.app.workspace.revealLeaf(leaf);
      if (request !== this.navigationRequest || this.unloading) return;
      void this.syncDashboardSource(file);
      await this.syncVisibleLibrarySelection(file);
      if (request !== this.navigationRequest || this.unloading) return;
      if (leaf.view instanceof MarkdownView && leaf.view.file === file) this.recordOpen(leaf, file, 'open');
      this.syncWritingLeafClasses();
      this.scheduleWritingLeafClassSync();
    } catch (error) {
      new Notice(this.t(
        `无法打开文稿：${userMessage(error, this.t.bind(this))}`,
        `Could not open the sheet: ${userMessage(error, this.t.bind(this))}`,
      ));
    } finally {
      this.releaseExplicitNavigation(navigationPath, request);
    }
  }

  private releaseExplicitNavigation(path: string, request: number): void {
    // Keep the explicit target authoritative through the pair of animation
    // frames in which Obsidian commonly emits active-leaf-change/file-open.
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (request === this.navigationRequest && this.explicitNavigationPath === path) this.explicitNavigationPath = null;
      });
    });
  }

  private explicitNavigationFile(): TFile | null {
    if (!this.explicitNavigationPath) return null;
    const file = this.app.vault.getAbstractFileByPath(this.explicitNavigationPath);
    return file instanceof TFile ? file : null;
  }

  async showWritingStatistics(file: TFile): Promise<void> {
    const intent = ++this.inspectorIntent;
    await this.openFile(file);
    if (this.unloading || intent !== this.inspectorIntent) return;
    if (Platform.isPhone) return this.openDashboardTab('stats', file);
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_DASHBOARD)[0];
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf(true);
      await leaf.setViewState({ type: VIEW_TYPE_WRITER_DASHBOARD, active: true });
    }
    if (this.unloading || intent !== this.inspectorIntent || !(leaf.view instanceof WriterDashboardView)) return;
    await leaf.view.setSource(file);
    if (this.unloading || intent !== this.inspectorIntent) return;
    leaf.view.showTab('stats');
    this.app.workspace.rightSplit.expand();
    await this.app.workspace.revealLeaf(leaf);
  }

  // Suggestions use the existing frontmatter index. Opening an archive entry
  // must not fetch the body of every note from iCloud.
  private async desktopKeywordIndex(): Promise<string[]> {
    const roots = new Set([this.settings.notesFolder]);
    const included = new Set(this.settings.globalExternalFolders);
    if (included.size) {
      for (const folder of this.notesRepository.listExternalRoots()) if (included.has(folder.path)) roots.add(folder.path);
    }
    const projects = new Set((await this.repository.listProjects()).filter(p => !p.archived).map(p => p.rootPath));
    const words = new Set<string>();
    const paths = [...roots].map(path => path + '/');
    const trash = this.notesRepository.trashPath + '/';
    const projectPrefix = this.repository.rootPath + '/';
    const excluded = new Set([this.notesRepository.trashPath, ...Array.from(projects, path => path + '/Extras')]);
    for (const file of libraryEntries(this.app.vault, [...roots, ...projects], folder => excluded.has(folder.path))) {
      if (!(file instanceof TFile)) continue;
      if (file.name === PROJECT_FILE || file.path.startsWith(trash)) continue;
      if (file.path.startsWith(projectPrefix)) {
        const project = this.repository.findProjectRoot(file);
        if (!project || !projects.has(project) || file.path.startsWith(project + '/Extras/')) continue;
      } else if (!paths.some(prefix => file.path.startsWith(prefix))) continue;
      const properties = this.app.metadataCache.getFileCache(file)?.frontmatter;
      if (properties) for (const word of extractSheetKeywords(properties)) words.add(word);
    }
    return [...words].sort((a,b) => a.localeCompare(b));
  }

  // The modal includes archived projects and Extras, unlike the desktop
  // popover. Preserve that scope without loading previews or sorting sheets.
  private async collectLibraryKeywords(): Promise<string[]> {
    const collected = new Set<string>();
    const { vault, metadataCache } = this.app;
    const { rootFolder, notesFolder } = this.settings;
    const epoch = this.lockEpoch;
    const active = () => !this.unloading && this.lockEpoch === epoch && !this.lock?.isLocked()
      && this.settings.rootFolder === rootFolder && this.settings.notesFolder === notesFolder;
    const reader = new SheetReadCache();
    const collect = async (root: string, notes: boolean) => {
      const internal = notes ? isInternalNoteFolder : isInternalProjectFolder;
      const files: TFile[] = [];
      for (const entry of libraryEntries(vault, [root], folder => folder.path !== root && internal(folder.name))) {
        if (entry instanceof TFile && entry.name !== PROJECT_FILE && (notes || entry.extension === 'md')) files.push(entry);
      }
      // Use the same keyword parser and bounded read queue as the full list.
      // A missing frontmatter entry still needs the original Markdown fallback.
      const present = (file: TFile) => isWithinPath(file.path, root) && vault.getAbstractFileByPath(file.path) === file;
      const groups = await reader.list<string[]>(files, async file => {
        if (!active() || !present(file)) return null;
        const sheet = await (notes ? this.notesRepository.getNote(file) : this.repository.getSheet(file));
        return present(file) ? sheet?.keywords ?? [] : null;
      }, active, file => {
        if (!present(file)) return [];
        const properties = metadataCache.getFileCache(file)?.frontmatter;
        return properties ? extractSheetKeywords(properties) : undefined;
      });
      for (const words of groups) for (const word of words) collected.add(word);
    };
    try {
      for (const project of await this.repository.listProjects()) {
        if (!active()) return [];
        await collect(project.rootPath, false);
      }
      if (active()) await collect(notesFolder, true);
    } catch {
      // Suggestions are a convenience; the modal works without them.
    }
    return active() ? [...collected].sort((left, right) => left.localeCompare(right)) : [];
  }

  async updateInspectorFlag(file: TFile, patch: {favorite: boolean} | {kind: 'draft' | 'material'}): Promise<void> {
    if (file.extension !== 'md' || !this.canMoveWritingFile(file)) return;
    const root = this.repository.findProjectRoot(file);
    await (root ? this.repository : this.notesRepository).updateSheet(file, patch);
    await this.refreshLibraryViews(root ?? undefined, file.path);
    await this.refreshDashboards(file);
  }

  async editWritingFileKeywords(file: TFile, anchor?: HTMLElement): Promise<void> {
    if (this.isArchivedFile(file)) return;
    if (!this.isOdysseyWritingFile(file)) return;
    const t = (zh: string,en: string) => this.t(zh,en);
    const path = file.path;
    const properties = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
    const desktop = !Platform.isMobile && anchor?.isConnected;
    const current = extractSheetKeywords({...properties,tags:undefined});
    const tags = extractSheetKeywords({tags:properties.tags});
    const favorites = this.settings.favoriteKeywords ?? [];
    let suggestions: Promise<string[]> | undefined;
    const library = () => suggestions ??= desktop
      ? this.desktopKeywordIndex().catch(() => { new Notice(t('暂时无法加载关键字，请稍后重试。','Could not load keywords. Try again shortly.')); return []; })
      : this.collectLibraryKeywords();
    let keywords: string[] | null;
    let manage = false;
    if (desktop && anchor) {
      const result = await new Promise<{words:string[]; manage:boolean} | null>(resolve =>
        new KeywordPopover(this.app,anchor,current,tags,favorites,library,t,resolve).open());
      if (!result) return;
      keywords = result.words;
      manage = result.manage;
    } else {
      const epoch = this.lockEpoch;
      const choices = await library();
      if (epoch !== this.lockEpoch || this.lock?.isLocked() || this.unloading
        || file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file) return;
      keywords = await promptForKeywords(this.app,current,t,choices);
    }
    if (!keywords || this.lock?.isLocked() || this.unloading) return;
    const same = (other: string[]) => other.length === current.length && current.every((word,i) => word === other[i]);
    if (!same(keywords)) {
      try {
        await processFrontMatterPreservingDates(this.app, file, (properties: Record<string, unknown>) => {
          if (this.unloading || this.lock?.isLocked() || this.isArchivedFile(file) || file.path !== path
            || this.app.vault.getAbstractFileByPath(path) !== file
            || !same(extractSheetKeywords({...properties,tags:undefined}))) {
            throw new Error(t('关键字已在其他地方更改，请重新打开。','Keywords changed elsewhere. Please reopen.'));
          }
          if (keywords.length) properties.keywords = keywords;
          else delete properties.keywords;
          delete properties.keyword;
          clearImportValue(properties, PROP_SOURCE_KEYWORDS);
        });
        suggestions = undefined;
        await this.refreshLibraryViews(this.repository.findProjectRoot(file) ?? undefined, file.path);
        await this.refreshDashboards(file);
      } catch (error) {
        new Notice(userMessage(error, this.t.bind(this)));
        return;
      }
    }
    if (manage) {
      const words = [...new Set([...(await library()),...keywords,...tags])];
      if (this.lock?.isLocked() || this.unloading) return;
      new KeywordManager(this.app,words,favorites,t,async next => {
        const previous = this.settings.favoriteKeywords;
        this.settings.favoriteKeywords = next;
        try { await this.persistSettings(); }
        catch (error) { this.settings.favoriteKeywords = previous; throw error; }
      }).open();
    }
  }

  async setWritingFileNotes(file: TFile, notes: string[], expected: string[], draftKey?: string | null): Promise<boolean> {
    if (this.isArchivedFile(file)) return false;
    const values = notes.map((note) => note.trim()).filter(Boolean);
    const revision = new RemovalPlan([file]);
    try {
      await processFrontMatterPreservingDates(this.app, file, (frontmatter) => {
        // Compare inside Obsidian's write queue, after any pending sync.
        revision.check(this.app, file);
        if (this.unloading || this.lock?.isLocked() || this.isArchivedFile(file)) throw new Error(this.t('笔记未保存。', 'Note not saved.'));
        const latest = extractNotes(frontmatter);
        if ((draftKey && noteDraftKey(file, frontmatter) !== draftKey)
          || latest.length !== expected.length || latest.some((note, i) => note !== expected[i])) {
          throw new Error(this.t(
            '笔记已在其他地方更改。请先复制草稿，再点取消并重新打开笔记。',
            'Notes changed elsewhere. Copy your draft, then cancel and reopen Notes.',
          ));
        }
        if (values.length > 0) frontmatter[PROP_NOTES] = values;
        else delete frontmatter[PROP_NOTES];
        delete frontmatter[PROP_NOTE];
        // Once the user edits an imported note, the portable Ulixes field is
        // the source of truth. Removing it should also remove the old import
        // copy instead of making a deleted note reappear.
        clearImportValue(frontmatter, PROP_SOURCE_NOTE);
        clearImportValue(frontmatter, PROP_SOURCE_NOTES);
      });
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
      return false;
    }
    // A failed repaint must not cause a successful write to be retried.
    await this.refreshDashboards(file).catch((error) => new Notice(userMessage(error, this.t.bind(this))));
    return true;
  }

  async setWritingFileCreationDate(file: TFile): Promise<void> {
    if (this.isArchivedFile(file)) return;
    if (!this.isOdysseyWritingFile(file)) return;
    const before = dateSnapshot(file);
    const timestamp = await promptForDateTime(
      this.app,
      file.stat.ctime,
      this.t('创建日期', 'Creation Date'),
      (zh, en) => this.t(zh, en),
    );
    if (timestamp === null || timestamp === before.ctime) return;
    try {
      const content = await this.app.vault.read(file);
      if (!await applyDatesIfCurrent(this.app, file, before, content, { ctime: timestamp },
        () => !this.isArchivedFile(file) && !this.unloading && !this.lock?.isLocked())) {
        new Notice(this.t('无法确认日期已更新，请检查文件。', 'Could not verify the date change. Check the file.'));
        return;
      }
      await this.refreshLibraryViews(this.repository.findProjectRoot(file) ?? undefined, file.path);
      await this.refreshDashboards(file);
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
    }
  }

  private attachmentNotices = new WeakMap<TFile, Notice>();

  private attachmentSummary(total: number, existing: number): string {
    const added = total - existing;
    return [
      added ? this.t(`已添加 ${added} 个附件。`, `${added} attachment${added === 1 ? '' : 's'} added.`) : '',
      existing ? this.t(`${existing} 个附件已在文稿中。`, `${existing} already attached.`) : '',
    ].filter(Boolean).join(' ');
  }

  async addWritingFileAttachments(file: TFile): Promise<void> {
    const selection = new RemovalPlan([file]);
    const owner = typeof activeDocument === 'undefined' ? this.mainDocument : activeDocument;
    const picker = createDetachedEl(owner, 'input');
    picker.type = 'file';
    picker.multiple = true;
    picker.accept = 'image/*,application/pdf,.pdf';
    picker.hidden = true;
    owner.body.append(picker);
    try {
      const selected = await new Promise<File[]>((resolve) => {
        let settled = false;
        const finish = (files: File[]): void => {
          if (settled) return;
          settled = true;
          resolve(files);
        };
        picker.addEventListener('change', () => finish(Array.from(picker.files ?? [])), { once: true });
        picker.addEventListener('cancel', () => finish([]), { once: true });
        picker.click();
      });
      if (selected.length === 0) return;
      this.attachmentNotices.get(file)?.hide();
      this.attachmentNotices.delete(file);
      const unsupported = selected.filter((candidate) => (
        candidate.type !== 'application/pdf'
        && !candidate.name.toLocaleLowerCase('en-US').endsWith('.pdf')
        && !candidate.type.startsWith('image/')
      ));
      if (unsupported.length > 0) {
        new Notice(this.t('附件仅支持图片和 PDF。', 'Attachments support images and PDFs.'));
        return;
      }
      selection.check(this.app, file);
      const stats = { existing: 0 };
      const paths = await this.storeSheetAttachments(file, selected, stats).finally(() =>
        this.refreshDashboards(file).catch(error => new Notice(userMessage(error, this.t.bind(this)))));
      if (!this.unloading && !this.lock?.isLocked()) this.attachmentNotices.set(file, new Notice(this.attachmentSummary(paths.length, stats.existing)));
    } catch (error) {
      if (this.unloading || this.lock?.isLocked()) return;
      if (error instanceof AttachmentSaveError) {
        const notice = error.savedPath ? locationNotice(this, error.message, error.savedPath) : new Notice(error.message);
        if (notice) this.attachmentNotices.set(file, notice);
      } else new Notice(userMessage(error, this.t.bind(this)));
    } finally {
      picker.remove();
    }
  }

  private guardMediaSource(file: TFile, path: string): void {
    const root = this.repository.findProjectRoot(file);
    if (this.unloading || this.lock?.isLocked() || file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file
      || (root && this.repository.isArchivedProjectRoot(root))) {
      throw new Error(this.t('文稿已移动或不可写。', 'Sheet moved or is read-only.'));
    }
  }

  async storeSheetAttachments(file: TFile, selected: File[], stats = { existing: 0 }): Promise<string[]> {
    if (!selected.length) return [];
    const source = file.path;
    this.guardMediaSource(file, source);
    const root = this.repository.findProjectRoot(file)
      ?? (isWithinPath(source, this.settings.notesFolder) ? this.settings.notesFolder
        : this.notesRepository.listExternalRoots().find(folder => isWithinPath(source, folder.path))?.path);
    if (!root || file.extension !== 'md') throw new Error(this.t('不可写入此文稿。', 'Sheet is not writable.'));
    const changed = this.t('文稿或附件已变化，请核对后重试。', 'Sheet or attachment changed. Check and retry.');
    let revision = new RemovalPlan([file]);
    let raw = await this.app.vault.read(file);
    const check = () => {
      this.guardMediaSource(file, source);
      revision.check(this.app, file);
      if (hasDivergingBuffer(this.app, file, raw)) throw new Error(changed);
    };
    check();
    const initialProps = propertiesOf(raw.replace(/^\uFEFF/u, ''));
    mediaPaths(initialProps?.[PROP_ATTACHMENTS]);
    const initial = initialProps?.[PROP_ID];
    const id = initial == null ? createWriterId() : sheetId(initial);
    if (!id) throw new Error(this.t('无法确认要添加附件的文稿，请重新打开后再试。', 'Reopen the sheet before adding attachments.'));
    const reread = async () => {
      this.guardMediaSource(file, source);
      revision = new RemovalPlan([file]);
      const saved = await this.app.vault.read(file);
      this.guardMediaSource(file, source);
      revision.check(this.app, file);
      const properties = propertiesOf(saved.replace(/^\uFEFF/u, ''));
      if (properties?.[PROP_ID] !== id || stripFrontmatter(saved) !== stripFrontmatter(raw)) throw new Error(changed);
      raw = saved;
      return properties;
    };
    if (initial == null) {
      await processFrontMatterPreservingDates(this.app, file, properties => {
        check();
        if (properties[PROP_ID] !== initial) throw new Error(changed);
        Object.assign(properties, newIdentity(id));
      },raw);
      await reread();
    }
    const folder = mediaFolder(root, id);
    const directory = await this.repository.ensureFolder(folder);
    const checkTarget = () => {
      check();
      if (directory.path !== folder || this.app.vault.getAbstractFileByPath(folder) !== directory) throw new Error(changed);
    };
    const paths: string[] = [];
    for (const input of selected) {
      let stored: string | undefined;
      let existing = false;
      try {
        checkTarget();
        const bytes = await input.arrayBuffer();
        if (bytes.byteLength !== input.size) throw new Error(changed);
        checkTarget();
        const name = sanitizeName(input.name, 'Attachment');
        const reusable = await this.matchingAttachment(directory, name, bytes, checkTarget);
        checkTarget();
        const path = reusable?.file.path ?? this.repository.uniqueFilePath(joinPath(folder, name));
        const binary = reusable?.file ?? await this.app.vault.createBinary(path, bytes);
        stored = path;
        const media = reusable?.revision ?? new RemovalPlan([binary]);
        if (binary.path !== path) throw new Error(changed);
        checkTarget();
        media.check(this.app, binary);
        if (!reusable && !sameBytes(bytes, await this.app.vault.readBinary(binary))) {
          throw new Error(this.t('无法确认附件已保存，请检查后再试。', 'Attachment verification failed.'));
        }
        checkTarget();
        media.check(this.app, binary);
        await processFrontMatterPreservingDates(this.app, file, properties => {
          checkTarget();
          media.check(this.app, binary);
          if (properties[PROP_ID] !== id) throw new Error(changed);
          const refs = mediaPaths(properties[PROP_ATTACHMENTS]);
          if (!refs.some(ref => resolveMedia(this.app, file, ref) === binary)) {
            const ref = mediaReference(dirname(source), path);
            if (resolveMedia(this.app, file, ref) !== binary) throw new Error(changed);
            attachPaths(properties, [ref]);
          } else existing = true;
        });
        const saved = await reread();
        media.check(this.app, binary);
        if (!mediaPaths(saved[PROP_ATTACHMENTS]).some(ref => resolveMedia(this.app, file, ref) === binary)) throw new Error(changed);
        if (!paths.includes(path)) {
          paths.push(path);
          if (existing) stats.existing++;
        }
      } catch (error) {
        // A failed or interrupted link never authorizes deleting a binary.
        const detail = error instanceof Error && error.message === changed
          ? changed : importIssue(error, this.t.bind(this), 'attachment');
        const name = reportName(input.name, this.t.bind(this));
        const reason = stored ? this.t(
          `「${name}」可能已保存，请先检查再重试。`,
          `“${name}” may already be saved. Check before retrying.`,
        ) : this.t(`「${name}」未能添加。${detail}`, `Couldn’t attach “${name}”. ${detail}`);
        throw new AttachmentSaveError([this.attachmentSummary(paths.length, stats.existing), reason].filter(Boolean).join(' '), stored);
      }
    }
    return paths;
  }

  private async matchingAttachment(dir: TFolder, name: string, bytes: ArrayBuffer, guard: () => void) {
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const suffix = name.slice(stem.length);
    for (const child of dir.children) {
      if (!(child instanceof TFile)) continue;
      if (child.name !== name && !(child.name.startsWith(stem + ' ') && child.name.endsWith(suffix)
        && /^ [0-9]+$/.test(child.name.slice(stem.length, child.name.length - suffix.length)))) continue;
      if (child.stat.size && child.stat.size !== bytes.byteLength) continue;
      const revision = new RemovalPlan([child]);
      const existing = await this.app.vault.readBinary(child);
      guard();
      revision.check(this.app, child);
      if (sameBytes(bytes, existing)) return {file: child, revision};
    }
    return null;
  }

  async saveImageCaption(file: TFile, image: TFile, expected: string, value: string): Promise<void> {
    const root = this.repository.findProjectRoot(file);
    const path = image.path;
    const selection = new RemovalPlan([file, image]);
    const changed = this.t('图片或图注已变化，请重新打开预览。','Image or caption changed. Reopen the preview.');
    if (!this.isOdysseyWritingFile(file) || (root && this.repository.isArchivedProjectRoot(root))
      || this.lock?.isLocked() || this.unloading) throw new Error(this.t('文稿不可写。','Sheet is read-only.'));
    const text = await this.app.vault.read(file);
    if (hasDivergingBuffer(this.app,file,text)) {
      throw new Error(this.t('正文正在保存，请稍后重试。','The sheet is still saving. Please retry.'));
    }
    await processFrontMatterPreservingDates(this.app,file,properties => {
      selection.check(this.app, file);
      selection.check(this.app, image);
      if (this.lock?.isLocked() || this.unloading || hasDivergingBuffer(this.app, file, text)
        || this.app.vault.getAbstractFileByPath(path) !== image
        || !updateCaption(properties,path,expected,value)) throw new Error(changed);
    });
  }

  async removeWritingFileAttachment(file: TFile, attachment: AttachmentRecord): Promise<void> {
    if (!this.isOdysseyWritingFile(file)) return;
    try {
      const source = attachment.sourcePath ?? file.path;
      const media = attachment.mediaPath ?? attachment.file.path;
      const revision = new RemovalPlan([file, attachment.file]);
      const guard = () => {
        this.guardMediaSource(file, source);
        revision.check(this.app, file);
        revision.check(this.app, attachment.file);
        if (media !== attachment.file.path) throw new Error(this.t('附件已移动。', 'Attachment moved.'));
      };
      guard();
      await modifyPreservingDates(this.app, file, text => {
        guard();
        const next = hasDivergingBuffer(this.app, file, text) ? null : unlinkAttachment(this.app, file, text, attachment);
        if (next === null) throw new Error(this.t('附件链接已变化，未移除。请刷新附件列表后重试。', 'Attachment links changed. Nothing was removed. Refresh the list and try again.'));
        return next;
      });
      await this.refreshDashboards(file);
      new Notice(this.t('已从文稿移除附件。原文件仍在文库中。', 'Attachment removed from the sheet. The file is still in your vault.'));
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
    }
  }

  async revealWritingHeading(file: TFile, line: number): Promise<void> {
    this.positions?.cancel();
    // The Inspector is the active leaf when its Outline button is clicked.
    // Resolve the already-mounted editor by file identity before falling back
    // to a generic central leaf; otherwise an unrelated central leaf can win
    // and the visible editor never receives the jump.
    const matchingLeaves = this.app.workspace.getLeavesOfType('markdown')
      .filter((leaf) => leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path);
    const candidate = matchingLeaves.find((leaf) => (
      leaf.view.containerEl.hasClass('ms-writing-leaf')
      && !leaf.view.containerEl.closest('.mod-left-split, .mod-right-split')
    ))
      ?? matchingLeaves.find((leaf) => !leaf.view.containerEl.closest('.mod-left-split, .mod-right-split'))
      ?? matchingLeaves[0]
      ?? this.preferredWritingLeaf()
      ?? this.newWritingLeaf();
    const writingLeaf = this.targetForFile(candidate, file);
    // Reopening the file that is already visible restores Obsidian's saved
    // scroll position after our jump. Keep the mounted editor intact whenever
    // possible; only open the leaf when the requested source is different.
    const mountedView = writingLeaf.view;
    if (!(mountedView instanceof MarkdownView) || mountedView.file?.path !== file.path) {
      await writingLeaf.openFile(file);
    }
    await this.app.workspace.revealLeaf(writingLeaf);
    const reveal = (remainingFrames: number): void => {
      const leafView = writingLeaf.view;
      const view = leafView instanceof MarkdownView && leafView.file?.path === file.path
        ? leafView
        : this.app.workspace.getLeavesOfType('markdown')
          .map((leaf) => leaf.view)
          .find((candidate): candidate is MarkdownView => (
            candidate instanceof MarkdownView && candidate.file?.path === file.path
          ));
      if (!view || view.file?.path !== file.path) {
        if (remainingFrames > 0) {
          window.requestAnimationFrame(() => reveal(remainingFrames - 1));
        }
        return;
      }
      const cursor = {
        line: Math.max(0, Math.min(line, Math.max(0, view.editor.lineCount() - 1))),
        ch: 0,
      };
      // Source/Live Preview uses Editor.scrollIntoView. Reading view consumes
      // the ephemeral line hint. Applying both keeps a one-click Outline jump
      // reliable without changing the user's preferred editor mode.
      view.setEphemeralState({ line: cursor.line });
      view.editor.setCursor(cursor);
      view.editor.scrollIntoView({ from: cursor, to: cursor }, true);

      // Obsidian's public Editor wrapper occasionally acknowledges
      // scrollIntoView before CodeMirror has measured a long iCloud-backed
      // document. Dispatching the equivalent CM6 transaction is a safe,
      // bounded fallback and makes Inspector Outline buttons genuinely
      // single-click.
      const codeMirror = (view.editor as typeof view.editor & {
        cm?: {
          state?: {
            doc?: {
              line(number: number): { from: number };
              lines: number;
            };
          };
          dispatch?(transaction: {
            selection: { anchor: number };
            scrollIntoView: boolean;
          }): void;
        };
      }).cm;
      const doc = codeMirror?.state?.doc;
      if (doc && typeof codeMirror?.dispatch === 'function') {
        const lineNumber = Math.max(1, Math.min(cursor.line + 1, doc.lines));
        codeMirror.dispatch({
          selection: { anchor: doc.line(lineNumber).from },
          scrollIntoView: true,
        });
      }
      // A mounted CM6 editor can still be measuring a long document. Repeat
      // the same idempotent reveal for a bounded number of animation frames;
      // the former implementation stopped after the first acknowledged call,
      // which is why real Inspector clicks appeared to do nothing.
      if (remainingFrames > 0) {
        window.requestAnimationFrame(() => reveal(remainingFrames - 1));
      } else {
        view.editor.focus();
      }
    };
    // iCloud-backed files can take more than four frames to mount CodeMirror.
    // Retrying is bounded and targets only the leaf captured before the
    // Inspector temporarily became active.
    window.requestAnimationFrame(() => reveal(12));
  }

  async exportWritingFile(file: TFile): Promise<void> {
    if (!this.isOdysseyWritingFile(file) || this.unloading || this.lock.isLocked()) return;
    const epoch = this.lockEpoch;
    const projectRoot = this.repository.findProjectRoot(file);
    const request = await promptForExportFormat(
      this.app,
      (zh, en) => this.t(zh, en),
      projectRoot !== null,
    );
    if (!request) return;
    const project = request.scope === 'project' ? projectRoot : null;
    const allowed = () => epoch === this.lockEpoch && !this.unloading && !this.lock.isLocked();
    if (!allowed()) return;
    try {
      if (request.format === 'pdf') {
        if (!Platform.isDesktopApp) return;
        const commands = (this.app as typeof this.app & {
          commands?: { executeCommandById(id: string): boolean };
        }).commands;
        const source = project ? await this.repository.compile(project, project) : file;
        if (!allowed()) return;
        const active = () => this.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path === source.path;
        if (!active()) await this.openFile(source, undefined, 'preview');
        if (!allowed()) return;
        if (!active() || !commands?.executeCommandById('workspace:export-pdf')) {
          new Notice(this.t('请打开要导出的文稿，再试一次 PDF 导出。', 'Open the sheet and try exporting the PDF again.'));
        }
        return;
      }
      await this.exportMarkdown(project ? { project } : { file });
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
    }
  }

  async exportMarkdown(source: {project: string} | {file: TFile}): Promise<void> {
    if (this.unloading || this.lock.isLocked()) return;
    const progress = Platform.isMobile ? new Notice(this.t('正在准备 Markdown…', 'Preparing Markdown…'), 0) : null;
    try { await this.writeMarkdownExport(source); }
    finally { progress?.hide(); }
  }

  private async writeMarkdownExport(source: {project: string} | {file: TFile}): Promise<void> {
    const bundle = new MarkdownBundle(this.app, (zh,en) => this.t(zh,en));
    const file = 'file' in source ? source.file : null;
    const project = 'project' in source ? source.project : null;
    const rootPath = file ? this.repository.findProjectRoot(file) : project;
    const sourcePath = 'file' in source ? source.file.path : source.project;
    const original = file ?? this.app.vault.getAbstractFileByPath(sourcePath);
    if (!original) throw new Error(this.t('未找到导出内容。', 'Export source not found.'));
    let checkDraft: (() => void) | undefined;
    const epoch = this.lockEpoch;
    const unlocked = () => epoch === this.lockEpoch && !this.unloading && !this.lock.isLocked();
    const allowed = () => {
      if (!unlocked()) return false;
      if (original.path !== sourcePath || this.app.vault.getAbstractFileByPath(sourcePath) !== original) {
        throw new Error(this.t('导出内容已移动，请重新导出。', 'The source moved. Please export again.'));
      }
      return true;
    };
    if (!allowed()) return;
    // Never create an _exports folder inside a read-only archive.
    const writableRoot = rootPath && !this.repository.isArchivedProjectRoot(rootPath) ? rootPath : this.settings.notesFolder;
    const exportFolder = joinPath(writableRoot, EXPORTS_FOLDER);
    let baseName: string;
    let body: string;
    if (file) {
      baseName = file.basename;
      const revision = stamp(file);
      const draft = this.getLiveMarkdown(file);
      checkDraft = () => {
        if (stamp(file) !== revision || this.getLiveMarkdown(file) !== draft) {
          throw new Error(this.t('文稿已更改，请重新导出。', 'Sheet changed. Please export again.'));
        }
      };
      body = bundle.sheet(file, draft ?? await this.app.vault.cachedRead(file)).replace(/^(?:[ \t]*\r?\n)+/, '');
    } else if (project) {
      baseName = original.name;
      // Resolve links before concatenation: two chapters can each link to ./photo.png.
      const plain: string[] = [];
      const draft = await this.repository.draftBody(project, project, (sheet, markdown) => {
        const portable = bundle.sheet(sheet, markdown);
        if (!bundle.hasAssets) plain.push(rewriteRelativeMarkdownLinks(
          stripFrontmatter(markdown), dirname(sheet.path), exportFolder));
        return portable;
      }, this.projectReader());
      checkDraft = draft.checkCurrent;
      body = bundle.hasAssets || !plain.length ? draft.body : combineMarkdownBodies(plain);
    } else return;

    if (!allowed()) return;
    // Check the full set at handoff boundaries, never once per attachment.
    const ready = () => {
      if (!allowed()) return false;
      checkDraft?.();
      bundle.checkAssets();
      return true;
    };
    const folder = file ? dirname(file.path) : exportFolder;
    const filename = sanitizeName(baseName, 'Sheet') + (bundle.hasAssets ? '.zip' : '.md');
    const archive = bundle.hasAssets ? (name: string) => bundle.archive(name, body, allowed) : undefined;
    await this.repository.ensureFolder(exportFolder);
    if (!allowed()) return;
    const destination = this.repository.uniqueFilePath(joinPath(exportFolder, filename));
    const data = archive ? (await archive(destination))?.buffer as ArrayBuffer | undefined
      : folder === exportFolder ? body : rewriteRelativeMarkdownLinks(body, folder, exportFolder);
    if (data === undefined || !ready()) return;
    const exported = typeof data === 'string'
      ? await this.app.vault.create(destination, data)
      : await this.app.vault.createBinary(destination, data);
    if (!unlocked()) return;
    const preview = async () => { await this.openFile(exported, undefined, 'preview'); };
    new MobileExportReceipt(this.app, (zh,en) => this.t(zh,en), exported, data, unlocked, preview, bundle.missing.size).open();
  }

  private importingCopy = false;
  private async importProjectCopy(): Promise<void> {
    if (this.importingCopy || this.unloading || this.lock.isLocked()) return;
    const owner = typeof activeDocument === 'undefined' ? this.mainDocument : activeDocument;
    const picker = createDetachedEl(owner, 'input');
    picker.type = 'file';
    picker.accept = '.zip,application/zip';
    picker.hidden = true;
    const t = (zh:string,en:string) => this.t(zh,en);
    const root = this.repository.rootPath;
    const epoch = this.lockEpoch;
    const allowed = () => !this.unloading && !this.lock.isLocked() && this.lockEpoch === epoch && this.repository.rootPath === root;
    this.importingCopy = true;
    owner.body.append(picker);
    try {
      const file = await new Promise<File | undefined>(resolve => {
        picker.onchange = () => resolve(picker.files?.[0]);
        picker.oncancel = () => resolve(undefined);
        picker.click();
      });
      if (!file || !allowed()) return;
      // Older phone exports and duplicate downloads can number the file before .zip.
      if (!/\.(?:ulixes|odyssey)(?: (?:\d+|\(\d+\)))?\.zip$/i.test(file.name)) {
        new Notice(t('请选择通过「共享项目」生成的 .ulixes.zip。','Choose a .ulixes.zip created by Share Project.'));
        return;
      }
      const copy = await readProjectCopy(file,allowed,t);
      if (!copy || !allowed()) return;
      const target = joinPath(root,copy.name);
      if (this.app.vault.getAbstractFileByPath(target) || await this.app.vault.adapter.exists(target)) {
        if (allowed()) new Notice(t('已有同名项目，请先为其中一个项目改名。','A project with this name already exists. Rename one of the projects first.'));
        return;
      }
      if (!allowed() || !await promptForConfirmation(this.app,t('导入项目副本？','Import Project Copy?'),
        copy.name + '\n' + t('将新建一个独立项目，包含组和附件。请确认来源可信。',
          'This creates a separate project with groups and attachments. Only import projects you trust.'),
        t('导入','Import'),t,'primary') || !allowed()) return;
      if (!this.libraryPathsReady()) return;
      const parent = await this.repository.ensureRoot();
      if (!allowed() || parent.path !== root) return;
      await createProjectCopy(this.app.vault,parent,copy,allowed,t);
      if (!allowed()) return;
      this.scheduleLibraryRefresh();
      new Notice(t('已导入项目副本','Imported project copy') + ' · ' + copy.name);
    } catch (error) {
      if (allowed()) new Notice(userMessage(error, this.t.bind(this)));
    } finally {
      picker.remove();
      this.importingCopy = false;
    }
  }

  async shareProject(project: ProjectRecord): Promise<void> {
    const epoch = this.lockEpoch;
    const allowed = () => epoch === this.lockEpoch && !this.unloading && !this.lock.isLocked();
    if (!allowed()) return;
    const root = this.app.vault.getAbstractFileByPath(project.rootPath);
    const parent = this.repository.rootPath;
    if (!(root instanceof TFolder) || root.path === joinPath(parent, PROJECT_ARCHIVE_FOLDER)
      || ![parent, joinPath(parent, PROJECT_ARCHIVE_FOLDER)].includes(dirname(root.path))) {
      throw new Error(this.t('项目位置已变化，请重新打开。', 'Project moved. Please reopen it.'));
    }
    const t = (zh: string, en: string) => this.t(zh,en);
    const progress = new Notice(t('正在准备项目 ZIP…', 'Preparing project ZIP…'), 0);
    const result = await buildProjectZip(this.app, root, this.projectReader(), allowed, t)
      .finally(() => progress.hide());
    if (!result || !allowed()) return;
    const filename = sanitizeName(root.name,'Project') + '.ulixes.zip';
    const file = mobileShareFile(filename, result.data);
    const warnings:string[]=[];
    if (result.missing) warnings.push(t(`${result.missing} 个关联文件无法包含在副本中。`,
      `${result.missing} linked file${result.missing===1?' is':'s are'} missing from this copy.`));
    if (result.native) warnings.push(t('请先保存打开的 Canvas 或 Base。它们链接的文件不会自动打包。',
      'Save open Canvas or Base files first. Their linked files aren’t included automatically.'));
    const scope = t('包含组、文稿、素材、模板、笔记和文稿引用的本地附件。不含废纸篓、隐藏和保留文件。',
      'Includes groups, sheets, material, templates, notes and linked local attachments. Excludes Trash and hidden or reserved files.');
    if (result.omitted) warnings.push(t(`另有 ${result.omitted} 项未包含。`,`${result.omitted} other item${result.omitted===1?' was':'s were'} excluded.`));
    if (!await promptForConfirmation(this.app, file ? t(`共享「${root.name}」的副本？`,`Share a copy of “${root.name}”?`)
      : t(`保存「${root.name}」的副本？`,`Save a copy of “${root.name}”?`),
      [...warnings,...(file ? [scope] : [])].join('\n'),
      file ? t('共享…','Share…') : t('保存到文库','Save to Vault'), t,'primary',
      {label:t('查看副本详情','Review copy details'),text:file ? filename : filename+'\n'+scope}) || !allowed()) return;
    result.checkCurrent();
    if (file) {
      try { await navigator.share({files:[file]}); return; }
      catch (error) {
        if ((error as Error)?.name === 'AbortError' || !allowed()) return;
        if (!await promptForConfirmation(this.app, t('无法共享文件', 'File Sharing Unavailable'),
          t('将项目 ZIP 保存到文库？','Save the project ZIP to the vault?'), t('保存','Save'), t,'primary')) return;
      }
    }
    if (!allowed()) return;
    const folder = joinPath(this.settings.notesFolder, EXPORTS_FOLDER);
    await this.repository.ensureFolder(folder);
    if (!allowed()) return;
    const destination = this.repository.uniqueFilePath(joinPath(folder, filename));
    result.checkCurrent();
    const saved = await this.app.vault.createBinary(destination, result.data);
    if (allowed()) new MobileExportReceipt(this.app, t, saved, result.data, allowed, null, result.missing).open();
  }

  async shareWritingFile(file: TFile): Promise<void> {
    const epoch = this.lockEpoch;
    const allowed = () => epoch === this.lockEpoch && !this.unloading && !this.lock.isLocked() && this.isOdysseyWritingFile(file);
    if (!allowed()) return;
    try {
      const path = file.path;
      const revision = stamp(file);
      const draft = this.getLiveMarkdown(file);
      const current = () => {
        if (!allowed()) return false;
        if (file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file
          || stamp(file) !== revision || this.getLiveMarkdown(file) !== draft) {
          throw new Error(this.t('文稿已更改，请重新共享。', 'Sheet changed. Please share again.'));
        }
        return true;
      };
      const markdown = draft ?? await this.app.vault.read(file);
      if (!current()) return;
      const text = stripFrontmatter(markdown);
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          await navigator.share({ text });
          return;
        } catch (error) {
          if ((error as Error)?.name === 'AbortError' || !allowed()) return;
        }
      }
      if (current() && canCopyText()) {
        const t = (zh: string,en: string) => this.t(zh,en);
        if (!await promptForConfirmation(this.app,t('改为复制正文？','Copy sheet text instead?'),
          t('无法共享。剪贴板可能会同步到其他设备。','Sharing failed. Your clipboard may sync to other devices.'),
          t('复制正文','Copy text'), t, 'primary') || !current()) return;
        await copyText(text);
        if (current()) new Notice(this.t('已复制文稿正文。','Sheet text copied.'));
        return;
      }
      new Notice(this.t('当前设备无法共享这篇文稿。', 'This device cannot share the sheet.'));
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
    }
  }

  private projectReader(): (file: TFile) => string | undefined {
    return file => this.getLiveMarkdown(file);
  }

  getLiveMarkdown(file: TFile): string | undefined {
    const workspace = this.app.workspace;
    const active = workspace?.getActiveViewOfType?.(MarkdownView);
    let draft: string | undefined;
    const inspect = (view: MarkdownView) => {
      if (view.file?.path !== file.path || view.getMode?.() === 'preview') return;
      const text = view.getViewData();
      if (view.file !== file || (draft !== undefined && draft !== text)) {
        throw new Error(this.t('编辑器中的文稿版本不同，请核对后重试。','Editors disagree on this sheet. Review the open copies and retry.'));
      }
      draft = text;
    };
    if (active) inspect(active);
    for (const leaf of workspace?.getLeavesOfType?.('markdown') ?? []) {
      if (!leaf.isDeferred && leaf.view !== active && leaf.view instanceof MarkdownView) inspect(leaf.view);
    }
    return draft;
  }

  async openPath(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) await this.openFile(file);
  }

  /** Paint the selection on a row now, without waiting for the file to open. */
  moveVisibleSheetSelection(path: string): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)) {
      if (leaf.view instanceof WriterLibraryView) leaf.view.moveVisibleSelection(path);
    }
  }

  async refreshLibraryViews(preferredProjectRoot?: string, activeSheetPath?: string): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)) {
      if (leaf.view instanceof WriterLibraryView) await leaf.view.refresh(preferredProjectRoot, activeSheetPath);
    }
  }

  async followProjectFile(projectRoot: string, file: TFile): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)) {
      if (leaf.view instanceof WriterLibraryView) await leaf.view.followProjectFile(projectRoot, file);
    }
  }

  async rescanNotebookNavigator(): Promise<void> {
    if (this.notebookNavigatorInit) await this.notebookNavigatorInit;
    this.notebookNavigatorReady = false;
    await this.bindNotebookNavigator();
  }

  async restoreImportedUlyssesDates(): Promise<RestoreImportedDatesResult | null> {
    if (this.lock.isLocked() || !await promptForConfirmation(this.app,
      this.t('恢复原始日期？', 'Restore original dates?'),
      this.t('将替换导入后的修改日期，正文不变。\n仅影响「笔记」和未归档项目中有日期记录的导入稿。',
        'Later edit dates will be replaced. Text stays unchanged.\nOnly imported sheets with saved dates in Notes and unarchived projects are affected.'),
      this.t('恢复', 'Restore'), (zh, en) => this.t(zh, en), 'primary')
      || this.lock.isLocked() || this.unloading) return null;
    const result = await restoreImportedFileDates(this.app, [
      this.settings.notesFolder,
      this.settings.rootFolder,
    ], () => !this.unloading && !this.lock?.isLocked(), file => !this.isArchivedFile(file));
    if (result.failed === 0 && !result.skipped && this.settings.importedDateRepairVersion < 1) {
      this.settings.importedDateRepairVersion = 1;
      await this.saveSettings();
    }
    await this.refreshLibraryViews();
    new Notice(this.t(
      `已恢复 ${result.restored} 篇文稿的日期，${result.unchanged} 篇无需修改，跳过 ${result.skipped} 篇，失败 ${result.failed} 篇。`,
      `Date restoration complete: ${result.restored} restored, ${result.unchanged} unchanged, ${result.skipped} sheets skipped, ${result.failed} failed.`,
    ));
    return result;
  }

  async clearDeviceHistory(): Promise<void> {
    const history = this.history;
    if (!history || this.lock.isLocked()) return;
    const yes = await promptForConfirmation(this.app,
      this.t('清除本机全部历史版本？', 'Clear all local versions?'),
      this.t('手动保存的版本、冲突稿和未同步的版本都会永久删除。\n当前文稿、共享版本和自动保存设置不变。\n已接收的版本不会自动重新下载。',
        'This permanently deletes manual saves, conflict copies and unsynced versions.\nCurrent sheets, shared versions and auto-save settings stay unchanged.\nPreviously received versions won’t download again automatically.'),
      this.t('永久清除', 'Clear Permanently'), (zh, en) => this.t(zh, en));
    if (!yes || this.lock.isLocked()) return;
    try {
      await history.clear();
      new Notice(this.t('已清除本机的历史版本。', 'Local sheet history cleared.'));
    } catch {
      new Notice(this.t('未能清除本机历史，请稍后重试。', 'Could not clear local history. Try again later.'));
    }
  }

  private searchRequest = 0;
  private openingSearch = false;

  get privacyEpoch(): number { return this.lockEpoch; }
  private lockEpoch = 0;
  prepareHistoryPause(): void {
    // A mobile keyboard can report blur or compositionend after pagehide.
    // Preserve the last revision delivered by the editor, never candidates.
    const session = this.editorComposition;
    if (session?.editor && session.doc && this.history?.automatic) {
      this.editorComposition = undefined;
      this.history.edited(session.file, session.doc, session.start);
    }
  }

  cancelPrivateRequests(): void {
    this.lockEpoch++;
    this.stopSetupGuides();
    if (Platform.isPhone) PhoneMenu.dismissAll();
    this.searchRequest++;
    this.openingSearch = false;
    try { this.themePreview?.close(); } catch { /* Continue closing private views. */ }
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)) {
      try { if (leaf.view instanceof WriterLibraryView) leaf.view.closeQuickSearch(); }
      catch { /* A detached view cannot interrupt other windows. */ }
    }
  }

  private async quickSearch(): Promise<void> {
    if (this.unloading || this.lock?.isLocked() || this.openingSearch) return;
    this.openingSearch = true;
    const request = ++this.searchRequest;
    const current = () => request === this.searchRequest && !this.unloading && !this.lock?.isLocked();
    try {
      const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)[0]?.view;
      const library = existing instanceof WriterLibraryView ? existing
        : await this.activateProjectNavigator(this.projectMode.getProjectRoot() ?? undefined);
      if (current()) library?.openQuickSearch();
    } catch (error) {
      if (current()) new Notice(userMessage(error, this.t.bind(this)));
    } finally {
      if (request === this.searchRequest) this.openingSearch = false;
    }
  }

  private readonly localizedCommands = new Map<string, { command: Command; prefix: string }>();

  refreshCommandNames(): void {
    if (!safeRoots(this.settings)) {
      new Notice(this.t('请检查设置中的笔记和项目文件夹，再重新加载 Ulixes。','Check the Notes and Projects folders in Settings, then reload Ulixes.'), 0);
      return;
    }
    this.registerCommands();
  }

  private activePhoneSheet(): MarkdownView | null {
    if (!iosPhoneInterface() || this.unloading || this.lock?.isLocked()) return null;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view?.file || !view.containerEl.isConnected || !this.isOdysseyWritingFile(view.file)
      || this.app.workspace.getActiveFile() !== view.file
      || this.app.vault.getAbstractFileByPath(view.file.path) !== view.file) return null;
    return view;
  }

  private registerCommands(): void {
    const register = (definition: Command) => {
      // Obsidian prefixes command names and IDs. Keep the registered object
      // and all native hotkey bindings intact when switching languages.
      const { id, name } = definition;
      const saved = this.localizedCommands?.get(id);
      if (saved) {
        saved.command.name = saved.prefix + name;
        return;
      }
      const command = this.addCommand(definition);
      if (command?.name?.endsWith(name)) {
        this.localizedCommands?.set(id, {command, prefix:command.name.slice(0, -name.length)});
      }
    };
    register({
      id: 'toggle-sheet-properties',
      name: this.t('显示或隐藏文稿属性', 'Toggle sheet properties'),
      checkCallback: checking => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view?.file || this.lock?.isLocked() || !this.isOdysseyWritingFile(view.file)) return false;
        if (!checking) {
          const host = view.containerEl;
          const show = this.visibleProperties.get(host) !== view.file;
          if (show) this.visibleProperties.set(host, view.file);
          else this.visibleProperties.delete(host);
          host.toggleClass('ms-show-properties', show);
        }
        return true;
      },
    });
    // User-selectable in Obsidian's Navigation settings. Never overwrite
    // the user's global navigation layout or simulate native buttons.
    if (iosPhoneInterface()) {
      const actions: [string, string, string, (view: MarkdownView) => void][] = [
        ['find-in-sheet', 'search', this.t('在文稿中查找', 'Find in Sheet'), () => this.openFindInSheet()],
        ['sheet-outline', 'list-tree', this.t('大纲', 'Outline'), view => void this.openDashboardTab('outline', view.file)],
        ['sheet-inspector', 'gauge', this.t('操作面板', 'Dashboard'), view => void this.openDashboardTab('overview', view.file)],
        ['sheet-actions', 'ellipsis', this.t('文稿操作', 'Sheet actions'), view => this.showPhoneSheetMenu(view.leaf, view.containerEl)],
      ];
      for (const [id, icon, name, run] of actions) register({
        id, icon, name,
        checkCallback: checking => {
          const view = this.activePhoneSheet();
          if (!view) return false;
          if (!checking) run(view);
          return true;
        },
      });
    }
    if (!Platform.isMobile) register({
      id: 'quick-search',
      icon: 'search',
      name: this.t('快速打开','Quick Open'),
      callback: () => void this.quickSearch(),
    });
    register({
      id: 'clear-recent-sheets',
      name: this.t('清除最近打开记录…', 'Clear Recents…'),
      callback: () => void this.clearRecent(),
    });
    register({
      id: 'toggle-sheet-pin',
      name: this.t('置顶或取消置顶当前文稿', 'Toggle pin on current sheet'),
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !this.shortcuts || !this.canUseHistory(file)) return false;
        if (!checking) void this.changePin(file, !this.shortcuts.isPinned(file));
        return true;
      },
    });
    register({
      id: 'clear-device-sheet-history',
      name: this.t('清除本机的历史版本…', 'Clear local sheet history…'),
      callback: () => void this.clearDeviceHistory(),
    });
    register({
      id: 'sheet-history',
      name: this.t('历史版本', 'Version History'),
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !this.canUseHistory(file)) return false;
        if (!checking) this.showSheetHistory(file);
        return true;
      },
    });
    for (const direction of [-1, 1] as const) {
      register({
        id: direction < 0 ? 'previous-sheet' : 'next-sheet',
        name: direction < 0 ? this.t('上一篇', 'Previous sheet') : this.t('下一篇', 'Next sheet'),
        checkCallback: checking => {
          const file = this.app.workspace.getActiveFile();
          return !!file && this.stepSheet(file, direction, checking);
        },
      });
    }
    register({
      id: 'lock-library',
      name: this.t('锁定文库', 'Lock library'),
      checkCallback: checking => {
        if (!this.lock.enabled() || this.lock.isLocked()) return false;
        if (!checking) this.lock.lock();
        return true;
      },
    });
    register({
      id: 'open-writer-library',
      name: this.t('打开写作文库', 'Open writing library'),
      callback: () => void this.activateLibrary(),
    });
    if (Platform.isDesktopApp && !Platform.isMobile && !Platform.isPhone) {
      register({
        id: 'fit-writing-columns',
        name: this.t('调整写作栏宽', 'Fit writing columns'),
        checkCallback: (checking) => {
          const view = this.getSheetListView();
          if (!view || this.lock?.isLocked()) return false;
          if (!checking) view.fitInitialSplit(true, true);
          return true;
        },
      });
    }
    register({
      id: 'enter-project-mode',
      name: this.t('进入当前写作项目', 'Enter current writing project'),
      checkCallback: (checking) => {
        const projectRoot = this.repository.findProjectRoot(this.app.workspace.getActiveFile());
        if (projectRoot && !checking) void this.projectMode.enter(projectRoot);
        return Boolean(projectRoot);
      },
    });
    register({
      id: 'exit-project-mode',
      name: this.t('退出项目并返回文库', 'Exit project and return to library'),
      checkCallback: (checking) => {
        const enabled = this.projectMode.isActive();
        if (enabled && !checking) void this.projectMode.exit();
        return enabled;
      },
    });
    register({
      id: 'create-writing-project',
      name: this.t('新建项目', 'New Project'),
      callback: () => void this.createProjectFromUi(),
    });
    register({
      id: 'create-writing-sheet',
      name: this.t('新建文稿', 'New Sheet'),
      callback: () => void this.createSheetForActiveProject(),
    });
    register({
      id: 'close-extra-editors',
      name: this.t('关闭多余的编辑器', 'Close extra editors'),
      callback: () => {
        void this.closeExtraEditors().then(() => this.ensureEditorAfterSheetList());
      },
    });
    register({
      id: 'clean-ulysses-duplicate-images',
      name: this.t('清理当前文稿中的重复图片链接', 'Clean duplicate imported image links in this sheet'),
      editorCheckCallback: (checking, editor, ctx) => {
        const file = ctx.file;
        if (!file || !this.isOdysseyWritingFile(file)) return false;
        const project = this.repository.findProjectRoot(file);
        if (project && this.repository.isArchivedProjectRoot(project)) return false;
        if (checking) return true;
        const text = editor.getValue();
        const records = new AttachmentRepository(this.app).listFor(file);
        const drops = redundantUlyssesLines(text, records);
        if (!drops.length) {
          new Notice(this.t('没有找到重复的图片链接。', 'No duplicate image links found.'));
          return true;
        }
        editor.transaction({ changes: drops.map(({ start, end }) => ({
          from: editor.offsetToPos(start), to: editor.offsetToPos(end), text: '',
        })) });
        new Notice(this.t('已清理重复链接，可撤销。图片文件已保留。', 'Duplicate links removed. Undo is available. Images kept.'));
        return true;
      },
    });
    register({
      id: 'restore-sheet-list',
      name: this.t('恢复文稿列表', 'Restore sheet list'),
      callback: () => void this.restoreSheetList(),
    });
    register({
      id: 'return-to-sheet',
      name: this.t('返回原文稿', 'Return to sheet'),
      checkCallback: (checking) => {
        if (!this.previewSource(this.app.workspace.getActiveFile())) return false;
        if (!checking) void this.returnToSheet();
        return true;
      },
    });
    if (Platform.isDesktopApp && !Platform.isMobile && !Platform.isPhone) register({
      id: 'restore-pane-order',
      name: this.t('把编辑器放回文稿列表右侧', 'Move the editor back to the right of the sheet list'),
      checkCallback: (checking) => {
        const workspace=this.app.workspace;
        const main=(leaf:WorkspaceLeaf)=>leaf.view?.containerEl?.ownerDocument===this.mainDocument;
        if (typeof workspace.createLeafBySplit!=='function' ||
            !workspace.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST).some(main) ||
            !workspace.getLeavesOfType('markdown').some(leaf=>main(leaf) &&
              !leaf.view.containerEl.closest('.mod-left-split, .mod-right-split'))) return false;
        if (checking) return true;
        void this.ensureEditorAfterSheetList({ quiet: true }).then((moved) => {
          new Notice(moved
            ? this.t('编辑器已回到文稿列表右侧。', 'The editor is back to the right of the sheet list.')
            : this.t('顺序已经是对的。', 'The panes are already in order.'));
        });
        return true;
      },
    });
    register({
      id: 'toggle-focus-mode',
      name: this.t('隐藏界面 / 专注写作', 'Hide interface for focus mode'),
      checkCallback: (checking) => {
        const enabled = this.isActiveWritingFile();
        if (enabled && !checking) this.toggleFocusMode();
        return enabled;
      },
    });
    register({
      id: 'set-active-sheet-goal',
      name: this.t('设置当前文稿目标字数', 'Set current sheet goal'),
      checkCallback: (checking) => {
        const active = this.app.workspace.getActiveFile();
        const enabled = active instanceof TFile && !this.isArchivedFile(active) && this.isActiveWritingFile();
        if (enabled && !checking) void this.setActiveSheetGoal();
        return enabled;
      },
    });
    register({
      id: 'toggle-active-sheet-material',
      name: this.t('切换当前文稿的素材标记', 'Toggle Material for Current Sheet'),
      checkCallback: (checking) => {
        const active = this.app.workspace.getActiveFile();
        const enabled = active instanceof TFile && active.extension === 'md' && !this.isArchivedFile(active)
          && isWithinPath(active.path, this.repository.rootPath);
        if (enabled && !checking) void this.toggleActiveSheetKind();
        return enabled;
      },
    });
    register({
      id: 'compile-active-project',
      name: this.t('在文库中创建当前项目的合并稿', 'Merge Current Project into a Draft in Vault'),
      checkCallback: (checking) => {
        const projectRoot = this.repository.findProjectRoot(this.app.workspace.getActiveFile());
        if (projectRoot && !checking) void this.compileProject(projectRoot);
        return Boolean(projectRoot);
      },
    });
    register({
      id: 'name-untitled-sheets',
      name: this.t('整理未命名文稿或恢复原名', 'Name untitled sheets or restore names'),
      callback: () => this.openSheetNames(),
    });
    register({
      id: 'upgrade-sheet-library',
      name: this.t('整理旧稿中的附件链接或撤销整理', 'Organize or restore attachment links in older sheets'),
      callback: () => new LibraryUpgradeModal(this).open(),
    });
    register({
      id: 'import-ulixes-project',
      name: this.t('导入项目副本…','Import Project Copy…'),
      icon: 'file-archive',
      callback: () => void this.importProjectCopy(),
    });
    register({
      id: 'import-ulysses-export',
      name: this.t('导入文库或文稿…', 'Import library or sheets…'),
      callback: () => this.openMigration(),
    });
    register({
      id: 'restore-imported-ulysses-dates',
      name: this.t('恢复导入文稿的原始日期…', 'Restore original dates for imported sheets…'),
      callback: () => void this.restoreImportedUlyssesDates().catch(error => {
        new Notice(this.t('无法恢复原始日期。', 'Could not restore original dates. ') + userMessage(error, (zh, en) => this.t(zh, en)));
      }),
    });
    register({
      id: 'open-notes-library',
      name: this.t('打开笔记文库', 'Open Notes library'),
      callback: () => void this.openNotesLibrary({ revealActiveFile: true }),
    });
    register({
      id: 'toggle-writer-dashboard',
      name: this.t('切换操作面板', 'Toggle Dashboard'),
      callback: () => void this.toggleDashboard(),
    });
    register({
      id: 'open-canvas-library',
      name: this.t('在当前组中新建 Canvas', 'Create canvas in current group'),
      callback: () => void this.createDocumentForActiveContext('canvas'),
    });
    register({
      id: 'open-bases-library',
      name: this.t('在当前组中新建 Base', 'Create base in current group'),
      callback: () => void this.createDocumentForActiveContext('base'),
    });
  }

  private editorComposition?: { target: EventTarget; file: TFile; source?: Editor; editor?: Editor; doc?: EditorText; start?: EditorText };

  private recordEditorChange(editor: Editor, file: TFile, doc?: EditorText, start?: EditorText): void {
    this.sheetNamer?.focus(file);
    this.sheetNamer?.edited(file, () => editorOpening(editor));
    this.history?.edited(file, doc, start);
    this.scheduleStatusUpdate(editor, file);
  }

  private bindEditorEvents(owner: Document, scope: Component): void {
    if (Platform.isDesktopApp && !Platform.isMobile) {
      const dropTarget = (event: DragEvent) => domType(event.target, Element) && event.target.closest(
        '.manuscript-studio-settings, .manuscript-studio-library, .manuscript-studio-sheet-list, .ms-writing-leaf');
      scope.registerDomEvent(owner, 'dragover', event => {
        if (dropTarget(event) && event.dataTransfer?.types.includes('Files')) event.preventDefault();
      }, true);
      scope.registerDomEvent(owner, 'drop', event => {
        if (!dropTarget(event)) return;
        this.handleThemeDrop(event);
      }, true);
    }
    scope.registerDomEvent(owner, 'compositionstart', event => {
      const target = event.target;
      if (!elementTarget(target) || !target.closest('.cm-content')) return;
      const view = this.app.workspace.getActiveViewOfType?.(MarkdownView);
      if (view && !view.containerEl.contains(target)) return;
      const file = view?.file ?? this.app.workspace.getActiveFile();
      if (!file || !this.isOdysseyWritingFile(file)) return;
      this.cancelScheduledStatusUpdate();
      this.editorComposition = { target, file, source: view?.editor };
    }, { capture: true });
    scope.registerDomEvent(owner, 'compositionend', event => {
      const session = this.editorComposition;
      if (!session || event.target !== session.target) return;
      this.editorComposition = undefined;
      // Some IMEs dispatch a final editor-change after compositionend.
      // Its regular update supersedes this one before the counter runs.
      if (session.editor && this.app.workspace.getActiveFile() === session.file) {
        this.recordEditorChange(session.editor, session.file, session.doc, session.start);
      } else if (session.editor) this.history?.edited(session.file, session.doc, session.start);
    }, { capture: true });
    scope.registerDomEvent(owner, 'focusout', event => {
      const session = this.editorComposition;
      if (!session || event.target !== session.target) return;
      this.editorComposition = undefined;
      // Some keyboards blur before compositionend. Queue the original file
      // only. History reads saved text and rejects an uncommitted buffer.
      if (session.editor) this.history?.edited(session.file, session.doc, session.start);
    }, { capture: true });
    scope.registerDomEvent(owner, 'pointerdown', (event: PointerEvent) => {
      if (!Platform.isMobile && owner === this.mainDocument) ++this.lastDockInput;
      const target = elementTarget(event.target) ? event.target : null;
      if (!target || owner !== this.mainDocument) return;
      if (!this.themeChecked && !this.themeCheck && target.closest('.manuscript-studio-library, .manuscript-studio-sheet-list, .ms-sheet-editor')) {
        this.showNativeAdvice();
      }
      if (Platform.isPhone) {
        this.phoneInteraction++;
        if (target.closest('.workspace') && !target.closest('.modal-container')) {
          this.returnToPhoneLibrary = false;
          this.phoneDrawerCheckUntil = 0;
        }
        this.leavePhoneStartup();
      }
      if (target.closest('.manuscript-studio-sheet-list, .ms-project-sheets-column, .ms-sheets')) {
        /* Move the painted selection in the SAME frame as the focus zone.
           The zone decides whether the selected row is the soft grey or the
           solid blue, so flipping it first repainted the row that was still
           selected — the old row flashed blue, then the click moved it. */
        /* Pointer, not finger: on a touch screen the first event of a SCROLL
           is a pointerdown on whatever row is under the thumb, so moving the
           selection here made the list select — and sometimes open — a sheet
           the reader was only scrolling past. The phone moves its selection
           on the tap itself. */
        // The keyword overflow opens an editor for that row without opening
        // its sheet. Leave the actual manuscript selected.
        const row = event.button === 0 && event.pointerType !== 'touch' && !Platform.isMobile
          && !target.closest('.ms-keyword-more')
          ? target.closest<HTMLElement>('.ms-sheet-row[data-sheet-path]')
          : null;
        const path = row?.dataset.sheetPath;
        if (path) this.moveVisibleSheetSelection(path);
        this.setWriterFocusZone('sheet-list');
      } else if (target.closest('.ms-project-structure-column, .manuscript-studio-library')) {
        this.setWriterFocusZone('library');
      } else if (target.closest('.ms-writing-leaf, .ms-native-document-leaf')) {
        this.setWriterFocusZone('editor');
      }
    }, { capture: true });
    scope.registerDomEvent(owner, 'keydown', (event: KeyboardEvent) => {
      if (!Platform.isMobile && owner === this.mainDocument) ++this.lastDockInput;
      if (event.defaultPrevented || isCompositionKey(event)) return;
      const target = elementTarget(event.target) ? event.target : null;
      if (target?.closest('.modal-container, .prompt, .menu')) return;
      if (!Platform.isMobile && target?.closest('.manuscript-studio-sheet-list')) {
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
          && event.key.toLowerCase() === 'f') {
          const pane = target.closest('.manuscript-studio-sheet-list');
          const input = pane?.querySelector<HTMLInputElement>('.ms-library-search input');
          const toggle = pane?.querySelector<HTMLButtonElement>('.ms-sheet-filter-toggle');
          if (input || toggle) {
            event.preventDefault();
            event.stopPropagation();
            if (input) { input.focus(); input.select(); }
            else toggle?.click();
          }
        }
        return;
      }
      if (event.key === 'Escape' && owner !== this.mainDocument) return;
      if (event.key === 'Escape' && (this.focusMode || this.mainDocument.body.hasClass('manuscript-studio-focus'))) {
        event.preventDefault();
        event.stopPropagation();
        this.exitFocusMode();
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLocaleLowerCase('en-US') !== 'f') {
        return;
      }
      const view = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (!view?.file || view.containerEl.ownerDocument !== owner || !this.isOdysseyWritingFile(view.file)) return;
      const search = view.containerEl.querySelector<HTMLElement>('.document-search-container');
      if (!search || search.offsetParent === null) return;
      const close = search.querySelector<HTMLButtonElement>('.document-search-close-button');
      if (!close) return;
      event.preventDefault();
      event.stopPropagation();
      close.click();
      view.editor.focus();
      window.requestAnimationFrame(() => this.syncWritingLeafClasses());
    }, { capture: true });
  }

  private registerWorkspaceEvents(): void {
    if (iosPhoneInterface()) {
      // Keep the sheet menu reachable even before the user pins commands.
      this.registerEvent(this.app.workspace.on('editor-menu', (menu, editor, info) => {
        const view = this.activePhoneSheet();
        const file = view?.file;
        if (!view || !file || file !== info.file || editor !== view.editor
          || !view.containerEl.ownerDocument.body.classList.contains('has-native-chrome')) return;
        const epoch = this.lockEpoch;
        menu.addItem(item => item.setTitle(this.t('文稿操作', 'Sheet actions')).setIcon('ellipsis').onClick(() => {
          if (epoch === this.lockEpoch && view === this.activePhoneSheet() && file === view.file)
            this.showPhoneSheetMenu(view.leaf, view.containerEl);
        }));
      }));
    }
    /* Every path into the broken drawer goes through `focusLeaf`, which is
       `setActiveLeaf`, which is what a layout change announces. The
       active-leaf half rides on the handler that already exists below rather
       than registering a second listener for the same event. */
    this.registerEvent(this.app.workspace.on('layout-change', () => {
      if (Platform.isPhone && this.app.workspace.leftSplit.collapsed === false) this.sheetNamer?.focus(null);
      this.schedulePhoneDrawerRepair();
      this.dressPhoneEmptyLeaves();
      if (Platform.isPhone) syncPhoneDrawers(this.mainDocument);
      if (!Platform.isMobile) this.scheduleWritingLeafClassSync();
    }));
    if (typeof document !== 'undefined') {
      this.bindEditorEvents(this.mainDocument, this);
      watchPopouts(this, (doc, scope) => {
        this.bindEditorEvents(doc, scope);
        this.observeDocumentSearch(doc, scope);
        scope.register(() => {
          const session = this.editorComposition;
          if ((session?.target as Node | undefined)?.ownerDocument === doc) {
            this.editorComposition = undefined;
            if (session?.editor) this.history?.edited(session.file, session.doc, session.start);
          }
          this.clearWindowTheme(doc);
        });
      });
    }
    this.registerEvent(this.app.workspace.on('file-open', (file) => {
      // A superseded native open may still announce itself while the next
      // sheet waits for the same leaf. Do not enter its project or inspector.
      // An empty folder also supersedes the old open, but has no target path.
      if (file && file.path !== this.explicitNavigationPath) {
        for (const [request, target] of this.openingTargets) {
          if (request !== this.navigationRequest && target === file) return;
        }
      }
      if (this.editorComposition?.file !== file) this.editorComposition = undefined;
      this.sheetNamer?.focus(file);
      if (file) void this.history?.checkSavedAppend?.(file);
      const followSequence = ++this.fileFollowSequence;
      this.cancelScheduledStatusUpdate();
      this.exitFocusModeOutsideWriting();
      this.scheduleWritingLeafClassSync();
      if (file && isLibraryDocument(file)) {
        this.lastWritingSheet = this.isOdysseyWritingFile(file) ? file : null;
      }
      if (!this.explicitNavigationPath || file?.path === this.explicitNavigationPath) {
        void this.syncDashboardSource(file ?? this.displayedWorkbenchFile());
        void this.updateStatusBar(undefined, file instanceof TFile ? file : undefined);
      }
      if (file && !isLibraryDocument(file)) {
        // PDF, image, audio and video viewers belong to Obsidian. Their paths
        // cannot select a sheet, enter another project or exit this one.
        if (this.previewSource(file)) void this.repairSheetList();
        return;
      }
      if (this.isPhoneRestoration(file)) return;
      // Native links and the vault switcher can open a new sheet directly.
      // Focus changes also announce the same file, sometimes several frames
      // after a passive preview. They must not turn previews into visits.
      const leaf = focusedLeaf(this.app.workspace);
      if (this.trackingOpens && file instanceof TFile && leaf?.view instanceof MarkdownView
        && leaf.view.file === file && this.app.workspace.getActiveFile() === file
        && this.shownSheets.get(leaf) !== file) {
        if (this.explicitNavigationPath) this.shownSheets.set(leaf, file);
        else this.recordOpen(leaf, file, 'open');
      }
      // A row in All or a filter can belong to another project or folder.
      // Update the editor and Inspector above, but don't route the same
      // visit through project auto-entry or the external folder navigator.
      if (file && (!Platform.isMobile || Platform.isPhone)) {
        if (this.explicitNavigationPath && this.explicitNavigationPath !== file.path) return;
        if (this.selectInCurrentCollection(file)) return;
      }
      // One owner per event. Project mode follows its own files, and the
      // library handles Notes immediately without waiting for Navigator.
      if (this.projectMode.isActive()) {
        void this.projectMode.handleFileOpen(file);
      } else if (file) {
        const projectRoot = this.repository.findProjectRoot(file);
        if (projectRoot) {
          // A Ulysses Project is an isolated writing space. Opening one of its
          // documents from search, a restored tab, or Obsidian's file explorer
          // must enter that Project instead of leaving the Notes navigator and
          // an unrelated “All” sheet list beside it. But when the announcement
          // is only Obsidian re-surfacing the document its Project was just
          // closed around, entering would undo the user's exit.
          if (this.projectMode.shouldAutoEnter?.(file) ?? true) {
            void this.projectMode.enter(projectRoot);
          }
        } else {
          void this.syncVisibleLibrarySelection(file);
          this.queueFileFollow(file, followSequence);
        }
      }
    }));
    this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => {
      this.schedulePhoneDrawerRepair();
      this.cancelScheduledStatusUpdate();
      this.exitFocusModeOutsideWriting();
      this.scheduleWritingLeafClassSync();
      if (this.clearingRequest === this.navigationRequest && leaf && this.leafOpens.has(leaf)) return;
      void this.updateStatusBar();
      // Clicking Ulixes's own panes activates their leaves, and this event
      // arrives before the row's click handler has claimed the navigation.
      // At that instant getActiveFile() still names the sheet from the group
      // the user was in BEFORE — following it dragged the navigator back
      // there ("clicking a sheet jumps to the previous group"). Activating a
      // navigator pane never changes which document is open, so there is
      // nothing to follow.
      if (leaf && this.isOdysseyAuxiliaryLeaf(leaf)) return;
      const followSequence = this.fileFollowSequence;
      // Obsidian can emit active-leaf-change before getActiveFile() has caught
      // up with the editor opened from the sheet list. Resolve it on the next
      // frame. If file-open has fired in the meantime, its payload is the
      // authoritative destination and this stale callback must not overwrite
      // the explicit row-owned Inspector/list transaction.
      window.requestAnimationFrame(() => {
        if (followSequence !== this.fileFollowSequence) return;
        const file = this.explicitNavigationFile() ?? this.app.workspace.getActiveFile();
        this.sheetNamer?.focus(file);
        void this.syncDashboardSource(file instanceof TFile ? file : this.displayedWorkbenchFile());
        if (file instanceof TFile && !this.isPhoneRestoration(file)) {
          if (this.previewSource(file)) void this.repairSheetList();
          else void this.syncVisibleLibrarySelection(file);
        }
      });
    }));
    this.registerEvent(this.app.workspace.on('editor-change', (editor, info) => {
      const file = info.file;
      const state = (editor as {cm?: {state?: EditorState}}).cm?.state;
      if (file) noteVaultChange(file, state?.field?.(incomingDocument, false) === true);
      if (file && this.isOdysseyWritingFile(file)) {
        const active = this.app.workspace.getActiveFile() === file;
        // Obsidian also emits editor-change when reloading a synced document.
        if (state?.field?.(incomingDocument, false)) {
          // A reload can interrupt composition before blur/compositionend.
          // Protect only the last editor revision from this same view. Do
          // not run naming or replay the interrupted text into the editor.
          const session = this.editorComposition;
          if (session?.file === file && session.editor === editor && session.doc) {
            this.editorComposition = undefined;
            this.history?.edited(file, session.doc, session.start);
          }
          this.history?.received(file, state.doc);
          if (active) this.scheduleStatusUpdate(editor, file);
          return;
        }
        if (!active) return;
        // Keep the immutable revision, never copy the manuscript per keystroke.
        const doc = this.history?.automatic ? state?.doc : undefined;
        if (this.editorComposition?.file === file && (!this.editorComposition.source || this.editorComposition.source === editor)) {
          this.editorComposition.start ??= state?.field?.(editStart,false);
          this.editorComposition.doc = doc;
          this.editorComposition.editor = editor;
          return;
        }
        this.recordEditorChange(editor, file, doc, state?.field?.(editStart,false));
      }
    }));
    this.registerEvent(this.app.metadataCache.on('changed', (file) => {
      this.shortcuts?.indexChanged(file);
      this.notesRepository.invalidateNote(file.path);
      this.repository.invalidateSheet(file.path);
      if (this.isOdysseyFile(file)) {
        this.syncWritingLeafClasses();
        this.scheduleWritingLeafClassSync();
        this.scheduleLibraryRefresh();
        void this.refreshDashboards(file);
      }
    }));
    this.registerEvent(this.app.metadataCache.on('resolved', () => {
      const restored=this.app.workspace.getActiveFile();
      if (!this.unloading && restored) void this.history?.checkSavedAppend?.(restored);
      if (!this.unloading && this.trackingOpens && this.shortcuts?.recoverIfNeeded()) this.scheduleLibraryRefresh();
    }));
    this.registerEvent(this.app.metadataCache.on('resolve', () => {
      this.scheduleInspectorRefresh();
    }));
    this.registerEvent(this.app.vault.on('create', (file) => {
      if (file instanceof TFolder) this.notesRepository.invalidateDirectories();
      noteVaultChange(file);
      if (file instanceof TFile && file.extension === 'md') this.shortcuts?.indexChanged();
      if (this.isOdysseyFile(file) || (file instanceof TFolder && isOtherFolderPath(file.path, this.settings))) this.scheduleLibraryRefresh();
    }));
    this.registerEvent(this.app.vault.on('delete', (file) => {
      if (file instanceof TFolder) this.notesRepository.invalidateDirectories();
      noteVaultChange(file);
      this.shortcuts?.removed(file.path);
      if (file instanceof TFolder || (file instanceof TFile && isLibraryDocument(file))) this.scheduleWritingLeafClassSync();
      this.sheetNamer?.forget(file.path);
      this.notesRepository.invalidateNote(file.path, file instanceof TFolder);
      this.repository.invalidateSheet(file.path, file instanceof TFolder);
      if (this.isOdysseyFile(file) || this.settings.globalExternalFolders.includes(file.path)
        || (file instanceof TFolder && isOtherFolderPath(file.path, this.settings))) {
        void this.removeFolderPreferences(file.path);
        this.scheduleLibraryRefresh();
      }
    }));
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      if (file instanceof TFolder) this.notesRepository.invalidateDirectories();
      noteVaultChange(file);
      this.shortcuts?.move(oldPath, file.path);
      if (file instanceof TFolder || (file instanceof TFile && isLibraryDocument(file))) this.scheduleWritingLeafClassSync();
      this.sheetNamer?.renamed(file, oldPath);
      if (file instanceof TFile && isNativeFile(file) && this.app.workspace.getActiveFile() === file) {
        void this.syncDashboardSource(file);
      }
      this.notesRepository.invalidateNote(oldPath, file instanceof TFolder);
      this.repository.invalidateSheet(oldPath, file instanceof TFolder);
      if (file instanceof TFile && isLibraryDocument(file)) {
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)) {
          if (leaf.view instanceof WriterLibraryView) leaf.view.onSheetRenamed(oldPath, file);
        }
      }
      if (this.isOdysseyFile(file) || this.isOdysseyPath(oldPath) || this.settings.globalExternalFolders.includes(oldPath)
        || (file instanceof TFolder && (isOtherFolderPath(oldPath, this.settings) || isOtherFolderPath(file.path, this.settings)))) {
        void this.moveFolderPreferences(oldPath, file.path);
        this.scheduleLibraryRefresh();
      }
    }));
    this.registerEvent(this.app.vault.on('modify', (file) => {
      noteVaultChange(file);
      if (file instanceof TFile) {
        this.sheetNamer?.schedule(file);
        void this.history?.checkSavedAppend?.(file);
      }
      if (file instanceof TFile && isNativeFile(file)) void this.refreshDashboards(file);
      this.notesRepository.invalidateNote(file.path);
      this.repository.invalidateSheet(file.path);
      if (this.isOdysseyFile(file)) this.scheduleLibraryRefresh();
    }));
  }

  private async createSheetForActiveProject(): Promise<void> {
    let projectRoot = this.repository.findProjectRoot(this.app.workspace.getActiveFile());
    if (!projectRoot) {
      const projects = await this.repository.listProjects();
      projectRoot = projects[0]?.rootPath ?? null;
    }
    if (!projectRoot) {
      const project = await this.createProjectFromUi();
      projectRoot = project?.rootPath ?? null;
    }
    if (!projectRoot) return;
    const active = this.app.workspace.getActiveFile();
    const activeFolder = active instanceof TFile && isWithinPath(active.path, projectRoot)
      ? dirname(active.path)
      : null;
    const target = activeFolder && this.app.vault.getAbstractFileByPath(activeFolder) instanceof TFolder
      ? activeFolder
      : await this.repository.defaultMainGroup(projectRoot);
    await this.createSheetFromUi(projectRoot, target);
  }

  private async createDocumentForActiveContext(documentType: Exclude<LibraryDocumentType, 'markdown'>): Promise<void> {
    const active = this.app.workspace.getActiveFile();
    const activeProjectRoot = this.repository.findProjectRoot(active);
    if (activeProjectRoot) {
      const activeFolder = active instanceof TFile && isWithinPath(active.path, activeProjectRoot)
        && !isWithinPath(active.path, joinPath(activeProjectRoot, 'Extras', 'Trash'))
        ? dirname(active.path)
        : await this.repository.defaultMainGroup(activeProjectRoot);
      await this.createLibraryDocumentFromUi('project', activeProjectRoot, activeFolder, documentType);
      return;
    }

    const activeNotesFolder = active instanceof TFile && this.isNotesLibraryPath(active.path)
      && !isWithinPath(active.path, this.notesRepository.trashPath)
      ? dirname(active.path)
      : joinPath(this.settings.notesFolder, 'Inbox');
    await this.createLibraryDocumentFromUi('notes', null, activeNotesFolder, documentType);
  }

  private async setActiveSheetGoal(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!(file instanceof TFile)) return;
    await this.setWritingFileGoal(file);
  }

  private async toggleActiveSheetKind(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!(file instanceof TFile) || this.isArchivedFile(file)) return;
    const sheet = await this.repository.getSheet(file);
    if (!sheet) return;
    await this.repository.updateSheet(file, { kind: sheet.kind === 'material' ? 'draft' : 'material' });
    new Notice(sheet.kind === 'material'
      ? this.t('已从素材中移除', 'Removed from Material')
      : this.t('已标记为素材', 'Marked as Material'));
    await this.updateStatusBar();
    await this.refreshLibraryViews(this.repository.findProjectRoot(file) ?? undefined);
  }

  private async compileProject(projectRoot: string): Promise<void> {
    try {
      const file = await this.repository.compile(projectRoot, projectRoot);
      new Notice(this.t('已生成合并稿。', 'Compiled draft created.'));
      await this.openFile(file);
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
    }
  }

  /** A leaf living in one of Obsidian's popout windows, not the main one. */
  private isPopoutLeaf(leaf: WorkspaceLeaf): boolean {
    return leaf.view.containerEl.ownerDocument !== this.mainDocument;
  }

  /**
   * Open in New Window exists to write in a window of its own, so that window
   * IS the focus layout — permanently, and on its own document, which is what
   * keeps it independent of the main window's focus mode. There is nothing to
   * toggle and nothing to leave: closing the window is how you leave.
   */
  private dressPopoutWindow(leaf: WorkspaceLeaf): void {
    const view = leaf.view;
    const popout = view.containerEl.ownerDocument;
    if (popout === this.mainDocument) return;
    popout.body.addClass('manuscript-studio-focus');
    popout.body.addClass('manuscript-studio-popout');
    view.containerEl.addClass('is-focus-target');
  }

  private toggleFocusMode(): void {
    const active = focusedLeaf(this.app.workspace);
    if (active && this.isPopoutLeaf(active)) {
      // Already immersive, and its window's classes are not ours to flip.
      return;
    }
    this.focusMode = !this.focusMode;
    this.syncFocusModeUi();
    if (this.focusMode) this.showFocusModeTip();
  }

  /** how to leave, pinned to the top centre of the window, no motion. */
  private showFocusModeTip(): void {
    if (typeof this.mainDocument.body.createDiv !== 'function') return;
    this.mainDocument.body.querySelector(':scope > .ms-focus-tip')?.remove();
    const tip = this.mainDocument.body.createDiv({
      cls: 'ms-focus-tip',
      text: this.t('按 Esc 退出专注模式', 'Press Esc to exit focus mode'),
    });
    (tip.ownerDocument.defaultView ?? window).setTimeout(() => tip.remove(), 2600);
  }

  exitFocusMode(): void {
    // Leave by the body class too: if the flag ever drifts from the DOM the
    // user would otherwise be stuck in a hidden UI with no way out.
    if (!this.focusMode && !this.mainDocument.body.hasClass('manuscript-studio-focus')) return;
    this.focusMode = false;
    this.syncFocusModeUi();
  }

  private readonly archiveAttributes = new WeakMap<HTMLElement, Map<string, string | null>>();

  private syncArchiveReadOnly(editor: HTMLElement, archived: boolean): void {
    const saved = this.archiveAttributes.get(editor);
    if (archived) {
      if (!saved) this.archiveAttributes.set(editor, new Map(
        ['contenteditable', 'aria-readonly'].map(key => [key, editor.getAttribute(key)]),
      ));
      editor.dataset.odysseyReadOnly = 'true';
      editor.setAttribute('contenteditable', 'false');
      editor.setAttribute('aria-readonly', 'true');
    } else if (saved) {
      delete editor.dataset.odysseyReadOnly;
      for (const [key,value] of saved) {
        if (value === null) editor.removeAttribute(key);
        else editor.setAttribute(key, value);
      }
      this.archiveAttributes.delete(editor);
    }
  }

  private syncControlLabel(button: Element | null, text: string): void {
    if (button && button.getAttribute?.('aria-label') !== text) button.setAttribute('aria-label', text);
  }

  private syncFocusButton(focusToggle: HTMLButtonElement): void {
    if (focusToggle.getAttribute?.('aria-pressed') !== String(this.focusMode)) {
      focusToggle.setAttribute('aria-pressed', String(this.focusMode));
    }
    focusToggle.classList?.toggle('is-active', this.focusMode);
  }

  private syncFocusModeUi(): void {
    if (!this.focusMode) this.mainDocument.body.querySelector?.(':scope > .ms-focus-tip')?.remove();
    this.mainDocument.body.toggleClass('manuscript-studio-focus', this.focusMode);
    /* Focus mode hides the app's chrome for the window, but it belongs to ONE
       manuscript: the leaf that was active when it was entered. Without this
       mark every open editor took the focus layout at once — a second window
       went into focus mode along with the first. */
    const active = this.focusMode ? this.app.workspace.getActiveViewOfType(MarkdownView) : null;
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) continue;
      // A popout is permanently its own focus target; the main window's mode
      // does not reach into it, in either direction.
      if (this.isPopoutLeaf(leaf)) continue;
      view.containerEl.toggleClass('is-focus-target', Boolean(active) && view === active);
      const toggle = view.containerEl.querySelector<HTMLButtonElement>('.ms-hide-interface-toggle');
      if (toggle) this.syncFocusButton(toggle);
    }
    this.mainDocument.querySelectorAll('.ms-focus-exit-button').forEach((element) => element.remove());
  }

  private setWriterFocusZone(zone: 'library' | 'sheet-list' | 'editor'): void {
    this.mainDocument.body.toggleClass('ms-focus-zone-library', zone === 'library');
    this.mainDocument.body.toggleClass('ms-focus-zone-sheet-list', zone === 'sheet-list');
    this.mainDocument.body.toggleClass('ms-focus-zone-editor', zone === 'editor');
  }

  private exitFocusModeOutsideWriting(): void {
    if (!this.focusMode || this.isActiveWritingFile()) return;
    this.exitFocusMode();
  }

  private isActiveWritingFile(): boolean {
    const file = this.app.workspace.getActiveFile();
    return file instanceof TFile && this.isOdysseyWritingFile(file);
  }

  /**
   * Obsidian reuses Markdown leaves while switching files. During that handoff
   * the view can briefly report no file, so an eager class sync removes all
   * Ulixes chrome and no later event is guaranteed to restore it. Coalesce a
   * stable post-layout pass after workspace/file events and after openFile.
   */
  /**
   * Obsidian's Find bar appears and disappears with no workspace event, so the
   * toggle that mirrors it kept reading as engaged after the bar was gone.
   * Watch the document for that element instead of guessing at close paths.
   */
  private observeDocumentSearch(owner: Document, scope: Component): void {
    scope.register(observeWorkspaceLayout(owner));
    scope.registerEvent(this.app.workspace.on('layout-change', () => syncWorkspaceLayout(owner)));
    if (Platform.isPhone) this.register(observePhoneFind(this.mainDocument));
    if (iosPhoneInterface()) {
      let native = nativePhoneUI(owner);
      let sidebar = owner.body.classList.contains('has-sidebar-web-view');
      const layout = new MutationObserver(() => {
        const next = nativePhoneUI(owner);
        const placed = owner.body.classList.contains('has-sidebar-web-view');
        if ((next === native && sidebar === placed) || this.unloading) return;
        native = next;
        sidebar = placed;
        if (owner === this.mainDocument) this.syncPhoneSidebar(next);
        this.showNativeAdvice();
        PhoneMenu.dismiss(owner);
        this.scheduleWritingLeafClassSync();
      });
      layout.observe(owner.body, { attributes: true, attributeFilter: ['class'] });
      scope.register(() => layout.disconnect());
    }
    const find = observeFindState(owner);
    scope.register(find.dispose);
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const touched = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some((node) => (
          node.instanceOf(HTMLElement)
          && (node.classList?.contains('document-search-container')
            || node.querySelector?.('.document-search-container'))
        ));
        if (touched) {
          find.sync();
          for (const node of Array.from(record.addedNodes)) {
            if (!(node.instanceOf(HTMLElement))) continue;
            const bar = node.classList?.contains('document-search-container')
              ? node
              : node.querySelector<HTMLElement>('.document-search-container');
            if (bar) this.openPhoneFindBar(bar);
          }
          this.scheduleWritingLeafClassSync();
          return;
        }
      }
    });
    observer.observe(owner.body, { childList: true, subtree: true });
    scope.register(() => observer.disconnect());
  }

  private returnToPhoneLibrary = false;

  private syncPhoneSidebar(native: boolean): void {
    const ws = this.app.workspace;
    const leaf = ws.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)[0];
    if (!(leaf?.view instanceof WriterLibraryView)) return;
    leaf.view.syncPhoneWindow();
    if (native || leaf.view.containerEl.ownerDocument !== this.mainDocument) return;
    // Obsidian closes the drawer while moving it. Restore a Library that
    // was showing behind setup, never navigate away from a chosen sheet.
    if (!this.returnToPhoneLibrary) return;
    this.returnToPhoneLibrary = false;
    if (this.lock?.isLocked() || ws.leftSplit.collapsed === false) return;
    void ws.revealLeaf(leaf).then(() => this.schedulePhoneDrawerRepair())
      .catch(() => { /* The user may have closed this leaf during setup. */ });
  }

  // Keep the editor at its final height while iOS adjusts the keyboard.
  private openPhoneFindBar(bar: HTMLElement): void {
    if (!Platform.isPhone || !bar.closest('.ms-writing-leaf')) return;
    this.dressPhoneFindBar(bar);
    if (!this.phoneMotion() || typeof bar.animate !== 'function') return;
    bar.animate([{ opacity: .65 }, { opacity: 1 }], { duration: 100, easing: 'ease-out' });
  }

  private scheduleWritingLeafClassSync(): void {
    if (this.writingLeafSyncTimer !== null) hostTimers().clearTimeout(this.writingLeafSyncTimer);
    this.writingLeafSyncTimer = hostTimers().setTimeout(() => {
      this.writingLeafSyncTimer = null;
      this.syncWritingLeafClasses();
    }, 60);
  }

  // During desktop restoration Sheets or Library can own focus before the
  // workspace reports a file. Only infer presentation from a mounted editor.
  // Never use this fallback to open, select, rename or modify a document.
  private displayedWorkbenchFile(): TFile | null {
    if (Platform.isMobile || Platform.isPhone || typeof document === 'undefined'
      || this.clearingRequest === this.navigationRequest || this.lock?.isLocked()) return null;
    const workspace = this.app.workspace;
    const focused = focusedLeaf(workspace);
    const visible: WorkspaceLeaf[] = [];
    workspace.iterateAllLeaves?.(leaf => {
      if (leaf.getRoot?.() !== workspace.rootSplit || this.isOdysseyAuxiliaryLeaf(leaf)) return;
      const el = leaf.view.containerEl;
      if (!el?.isConnected || this.isPopoutLeaf(leaf)) return;
      const pane = el.closest<HTMLElement>('.workspace-leaf');
      if (pane && !pane.hidden && pane.style.display !== 'none') visible.push(leaf);
    });
    const selected = focused && !this.isOdysseyAuxiliaryLeaf(focused)
      && focused.getRoot?.() === workspace.rootSplit ? focused : visible.length === 1 ? visible[0] : null;
    if (!selected || !visible.includes(selected)) return null;
    const file = (selected.view as { file?: TFile }).file;
    if (!(file instanceof TFile) || this.app.vault.getAbstractFileByPath(file.path) !== file) return null;
    return (selected.view instanceof MarkdownView && this.isOdysseyWritingFile(file))
      || (isNativeFile(file) && this.isOdysseyFile(file)) ? file : null;
  }

  private reviewRevision=0;

  syncWritingLeafClasses(): void {
    if (this.unloading) return;
    const activeFile = this.app.workspace.getActiveFile() ?? this.displayedWorkbenchFile();
    const preview = this.previewSource(activeFile);
    const mainDoc = this.mainDocument;
    const tabsSeen = new Set<HTMLElement>();
    const libraryTabs = new Set<HTMLElement>();
    const nativeFront = new Set<HTMLElement>();
    const visibleDocuments = new Set<HTMLElement>();
    let nativeWorkspace = false;
    const writingTabsByPath = new Map<string, HTMLElement>();
    const writingWindows = new Set<Document>();
    const visibleWritingPaths = new Set<string>();
    const emptyWorkbenchTabs = new Set<HTMLElement>();
    const dashboardOpen = (
      this.app.workspace.getLeavesOfType?.(VIEW_TYPE_WRITER_DASHBOARD) ?? []
    ).length > 0 && this.app.workspace.rightSplit.collapsed !== true;
    this.app.workspace.iterateAllLeaves((leaf) => {
      const tabs = leaf.view.containerEl.closest?.('.workspace-tabs') as HTMLElement | null | undefined;
      if (tabs) {
        tabsSeen.add(tabs);
        // On first enable onOpen may precede attachment to the desktop tab
        // group. Reconcile the real parent after layout and on moves.
        if (leaf.view instanceof WriterLibraryView) libraryTabs.add(tabs);
      }
      // Auxiliary views never host an editor. Keep their tab cleanup above,
      // but don't search a library of thousands of rows for editor controls.
      if (this.isOdysseyAuxiliaryLeaf(leaf)) return;
      const file = leaf.view instanceof MarkdownView ? leaf.view.file : null;
      const isWritingLeaf = file instanceof TFile && this.isOdysseyWritingFile(file);
      const owner = leaf.view.containerEl.ownerDocument;
      if (isWritingLeaf && owner?.body && owner !== mainDoc) writingWindows.add(owner);
      // Native views share navigation but need their full content height. The
      // sheet's negative content offset would bury their own toolbars.
      const nativeFile = (leaf.view as { file?: TFile }).file;
      const isPreview = Boolean(preview && nativeFile && nativeFile === activeFile);
      const isNativeDocumentLeaf = !isWritingLeaf
        && nativeFile instanceof TFile
        && isNativeFile(nativeFile)
        && this.isOdysseyPath(nativeFile.path);
      // A closed book leaves an empty leaf behind (Project exit). It keeps the
      // Ulysses window chrome — otherwise the whole top bar snapped back to
      // Obsidian's default buttons the moment a Project was closed.
      if (isWritingLeaf || isNativeDocumentLeaf || (iosPhoneInterface()
        && leaf.view.getViewType?.() === 'empty' && leaf.getRoot?.() === this.app.workspace.rootSplit
        && this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY).length > 0)) this.workbenchLeaves.add(leaf);
      else if (leaf.view.getViewType?.() !== 'empty') this.workbenchLeaves.delete(leaf);
      const isEmptyWorkbenchLeaf = this.workbenchLeaves.has(leaf) && !isWritingLeaf
        && !isNativeDocumentLeaf
        && leaf.view.getViewType?.() === 'empty'
        && leaf.getRoot?.() === this.app.workspace.rootSplit;
      if (isEmptyWorkbenchLeaf && tabs) emptyWorkbenchTabs.add(tabs);
      if (!isEmptyWorkbenchLeaf && Platform.isPhone) leaf.view.containerEl.querySelector?.('.ms-phone-empty')?.remove();
      const pane = leaf.view.containerEl.closest?.<HTMLElement>('.workspace-leaf');
      if (!Platform.isMobile && tabs && pane && !pane.hidden && pane.style?.display !== 'none') {
        if (isWritingLeaf || isNativeDocumentLeaf || isPreview || isEmptyWorkbenchLeaf) {
          if (owner === mainDoc && leaf.getRoot?.() === this.app.workspace.rootSplit) visibleDocuments.add(tabs);
        } else {
          nativeFront.add(tabs);
          if (owner === mainDoc && (leaf.getRoot?.() === this.app.workspace.rootSplit
            || leaf === focusedLeaf(this.app.workspace))) nativeWorkspace = true;
        }
      }
      if (nativeFile && (isWritingLeaf || isNativeDocumentLeaf || isPreview)
        && !pane?.hidden && pane?.style?.display !== 'none') {
        visibleWritingPaths.add(nativeFile.path);
        if (tabs) writingTabsByPath.set(nativeFile.path, tabs);
      }
      const frontmatter = file instanceof TFile
        ? this.app.metadataCache.getFileCache(file)?.frontmatter
        : undefined;
      const projectRoot = file instanceof TFile
        && typeof this.repository.findProjectRoot === 'function'
        ? this.repository.findProjectRoot(file)
        : null;
      const isArchivedProject = Boolean(
        projectRoot
        && typeof this.repository.isArchivedProjectRoot === 'function'
        && this.repository.isArchivedProjectRoot(projectRoot),
      );
      leaf.view.containerEl.toggleClass('ms-writing-leaf', !isNativeDocumentLeaf && (isWritingLeaf || isEmptyWorkbenchLeaf || isPreview));
      const back = leaf.view.containerEl.querySelector<HTMLElement>('.ms-return-to-sheet');
      if (isPreview && nativeFile && preview) {
        const header = leaf.view.containerEl.querySelector<HTMLElement>('.view-header');
        if (header && !back) {
          const button = header.createEl('button', {
            cls: 'ms-return-to-sheet',
            text: this.t('返回原文稿', 'Return to sheet'),
            attr: { type: 'button' },
          });
          button.addEventListener('click', () => void this.returnToSheet());
        }
      } else back?.remove();
      if (!Platform.isMobile) {
        const manage = !!this.settings.manuscriptLight && (isWritingLeaf || (isEmptyWorkbenchLeaf && this.visits.has(leaf)));
        syncSheetNavigation(leaf.view.containerEl, manage, manage && !!this.visitTarget(leaf, -1),
          manage && !!this.visitTarget(leaf, 1), (zh,en) => this.t(zh,en), step => void this.moveVisit(leaf, step));
        syncQuickSearchButton(leaf.view.containerEl, isWritingLeaf || isNativeDocumentLeaf || isEmptyWorkbenchLeaf,
          this.t('快速打开', 'Quick Open'), () => void this.quickSearch());
      }
      leaf.view.containerEl.toggleClass('ms-native-document-leaf', isNativeDocumentLeaf);
      leaf.view.containerEl.toggleClass('ms-native-info-visible', isNativeDocumentLeaf && dashboardOpen && activeFile === nativeFile);
      leaf.view.containerEl.toggleClass('ms-sheet-editor', isWritingLeaf);
      const host = leaf.view.containerEl;
      if (!isWritingLeaf || this.visibleProperties?.get(host) !== file) this.visibleProperties?.delete(host);
      host.toggleClass('ms-show-properties', !!this.visibleProperties?.has(host));
      leaf.view.containerEl.toggleClass('ms-material-sheet', frontmatter?.['writer-kind'] === 'material');
      leaf.view.containerEl.toggleClass('ms-archived-project', isArchivedProject);
      const editorContent = leaf.view.containerEl.querySelector<HTMLElement>('.cm-content');
      if (editorContent) this.syncArchiveReadOnly(editorContent, isArchivedProject);
      let tracker = leaf.view.containerEl.querySelector<HTMLElement>('.ms-writing-tracker');
      if (isWritingLeaf && !tracker) {
        tracker = leaf.view.containerEl.createEl('button', {
          cls: 'ms-writing-tracker',
          attr: {
            'aria-live': 'polite',
            'aria-haspopup': 'dialog',
            'aria-expanded': 'false',
            type: 'button',
          },
        });
        tracker.addEventListener('click', () => {
          this.toggleWritingStatsPopover(leaf, tracker!);
        });
      } else if (!isWritingLeaf) {
        tracker?.remove();
      }
      let goalIndicator = leaf.view.containerEl.querySelector<HTMLButtonElement>('.ms-writing-goal-indicator');
      if (isWritingLeaf && !goalIndicator) {
        goalIndicator = leaf.view.containerEl.createEl('button', {
          cls: 'ms-writing-goal-indicator',
          attr: {
            type: 'button',
            'aria-haspopup': 'dialog',
            'aria-expanded': 'false',
            hidden: '',
          },
        });
        // Obsidian extends real HTMLElements with createSpan. Keep this guard
        // because reused-leaf shims and lightweight host surfaces can expose a
        // button-shaped object without the extension during early mounting.
        if (typeof goalIndicator.createSpan === 'function') {
          goalIndicator.createSpan({
            cls: 'ms-writing-goal-indicator-ring',
            attr: { 'aria-hidden': 'true' },
          });
        }
        goalIndicator.addEventListener('click', () => {
          const words = Math.max(0, Number(goalIndicator?.dataset.words) || 0);
          const goal = Math.max(0, Number(goalIndicator?.dataset.goal) || 0);
          if (goal > 0) this.toggleWritingGoalPopover(leaf, goalIndicator!, words, goal);
        });
      } else if (!isWritingLeaf) {
        goalIndicator?.remove();
      }
      host.classList?.toggle('ms-goal-mounted', isWritingLeaf && !!goalIndicator);
      let exportToggle = leaf.view.containerEl.querySelector<HTMLButtonElement>('.ms-sheet-export-toggle');
      let findToggle = leaf.view.containerEl.querySelector<HTMLButtonElement>('.ms-sheet-find-toggle');
      let focusToggle = leaf.view.containerEl.querySelector<HTMLButtonElement>('.ms-hide-interface-toggle');
      let inspectorToggle = leaf.view.containerEl.querySelector<HTMLButtonElement>('.ms-dashboard-toggle');
      const viewActions = leaf.view.containerEl.querySelector<HTMLElement>('.view-actions');
      if (!Platform.isMobile && viewActions) {
        const view = this.settings.manuscriptLight && isWritingLeaf && !isArchivedProject && !isPreview
          && leaf.view instanceof MarkdownView ? leaf.view : null;
        syncFormatBar(viewActions, view, (zh, en) => this.t(zh, en), () => {
          const current = view?.file;
          if (!current || this.unloading || this.lock?.isLocked() || !this.isOdysseyWritingFile(current)) return false;
          const root = this.repository.findProjectRoot(current);
          return !root || !this.repository.isArchivedProjectRoot(root);
        });
      }
      if (isWritingLeaf && !exportToggle && viewActions) {
        exportToggle = viewActions.createEl('button', {
          // Keep the former class as a compatibility hook for older Ulixes
          // themes while exposing the control's real Ulysses semantics.
          cls: 'view-action clickable-icon ms-sheet-export-toggle ms-sheet-share-toggle',
          attr: {
            type: 'button',
            'aria-label': this.t('导出文稿', 'Export Sheet'),
          },
        });
        // Match Ulysses/macOS' system Share symbol: an upward arrow leaving a
        // square, rather than a generic node-sharing or upload glyph.
        // Ulysses uses the macOS share glyph (a square with an upward arrow).
        // Use Lucide's matching built-in icon so the control never falls back
        // to the one-dot placeholder produced by the retired custom SVG.
        setIcon(exportToggle, 'f7-square-arrow-up');
        exportToggle.addEventListener('click', () => {
          const current = leaf.view instanceof FileView ? leaf.view.file : null;
          if (current instanceof TFile) void this.exportWritingFile(current);
        });
        if (typeof viewActions.insertBefore === 'function') {
          viewActions.insertBefore(exportToggle, findToggle?.parentElement === viewActions ? findToggle
            : inspectorToggle?.parentElement === viewActions ? inspectorToggle : null);
        }
      } else if (!isWritingLeaf) {
        exportToggle?.remove();
      }
      // In the iOS native interface the editor header may not exist in
      // this document. Create Ulixes controls locally and move them into
      // our bar below. Never clone or replace an iOS navigation control.
      const controlsHost = viewActions ?? (iosPhoneInterface() ? leaf.view.containerEl : null);
      if (Platform.isMobile && !Platform.isPhone && isWritingLeaf && !findToggle && controlsHost) {
        findToggle = controlsHost.createEl('button', {
          cls: 'view-action clickable-icon ms-sheet-find-toggle',
          attr: {
            type: 'button',
            'aria-pressed': 'false',
            'aria-label': this.t('在文稿中查找', 'Find in Sheet'),
          },
        });
        setIcon(findToggle, 'f7-search');
        findToggle.addEventListener('click', () => this.openFindInSheet());
        if (viewActions && controlsHost === viewActions && typeof viewActions.insertBefore === 'function') {
          viewActions.insertBefore(findToggle, inspectorToggle?.parentElement === viewActions ? inspectorToggle : null);
        }
      } else if (Platform.isPhone || !Platform.isMobile || !isWritingLeaf) {
        findToggle?.remove();
        findToggle = null;
      }
      const findContainer = isWritingLeaf
        ? leaf.view.containerEl.querySelector<HTMLElement>('.document-search-container')
        : null;
      const findOpen = Boolean(findContainer && findContainer.offsetParent !== null);
      leaf.view.containerEl.toggleClass('ms-find-open', findOpen);
      if (findContainer) this.dressPhoneFindBar(findContainer);
      if (Platform.isMobile && isWritingLeaf && findToggle) {
        findToggle.setAttribute('aria-pressed', String(findOpen));
        findToggle.classList?.toggle('is-active', findOpen);
      }
      if (isWritingLeaf && !focusToggle && viewActions) {
        focusToggle = viewActions.createEl('button', {
          cls: 'view-action clickable-icon ms-hide-interface-toggle',
          attr: {
            type: 'button',
            'aria-pressed': String(this.focusMode),
            'aria-label': this.t('专注模式', 'Focus mode'),
          },
        });
        setIcon(focusToggle, 'f7-maximize-2');
        focusToggle.addEventListener('click', () => this.toggleFocusMode());
        if (typeof viewActions.insertBefore === 'function') {
          viewActions.insertBefore(focusToggle, inspectorToggle?.parentElement === viewActions ? inspectorToggle : null);
        }
      } else if (!isWritingLeaf) {
        focusToggle?.remove();
      }
      if (isWritingLeaf && focusToggle && !this.isPopoutLeaf(leaf)) this.syncFocusButton(focusToggle);
      if (isWritingLeaf && !inspectorToggle && controlsHost) {
        inspectorToggle = controlsHost.createEl('button', {
          cls: 'view-action clickable-icon ms-dashboard-toggle',
          attr: {
            type: 'button',
            'aria-pressed': String(dashboardOpen),
            'aria-label': this.t('显示操作面板', 'Show Dashboard'),
          },
        });
        if (Platform.isPhone) setIcon(inspectorToggle, 'f7-x-gauge');
        else setIcon(inspectorToggle, 'f7-panel-right');
        inspectorToggle.addEventListener('click', () => void this.toggleDashboard());
      } else if (!isWritingLeaf) {
        inspectorToggle?.remove();
      }
      if (isWritingLeaf && inspectorToggle) {
        if (inspectorToggle.getAttribute?.('aria-pressed') !== String(dashboardOpen)) {
          inspectorToggle.setAttribute('aria-pressed', String(dashboardOpen));
        }
        inspectorToggle.classList?.toggle('is-active', dashboardOpen);
      }
      if (isWritingLeaf) {
        this.syncControlLabel(exportToggle, this.t('导出文稿', 'Export Sheet'));
        this.syncControlLabel(findToggle, this.t('在文稿中查找', 'Find in Sheet'));
        this.syncControlLabel(focusToggle, this.t('专注模式', 'Focus mode'));
        this.syncControlLabel(inspectorToggle, this.t('显示操作面板', 'Show Dashboard'));
      }
      if (isWritingLeaf) this.mountPhoneEditorBar(leaf, inspectorToggle);
      /* A Canvas or a Base opens from the same library and fills the same
         screen, so it needs the same way out — but it is not a writing leaf and
         must not grow the writing bar. Only the back control is shared. */
      else {
        leaf.view.containerEl.querySelector('.ms-phone-editor-bar')?.remove();
        this.removeIosSheetNav(leaf.view.containerEl);
        this.restorePhoneMenu(leaf.view.containerEl);
        if (isNativeDocumentLeaf) this.dressPhoneBackControl(leaf);
        else this.restorePhoneBackControl(leaf.view.containerEl);
      }
      const id = sheetId(frontmatter?.[PROP_ID]);
      syncRestoreFooter(this.app,host,isWritingLeaf && !this.lock?.isLocked() ? id : null,
        (zh,en)=>this.t(zh,en),()=>this.scheduleWritingLeafClassSync());
      const review = host.querySelector<HTMLButtonElement>('.ms-review-edits');
      const parent = host;
      const status=id && this.history?.reviewStatus?.('id:'+id);
      const reviewing = !!(isWritingLeaf && file && id && parent && status && this.canUseHistory(file));
      host.toggleAttribute?.('data-ms-reviewing', reviewing);
      if (!reviewing) {
        review?.remove();
      } else if (!review || review.parentElement!==parent || review.dataset.sheet!==id
          || review.dataset.revision!==String(this.reviewRevision)) {
        review?.remove();
        const button=parent.createEl('button',{cls:'ms-review-edits',
          attr:{type:'button','aria-haspopup':'dialog'}});
        const saved=status==='saved';
        button.classList.toggle('ms-awaiting-history',saved);
        setIcon(button.createSpan({cls:'ms-review-icon',attr:{'aria-hidden':'true'}}),saved?'history':'circle-alert');
        const text=button.createSpan({cls:'ms-review-message'});
        button.dataset.sheet=id;
        button.dataset.revision=String(this.reviewRevision);
        text.createSpan({cls:'ms-review-title',text:saved?this.t('修改已保留','Edits saved'):this.t('同步冲突','Sync conflict')});
        const detail=text.createEl('small',{text:saved?this.t('尚未核对完两份文稿。','Still checking both drafts.'):this.t('已保留另一份修改。','A saved edit differs.')});
        const view=leaf.view;
        if (!saved && view instanceof MarkdownView && this.history.pendingOrigin) {
          const raw=view.getViewData();
          void this.history.pendingOrigin('id:'+id,raw).then(origin=>{
            if (!origin || this.unloading || this.lock?.isLocked() || !button.isConnected
              || view.file!==file || view.getViewData()!==raw) return;
            detail.textContent=this.t(origin+' 上另有修改。','Edits from '+origin+' differ.');
          }).catch(()=>{ /* Leave the non-specific comparison action available. */ });
        }
        button.createSpan({cls:'ms-review-action',text:saved?this.t('查看','Review'):this.t('处理冲突','Resolve')});
        parent.querySelector(':scope > .view-content')?.before(button);
        button.addEventListener('click',()=>{
          if (leaf.view instanceof MarkdownView && leaf.view.file) this.showSheetHistory(leaf.view.file,true);
        });
      }
    });
    const activeTabs = activeFile instanceof TFile
      ? writingTabsByPath.get(activeFile.path)
      : undefined;
    for (const doc of this.themedWindows) if (!writingWindows.has(doc)) this.clearWindowTheme(doc);
    for (const doc of writingWindows) {
      if (this.themedWindows.has(doc)) continue;
      this.themedWindows.add(doc);
      this.applyWindowTheme(doc);
    }
    const activeIsOdysseyDocument = activeFile instanceof TFile
      && visibleWritingPaths.has(activeFile.path)
      && (Boolean(preview) || (isLibraryDocument(activeFile) && this.isOdysseyFile(activeFile)));
    // A dashboard restored after file-open missed that notification. Repair
    // only an unbound panel, without refreshing live notes on every resize.
    if (!Platform.isMobile && activeIsOdysseyDocument && dashboardOpen && !this.unloading
      && !this.editorNavigationPending && !this.lock?.isLocked()
      && this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_DASHBOARD)
        .some(({view}) => view instanceof WriterDashboardView && !view.hasSource)) {
      void this.syncDashboardSource(activeFile);
    }
    // A closed book (empty leaf after Project exit) keeps the full document
    // chrome: without this the native tab strip reappeared over the blank page.
    const currentLeaf = this.app.workspace.getMostRecentLeaf?.(this.app.workspace.rootSplit);
    const emptyWorkbenchActive = !activeIsOdysseyDocument
      && !activeFile
      && emptyWorkbenchTabs.size > 0
      && (!currentLeaf || this.workbenchLeaves.has(currentLeaf));
    if (Platform.isPhone) this.dressPhoneEmptyLeaves();
    mainDoc.body.classList?.toggle('ms-native-workspace', nativeWorkspace);
    for (const tabs of tabsSeen) {
      if (!Platform.isMobile) tabs.classList?.toggle('ms-library-tabs', libraryTabs.has(tabs));
      tabs.classList?.toggle('ms-native-front', nativeFront.has(tabs));
      tabs.toggleClass('manuscript-studio-document-tabs', !nativeFront.has(tabs) && (
        visibleDocuments.has(tabs) || (activeIsOdysseyDocument && tabs === activeTabs)
        || (emptyWorkbenchActive && emptyWorkbenchTabs.has(tabs))));
    }
    this.mainDocument.body.toggleClass(
      'manuscript-studio-document-active',
      activeIsOdysseyDocument || emptyWorkbenchActive,
    );
  }

  private readonly inspectorVisits = new WeakMap<WriterDashboardView, {
    request: number; file: TFile; done: Promise<void>;
  }>();

  private async syncDashboardSource(preferredFile?: TFile | null): Promise<void> {
    // `file-open` can arrive before getActiveFile() reflects the new sheet.
    // Prefer the event payload so the Inspector never remains one sheet behind.
    const active = preferredFile === undefined
      ? this.app.workspace.getActiveFile() ?? this.displayedWorkbenchFile()
      : preferredFile;
    const source = active instanceof TFile && (this.isOdysseyWritingFile(active)
      || (isNativeFile(active) && this.isOdysseyFile(active))) ? active : this.previewSource(active ?? null);
    const leaves = this.app.workspace.getLeavesOfType?.(VIEW_TYPE_WRITER_DASHBOARD) ?? [];
    // The same visit can announce itself through file-open, active-leaf-change
    // and revealLeaf. Share its read even if it already completed. A later visit
    // or an explicit metadata refresh still reads fresh data.
    const request = this.navigationRequest;
    const visiting = source && source.path === this.explicitNavigationPath;
    const pending: Promise<void>[] = [];
    for (const { view } of leaves) {
      if (!(view instanceof WriterDashboardView)) continue;
      const previous = this.inspectorVisits.get(view);
      if (visiting && previous?.request === request && previous.file === source) {
        pending.push(previous.done);
        continue;
      }
      const done = view.setSource(source).catch(error => {
        // A failed auxiliary read cannot invalidate an opened manuscript.
        if (this.inspectorVisits.get(view)?.request === request) this.inspectorVisits.delete(view);
        console.warn('Ulixes Inspector', error);
      });
      if (visiting && source) this.inspectorVisits.set(view, { request, file: source, done });
      else this.inspectorVisits.delete(view);
      pending.push(done);
    }
    await Promise.all(pending);
  }

  private selectInCurrentCollection(file: TFile): boolean {
    if (Platform.isMobile && !Platform.isPhone) return false;
    const project = this.projectMode.getProjectRoot?.() ?? null;
    return this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY).some(
      leaf => leaf.view instanceof WriterLibraryView
        && (leaf.view.resumeDelayedEditor(file) || leaf.view.selectCollectionMember(file, project)),
    );
  }

  private async syncVisibleLibrarySelection(file: TFile): Promise<void> {
    // A row click owns the whole navigation. Obsidian keeps emitting events for
    // the sheet that is still in the editor until the new one is mounted, and
    // following that stale file moved the navigator back to the group it came
    // from — the bug where opening a sheet jumped back to the previous group.
    // Anything that is not the explicit destination is out of date by
    // definition, so drop it.
    if (!isLibraryDocument(file) || this.phoneBackgroundFile === file) return;
    if (this.explicitNavigationPath && this.explicitNavigationPath !== file.path) return;
    if (this.selectInCurrentCollection(file)) return;
    const projectRoot = this.repository.findProjectRoot(file);
    const activeProjectRoot = this.projectMode.getProjectRoot?.() ?? null;
    if (projectRoot && projectRoot === activeProjectRoot) {
      await this.followProjectFile(projectRoot, file);
      return;
    }
    if (!activeProjectRoot && this.isNotesLibraryPath(file.path)) {
      const follows: Promise<void>[] = [];
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)) {
        if (leaf.view instanceof WriterLibraryView) follows.push(leaf.view.followNote(file));
      }
      await Promise.all(follows);
    }
  }

  private async refreshDashboards(changedFile?: TFile): Promise<void> {
    const active = this.app.workspace.getActiveFile();
    if (changedFile && active?.path !== changedFile.path) return;
    const leaves = this.app.workspace.getLeavesOfType?.(VIEW_TYPE_WRITER_DASHBOARD) ?? [];
    for (const leaf of leaves) {
      if (leaf.view instanceof WriterDashboardView) await leaf.view.refresh();
    }
  }

  private isOdysseyWritingFile(file: TFile): boolean {
    return file.extension === 'md' && (
      isWithinPath(file.path, this.repository.rootPath)
      || this.isNotesLibraryPath(file.path)
    );
  }

  isNotesLibraryPath(path: string): boolean {
    // With sibling Notes and Projects roots the library Trash is a third
    // sibling. It owns Ulixes's editor chrome, but not history or pins.
    const trash = this.notesRepository?.trashPath;
    if (isWithinPath(path, this.settings.notesFolder) || (trash && isWithinPath(path, trash))) return true;
    return !!this.notesRepository.externalRootFor(path);
  }

  private isOdysseyFile(file: { path: string }): boolean {
    return this.isOdysseyPath(file.path);
  }

  private isOdysseyPath(path: string): boolean {
    return isWithinPath(path, this.repository.rootPath)
      || this.isNotesLibraryPath(path);
  }

  private async moveFolderPreferences(oldPath: string, newPath: string): Promise<void> {
    if (!this.moveFolderPreferencesInMemory(oldPath, newPath)) return;
    await this.saveSettings();
  }

  private updateGlobalExternalPath(oldPath: string, newPath?: string): boolean {
    const paths = new Set(this.settings.globalExternalFolders);
    if (!paths.delete(oldPath)) return false;
    if (newPath && this.notesRepository.listExternalRoots().some(root => root.path === newPath)) paths.add(newPath);
    this.settings.globalExternalFolders = [...paths];
    return true;
  }

  private moveFolderPreferencesInMemory(oldPath: string, newPath: string): boolean {
    let changed = this.updateGlobalExternalPath(oldPath,newPath);
    const nextAppearances = { ...this.settings.folderAppearances };
    for (const [path, appearance] of Object.entries(this.settings.folderAppearances)) {
      if (path !== oldPath && !isWithinPath(path, oldPath)) continue;
      const suffix = path === oldPath ? '' : path.slice(oldPath.length);
      delete nextAppearances[path];
      nextAppearances[`${newPath}${suffix}`] = appearance;
      changed = true;
    }
    // Archive entries are copied, not removed. Keeping the former path is what
    // makes a later move back, an offline Finder move, or a root reset
    // recoverable without asking the user to choose every icon again.
    const nextAppearanceArchive = { ...(this.settings.folderAppearanceArchive ?? {}) };
    const appearanceSources = {
      ...nextAppearanceArchive,
      ...this.settings.folderAppearances,
    };
    for (const [path, appearance] of Object.entries(appearanceSources)) {
      if (path !== oldPath && !isWithinPath(path, oldPath)) continue;
      const suffix = path === oldPath ? '' : path.slice(oldPath.length);
      const destination = `${newPath}${suffix}`;
      if (!Object.prototype.hasOwnProperty.call(nextAppearanceArchive, destination)) changed = true;
      nextAppearanceArchive[destination] = appearance;
    }
    const movePath = (path: string): string => {
      if (path !== oldPath && !isWithinPath(path, oldPath)) return path;
      return `${newPath}${path === oldPath ? '' : path.slice(oldPath.length)}`;
    };
    const nextOrders: Record<string, string[]> = {};
    for (const [key, paths] of Object.entries(this.settings.navigationOrders)) {
      const parentPath = key.startsWith('folder:') ? key.slice('folder:'.length) : null;
      const nextKey = parentPath === null ? key : `folder:${movePath(parentPath)}`;
      const nextPaths = paths.map(movePath);
      if (nextKey !== key || nextPaths.some((path, index) => path !== paths[index])) changed = true;
      nextOrders[nextKey] = [...new Set([...(nextOrders[nextKey] ?? []), ...nextPaths])];
    }
    const nextNotesSorts: Record<string, NotesSortPreference> = {};
    for (const [path, preference] of Object.entries(this.settings.notesSorts)) {
      const nextPath = movePath(path);
      if (nextPath !== path) changed = true;
      nextNotesSorts[nextPath] = preference;
    }
    const nextDocumentOrders: Record<string, string[]> = {};
    for (const [path, documentPaths] of Object.entries(this.settings.notesDocumentOrders)) {
      const nextPath = movePath(path);
      const nextDocumentPaths = documentPaths.map(movePath);
      if (nextPath !== path
        || nextDocumentPaths.some((documentPath, index) => documentPath !== documentPaths[index])) {
        changed = true;
      }
      nextDocumentOrders[nextPath] = [
        ...new Set([...(nextDocumentOrders[nextPath] ?? []), ...nextDocumentPaths]),
      ];
    }
    for (const [path, order] of Object.entries(this.settings.nativeDocumentOrders ?? {})) {
      const destination = movePath(path);
      if (destination === path) continue;
      delete this.settings.nativeDocumentOrders[path];
      this.settings.nativeDocumentOrders[destination] = order;
      changed = true;
    }
    for (const [path, origin] of Object.entries(this.settings.nativeTrashOrigins ?? {})) {
      if (typeof origin !== 'string') continue;
      const destination = movePath(path);
      const folder = movePath(origin);
      if (destination === path && folder === origin) continue;
      delete this.settings.nativeTrashOrigins[path];
      this.settings.nativeTrashOrigins[destination] = folder;
      changed = true;
    }
    if (!changed) return false;
    this.settings.folderAppearances = nextAppearances;
    this.settings.folderAppearanceArchive = nextAppearanceArchive;
    this.settings.navigationOrders = nextOrders;
    this.settings.notesSorts = nextNotesSorts;
    this.settings.notesDocumentOrders = nextDocumentOrders;
    return true;
  }

  private async removeFolderPreferences(path: string): Promise<void> {
    const nextAppearances = { ...this.settings.folderAppearances };
    let changed = this.updateGlobalExternalPath(path);
    for (const key of Object.keys(nextAppearances)) {
      if (key !== path && !isWithinPath(key, path)) continue;
      delete nextAppearances[key];
      changed = true;
    }
    const nextOrders: Record<string, string[]> = {};
    for (const [key, paths] of Object.entries(this.settings.navigationOrders)) {
      const parentPath = key.startsWith('folder:') ? key.slice('folder:'.length) : null;
      if (parentPath && (parentPath === path || isWithinPath(parentPath, path))) {
        changed = true;
        continue;
      }
      const kept = paths.filter((item) => item !== path && !isWithinPath(item, path));
      if (kept.length !== paths.length) changed = true;
      nextOrders[key] = kept;
    }
    const nextNotesSorts = Object.fromEntries(Object.entries(this.settings.notesSorts)
      .filter(([groupPath]) => {
        const keep = groupPath !== path && !isWithinPath(groupPath, path);
        if (!keep) changed = true;
        return keep;
      }));
    const nextDocumentOrders: Record<string, string[]> = {};
    for (const [groupPath, documentPaths] of Object.entries(this.settings.notesDocumentOrders)) {
      if (groupPath === path || isWithinPath(groupPath, path)) {
        changed = true;
        continue;
      }
      const kept = documentPaths.filter((item) => item !== path && !isWithinPath(item, path));
      if (kept.length !== documentPaths.length) changed = true;
      nextDocumentOrders[groupPath] = kept;
    }
    for (const key of Object.keys(this.settings.nativeDocumentOrders ?? {})) {
      if (!isWithinPath(key, path)) continue;
      delete this.settings.nativeDocumentOrders[key];
      changed = true;
    }
    for (const [key, origin] of Object.entries(this.settings.nativeTrashOrigins ?? {})) {
      if (!isWithinPath(key, path) && !(typeof origin === 'string' && isWithinPath(origin, path))) continue;
      delete this.settings.nativeTrashOrigins[key];
      changed = true;
    }
    if (!changed) return;
    this.settings.folderAppearances = nextAppearances;
    this.settings.navigationOrders = nextOrders;
    this.settings.notesSorts = nextNotesSorts;
    this.settings.notesDocumentOrders = nextDocumentOrders;
    await this.saveSettings();
  }

  async setWritingFileGoal(file: TFile): Promise<void> {
    if (this.isArchivedFile(file)) return;
    if (!this.isOdysseyWritingFile(file)) return;
    if (isWithinPath(file.path, this.repository.rootPath)) {
      const sheet = await this.repository.getSheet(file);
      if (sheet) await this.setSheetGoalFromUi(sheet);
      return;
    }
    if (!this.isNotesLibraryPath(file.path)) return;
    try {
      const note = await this.notesRepository.getNote(file);
      const goal = await promptForGoal(
        this.app,
        note.goalWords,
        this.t('文稿目标', 'Sheet goal'),
        (zh, en) => this.t(zh, en),
      );
      if (goal === null) return;
      await this.notesRepository.updateGoal(file, goal, note.goalWords);
      await this.updateStatusBar();
      await this.refreshLibraryViews(undefined, file.path);
    } catch (error) {
      new Notice(userMessage(error, this.t.bind(this)));
    }
  }

  private readonly themedWindows = new Set<Document>();

  private applyAppearanceClass(): void {
    this.applyWindowTheme(this.mainDocument);
    for (const doc of this.themedWindows) this.applyWindowTheme(doc);
  }

  private clearWindowTheme(doc: Document): void {
    if (!this.themedWindows.delete(doc) || !doc.body) return;
    removeWritingTheme(doc.body);
  }

  private applyWindowTheme(doc: Document): void {
    applyWritingTheme(doc.body, this.settings);
  }

  private libraryPathsReady(report: (message: string) => void = message => { new Notice(message); }): boolean {
    const { notesFolder, rootFolder, migratedLibraryAt } = this.settings;
    if (!safeRoots(this.settings) || this.externalSettingsPending) {
      report(this.t('请检查笔记、项目及废纸篓的位置和同步状态。未创建或移动文件。',
        'Check Notes, Projects, Trash and sync status. No files were created or moved.'));
      return false;
    }
    const exists = (path: string) => !!this.app.vault.getAbstractFileByPath(path);
    const current = notesFolder === DEFAULT_NOTES_FOLDER && rootFolder === DEFAULT_PROJECTS_FOLDER;
    const legacy = notesFolder === 'Ulysses/Notes' && rootFolder === 'Ulysses/Projects';
    if ((current && this.missingLibrarySettings && exists('Ulysses/Notes') && exists('Ulysses/Projects'))
      || (current && migratedLibraryAt && (!exists(notesFolder) || !exists(rootFolder)))
      || (legacy && exists('Ulixes') && (!exists(notesFolder) || !exists(rootFolder)))) {
      report(this.t('找不到完整的文库。请检查文件夹位置，等同步完成后再试。',
        'Some library folders are missing. Check their locations and wait for sync to finish, then try again.'));
      return false;
    }
    return true;
  }

  // Decide before creating the default folders. Even an empty existing root
  // could be the first part of a library arriving from another device.
  // Per device and vault. Synchronized plugin settings can predate first use here.
  private pendingFirstEntry?: {firstLibrary:boolean};
  private entryReady = false;
  private clearNativeGuide?: () => void;
  private nativeAdviceShown = false;
  private seenHere(suffix:string): boolean {
    try { return this.app.loadLocalStorage(localKey(suffix)) === true; }
    catch { return false; }
  }
  private rememberHere(suffix:string): void {
    try { this.app.saveLocalStorage(localKey(suffix), true); } catch { /* Retry next launch. */ }
  }

  // Only cache within this visit. The old persistent flag made a previous
  // Default check suppress every later community theme in the same vault.
  private guidedTheme?: string;
  private themeChecked = false;
  private themeCheck?: Promise<void>;
  private clearThemeGuide?: () => void;

  private stopThemeGuide(): void {
    this.themeChecked = false;
    this.themeCheck = undefined;
    this.clearThemeGuide?.();
    this.clearThemeGuide = undefined;
  }

  private stopSetupGuides(): void {
    this.stopThemeGuide();
    this.clearNativeGuide?.();
    this.clearNativeGuide = undefined;
    this.nativeAdviceShown = false;
  }

  // A CSS notification can also mean an editor colour or snippet changed.
  // Invalidate only. Do not open Settings or read a file on every notification.
  private onHostStyleChange(): void {
    this.themeChecked = false;
  }

  recheckEntryTheme(): void {
    this.themeChecked = false;
    this.showNativeAdvice();
  }

  private checkEntryTheme(afterSwitch = false): void {
    if (this.themeChecked || this.themeCheck || !this.seenHere('library-opened')) return;
    const epoch = this.lockEpoch;
    const host = settingsHost(this.app);
    const wasOpen = host?.isOpen;
    const priorPage = host?.activeTab;
    // Do not redirect someone browsing other settings, including Appearance.
    if (wasOpen && !afterSwitch && priorPage?.id !== this.manifest.id) return;
    const cancelled = () => epoch !== this.lockEpoch || this.unloading || !!this.lock?.isLocked()
      || this.mainDocument.hidden || !!this.migrationModal;
    this.themeChecked = true;
    const pending = communityThemeName(this.app).then(name => {
      if (this.themeCheck !== pending) return;
      this.themeCheck = undefined;
      if (cancelled() || (this.nativeAdviceShown && !afterSwitch)) return;
      if (wasOpen !== host?.isOpen || priorPage !== host?.activeTab) return;
      // The theme may have changed while iCloud was resolving appearance.json.
      if (!this.themeChecked) return this.checkEntryTheme(afterSwitch);
      if (name === undefined) return;
      if (!name) {
        this.guidedTheme = undefined;
        this.stopThemeGuide();
        this.themeChecked = true;
        return;
      }
      if (name === this.guidedTheme) return;
      if (afterSwitch && (host?.isOpen === false ||
        (priorPage && priorPage.id !== 'interface' && priorPage.id !== 'appearance'))) return;
      this.clearThemeGuide?.();
      this.clearThemeGuide = guideDefaultTheme(this.app, name, (zh,en) => this.t(zh,en),
        cancelled, () => {this.guidedTheme = name;}, () => {this.guidedTheme = undefined;});
    });
    this.themeCheck = pending;
  }

  // Check the actual interface on this launch. An earlier acknowledgement
  // cannot tell us whether the user subsequently switched it back on.
  private showNativeAdvice(): void {
    if (!this.entryReady || this.unloading || this.lock?.isLocked()
      || this.migrationModal || this.mainDocument.hidden || !this.seenHere('library-opened')) return;
    if (!Platform.isPhone || !Platform.isIosApp) return this.checkEntryTheme();
    const chrome = (this.app as typeof this.app & {nativeChrome?: {isShown?(): boolean}}).nativeChrome;
    const native = chrome?.isShown?.() ?? (this.mainDocument.body.classList.contains('has-native-chrome')
      || nativePhoneUI(this.mainDocument)
      || this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY).some(leaf => {
        const doc = leaf.view?.containerEl?.ownerDocument;
        return doc && doc !== this.mainDocument && nativePhoneUI(doc);
      }));
    if (!native) {
      const afterSwitch = this.nativeAdviceShown;
      this.nativeAdviceShown = false;
      this.clearNativeGuide?.();
      this.clearNativeGuide = undefined;
      return this.checkEntryTheme(afterSwitch);
    }
    if (this.nativeAdviceShown) return;
    this.stopThemeGuide();
    this.nativeAdviceShown = true;
    this.releaseRestoredEditor?.();
    this.returnToPhoneLibrary = this.phoneRestoredPath !== undefined ||
      this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY).some(leaf =>
        this.app.workspace.leftSplit?.collapsed === false &&
        !!leaf.view?.containerEl?.closest?.('.workspace-drawer-active-tab-container'));
    this.clearNativeGuide = guideNativeInterface(this.app, (zh, en) => this.t(zh, en),
      () => this.unloading || this.mainDocument.hidden || !!this.lock?.isLocked(),
      () => this.checkEntryTheme(true));
  }

  private offerLibraryEntry(firstLibrary:boolean): void {
    const owner = this.mainDocument;
    const empty = createFragment();
    const fragment = empty.ownerDocument === owner ? empty : owner.importNode(empty, false);
    fragment.createDiv({text:this.t('Ulixes 已启用。', 'Ulixes is enabled.')});
    const button = fragment.createEl('button',{text:this.t('打开 Ulixes','Open Ulixes'),attr:{type:'button'}});
    const notice = new Notice(fragment,0);
    this.register(()=>notice.hide());
    button.addEventListener('click',event=>{
      event.stopPropagation();
      if (this.unloading || this.lock?.isLocked() || button.disabled) return;
      button.disabled = true;
      void this.activateLibrary().then(()=>{
        if (this.unloading || this.lock?.isLocked()) return;
        if (!this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY).length) {
          button.disabled=false;
          button.textContent=this.t('重试打开文库','Retry opening library');
          return;
        }
        this.rememberHere('library-opened');
        notice.hide();
        if (firstLibrary) this.offerFirstImport();
        this.showNativeAdvice();
      }).catch(()=>{ button.disabled=false;button.textContent=this.t('重试打开文库','Retry opening library'); });
    });
  }

  // Obsidian removes custom views on disable, but leaves the Markdown editor
  // alive. Rebuild only the missing views, never run the manual reset here:
  // that command may close other unpinned panes.
  private async resumeDesktopLibrary(): Promise<void> {
    if (Platform.isMobile || Platform.isPhone || !Platform.isDesktopApp || this.focusMode) return;
    const ws = this.app.workspace;
    const library = ws.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)[0];
    const list = ws.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST)[0];
    if (library && list) return;
    let editor = focusedLeaf(ws);
    const file = ws.getActiveFile();
    if (!editor || this.isPopoutLeaf(editor)) return;
    if (editor.view.containerEl.closest('.mod-left-split, .mod-right-split')) {
      // Removing the focused library can move focus to Bookmarks. Restore
      // only when the central editor still displays the active Ulixes file.
      const recent = ws.getMostRecentLeaf?.(ws.rootSplit);
      if (!file || !recent || this.isPopoutLeaf(recent)
          || recent.view.containerEl.closest('.mod-left-split, .mod-right-split')) return;
      editor = recent;
    }
    if (file) {
      if (!(editor.view instanceof MarkdownView) || editor.view.file !== file
          || file.name === PROJECT_FILE || !this.isOdysseyWritingFile(file)) return;
    } else if (editor.view.getViewType() !== 'empty') return;
    const leftClosed = ws.leftSplit.collapsed;
    const inspectorWasOpen = !library && !ws.rightSplit.collapsed && !ws.getLeavesOfType(VIEW_TYPE_WRITER_DASHBOARD).length;
    const intent = this.inspectorIntent;
    this.inspectorInitialized = true;
    try {
      if (library) await this.repairSheetList();
      else await this.activateLibrary();
      if (this.unloading || this.lock?.isLocked()) return;
      if (leftClosed && !ws.leftSplit.collapsed) ws.leftSplit.collapse();
      if (inspectorWasOpen && intent === this.inspectorIntent && !ws.rightSplit.collapsed
          && !ws.getLeavesOfType(VIEW_TYPE_WRITER_DASHBOARD).length) await this.toggleDashboard();
      if (this.unloading || this.lock?.isLocked()) return;
      const active = focusedLeaf(ws);
      if (active && this.isOdysseyAuxiliaryLeaf(active) && editor.view.containerEl.isConnected) {
        ws.setActiveLeaf(editor, { focus: false });
      }
    } catch {
      if (!this.unloading && !this.lock?.isLocked()) this.offerLibraryEntry(false);
    }
  }

  async finishFirstEntry(): Promise<void> {
    const entry=this.pendingFirstEntry;
    if (this.unloading || this.lock?.isLocked()) return;
    if (!entry) { this.showNativeAdvice(); return; }
    this.pendingFirstEntry=undefined;
    const {firstLibrary}=entry;
    const ws=this.app.workspace;
    let offered=false;
    // A saved navigator can be a deferred background tab. Its presence
    // does not mean the editor or the inspector has actually been restored.
    const desktop = Platform.isDesktopApp && !Platform.isMobile && !Platform.isPhone;
    const resume = desktop && !firstLibrary && !this.focusMode && this.restoreDesktopWriting
      && !this.editorNavigationPending && !ws.leftSplit?.collapsed
      && (ws.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY).length > 0
        || ws.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST).length > 0);
    const central = resume ? this.preferredWritingLeaf() : null;
    if (central && (central.view.getViewType() === 'markdown' || central.view.getViewType() === 'empty')
      && !this.isPopoutLeaf(central)) {
      try {
        await this.activateLibrary();
        if (this.unloading || this.lock?.isLocked()) {this.pendingFirstEntry=entry;return;}
        this.rememberHere('library-opened');
      } catch { if (!this.unloading && !this.lock?.isLocked()) this.offerLibraryEntry(false); }
    } else if (this.seenHere('library-opened')) {
      await this.resumeDesktopLibrary();
      if (this.unloading || this.lock?.isLocked()) {this.pendingFirstEntry=entry;return;}
    } else {
      const active=focusedLeaf(ws)?.view.getViewType();
      const ready=ws.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY).length>0;
      const empty=!ws.getActiveFile() && (!active || active==='empty');
      try {
        if (empty && (!ready || !Platform.isPhone)) {
          const home=await this.activateProjectNavigator();
          if (this.unloading || this.lock?.isLocked()) {this.pendingFirstEntry=entry;return;}
          if (!home) offered=true;
          else if (Platform.isPhone) await home.showHome();
          else await home.showNotes(undefined,true);
        } else if (!ready) offered=true;
      } catch { offered=true; }
      if (this.unloading || this.lock?.isLocked()) {this.pendingFirstEntry=entry;return;}
      if (offered) this.offerLibraryEntry(firstLibrary);
      else this.rememberHere('library-opened');
    }
    this.entryReady=true;
    if (firstLibrary && !offered) this.offerFirstImport();
    this.showNativeAdvice();
  }

  private isNewLibrary(): boolean {
    return this.newInstallation && this.settings.notesFolder === DEFAULT_NOTES_FOLDER
      && this.settings.rootFolder === DEFAULT_PROJECTS_FOLDER
      && !this.app.vault.getAbstractFileByPath('Ulixes')
      && !this.app.vault.getAbstractFileByPath('Ulysses');
  }

  private offerFirstImport(): void {
    if (this.unloading || this.lock?.isLocked() || this.migrationModal || this.migrationRun || this.migrationScan
      || !this.newInstallation || this.settings.rootFolder !== DEFAULT_PROJECTS_FOLDER
      || this.settings.notesFolder !== DEFAULT_NOTES_FOLDER || this.app.vault.getAbstractFileByPath('Ulysses')) return;
    // Recheck after startup. A group, a native file or a late attachment also
    // counts as content. Only inspect the newly created folders, never sheets.
    const emptyExcept = (path: string, children: string[] = []) => {
      const folder = this.app.vault.getAbstractFileByPath(path);
      return folder instanceof TFolder && folder.children.length === children.length
        && folder.children.every(child => children.includes(child.path));
    };
    const inbox = joinPath(DEFAULT_NOTES_FOLDER, 'Inbox');
    const trash = this.notesRepository.trashPath;
    if (!emptyExcept('Ulixes', [DEFAULT_NOTES_FOLDER, DEFAULT_PROJECTS_FOLDER, trash])
      || !emptyExcept(DEFAULT_NOTES_FOLDER, [inbox]) || !emptyExcept(inbox)
      || !emptyExcept(DEFAULT_PROJECTS_FOLDER) || !emptyExcept(trash)) return;
    const key = localKey('import-offered');
    try {
      if (this.app.loadLocalStorage(key)) return;
      this.app.saveLocalStorage(key, true);
    } catch { return; }
    this.openMigration(undefined, true);
  }

  private async initializeLibraryFolders(): Promise<boolean> {
    if (!this.libraryPathsReady()) return false;
    // Never adopt or move pre-existing Writing, Projects or Trash folders.
    if (this.unloading) return false;
    try {
      await this.repository.ensureRoot();
      if (this.unloading) return false;
      await this.repository.ensureFolder(this.settings.notesFolder);
      if (this.unloading) return false;
      await this.repository.ensureFolder(joinPath(this.settings.notesFolder, 'Inbox'));
      if (this.unloading) return false;
      await this.repository.ensureFolder(this.notesRepository.trashPath);
      await this.observeTrash();
      if (this.restoreMovedFolderAppearances()) await this.saveSettings();
      return !this.unloading;
    } catch (error) {
      new Notice(this.t(
        `无法打开笔记和项目：${userMessage(error, this.t.bind(this))}`,
        `Ulixes could not prepare Notes / Projects: ${userMessage(error, this.t.bind(this))}`,
      ));
      return false;
    }
  }

  private findMovedFolderAppearance(path: string): FolderAppearance | null {
    const targetRelativePath = libraryRelativePath(path);
    if (targetRelativePath) {
      const exactRelativeMatches = Object.entries(this.settings.folderAppearanceArchive ?? {})
        .filter(([archivedPath]) => (
          archivedPath !== path
          && libraryRelativePath(archivedPath) === targetRelativePath
        ));
      if (exactRelativeMatches.length === 1) {
        const appearance = exactRelativeMatches[0]![1];
        return {
          icon: appearance.icon ?? null,
          color: appearance.color ?? null,
        };
      }
    }

    const target = pathSegments(path);
    let bestScore = 0;
    let best: FolderAppearance | null = null;
    let tied = false;
    for (const [archivedPath, appearance] of Object.entries(this.settings.folderAppearanceArchive ?? {})) {
      if (archivedPath === path) continue;
      const score = commonPathSuffix(target, pathSegments(archivedPath));
      if (score < 1) continue;
      if (score > bestScore) {
        bestScore = score;
        best = { icon: appearance.icon ?? null, color: appearance.color ?? null };
        tied = false;
      } else if (score === bestScore) {
        tied = true;
      }
    }
    if (!best || tied) return null;
    /* Two segments or more, or nothing. A one-segment match only says some
       archived folder ended with this name, and uniqueness does not make it
       the SAME folder: archive entries are never deleted, so a stale
       `Projects/My Book/Research` would hand its icon to a brand new
       `Notes/Research`, and write it into the archive as well.

       This used to be gated on a hard-coded list of folder names taken from
       one library — a real safety property implemented badly, since nobody
       else's folders were in the list and it shipped in the bundle. The
       property is what mattered; it is now stated directly. */
    return bestScore >= 2 ? best : null;
  }

  private restoreMovedFolderAppearances(): boolean {
    const archive = Object.keys(this.settings.folderAppearanceArchive ?? {});
    if (!archive.length) return false;
    // Both relative-path and suffix matches require the same folded final
    // segment. Only those names can acquire an icon, including indirect matches
    // from a folder just restored in this pass.
    const leaf = (path: string) => pathSegments(path).pop()?.toLocaleLowerCase('en-US');
    const names = new Set(archive.map(leaf));
    const candidates = new Set<TFolder>();
    const seen = new Set<string>();
    let ambiguous = false;
    const roots = [this.settings.rootFolder, this.settings.notesFolder];
    for (const file of libraryEntries(this.app.vault, roots, undefined, 'folders')) {
      if (!(file instanceof TFolder) || Object.prototype.hasOwnProperty.call(this.settings.folderAppearances, file.path)) continue;
      const name = leaf(file.path);
      if (!name || !names.has(name) || !roots.some(root => isWithinPath(file.path, root))) continue;
      if (seen.has(name)) ambiguous = true;
      seen.add(name);
      candidates.add(file);
    }

    // Restoring an icon adds it to the archive immediately. Two candidates
    // with the same leaf can break a tie, so keep the host's order then.
    const ordered = ambiguous ? this.app.vault.getAllFolders().filter(file => candidates.has(file)) : candidates;
    let changed = false;
    for (const file of ordered) {
      const appearance = this.findMovedFolderAppearance(file.path);
      if (!appearance) continue;
      this.settings.folderAppearances[file.path] = appearance;
      this.settings.folderAppearanceArchive[file.path] = appearance;
      changed = true;
    }
    return changed;
  }

  private async applyBackupGroupAppearances(
    appearances: BackupGroupAppearance[],
    projectRoots: Map<string, string>,
  ): Promise<void> {
    let changed = false;
    for (const appearance of appearances) {
      const projectRoot = appearance.projectName
        ? projectRoots.get(appearance.projectName)
        : undefined;
      const groupPath = appearance.scope === 'notes'
        ? normalizeBackupNotesGroup(appearance.groupPath)
        : appearance.groupPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      let destinationPath: string;
      if (appearance.scope === 'project') {
        if (!projectRoot) continue;
        destinationPath = groupPath ? joinPath(projectRoot, groupPath) : projectRoot;
      } else if (isBackupTrashGroup(appearance.groupPath)) {
        const trashGroup = normalizeBackupTrashGroup(appearance.groupPath);
        destinationPath = trashGroup
          ? joinPath(this.notesRepository.trashPath, trashGroup)
          : this.notesRepository.trashPath;
      } else if (!groupPath && appearance.ulyssesIconName.toLocaleLowerCase('en-US') === 'inbox') {
        destinationPath = joinPath(this.settings.notesFolder, 'Inbox');
      } else {
        destinationPath = groupPath
          ? joinPath(this.settings.notesFolder, groupPath)
          : this.settings.notesFolder;
      }
      const folder = this.app.vault.getAbstractFileByPath(destinationPath);
      if (!(folder instanceof TFolder)) continue;
      if (Object.prototype.hasOwnProperty.call(this.settings.folderAppearances, destinationPath)) continue;
      const icon = ulyssesIconToLucide(appearance.ulyssesIconName, appearance.scope === 'project' && !groupPath);
      const value: FolderAppearance = { icon, color: null };
      this.settings.folderAppearances[destinationPath] = value;
      this.settings.folderAppearanceArchive[destinationPath] = value;
      changed = true;
      void this.notebookNavigator.setFolderAppearance(folder, value).catch(() => undefined);
    }
    if (changed) await this.saveSettings();
  }

  private async bindNotebookNavigator(): Promise<void> {
    if (this.notebookNavigatorReady) return;
    if (this.notebookNavigatorInit) return this.notebookNavigatorInit;
    const operation = this.initializeNotebookNavigator().finally(() => {
      if (this.notebookNavigatorInit === operation) this.notebookNavigatorInit = null;
    });
    this.notebookNavigatorInit = operation;
    return operation;
  }

  private async initializeNotebookNavigator(): Promise<void> {
    if (!await this.notebookNavigator.bind()) return;
    const settingsChanged = this.absorbNotebookNavigatorAppearances();
    const projects = await this.repository.listProjects();
    let upgradeFailed = false;
    let decorationFailed = false;
    for (const project of projects) {
      try {
        await this.repository.ensurePortableProjectOrders(project.rootPath);
      } catch (error) {
        upgradeFailed = true;
        new Notice(this.t(
          `项目排序升级失败：${userMessage(error, this.t.bind(this))}`,
          `Project ordering upgrade failed: ${userMessage(error, this.t.bind(this))}`,
        ));
      }
      if (!await this.notebookNavigator.decorateProject(project.rootPath)) decorationFailed = true;
    }
    if (settingsChanged) await this.saveSettings();
    this.notebookNavigatorReady = !upgradeFailed && !decorationFailed;
  }

  /**
   * Notebook Navigator used to be the only owner of folder icons. Copy any
   * surviving metadata into Ulixes's own settings once the bridge becomes
   * available, so disabling Notebook Navigator or upgrading Ulixes cannot
   * make the user's choices disappear again.
   */
  private absorbNotebookNavigatorAppearances(): boolean {
    const vault = this.app?.vault;
    if (!vault) return false;

    let changed = false;
    for (const file of libraryEntries(vault, [this.settings.rootFolder, this.settings.notesFolder])) {
      if (!(file instanceof TFolder)) continue;
      if (!isWithinPath(file.path, this.settings.rootFolder)
        && !isWithinPath(file.path, this.settings.notesFolder)) continue;
      if (Object.prototype.hasOwnProperty.call(this.settings.folderAppearances, file.path)) continue;
      const appearance = this.notebookNavigator.getFolderAppearance(file);
      if (!appearance.icon && !appearance.color) continue;
      const recovered = {
        icon: appearance.icon ?? null,
        color: appearance.color ?? null,
      };
      this.settings.folderAppearances[file.path] = recovered;
      this.settings.folderAppearanceArchive[file.path] = recovered;
      changed = true;
    }
    return changed;
  }

  private queueFileFollow(file: TFile, sequence: number): void {
    const operation = this.fileFollowQueue
      .catch(() => undefined)
      .then(async () => {
        if (sequence !== this.fileFollowSequence || this.projectMode.isActive()) return;
        await this.notebookNavigator.reveal(file);
      });
    this.fileFollowQueue = operation;
  }

  private toggleWritingStatsPopover(leaf: WorkspaceLeaf, tracker: HTMLElement): void {
    const view = leaf.view;
    if (!(view instanceof MarkdownView) || !(view.file instanceof TFile)) return;
    this.closeWritingGoalPopover();
    const mounted = this.writingStatsPopover;
    const sameLeaf = mounted?.element.parentElement === view.containerEl;
    mounted?.close();
    if (sameLeaf) return;

    const stats = writingStatistics(stripFrontmatter(view.getViewData()));
    const owner = view.containerEl.ownerDocument ?? this.mainDocument;
    const popover = view.containerEl.createDiv({
      cls: 'ms-writing-stats-popover',
      attr: {
        role: 'dialog',
        'aria-label': this.t('写作统计', 'Writing statistics'),
      },
    });
    const addMetric = (container: HTMLElement, label: string, value: string): void => {
      const row = container.createDiv({ cls: 'ms-writing-stats-metric' });
      row.createSpan({ text: label });
      row.createEl('strong', { text: value });
    };
    const counter = popover.createEl('section', {
      cls: 'ms-writing-stats-section',
      attr: { 'aria-label': this.t('统计', 'Counter') },
    });
    addMetric(counter, this.t('字符', 'Characters'), formatCount(stats.characters));
    addMetric(counter, this.t('不含空格', 'Without Spaces'), formatCount(stats.charactersWithoutSpaces));
    addMetric(counter, this.t('字数', 'Words'), formatCount(stats.words));
    addMetric(counter, this.t('句子', 'Sentences'), formatCount(stats.sentences));
    addMetric(
      counter,
      this.t('每句字数', 'Words/Sentence'),
      stats.sentences > 0 ? formatStatisticDecimal(stats.words / stats.sentences) : '0',
    );
    addMetric(counter, this.t('段落', 'Paragraphs'), formatCount(stats.paragraphs));
    addMetric(counter, this.t('行数', 'Lines'), formatCount(stats.lines));
    addMetric(counter, this.t('页数', 'Pages'), formatStatisticDecimal(stats.pages));

    const reading = popover.createEl('section', {
      cls: 'ms-writing-stats-section',
      attr: { 'aria-label': this.t('阅读时间', 'Reading Time') },
    });
    const duration = (seconds: number): string => formatReadingDuration(
      seconds,
      (zh, en) => this.t(zh, en),
    );
    addMetric(reading, this.t('慢速', 'Slow'), duration(stats.slowSeconds));
    addMetric(reading, this.t('平均', 'Average'), duration(stats.averageSeconds));
    addMetric(reading, this.t('快速', 'Fast'), duration(stats.fastSeconds));
    addMetric(reading, this.t('朗读', 'Aloud'), duration(stats.aloudSeconds));

    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (domType(target, Node) && (popover.contains(target) || tracker.contains(target))) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
    };
    const close = (): void => {
      if (this.writingStatsPopover?.element !== popover) return;
      this.writingStatsPopover = null;
      tracker.setAttribute('aria-expanded', 'false');
      owner.removeEventListener('pointerdown', onPointerDown, true);
      owner.removeEventListener('keydown', onKeyDown, true);
      popover.remove();
    };
    this.writingStatsPopover = { element: popover, close };
    tracker.setAttribute('aria-expanded', 'true');
    owner.addEventListener('pointerdown', onPointerDown, true);
    owner.addEventListener('keydown', onKeyDown, true);
  }

  private closeWritingStatsPopover(): void {
    this.writingStatsPopover?.close();
  }

  private toggleWritingGoalPopover(
    leaf: WorkspaceLeaf,
    indicator: HTMLElement,
    words: number,
    goal: number,
  ): void {
    const view = leaf.view;
    if (!(view instanceof MarkdownView) || !(view.file instanceof TFile) || goal <= 0) return;
    const source = view.file;
    const mounted = this.writingGoalPopover;
    const sameLeaf = mounted?.element.parentElement === view.containerEl;
    mounted?.close();
    if (sameLeaf) return;
    this.closeWritingStatsPopover();

    const percent = Math.min(100, Math.round((words / goal) * 100));
    const owner = view.containerEl.ownerDocument ?? this.mainDocument;
    const popover = view.containerEl.createDiv({
      cls: 'ms-writing-goal-popover',
      attr: {
        role: 'dialog',
        'aria-label': this.t('写作目标进度', 'Writing goal progress'),
      },
    });
    const ring = popover.createDiv({
      cls: 'ms-writing-goal-ring',
      attr: { style: `--ms-goal-progress:${percent}%` },
    });
    const ringCopy = ring.createDiv({ cls: 'ms-writing-goal-ring-copy' });
    ringCopy.createSpan({ text: this.t('已完成', 'Already') });
    ringCopy.createEl('strong', { text: formatCount(words) });
    ringCopy.createSpan({ text: this.t('字', 'words') });
    const target = popover.createDiv({ cls: 'ms-writing-goal-target' });
    target.createSpan({ text: this.t('目标至少', 'of at least') });
    target.createEl('strong', { text: formatCount(goal) });
    target.createSpan({ text: this.t(' 字', ' words') });
    const edit = popover.createEl('button', {
      text: this.t('编辑目标…', 'Edit Goal…'),
      cls: 'ms-writing-goal-edit',
      attr: { type: 'button' },
    });
    edit.addEventListener('click', () => {
      close();
      if (!this.unloading && leaf.view === view && view.file === source) void this.setWritingFileGoal(source);
    });

    const onPointerDown = (event: PointerEvent): void => {
      const targetElement = event.target;
      if (domType(targetElement, Node)
        && (popover.contains(targetElement) || indicator.contains(targetElement))) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
    };
    const close = (): void => {
      if (this.writingGoalPopover?.element !== popover) return;
      this.writingGoalPopover = null;
      indicator.setAttribute('aria-expanded', 'false');
      owner.removeEventListener('pointerdown', onPointerDown, true);
      owner.removeEventListener('keydown', onKeyDown, true);
      popover.remove();
    };
    this.writingGoalPopover = { element: popover, close };
    indicator.setAttribute('aria-expanded', 'true');
    owner.addEventListener('pointerdown', onPointerDown, true);
    owner.addEventListener('keydown', onKeyDown, true);
  }

  private closeWritingGoalPopover(): void {
    this.writingGoalPopover?.close();
  }

  private async updateStatusBar(editorContent?: string, expectedFile?: TFile): Promise<void> {
    const token = ++this.statusUpdateToken;
    const file = expectedFile ?? this.app.workspace.getActiveFile();
    if (!(file instanceof TFile)) {
      this.hideWritingTrackers();
      return;
    }
    let words: number;
    let goal: number;
    if (editorContent !== undefined) {
      if (file.name === PROJECT_FILE || !this.isOdysseyWritingFile(file)) {
        this.hideWritingTrackers();
        return;
      }
      // The live counter does not need an excerpt, a display title, keywords
      // or a second copy of the body. Keep the repository's goal precedence.
      let properties;
      try { properties = propertiesOf(editorContent); }
      catch { /* The header may be incomplete during typing. */ }
      properties ??= this.app.metadataCache.getFileCache(file)?.frontmatter;
      goal = clampGoal(properties?.[PROP_GOAL]);
      words = countWords(editorContent);
    } else {
      const path = file.path;
      const revision = stamp(file);
      let sheet: SheetRecord | null = null;
      try {
        sheet = isWithinPath(file.path, this.repository.rootPath)
          ? await this.repository.getSheet(file, undefined, true)
          : this.isNotesLibraryPath(file.path) && file.extension === 'md'
            ? await this.notesRepository.getNote(file)
            : null;
      } catch (error) {
        if (!(error instanceof SheetReadError)) throw error;
      }
      if (token !== this.statusUpdateToken || this.unloading) return;
      // A queued preview can finish after a rename or a same-path sync replacement.
      if (path !== file.path || stamp(file) !== revision) return;
      if (!expectedFile && this.app.workspace.getActiveFile() !== file) return;
      if (this.app.vault.getAbstractFileByPath && this.app.vault.getAbstractFileByPath(path) !== file) return;
      if (!sheet) {
        this.hideWritingTrackers();
        return;
      }
      words = sheet.words;
      goal = sheet.goalWords;
    }
    const progress = goal > 0 ? ` · ${Math.min(100, Math.round((words / goal) * 100))}%` : '';
    const text = this.t(`${formatCount(words)} 字${progress}`, `${formatCount(words)} words${progress}`);
    const trackerText = this.t(`${formatCount(words)} 字`, `${formatCount(words)} Words`);
    const label = goal > 0
      ? this.t(
        `当前文稿 ${formatCount(words)} 字，目标 ${formatCount(goal)} 字。`,
        `Current sheet: ${formatCount(words)} words; goal: ${formatCount(goal)} words.`,
      )
      : this.t(`当前文稿 ${formatCount(words)} 字。`, `Current sheet: ${formatCount(words)} words.`);
    if (this.statusBarItem) {
      this.statusBarItem.removeClass('ms-status-hidden');
      this.statusBarItem.setText(text);
      this.statusBarItem.setAttribute('aria-label', label);
    }
    this.app.workspace.iterateAllLeaves((leaf) => {
      const tracker = leaf.view.containerEl.querySelector<HTMLElement>('.ms-writing-tracker');
      const goalIndicator = leaf.view.containerEl.querySelector<HTMLElement>('.ms-writing-goal-indicator');
      const matches = leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path;
      if (!tracker) return;
      tracker.toggleAttribute('hidden', !matches);
      leaf.view.containerEl.toggleClass('ms-has-goal', matches && goal > 0);
      if (matches) {
        tracker.setText(trackerText);
        tracker.setAttribute(
          'aria-label',
          this.t(
            `查看写作统计，当前 ${formatCount(words)} 字。`,
            `Show writing statistics, ${formatCount(words)} words.`,
          ),
        );
        tracker.toggleClass('has-goal', goal > 0);
      }
      if (goalIndicator) {
        goalIndicator.toggleAttribute('hidden', !matches || goal <= 0);
        goalIndicator.dataset.words = String(words);
        goalIndicator.dataset.goal = String(goal);
        goalIndicator.style.setProperty(
          '--ms-goal-progress',
          goal > 0 ? `${Math.min(100, Math.round((words / goal) * 100))}%` : '0%',
        );
        goalIndicator.setAttribute(
          'aria-label',
          this.t(
            `写作目标：${formatCount(words)} / ${formatCount(goal)} 字`,
            `Writing goal: ${formatCount(words)} of ${formatCount(goal)} words`,
          ),
        );
      }
    });
  }

  private hideWritingTrackers(): void {
    this.closeWritingStatsPopover();
    this.closeWritingGoalPopover();
    if (this.statusBarItem) this.statusBarItem.addClass('ms-status-hidden');
    this.app.workspace.iterateAllLeaves((leaf) => {
      leaf.view.containerEl.querySelector<HTMLElement>('.ms-writing-tracker')?.toggleAttribute('hidden', true);
      leaf.view.containerEl.querySelector<HTMLElement>('.ms-writing-goal-indicator')?.toggleAttribute('hidden', true);
      leaf.view.containerEl.removeClass('ms-has-goal');
    });
  }

  private scheduleStatusUpdate(editor: Editor, file: TFile): void {
    this.statusUpdateToken++;
    this.cancelScheduledStatusUpdate();
    this.statusTimer = window.setTimeout(() => {
      this.statusTimer = null;
      if (!this.unloading && this.app.workspace.getActiveFile() === file) {
        void this.updateStatusBar(editor.getValue(), file);
      }
    }, file.stat.size >= 64 * 1024 || editor.lineCount() >= 1000 ? 350 : 150);
  }

  private cancelScheduledStatusUpdate(): void {
    if (this.statusTimer === null) return;
    window.clearTimeout(this.statusTimer);
    this.statusTimer = null;
  }

  // Sync resolves links once per file. Coalesce the backlink scan while
  // leaving explicit navigation and edits to the current sheet immediate.
  private scheduleInspectorRefresh(): void {
    if (this.unloading || this.inspectorRefreshTimer !== null
      || !this.app.workspace.getLeavesOfType(VIEW_TYPE_WRITER_DASHBOARD).length) return;
    this.inspectorRefreshTimer = window.setTimeout(() => {
      this.inspectorRefreshTimer = null;
      if (!this.unloading) void this.refreshDashboards();
    }, 180);
  }

  private scheduleLibraryRefresh(): void {
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      // Background sync must not select the editor's old group on either device.
      if (!this.unloading) {
        this.shortcuts?.recoverIfNeeded();
        void this.refreshLibraryViews();
      }
    }, 1200);
  }
}

function isStoredThemePreset(value: unknown): value is UlyssesThemePreset {
  if (!value || typeof value !== 'object') return false;
  const theme = value as Partial<UlyssesThemePreset>;
  const validMarkup = (style: unknown): style is UlyssesMarkupStyle => {
    if (!style || typeof style !== 'object') return false;
    const candidate = style as Partial<UlyssesMarkupStyle>;
    return typeof candidate.text === 'string'
      && Array.isArray(candidate.traits)
      && candidate.traits.every((trait) => typeof trait === 'string');
  };
  const validMode = (mode: unknown): mode is UlyssesThemeMode => {
    if (!mode || typeof mode !== 'object') return false;
    const candidate = mode as Partial<UlyssesThemeMode>;
    const headings = candidate.headings as Partial<UlyssesThemeMode['headings']> | undefined;
    return typeof candidate.background === 'string'
      && typeof candidate.foreground === 'string'
      && Boolean(headings)
      && ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].every((name) => (
        validMarkup(headings?.[name as keyof UlyssesThemeMode['headings']])
      ))
      && validMarkup(candidate.list)
      && (candidate.orderedList == null || validMarkup(candidate.orderedList))
      && validMarkup(candidate.strong)
      && validMarkup(candidate.emphasis)
      && validMarkup(candidate.link)
      && validMarkup(candidate.blockquote)
      && validMarkup(candidate.code);
  };
  return typeof theme.id === 'string'
    && typeof theme.displayName === 'string'
    && validMode(theme.light)
    && validMode(theme.dark);
}

function normalizeBackupNotesGroup(groupPath: string): string {
  const normalized = groupPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized || normalized.toLocaleLowerCase('en-US') === 'unfiled') return '';
  if (normalized.toLocaleLowerCase('en-US') === 'groups') return '';
  if (normalized.toLocaleLowerCase('en-US').startsWith('groups/')) return normalized.slice('Groups/'.length);
  return normalized;
}

function normalizeBackupTrashGroup(groupPath: string): string {
  const normalized = groupPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (normalized.toLocaleLowerCase('en-US') === 'trash') return '';
  return normalized.slice('Trash/'.length);
}


function defaultFolderIcon(path: string, isProjectRoot: boolean, group: boolean): string {
  if (isProjectRoot) return 'book-closed';
  const name = path.split('/').pop()?.toLocaleLowerCase('en-US') ?? '';
  if (name === 'inbox') return 'inbox';
  if (name === 'extras') return 'archive';
  if (name === 'research notes') return 'search';
  if (name === 'templates') return 'copy';
  if (name === 'trash') return 'trash-2';
  return group ? 'files' : 'folder';
}

function pathSegments(path: string): string[] {
  return path.replace(/\\/g, '/').split('/').map((part) => part.trim()).filter(Boolean);
}

export function libraryRelativePath(path: string): string | null {
  const segments = pathSegments(path);
  const anchorIndex = segments.findIndex((segment) => (
    ['notes', 'projects', 'writing'].includes(segment.toLocaleLowerCase('en-US'))
  ));
  if (anchorIndex < 0 || anchorIndex >= segments.length - 1) return null;
  return segments
    .slice(anchorIndex + 1)
    .map((segment) => segment.toLocaleLowerCase('en-US'))
    .join('/');
}

function commonPathSuffix(left: string[], right: string[]): number {
  let count = 0;
  while (count < left.length && count < right.length) {
    const leftPart = left[left.length - 1 - count]?.toLocaleLowerCase('en-US');
    const rightPart = right[right.length - 1 - count]?.toLocaleLowerCase('en-US');
    if (leftPart !== rightPart) break;
    count += 1;
  }
  return count;
}

function ulyssesIconToLucide(name: string, projectRoot = false): string {
  const key = name.replace(/[^a-z0-9]/giu, '').toLocaleLowerCase('en-US');
  const icons: Record<string, string> = {
    /* Ulysses' own "All" is the full tray, not the archive box; mapping it to
       `archive` gave a migrated library the same mark on All and on Archive. */
    all: 'x-tray_full',
    book: 'book-open',
    bookclosed: 'book-closed',
    calendar: 'calendar-days',
    calendar1: 'calendar-days',
    folder: 'folder',
    inbox: 'inbox',
    material: 'signature',
    pen: 'pen-tool',
    pencil: 'pencil',
    pencil1: 'pencil',
    podcast: 'podcast',
    scribble: 'signature',
    sheet: 'file-text',
    sheets: 'files',
    theater: 'drama', theatre: 'drama', masks: 'drama', comedy: 'drama',
    microphone: 'podcast', mic: 'podcast', video: 'youtube', play: 'youtube',
    screen: 'tv', monitor: 'tv', goal: 'target', templates: 'copy',
    timer: 'timer',
    trash: 'trash-2',
    tv: 'tv',
    youtube: 'youtube',
  };
  // A Project is book-open only when Ulysses did not provide a recognizable
  // custom icon. Never flatten BookClosed (or another chosen icon) merely
  // because the group happens to be a Project root.
  return icons[key] ?? (projectRoot ? 'book-open' : 'folder');
}


function sameBytes(left: ArrayBuffer, right: ArrayBuffer): boolean {
  if (left.byteLength !== right.byteLength) return false;
  const a = new Uint8Array(left), b = new Uint8Array(right);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
