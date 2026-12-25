import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Menu, TFile, TFolder, WorkspaceLeaf } from 'obsidian';

import { WriterLibraryView } from '../src/views/library-view';
import type { GroupRecord, ProjectRecord } from '../src/types';
import { MockElement } from './mocks/obsidian';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const librarySource = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const settingsSource = readFileSync(path.join(root, 'src/settings.ts'), 'utf8');

type NavigationTestView = {
  orderNavigationItems<T>(key: string, items: T[], pathFor: (item: T) => string): T[];
  orderProjectTree(groups: GroupRecord[], root: string): GroupRecord[];
  addNavigationOrderMenuItems(menu: Menu, key: string, path: string): void;
  orderNoteTree(groups: GroupRecord[], libraryRoot: string): GroupRecord[];
  moveNavigationItem(
    key: string,
    path: string,
    targetPath: string,
    insertAfter: boolean,
  ): Promise<void>;
  renderNotesGroups(
    container: HTMLElement,
    projects: ProjectRecord[],
    groups: GroupRecord[],
    externalTrees: Array<{ root: TFolder; groups: GroupRecord[] }>,
  ): void;
  renderProjectHeader(container: HTMLElement, project: ProjectRecord | null, sheets: []): void;
};

function sourceBetween(start: string, end: string): string {
  const startIndex = librarySource.indexOf(start);
  const endIndex = librarySource.indexOf(end, startIndex + start.length);
  expect(startIndex, `missing source boundary: ${start}`).toBeGreaterThanOrEqual(0);
  expect(endIndex, `missing source boundary: ${end}`).toBeGreaterThan(startIndex);
  return librarySource.slice(startIndex, endIndex);
}

function plugin(settings: Record<string, unknown>) {
  return {
    projectMode: {
      isActive: () => false,
      enter: vi.fn(async () => true),
    },
    repository: { listProjects: vi.fn(async () => []) },
    notesRepository: { listExternalRoots: () => [], trashPath: 'Ulysses/Trash' },
    settings,
    saveSettings: vi.fn(async () => undefined),
    getFolderAppearance: vi.fn(() => ({ icon: null, color: null })),
    createProjectFromUi: vi.fn(async () => undefined),
    openMigration: vi.fn(),
    openSettings: vi.fn(),
    openFolderAppearance: vi.fn(),
    t: (_chinese: string, english: string) => english,
  };
}

function group(pathName: string, depth: number): GroupRecord {
  return {
    name: pathName.split('/').pop() ?? pathName,
    path: pathName,
    depth,
    projectRoot: 'Notes',
  };
}

function allElements(element: MockElement): MockElement[] {
  return [element, ...element.children.flatMap(allElements)];
}

function findByClass(element: MockElement, className: string): MockElement | null {
  return allElements(element).find((candidate) => candidate.hasClass(className)) ?? null;
}

function textWithin(element: MockElement): string {
  return allElements(element).map((candidate) => candidate.textContent).join(' ');
}

beforeEach(() => {
  vi.stubGlobal('document', {
    body: new MockElement('body'),
    createElement: (tag: string) => new MockElement(tag),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('persistent library navigation ordering', () => {
  it('applies saved Project order and persists a move for a fresh view', async () => {
    const settings = {
      notesFolder: 'Notes',
      showMaterialsInLibrary: true,
      navigationOrders: {
        projects: ['Projects/C', 'Projects/A', 'Projects/B'],
      },
    };
    const testPlugin = plugin(settings);
    const projects = [
      { rootPath: 'Projects/B' },
      { rootPath: 'Projects/C' },
      { rootPath: 'Projects/A' },
    ];
    const writerView = new WriterLibraryView(new WorkspaceLeaf(), testPlugin as never);
    const view = writerView as unknown as NavigationTestView;

    expect(view.orderNavigationItems('projects', projects, (project) => project.rootPath))
      .toEqual([projects[1], projects[2], projects[0]]);

    const refresh = vi.spyOn(writerView, 'refresh').mockResolvedValue(undefined);
    await view.moveNavigationItem('projects', 'Projects/A', 'Projects/C', false);

    expect(settings.navigationOrders.projects).toEqual([
      'Projects/A',
      'Projects/C',
      'Projects/B',
    ]);
    expect(testPlugin.saveSettings).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();

    const reopened = new WriterLibraryView(
      new WorkspaceLeaf(),
      testPlugin as never,
    ) as unknown as NavigationTestView;
    expect(reopened.orderNavigationItems('projects', projects, (project) => project.rootPath)
      .map((project) => project.rootPath))
      .toEqual(['Projects/A', 'Projects/C', 'Projects/B']);
  });

  it('orders each level of a nested Notes tree by its own sibling order', () => {
    const testPlugin = plugin({
      notesFolder: 'Notes',
      showMaterialsInLibrary: true,
      navigationOrders: {
        'folder:Notes': ['Notes/B', 'Notes/A'],
        'folder:Notes/A': ['Notes/A/Second', 'Notes/A/First'],
      },
    });
    const writerView = new WriterLibraryView(
      new WorkspaceLeaf(),
      testPlugin as never,
    );
    Object.defineProperty(writerView, 'app', {
      value: { vault: { getAbstractFileByPath: vi.fn(() => null) } },
    });
    (writerView as unknown as { applyCollapsedGroupVisibility(nav: HTMLElement): void })
      .applyCollapsedGroupVisibility = () => undefined;
    const view = writerView as unknown as NavigationTestView;
    const groups = [
      group('Notes', 0),
      group('Notes/A', 1),
      group('Notes/A/First', 2),
      group('Notes/B', 1),
      group('Notes/A/Second', 2),
    ];

    expect(view.orderNoteTree(groups, 'Notes').map((item) => item.path)).toEqual([
      'Notes',
      'Notes/B',
      'Notes/A',
      'Notes/A/Second',
      'Notes/A/First',
    ]);
  });

  it('moves whole Project branches, remembers nested sibling order and excludes Extras', async () => {
    const root = 'Projects/Novel';
    const paths = ['', '/A', '/A/One', '/A/Two', '/B', '/Extras', '/Extras/Trash'];
    const tree = paths.map(suffix => group(root + suffix, suffix.split('/').length - 1));
    const settings = { navigationOrders: {} };
    const owner = plugin(settings);
    const makeView = () => {
      const writer = new WriterLibraryView(new WorkspaceLeaf(), owner as never);
      vi.spyOn(writer, 'refresh').mockResolvedValue(undefined);
      return writer as unknown as NavigationTestView;
    };
    const view = makeView();
    view.orderProjectTree(tree, root);
    const menu = new Menu();
    view.addNavigationOrderMenuItems(menu, 'folder:' + root, root + '/B');
    const actions = menu.items.filter(item => item !== 'separator');
    expect(actions.map(item => [item.title, item.disabled])).toEqual([['Move up', false], ['Move down', true]]);
    actions[0]?.clickHandler?.();
    await view.moveNavigationItem('folder:' + root + '/A', root+'/A/Two', root+'/A/One', false);
    await view.moveNavigationItem('folder:' + root, root + '/B', root + '/Extras', true);
    expect(owner.saveSettings).toHaveBeenCalledTimes(2);
    expect(makeView().orderProjectTree(tree, root).map(row => row.path.slice(root.length)))
      .toEqual(['', '/B', '/A', '/A/Two', '/A/One', '/Extras', '/Extras/Trash']);
  });

  it('routes drag drops and menu moves through the persisted move operation', () => {
    const dragBinding = sourceBetween(
      '  private bindNavigationDrag(',
      '  private addNavigationOrderMenuItems',
    );
    const menuBinding = sourceBetween(
      '  private addNavigationOrderMenuItems(',
      '  private async moveNavigationItem',
    );
    const persistedMove = sourceBetween(
      '  private async moveNavigationItem(',
      '  private filteredDocuments',
    );

    expect(dragBinding).toContain('this.moveNavigationItem(key, dragged.path, path, insertAfter)');
    expect(menuBinding.match(/this\.moveNavigationItem\(/gu)).toHaveLength(2);
    expect(persistedMove).toContain('this.plugin.settings.navigationOrders[key] = next');
    expect(persistedMove).toContain('await this.plugin.saveSettings()');
  });
});

describe('final navigator hierarchy and header layout', () => {
  it('renders one functional global Trash row and hides the migrated nested Notes/Trash row', () => {
    const testPlugin = plugin({
      notesFolder: 'Notes',
      showMaterialsInLibrary: true,
      navigationOrders: {},
    });
    const writerView = new WriterLibraryView(
      new WorkspaceLeaf(),
      testPlugin as never,
    );
    Object.defineProperty(writerView, 'app', {
      value: { vault: { getAbstractFileByPath: vi.fn(() => null) } },
    });
    (writerView as unknown as { applyCollapsedGroupVisibility(nav: HTMLElement): void })
      .applyCollapsedGroupVisibility = () => undefined;
    const view = writerView as unknown as NavigationTestView;
    const container = new MockElement();

    view.renderNotesGroups(
      container as never,
      [],
      [group('Notes', 0), group('Notes/Trash', 1)],
      [],
    );

    const rows = allElements(container).filter((element) => element.hasClass('ms-group-row'));
    const utilityRows = rows.filter((element) => element.hasClass('ms-utility-row'));
    expect(utilityRows.filter((element) => textWithin(element).includes('Trash'))).toHaveLength(1);
    expect(rows.filter((element) => element.dataset.groupPath === 'Notes/Trash')).toHaveLength(0);
  });

  it.each([false,true])('offers creation on an empty desktop without adding empty phone sections, phone=%s', phone => {
    const testPlugin = plugin({
      notesFolder: 'Notes',
      showMaterialsInLibrary: true,
      navigationOrders: {},
    });
    const writerView = new WriterLibraryView(new WorkspaceLeaf(), testPlugin as never);
    Object.assign(writerView,{isPhoneLayout:()=>phone});
    Object.defineProperty(writerView, 'app', {
      value: { vault: { getAbstractFileByPath: vi.fn(() => null) } },
    });
    (writerView as unknown as { applyCollapsedGroupVisibility(nav: HTMLElement): void })
      .applyCollapsedGroupVisibility = () => undefined;
    const container = new MockElement();

    (writerView as unknown as NavigationTestView).renderNotesGroups(
      container as never,
      [],
      [group('Notes', 0)],
      [],
    );

    const toggles = allElements(container)
      .filter((element) => element.hasClass('ms-structure-section-toggle'));
    expect(toggles).toHaveLength(1);
    expect(textWithin(container)).toContain('Notes');
    expect(textWithin(container)).not.toMatch(/Projects|Import|New Folder|New Project/);
    expect(textWithin(container).includes('Other Folders')).toBe(!phone);
    const createMenu = allElements(container).filter(el => el.attributes.get('aria-label') === 'Other Folders menu');
    expect(createMenu).toHaveLength(phone ? 0 : 1);
    const firstSection = allElements(container)
      .find((element) => element.hasClass('ms-structure-section'));
    toggles[0]?.click();
    expect(firstSection?.hasClass('is-collapsed')).toBe(true);
    expect(toggles[0]?.attributes.get('aria-expanded')).toBe('false');
  });

  it('keeps Ulysses import in settings without adding another library settings button', () => {
    const testPlugin = plugin({
      notesFolder: 'Notes',
      showMaterialsInLibrary: true,
      navigationOrders: {},
    });
    const writerView = new WriterLibraryView(
      new WorkspaceLeaf(),
      testPlugin as never,
    );
    Object.defineProperty(writerView, 'app', {
      value: { vault: { getAbstractFileByPath: vi.fn(() => null) } },
    });
    (writerView as unknown as { applyCollapsedGroupVisibility(nav: HTMLElement): void })
      .applyCollapsedGroupVisibility = () => undefined;
    const view = writerView as unknown as NavigationTestView;
    const container = new MockElement();
    const externalRoot = new TFolder('External Notes');

    view.renderNotesGroups(
      container as never,
      [],
      [group('Notes', 0)],
      [{ root: externalRoot, groups: [group('External Notes', 0)] }],
    );

    const importLabels = allElements(container).filter(
      (element) => element.textContent === 'Import' || element.textContent === 'Import Ulysses Library',
    );
    expect(importLabels).toHaveLength(0);
    expect(findByClass(container, 'ms-library-settings-shortcut')).toBeNull();
    expect(settingsSource).toContain("page(t('导入', 'Import')");
    expect(settingsSource).toContain('this.plugin.openMigration(');
  });

  it('keeps the Project title icon-free and the menu in the right inline header column', () => {
    const testPlugin = plugin({
      notesFolder: 'Notes',
      showMaterialsInLibrary: true,
      navigationOrders: {},
    });
    const view = new WriterLibraryView(
      new WorkspaceLeaf(),
      testPlugin as never,
    ) as unknown as NavigationTestView;
    const container = new MockElement();
    const project: ProjectRecord = {
      id: 'novel',
      name: 'Novel',
      rootPath: 'Projects/Novel',
      file: new TFile('Projects/Novel.md'),
      goalWords: 0,
    };

    view.renderProjectHeader(container as never, project, []);

    const header = findByClass(container, 'ms-library-header')!;
    expect(findByClass(header, 'ms-project-symbol')).toBeNull();
    expect(header.children[0]?.hasClass('ms-project-identity')).toBe(true);
    expect(header.children[1]?.hasClass('ms-header-actions')).toBe(true);
    expect(findByClass(header.children[1]!, 'ms-more-button')).not.toBeNull();

    const projectHeader = sourceBetween(
      '  private renderProjectHeader(',
      '  private renderMissingProject',
    );
    expect(projectHeader).not.toContain('ms-project-symbol');
    expect(styles).toMatch(
      /body\.manuscript-studio-project-mode\s+\.ms-project-structure-column \.ms-library-header\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto;/su,
    );
    expect(styles).toMatch(
      /body\.manuscript-studio-project-mode\s+\.ms-project-structure-column \.ms-header-actions\s*\{[^}]*justify-content:\s*flex-end;/su,
    );
  });
});
