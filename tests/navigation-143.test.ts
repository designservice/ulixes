import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform, TFile, WorkspaceLeaf } from 'obsidian';
import ManuscriptStudioPlugin from '../src/main';
import { WriterLibraryView } from '../src/views/library-view';
import { PhoneInspector } from '../src/views/dashboard-view';

afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(Platform, { isDesktopApp: true, isMobile: false, isPhone: false });
});

function phone() {
  Object.assign(Platform, { isDesktopApp: false, isMobile: true, isPhone: true });
}

describe('desktop folds', () => {
  function harness() {
    const state = new Map<string, unknown>();
    const saveLocalStorage = vi.fn((key, value) => { state.set(key, value); });
    const loadLocalStorage = vi.fn((key = "ulixes:desktop-collapse-v1") => state.get(key));
    const leftSplit = { collapsed: false, collapse: vi.fn(), expand: vi.fn() };
    const app = { saveLocalStorage, loadLocalStorage, workspace: { leftSplit } };
    vi.stubGlobal('document', { body: { addClass: vi.fn(), removeClass: vi.fn() } });
    const create = () => {
      const view = new WriterLibraryView(new WorkspaceLeaf(), { getSheetListView: () => null } as never);
      Object.assign(view, { app, refresh: vi.fn() });
      return view as unknown as {
        restoreFolds(): void;
        setStructureCollapsed(hidden: boolean, pane: string): void;
        syncProjectSession(root: string): void;
        toggleExtras(toggle: unknown, collapsed: boolean): Promise<void>;
        collapsedStructureSections: Set<string>;
        collapsedGroupPaths: Set<string>;
        extrasCollapsed: boolean;
      };
    };
    return { create, leftSplit, loadLocalStorage, saveLocalStorage };
  }

  it('restores folds across views, keeps Extras per project and saves reopening', async () => {
    const { create, leftSplit, loadLocalStorage } = harness();
    const view = create();
    view.collapsedStructureSections.add('notes');
    view.collapsedGroupPaths.add('Notes/A');
    view.syncProjectSession('Projects/A');
    await view.toggleExtras({}, true);
    view.setStructureCollapsed(true, 'sheets');
    leftSplit.collapse.mockClear();
    const next = create();
    next.restoreFolds();
    expect(leftSplit.collapse).toHaveBeenCalledOnce();
    expect(next.collapsedStructureSections.has('notes')).toBe(true);
    expect(next.collapsedGroupPaths.has('Notes/A')).toBe(true);
    next.syncProjectSession('Projects/B');
    expect(next.extrasCollapsed).toBe(false);
    next.syncProjectSession('Projects/A');
    expect(next.extrasCollapsed).toBe(true);
    next.setStructureCollapsed(false, 'groups');
    expect(loadLocalStorage()).toMatchObject({ hidden: false });
  });

  it('restores phone sections, groups and Extras independently of desktop and drawer visibility', async () => {
    const { create, leftSplit } = harness();
    create().setStructureCollapsed(true, 'sheets');
    leftSplit.collapse.mockClear();
    phone();
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    const first = create();
    first.restoreFolds();
    first.collapsedStructureSections.add('projects');
    first.collapsedGroupPaths.add('Notes/A');
    first.syncProjectSession('Book');
    await first.toggleExtras({}, true);
    const restored = create();
    restored.restoreFolds();
    restored.syncProjectSession('Book');
    expect(restored.extrasCollapsed).toBe(true);
    expect(restored.collapsedGroupPaths.has('Notes/A')).toBe(true);
    expect(restored.collapsedStructureSections.has('projects')).toBe(true);
    restored.syncProjectSession('Other');
    expect(restored.extrasCollapsed).toBe(false);
    expect(leftSplit.collapse).not.toHaveBeenCalled();
    Object.assign(Platform, { isPhone: false, isMobile: false, isDesktopApp: true });
    const desktop = create();
    desktop.restoreFolds();
    expect(desktop.collapsedGroupPaths.size).toBe(0);
    expect(leftSplit.collapse).toHaveBeenCalledOnce();
  });

  it('never shares desktop preferences with the phone', () => {
    const { create, loadLocalStorage, saveLocalStorage } = harness();
    phone();
    const view = create();
    view.restoreFolds();
    view.setStructureCollapsed(true, 'sheets');
    expect(loadLocalStorage).toHaveBeenCalledWith("ulixes:phone-collapse-v1");
    expect(saveLocalStorage).not.toHaveBeenCalled();
  });
});

describe('phone editor buttons', () => {
  it.each(['outline', 'overview'] as const)('renders %s without a drawer or an active editor', async (tab) => {
    phone();
    const file = new TFile('Notes/A.md');
    const cachedRead = vi.fn(async () => '# First');
    const workspace = { getActiveFile: () => null, getRightLeaf: vi.fn(), revealLeaf: vi.fn() };
    const plugin = Object.assign(new ManuscriptStudioPlugin(), {
      app: {
        workspace,
        vault: { cachedRead },
        metadataCache: { getFileCache: () => ({ headings: [
          { heading: 'First', level: 1, position: { start: { line: 3 } } },
        ] }) },
      },
      t: (_zh: string, en: string) => en,
      revealWritingHeading: vi.fn(),
      mountPhoneSheetHandle: vi.fn(),
      slidePhoneInspector: vi.fn(),
    });
    const opened: PhoneInspector[] = [];
    // The mock Modal only has its DOM fields. Supply the host lifecycle.
    Object.assign(PhoneInspector.prototype, {
      open(this: PhoneInspector) {
        opened.push(this);
        Object.assign(this.titleEl, { setText: vi.fn() });
        Object.assign(this.contentEl, { setText: vi.fn() });
        this.onOpen();
      },
      close(this: PhoneInspector) { this.onClose(); },
    });
    try {
      await plugin.openDashboardTab(tab, file);
      expect(workspace.getRightLeaf).not.toHaveBeenCalled();
      expect(workspace.revealLeaf).not.toHaveBeenCalled();
      expect(cachedRead).toHaveBeenCalledWith(file);
      expect(opened).toHaveLength(1);
      const panel = opened[0]!.contentEl.querySelector('.ms-dashboard-panel')!;
      expect(panel.hasClass('is-' + tab)).toBe(true);
      expect(panel.querySelector('.ms-dashboard-tabs')).toBeNull();
      if (tab === 'overview') {
        expect(panel.querySelector('.ms-inspector-counts')).toBeTruthy();
        panel.querySelector('.ms-inspector-row')!.click();
      }
      opened[0]!.contentEl.querySelector('.ms-dashboard-outline-jump')!.click();
      expect(plugin.revealWritingHeading).toHaveBeenCalledWith(file, 3);
      expect(plugin['phoneInspector']).toBeNull();
    } finally {
      Reflect.deleteProperty(PhoneInspector.prototype, 'open');
      Reflect.deleteProperty(PhoneInspector.prototype, 'close');
    }
  });
});
