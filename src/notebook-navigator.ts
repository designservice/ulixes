import { App, TFile, TFolder, type MenuItem, type TAbstractFile } from 'obsidian';
import { hostTimers } from './yield';
import { VIEW_TYPE_NOTEBOOK_NAVIGATOR } from './constants';
import type { FolderAppearance } from './types';
import { isWithinPath, joinPath } from './utils';

const DEPENDENCY_TIMEOUT_MS = 1_000;

type Translator = (chinese: string, english: string) => string;

const chineseOnly: Translator = (chinese) => chinese;

interface FolderMetadata {
  icon?: string | null;
  color?: string | null;
  backgroundColor?: string | null;
}

interface NotebookNavigatorApi {
  getVersion(): string;
  whenReady(): Promise<void>;
  metadata: {
    getFolderMeta(folder: TFolder): FolderMetadata | null;
    setFolderMeta(folder: TFolder, metadata: FolderMetadata): Promise<void>;
  };
  navigation: {
    reveal(file: TFile | string): Promise<boolean>;
    navigateToFolder(folder: TFolder | string): Promise<boolean>;
  };
  menus?: {
    registerFileMenu(callback: (context: FileMenuContext) => void): () => void;
    registerFolderMenu(callback: (context: FolderMenuContext) => void): () => void;
  };
}

interface FileMenuContext {
  file: TFile;
  addItem: (callback: (item: MenuItem) => void) => void;
}

interface FolderMenuContext {
  folder: TFolder;
  addItem: (callback: (item: MenuItem) => void) => void;
}

interface NotebookNavigatorCallbacks {
  findProjectRoot(file: TAbstractFile | null): string | null;
  enterProject(projectRoot: string): Promise<void>;
}

type AppWithPluginRegistry = App & {
  plugins?: {
    plugins?: Record<string, { api?: unknown }>;
  };
};

/**
 * A deliberately small adapter around Notebook Navigator's documented API.
 * It never edits the other plugin's data.json or reaches into its React state.
 */
export class NotebookNavigatorBridge {
  private api: NotebookNavigatorApi | null = null;
  private readonly disposers: Array<() => void> = [];
  private binding: Promise<boolean> | null = null;

  constructor(
    private readonly app: App,
    private readonly callbacks: NotebookNavigatorCallbacks,
    private readonly t: Translator = chineseOnly,
  ) {}

  isAvailable(): boolean {
    return this.api !== null || this.readApi() !== null;
  }

  async bind(): Promise<boolean> {
    if (this.api) {
      if (this.readApi() === this.api) return true;
      this.invalidate();
    }
    if (this.binding) return this.binding;
    const operation = this.bindNow().catch(() => false).finally(() => {
      if (this.binding === operation) this.binding = null;
    });
    this.binding = operation;
    return operation;
  }

  async openNotes(activeFile?: TFile | null, notesRootPath = ''): Promise<boolean> {
    const api = await this.readyApi();
    if (!api) return this.focusNavigator();
    const configuredRoot = notesRootPath
      ? this.app.vault.getAbstractFileByPath(notesRootPath)
      : this.app.vault.getRoot();
    const notesRoot = configuredRoot instanceof TFolder ? configuredRoot : this.app.vault.getRoot();
    const activeFileInNotes = activeFile
      && (!notesRoot.path || isWithinPath(activeFile.path, notesRoot.path))
      ? activeFile
      : null;
    try {
      const revealed = activeFileInNotes
        ? await withDependencyTimeout(api.navigation.reveal(activeFileInNotes))
        : false;
      if (!revealed) {
        await withDependencyTimeout(api.navigation.navigateToFolder(notesRoot));
      }
    } catch {
      this.invalidate();
    }
    // Notebook Navigator 2.x can leave its public navigation promises pending.
    // Its already-open leaf is still useful, so bring that forward even when
    // readiness or navigation could not be confirmed.
    return this.focusNavigator();
  }

  async openProject(projectRoot: string, activeFile?: TFile | null): Promise<boolean> {
    const api = await this.readyApi();
    if (!api) return false;
    try {
      if (activeFile && (activeFile.path === projectRoot || activeFile.path.startsWith(`${projectRoot}/`))) {
        const revealed = await withDependencyTimeout(api.navigation.reveal(activeFile));
        return revealed && await this.focusNavigator();
      }
      const navigated = await withDependencyTimeout(api.navigation.navigateToFolder(projectRoot));
      return navigated && await this.focusNavigator();
    } catch {
      this.invalidate();
      return false;
    }
  }

  async reveal(file: TFile): Promise<boolean> {
    const api = await this.readyApi();
    if (!api) return false;
    try {
      return await withDependencyTimeout(api.navigation.reveal(file));
    } catch {
      this.invalidate();
      return false;
    }
  }

  getFolderAppearance(folder: TFolder | string): FolderAppearance {
    try {
      const target = this.resolveFolder(folder);
      if (!target) return { icon: null, color: null };
      const api = this.api ?? this.readApi();
      const current = api?.metadata.getFolderMeta(target);
      return {
        icon: current?.icon ?? null,
        color: current?.color ?? null,
      };
    } catch {
      return { icon: null, color: null };
    }
  }

  async setFolderAppearance(folder: TFolder | string, appearance: FolderAppearance): Promise<boolean> {
    const target = this.resolveFolder(folder);
    if (!target) return false;
    const api = await this.readyApi();
    if (!api) return false;
    try {
      await withDependencyTimeout(api.metadata.setFolderMeta(target, {
        icon: appearance.icon,
        color: appearance.color,
      }));
      return true;
    } catch {
      this.invalidate();
      return false;
    }
  }

  async decorateProject(projectRoot: string): Promise<boolean> {
    const api = await this.readyApi();
    if (!api) return false;
    const styles: Array<[string, string]> = [
      [projectRoot, 'book-open'],
      [joinPath(projectRoot, 'Chapters'), 'notebook-tabs'],
      [joinPath(projectRoot, 'Extras'), 'archive'],
      [joinPath(projectRoot, 'Extras', 'Research Notes'), 'search'],
      [joinPath(projectRoot, 'Extras', 'Templates'), 'copy'],
      [joinPath(projectRoot, 'Extras', 'Trash'), 'trash-2'],
    ];
    try {
      for (const [path, defaultIcon] of styles) {
        const folder = this.app.vault.getAbstractFileByPath(path);
        if (!(folder instanceof TFolder)) continue;
        const current = api.metadata.getFolderMeta(folder);
        const update: FolderMetadata = {};
        if (!current?.icon) update.icon = defaultIcon;
        if (Object.keys(update).length > 0) {
          await withDependencyTimeout(api.metadata.setFolderMeta(folder, update));
        }
      }
      return true;
    } catch {
      this.invalidate();
      return false;
    }
  }

  dispose(): void {
    this.invalidate();
  }

  private async bindNow(): Promise<boolean> {
    const api = this.readApi();
    if (!api) return false;
    await withDependencyTimeout(api.whenReady());
    const disposers: Array<() => void> = [];
    try {
      if (api.menus) {
        disposers.push(api.menus.registerFolderMenu(({ addItem, folder }) => {
          const root = this.callbacks.findProjectRoot(folder);
          if (!root || root !== folder.path) return;
          addItem((item) => item
            .setTitle(this.t('进入写作项目', 'Enter writing project'))
            .setIcon('f7-book-open')
            .onClick(() => void this.callbacks.enterProject(root)));
        }));
        disposers.push(api.menus.registerFileMenu(({ addItem, file }) => {
          const root = this.callbacks.findProjectRoot(file);
          if (!root) return;
          addItem((item) => item
            .setTitle(this.t('进入所属写作项目', 'Enter containing writing project'))
            .setIcon('f7-book-open')
            .onClick(() => void this.callbacks.enterProject(root)));
        }));
      }
    } catch (error) {
      for (const dispose of disposers.reverse()) {
        try { dispose(); } catch { /* dependency is already unloading */ }
      }
      throw error;
    }
    this.api = api;
    this.disposers.push(...disposers);
    return true;
  }

  private async readyApi(): Promise<NotebookNavigatorApi | null> {
    if (!await this.bind()) return null;
    return this.api;
  }

  private async focusNavigator(): Promise<boolean> {
    const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_NOTEBOOK_NAVIGATOR)[0];
    if (!leaf) return false;
    try {
      await this.app.workspace.revealLeaf(leaf);
      return true;
    } catch {
      return false;
    }
  }

  private readApi(): NotebookNavigatorApi | null {
    const registry = (this.app as AppWithPluginRegistry).plugins?.plugins;
    const candidate = registry?.['notebook-navigator']?.api;
    if (!isNotebookNavigatorApi(candidate)) return null;
    return candidate;
  }

  private resolveFolder(folder: TFolder | string): TFolder | null {
    if (folder instanceof TFolder) return folder;
    const target = this.app.vault.getAbstractFileByPath(folder);
    return target instanceof TFolder ? target : null;
  }

  private invalidate(): void {
    for (const dispose of this.disposers.splice(0)) {
      try { dispose(); } catch { /* dependency may already be disabled */ }
    }
    this.api = null;
  }
}

function withDependencyTimeout<T>(operation: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timers = hostTimers();
    const timeout = timers.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Notebook Navigator API call timed out'));
    }, DEPENDENCY_TIMEOUT_MS);

    operation.then(
      (value) => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(timeout);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(timeout);
        reject(error instanceof Error ? error : new Error('Notebook Navigator unavailable'));
      },
    );
  });
}

function isNotebookNavigatorApi(value: unknown): value is NotebookNavigatorApi {
  if (!value || typeof value !== 'object') return false;
  const api = value as Partial<NotebookNavigatorApi>;
  return typeof api.getVersion === 'function'
    && typeof api.whenReady === 'function'
    && typeof api.navigation?.reveal === 'function'
    && typeof api.navigation?.navigateToFolder === 'function'
    && typeof api.metadata?.getFolderMeta === 'function'
    && typeof api.metadata?.setFolderMeta === 'function';
}
