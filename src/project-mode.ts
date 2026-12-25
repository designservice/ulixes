import { workspaceDocument, focusedLeaf } from './windows';
import { userMessage } from './user-message';
import { Notice, TFile, TFolder } from 'obsidian';
import type ManuscriptStudioPlugin from './main';
import { PROJECT_FILE } from './constants';
import { isLibraryDocument, isWithinPath, joinPath } from './utils';

export class ProjectModeController {
  private activeProjectRoot: string | null = null;
  private transitionSequence = 0;
  private enteringToken: number | null = null;
  /** The document that was on screen when its Project was closed. Obsidian
   *  re-announces it on the next leaf activation, and auto-entering from that
   *  stale announcement dragged the user straight back into the Project. */
  private suppressedAutoEnterPath: string | null = null;

  constructor(private readonly plugin: ManuscriptStudioPlugin) {}

  isActive(): boolean {
    return this.activeProjectRoot !== null;
  }

  getProjectRoot(): string | null {
    return this.activeProjectRoot;
  }

  // Adopt the already restored editor without opening a different sheet,
  // changing focus, decorating folders or recording a new navigation.
  restoreEditorProject(root: string, file: TFile): boolean {
    if (this.activeProjectRoot) return this.activeProjectRoot === root;
    if (this.isEntering() || this.plugin.editorForLibrary() !== file
      || !this.shouldAutoEnter(file)) return false;
    this.activeProjectRoot = root;
    return true;
  }

  isEntering(): boolean {
    return this.enteringToken !== null;
  }

  private async firstProjectFile(root: string, token: number): Promise<TFile | null> {
    // listGroups already follows the sidebar, including manual sibling order.
    // Material is only a fallback if the entire project has no readable draft.
    const current = () => token === this.transitionSequence;
    const extras = joinPath(root, 'Extras');
    const groups = await this.plugin.repository.listGroups(root);
    let fallback: TFile | null = null;
    for (const group of groups) {
      if (!current()) return null;
      if (isWithinPath(group.path, extras)) continue;
      const sheets = await this.plugin.repository.listSheets(group.path, false, undefined, current);
      if (!current()) return null;
      const draft = sheets.find(sheet => sheet.kind === 'draft');
      if (draft) return draft.file;
      fallback ??= sheets[0]?.file ?? null;
    }
    return fallback;
  }

  async enter(projectRoot?: string, phoneNavigator?: { refresh(root: string): Promise<void> }): Promise<boolean> {
    const activeFile = this.plugin.app.workspace.getActiveFile();
    const root = projectRoot ?? this.plugin.repository.findProjectRoot(activeFile);
    if (!root) {
      new Notice(this.plugin.t('请先打开一个写作项目里的文稿。', 'Open a sheet inside a writing Project first.'));
      return false;
    }
    const folder = this.plugin.app.vault.getAbstractFileByPath(root);
    if (!(folder instanceof TFolder) || this.plugin.repository.findProjectRoot(folder) !== root) {
      new Notice(this.plugin.t('没有找到可进入的写作项目。', 'No writing Project could be found.'));
      return false;
    }

    const token = ++this.transitionSequence;
    this.suppressedAutoEnterPath = null;
    try {
      // A tap in the phone drawer only navigates within that drawer. Opening
      // or clearing an editor would transfer focus and dismiss it.
      // An already open editor is the best target even if its on-disk
      // preview is temporarily unavailable. Do not reread it just to get a file.
      const activeProjectFile = !phoneNavigator && activeFile instanceof TFile
        && isWithinPath(activeFile.path, root) && isLibraryDocument(activeFile)
        && activeFile.name !== PROJECT_FILE ? activeFile : null;
      const targetFile = phoneNavigator ? null : activeProjectFile ?? await this.firstProjectFile(root, token);
      if (token !== this.transitionSequence) return false;

      // Folder decoration is cosmetic and Notebook Navigator may still be waiting
      // for its own API to become ready. Do not let that optional work block the
      // user from entering a Project (and contain any unexpected rejection).
      void this.plugin.notebookNavigator.decorateProject(root).catch(() => undefined);
      this.clearProjectState();
      this.activeProjectRoot = root;
      this.enteringToken = token;
      workspaceDocument(this.plugin.app.workspace).body.addClass('manuscript-studio-project-mode');
      if (targetFile && targetFile.path !== activeFile?.path) {
        await this.plugin.openFile(targetFile, undefined, 'preview');
      } else if (!phoneNavigator && !targetFile && activeFile) {
        // Keep the previous editor, pin and undo history intact.
        await this.plugin.app.workspace.getLeaf('tab').setViewState({ type: 'empty', active: true });
      }
      if (token !== this.transitionSequence) return false;
      this.plugin.exitFocusMode();
      if (phoneNavigator) await phoneNavigator.refresh(root);
      else await this.plugin.activateProjectNavigator(root, targetFile?.path);
      if (token !== this.transitionSequence) return false;
      this.enteringToken = null;
      this.plugin.syncWritingLeafClasses();
      return true;
    } catch (error) {
      if (token === this.transitionSequence) {
        this.enteringToken = null;
        this.clearProjectState();
        this.plugin.syncWritingLeafClasses();
        try {
          await this.plugin.activateLibrary();
        } catch {
          // The error notice below remains the stable fallback if the sidebar cannot reopen.
        }
        new Notice(this.plugin.t(`无法进入项目：${userMessage(error, this.plugin.t.bind(this.plugin))}`, `Unable to enter Project: ${userMessage(error, this.plugin.t.bind(this.plugin))}`));
      }
      return false;
    }
  }

  async exit(options: {
    destination?: 'library' | 'notes' | 'none';
    notify?: boolean;
    revealActiveFile?: boolean;
  } = {}): Promise<void> {
    if (!this.activeProjectRoot) return;
    const exitedRoot = this.activeProjectRoot;
    this.cancelPendingTransition();
    this.plugin.exitFocusMode();
    this.clearProjectState();
    this.plugin.syncWritingLeafClasses();
    // Closing a Project closes its book: the manuscript stays inside that
    // workspace. If it lingered in the editor, the next leaf activation made
    // Obsidian emit file-open for it and the auto-enter jumped right back in.
    const activeFile = this.plugin.app.workspace.getActiveFile();
    if (activeFile && isWithinPath(activeFile.path, exitedRoot)) {
      this.suppressedAutoEnterPath = activeFile.path;
      const workspace = this.plugin.app.workspace;
      const leaf = focusedLeaf(workspace);
      if (leaf && !leaf.getViewState().pinned && leaf.view.containerEl.ownerDocument === workspaceDocument(this.plugin.app.workspace)
        && await this.plugin.canCloseSheet(leaf,activeFile)
        && focusedLeaf(workspace) === leaf && !this.activeProjectRoot) {
        await leaf.setViewState({ type: 'empty' });
      }
    }
    const destination = options.destination ?? 'library';
    let destinationOpened = true;
    if (destination === 'library') {
      try {
        await this.plugin.activateLibrary(exitedRoot);
      } catch {
        destinationOpened = false;
      }
    } else if (destination === 'notes') {
      // openNotesLibrary already ends in a full navigator refresh, so the
      // second refreshLibraryViews() that used to follow was a duplicate
      // render: ~300ms of the ~925ms exit, and the visible flicker of the list
      // relaying itself out immediately after it had drawn.
      destinationOpened = await this.plugin.openNotesLibrary({
        quiet: true,
        revealActiveFile: options.revealActiveFile,
      });
      if (!destinationOpened) {
        try {
          await this.plugin.activateLibrary();
          destinationOpened = true;
        } catch {
          // The failure notice below remains available if neither destination opens.
        }
      }
    }
    if (options.notify !== false) {
      if (!destinationOpened) new Notice(this.plugin.t('已退出项目，但文库未能打开。', 'Project closed, but the library could not be opened.'));
    }
  }

  /** Whether a file-open for this Project document is a real navigation or
   *  just Obsidian re-announcing the sheet its Project was closed around. */
  shouldAutoEnter(file: TFile): boolean {
    if (this.suppressedAutoEnterPath === file.path) return false;
    this.suppressedAutoEnterPath = null;
    return true;
  }

  async handleFileOpen(file: TFile | null): Promise<void> {
    const root = this.activeProjectRoot;
    if (!root) return;
    // A history jump can cross directly between two projects. Use the
    // already-mounted sheet rather than showing Notes or opening a draft.
    if (file && !isWithinPath(file.path, root) && this.plugin.app.workspace.getActiveFile() === file) {
      const destination = this.plugin.repository.findProjectRoot(file);
      if (destination && destination !== root) {
        await this.enter(destination);
        return;
      }
    }
    if (this.enteringToken !== null) {
      if (!file || isWithinPath(file.path, root)) return;
      await this.exit({ destination: 'notes', notify: false });
      return;
    }
    if (!file) return;
    if (!isWithinPath(file.path, root)) {
      await this.exit({ destination: 'notes', notify: false });
      return;
    }
    await this.plugin.followProjectFile(root, file);
  }

  dispose(): void {
    if (typeof document !== 'undefined') workspaceDocument(this.plugin.app.workspace).body?.removeClass('manuscript-studio-project-mode');
    this.cancelPendingTransition();
    this.clearProjectState();
  }

  handleWriterViewClosed(): void {
    this.cancelPendingTransition();
    if (!this.activeProjectRoot) return;
    this.plugin.exitFocusMode();
    this.clearProjectState();
    this.plugin.syncWritingLeafClasses();
  }

  cancelPendingTransition(): void {
    ++this.transitionSequence;
    this.enteringToken = null;
  }

  private clearProjectState(): void {
    this.activeProjectRoot = null;
    /* The library view drops this class in the same frame it swaps the Notes
       navigator in. Removing it here restyled the Project navigator that was
       still on screen for the whole render. */
  }
}

