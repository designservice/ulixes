import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TFolder, WorkspaceLeaf } from 'obsidian';
import { analyse, winningDeclaration, winningValue } from '../scripts/css-cascade.mjs';
import { componentSelector, expectWinner, scopedStyles } from './scoped-styles';

import { WriterLibraryView } from '../src/views/library-view';
import type { LibraryDocumentRecord } from '../src/types';
import { MockElement } from './mocks/obsidian';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const cascade = analyse(styles);

// Scope the competition to one selector when phone, hover or Project rules
// share its element key. Entries are ordered by priority, specificity and order.
const expectScoped = scopedStyles(cascade);

const librarySource = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const dashboardSource = readFileSync(path.join(root, 'src/views/dashboard-view.ts'), 'utf8');
const mainSource = readFileSync(path.join(root, 'src/main.ts'), 'utf8');

type FinalRegressionView = WriterLibraryView & {
  collapsedGroupPaths: Set<string>;
  structureCollapsed: boolean;
  selectedGroupPath: string | null;
  notesRecentOnly: boolean;
  projectFavoritesOnly: boolean;
  renderedProjectRoot: string | null;
  filter: 'all' | 'favorite' | 'material';
  isNotesFavoritesView(root?: string): boolean;
  syncProjectSession(projectRoot: string | null): void;
  applyCollapsedGroupVisibility(nav: HTMLElement): void;
  renderNoteSheets(container: HTMLElement, documents: LibraryDocumentRecord[]): void;
  renderStructureCornerToggle(container: HTMLElement): void;
};

function plugin(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectMode: { isActive: () => false },
    repository: { listProjects: vi.fn(async () => []) },
    notesRepository: { listExternalRoots: () => [] },
    settings: { notesFolder: 'Notes', showMaterialsInLibrary: true },
    getSheetListView: () => null,
    t: (_chinese: string, english: string) => english,
    ...overrides,
  };
}

function findByClass(rootElement: MockElement, className: string): MockElement | null {
  if (rootElement.hasClass(className)) return rootElement;
  for (const child of rootElement.children) {
    const match = findByClass(child, className);
    if (match) return match;
  }
  return null;
}

function allElements(rootElement: MockElement): MockElement[] {
  return [rootElement, ...rootElement.children.flatMap(allElements)];
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('final library interaction regressions', () => {
  it('treats Notes Favorites as one virtual destination instead of All plus a filter', () => {
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin({
      settings: { notesFolder: 'Ulysses/Notes', showMaterialsInLibrary: true },
    }) as never) as FinalRegressionView;
    view.selectedGroupPath = 'Ulysses/Notes';
    view.notesRecentOnly = false;
    view.filter = 'favorite';

    expect(view.isNotesFavoritesView()).toBe(true);
    expect(librarySource).toContain("? 'favorites'");
    expect(librarySource).toContain("this.plugin.t('最爱', 'Favorites')");
    expect(librarySource).toContain('&& !this.isNotesFavoritesView(libraryRoot)');

    view.filter = 'all';
    expect(view.isNotesFavoritesView()).toBe(false);
  });

  it('clears a Project Favorites filter when the same Project is re-entered from Notes', () => {
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin() as never) as FinalRegressionView;

    view.syncProjectSession('Ulysses/Projects/Book');
    view.projectFavoritesOnly = true;
    view.filter = 'favorite';

    // Navigating inside the same live Project keeps the user's destination.
    view.syncProjectSession('Ulysses/Projects/Book');
    expect(view.projectFavoritesOnly).toBe(true);
    expect(view.filter).toBe('favorite');

    // Leaving for Notes ends that session. Re-entering the same Project must
    // start from its selected real group instead of a stale virtual filter.
    view.syncProjectSession(null);
    view.syncProjectSession('Ulysses/Projects/Book');
    expect(view.renderedProjectRoot).toBe('Ulysses/Projects/Book');
    expect(view.projectFavoritesOnly).toBe(false);
    expect(view.filter).toBe('all');
  });

  it('hides every descendant of a collapsed Notes parent without hiding its next sibling', () => {
    const parent = {
      dataset: { groupPath: 'Notes/Parent', groupDepth: '0', hasChildren: 'true' },
      hidden: false,
    };
    const child = {
      dataset: { groupPath: 'Notes/Parent/Child', groupDepth: '1', hasChildren: 'true' },
      hidden: false,
    };
    const grandchild = {
      dataset: { groupPath: 'Notes/Parent/Child/Leaf', groupDepth: '2', hasChildren: 'false' },
      hidden: false,
    };
    const sibling = {
      dataset: { groupPath: 'Notes/Sibling', groupDepth: '0', hasChildren: 'false' },
      hidden: false,
    };
    const nav = {
      querySelectorAll: vi.fn(() => [parent, child, grandchild, sibling]),
    };
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin() as never) as FinalRegressionView;
    view.collapsedGroupPaths.add(parent.dataset.groupPath);

    view.applyCollapsedGroupVisibility(nav as never);

    expect(parent.hidden).toBe(false);
    expect(child.hidden).toBe(true);
    expect(grandchild.hidden).toBe(true);
    expect(sibling.hidden).toBe(false);
  });

  it('gives hidden group rows an author-level display override stronger than display:flex', () => {
    expect(styles).toMatch(
      /\.ms-group-row\[hidden\][^{]*\{[^}]*display:\s*none;/s,
    );
    expectScoped('.manuscript-studio-library .ms-group-row[hidden]', 'display', 'none');
  });

  it('uses the mounted library toggle to collapse and then restore the structure column', () => {
    const body = new MockElement('body');
    vi.stubGlobal('document', {
      body,
      createElement: (tag: string) => {
        const element = new MockElement(tag) as MockElement & {
          replaceChildren(...children: MockElement[]): void;
        };
        element.replaceChildren = (...children: MockElement[]) => {
          element.children = children;
        };
        return element;
      },
    });
    const workspace = new MockElement();
    const leftSplit = { collapse: vi.fn(), expand: vi.fn() };
    let mountedToggle: MockElement | null = null;
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin() as never) as FinalRegressionView;
    Object.defineProperty(view, 'app', {
      value: {
        vault: { getAbstractFileByPath: vi.fn(() => null) },
        workspace: { leftSplit },
      },
    });
    Object.defineProperty(view, 'contentEl', {
      value: {
        querySelector: vi.fn(() => workspace),
        querySelectorAll: vi.fn(() => mountedToggle ? [mountedToggle] : []),
      },
    });
    view.renderStructureCornerToggle(workspace as never);
    mountedToggle = findByClass(workspace, 'ms-structure-toggle-button');
    expect(mountedToggle).not.toBeNull();

    mountedToggle!.click();
    expect(view.structureCollapsed).toBe(true);
    expect(leftSplit.collapse).toHaveBeenCalledOnce();

    mountedToggle!.click();
    expect(view.structureCollapsed).toBe(false);
    expect(leftSplit.expand).toHaveBeenCalledOnce();
  });

  it('keeps the desktop structure toggle out of the sheet heading and removes the empty footer row', () => {
    expect(librarySource).not.toContain('headingTitle.append(this.structureToggleButton())');
    expect(librarySource).not.toContain('ms-structure-footer');
    expect(styles).toMatch(
      /\.ms-library-shell\s*>\s*\.ms-structure-corner-toggle\s*\{[^}]*position:\s*absolute;[^}]*left:\s*8px;[^}]*bottom:\s*8px;[^}]*width:\s*28px;[^}]*height:\s*28px/s,
    );
  });

  it('keeps Projects reachable while leaving Ulysses import out of the everyday library', () => {
    const notesLibrary = librarySource.slice(
      librarySource.indexOf('  private async renderNotesLibrary'),
      librarySource.indexOf('  private renderNoteTree'),
    );

    expect(notesLibrary).toMatch(/['"]Projects['"]/);
    expect(notesLibrary).toContain('projectMode.enter');
    expect(notesLibrary).not.toContain('openMigration');
  });

  it('replaces New document with a disabled Empty trash action in an empty Notes trash', () => {
    const body = new MockElement('body');
    vi.stubGlobal('document', {
      body,
      createElement: (tag: string) => {
        const element = new MockElement(tag) as MockElement & {
          replaceChildren(...children: MockElement[]): void;
          disabled?: boolean;
        };
        element.replaceChildren = (...children: MockElement[]) => {
          element.children = children;
        };
        return element;
      },
    });
    const trash = new TFolder('Ulysses/Trash');
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin({
      settings: { notesFolder: 'Ulysses/Notes', showMaterialsInLibrary: true },
      notesRepository: { trashPath: trash.path },
    }) as never) as FinalRegressionView;
    Object.defineProperty(view, 'app', {
      value: { vault: { getAbstractFileByPath: vi.fn(() => trash) } },
    });
    view.selectedGroupPath = trash.path;
    view.notesRecentOnly = false;
    const container = new MockElement();

    view.renderNoteSheets(container as never, []);

    const buttons = allElements(container).filter((element) => element.tagName === 'button');
    const labels = buttons.map((button) => button.attributes.get('aria-label'));
    expect(labels).toContain('Empty Trash');
    expect(labels).not.toContain('New File');
    const emptyButton = buttons.find((button) => button.attributes.get('aria-label') === 'Empty Trash') as
      | (MockElement & { disabled?: boolean })
      | undefined;
    expect(emptyButton?.disabled).toBe(true);
  });

  it('keeps the no-title body preview neutral and the archive lock fixed at the final cascade', () => {
    const finalContract = styles.lastIndexOf('0.7.43 — ABSOLUTE FINAL selection and archive-lock contract');
    const oldFinalContract = styles.lastIndexOf('0.7.42 — ABSOLUTE FINAL');

    expect(finalContract).toBeGreaterThan(oldFinalContract);
    expect(styles.slice(finalContract)).toContain('.ms-sheet-body-preview');
    expect(styles.slice(finalContract)).toContain('.ms-project-lock');
    expect(styles.slice(finalContract)).toContain('flex: 0 0 13px;');
    expect(winningDeclaration(cascade, '.ms-project-lock', 'flex')).toMatchObject({
      selector: '.ms-notes-project-row .ms-group-main > .ms-project-lock',
      value: '0 0 13px', important: false, context: [],
    });
  });

  it('reapplies Ulixes leaf styling after Obsidian finishes reusing a Markdown leaf', () => {
    expect(mainSource).toContain('private scheduleWritingLeafClassSync(): void');
    expect(mainSource).toContain('this.writingLeafSyncTimer = hostTimers().setTimeout(() => {');
    expect(mainSource).toContain('this.syncWritingLeafClasses();');
    expect(mainSource).toMatch(/registerEvent\(this\.app\.workspace\.on\('file-open',[\s\S]*scheduleWritingLeafClassSync\(\)/u);
    expect(mainSource).toMatch(/registerEvent\(this\.app\.workspace\.on\('active-leaf-change',[\s\S]*scheduleWritingLeafClassSync\(\)/u);
  });
});

describe('final Ulixes Inspector regressions', () => {
  it('renders exactly five Inspector tabs and lays them out as five columns', () => {
    const tabDefinitions = dashboardSource.match(/\{ id: '(overview|stats|outline|attachments|notes)'/gu) ?? [];

    expect(tabDefinitions).toHaveLength(5);
    expect(dashboardSource).toContain('--ms-inspector-tab-count:${tabs.length}');
    expect(styles).toMatch(/repeat\(var\(--ms-inspector-tab-count,\s*5\),\s*minmax\([^)]*\)\)/);
    expect(styles).not.toContain('--ms-inspector-tab-count, 6');
  });

  it('uses the same outline indentation variable in markup and CSS', () => {
    const sourceVariable = dashboardSource.match(/style:\s*`(--ms-outline-[a-z-]+):/u)?.[1];

    expect(sourceVariable).toBeDefined();
    expect(styles).toContain(`var(${sourceVariable}, 0)`);
  });

  it('reveals an outline heading in the exact editor leaf after the sheet opens', () => {
    expect(mainSource).toContain("getLeavesOfType('markdown')");
    expect(mainSource).toContain("candidate.file?.path === file.path");
    expect(mainSource).toContain("leaf.view.file?.path === file.path");
    expect(mainSource).toContain("leaf.view.containerEl.hasClass('ms-writing-leaf')");
    expect(mainSource).toContain('writingLeaf.view');
    expect(mainSource).toContain('view.setEphemeralState({ line: cursor.line })');
    expect(mainSource).toContain('view.editor.scrollIntoView');
    expect(mainSource).toContain('window.requestAnimationFrame(() => reveal(12))');
    expect(dashboardSource).toContain("jump.addEventListener('click'");
  });

  it('aligns Created and Modified on one metric grid and starts every tab at one baseline', () => {
    // Created and Modified are two .ms-dashboard-metric rows inside
    // .ms-dashboard-dates. "One metric grid" is the cascade fact that a single
    // grid-template-columns wins for that box, so both rows split identically.
    expect(winningValue(styles, '.ms-dashboard-metric', 'grid-template-columns')).toBe('minmax(0, 1fr) auto');
    // …and that the row carries no leading indent. The sheet spells this both
    // ways on the same group: a `padding-left` longhand and a `padding`
    // shorthand that outranks it. Both resolve to 0, so assert both.
    expect(winningValue(styles, '.ms-dashboard-metric', 'padding-left')).toBe('0');
    expect(winningValue(styles, '.ms-dashboard-metric', 'padding')).toBe('0');
    expect(winningValue(styles, '.ms-dashboard-metric', 'padding-inline-start')).toBeNull();

    expect(dashboardSource).toContain("cls: 'ms-dashboard-metric-value-action'");

    // One baseline: whatever a tab opens with — a section or the empty state —
    // its first block starts at the same offset from the panel top.
    const sectionTop = winningValue(styles, '.ms-dashboard-section', 'padding-top');
    const emptyTop = winningValue(styles, '.ms-dashboard-empty', 'margin-top');
    expect(sectionTop).toBe('12px');
    expect(emptyTop).toBe('12px');
    expect(emptyTop).toBe(sectionTop);
    expect(winningDeclaration(cascade, '.ms-dashboard-section', 'padding-top')).toMatchObject({
      selector: 'body.manuscript-light .ms-dashboard-panel > .ms-dashboard-section:first-child',
      context: [], important: false,
    });
    expectWinner(winningDeclaration(cascade, '.ms-dashboard-empty', 'margin-top'), 'body.manuscript-light .ms-dashboard-panel > .ms-dashboard-empty:first-child', '12px');
  });

  it('keeps word statistics and word-goal progress as separate controls', () => {
    expect(mainSource).toContain("cls: 'ms-writing-tracker'");
    expect(mainSource).toContain("cls: 'ms-writing-goal-indicator'");
    expect(mainSource).toContain("cls: 'ms-writing-goal-popover'");
    expect(styles).toMatch(
      /\.ms-writing-goal-ring\s*\{[^}]*conic-gradient\([^}]*var\(--ms-goal-progress/s,
    );
  });
});

describe('final Ulixes writing chrome regressions', () => {
  it('uses one blue selected-sheet state instead of a theme focus ring plus grey selection', () => {
    const acceptanceStyles = styles.slice(styles.lastIndexOf('0.7.18 — consolidated acceptance overrides'));
    expect(acceptanceStyles).toMatch(
      /\.manuscript-studio-sheet-list\s+\.ms-sheet-row\.is-active\s*\{[^}]*background:\s*#0a84ff;[^}]*box-shadow:\s*none;/s,
    );
    expectScoped('.manuscript-studio-sheet-list .ms-sheet-row.is-active', 'background', '#0a84ff');
    expectScoped('.manuscript-studio-sheet-list .ms-sheet-row.is-active', 'box-shadow', 'none');
    // Focus selects the blue token, while an inactive list keeps the softer tint.
    const rows = cascade.groups.get('.is-active.ms-sheet-row {background}').entries;
    for (const [state, value, important] of [
      ['.ms-focus-zone-sheet-list', 'var(--ms-ulysses-blue-selection)', false],
      [':not(.ms-focus-zone-sheet-list)', 'var(--ms-ulysses-soft-selection)', false],
    ] as const) {
      const selector = `body.manuscript-light${state} .manuscript-studio-sheet-list .ms-sheet-row.is-active`;
      expect(rows.filter((d: { selector: string }) => componentSelector(d.selector) === selector).at(-1))
        .toMatchObject({ value, important, context: [] });
    }
    expect(acceptanceStyles).not.toMatch(
      /body:is\(\.manuscript-studio-notes-mode,\s*\.manuscript-studio-project-mode\)\s*\.manuscript-studio-sheet-list\s+\.ms-sheet-row\.is-active/s,
    );
    expect(acceptanceStyles).toMatch(
      /\.ms-sheet-row\.is-active[\s\S]*?\.ms-sheet-main:focus-visible\s*\{[^}]*outline-color:\s*color-mix\(in srgb,\s*#fff 78%,\s*transparent\);/s,
    );
    expect(winningDeclaration(cascade, '.ms-sheet-main', 'outline-color')).toMatchObject({
      selector: '.manuscript-studio-sheet-list .ms-sheet-row.is-active .ms-sheet-main:focus-visible',
      value: 'color-mix(in srgb, #fff 78%, transparent)', important: false, context: [],
    });
  });

  it('keeps prose at the quieter Ulysses scale in both editor modes', () => {
    // The writing leaf still publishes the quieter Ulysses body variable.
    expect(winningValue(styles, '.ms-writing-leaf', '--ms-editor-font-size')).toBe('14.5px');

    // "Both editor modes" is the real contract: Live Preview (.cm-content and
    // .cm-line) and Reading view (.markdown-preview-view) must resolve to ONE
    // prose size under the same writing leaf, at normal priority.
    const prose = winningValue(styles, '.cm-content', 'font-size');
    expect(prose).toBe('15px');
    expect(winningValue(styles, '.cm-line', 'font-size')).toBe(prose);
    expect(winningValue(styles, '.markdown-preview-view', 'font-size')).toBe(prose);
    expect(winningDeclaration(cascade, '.cm-content', 'font-size')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .markdown-source-view.mod-cm6 .cm-content',
      context: [], important: false,
    });
    expect(winningDeclaration(cascade, '.cm-line', 'font-size')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .markdown-source-view.mod-cm6 .cm-line',
      context: [], important: false,
    });
    expect(winningDeclaration(cascade, '.markdown-preview-view', 'font-size')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .markdown-preview-view',
      context: [], important: false,
    });

    // Hide the file label and retain the manuscript's own H1 styling.
    expect(winningValue(styles, '.inline-title', 'display')).toBe('none');
    expectWinner(winningDeclaration(cascade, '.inline-title', 'display'), '.ms-sheet-editor .inline-title', 'none');
    expect(winningValue(styles, '.HyperMD-header-1', 'font-size')).toBe('18px');
    expect(winningDeclaration(cascade, '.HyperMD-header-1', 'font-size')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .markdown-source-view.mod-cm6 .HyperMD-header-1',
      context: [], important: false,
    });
  });

  it('adds a safe leading inset to the library tree', () => {
    const acceptanceStyles = styles.slice(styles.lastIndexOf('0.7.21 — persistent identity'));
    expect(acceptanceStyles).toMatch(
      /\.manuscript-studio-library:not\(\.manuscript-studio-sheet-list\)[\s\S]*?>\s*\.ms-library-shell\s*\{[^}]*padding-left:\s*44px/s,
    );
  });

  it('reduces the document toolbar to Ulysses frequent actions', () => {
    const acceptanceStyles = styles.slice(styles.lastIndexOf('0.7.21 — persistent identity'));
    expect(mainSource).toContain('ms-sheet-export-toggle ms-sheet-share-toggle');
    expect(mainSource).toContain('void this.exportWritingFile(current)');
    expect(mainSource).toContain("cls: 'view-action clickable-icon ms-sheet-find-toggle'");
    expect(mainSource).toContain("cls: 'view-action clickable-icon ms-dashboard-toggle'");
    expect(acceptanceStyles).toMatch(
      /\.view-actions[\s\S]*?>\s*:not\(\.ms-sheet-share-toggle,\s*\.ms-sheet-find-toggle,\s*\.ms-dashboard-toggle\)\s*\{[^}]*display:\s*none;/s,
    );
    expectScoped('body.manuscript-light .ms-writing-leaf .view-actions > :not(.ms-sheet-share-toggle, .ms-sheet-find-toggle, .ms-dashboard-toggle)', 'display', 'none');
  });

  it('does not resurrect the old mobile back arrow inside the desktop sheet list', () => {
    const acceptanceStyles = styles.slice(styles.lastIndexOf('0.7.21 — persistent identity'));
    scopedStyles(analyse(acceptanceStyles))('body:not(.is-mobile) .manuscript-studio-sheet-list .ms-mobile-structure-button', 'display', 'none');
    expectScoped('body:not(.is-mobile) .manuscript-studio-sheet-list .ms-mobile-structure-button', 'display', 'none');
  });

  it('keeps Ulysses filter and compose actions visible under Cupertino', () => {
    const acceptanceStyles = styles.slice(styles.lastIndexOf('0.7.21 — persistent identity'));
    expect(librarySource).toContain("this.iconButton('f7-square-pen'");
    expect(acceptanceStyles).toMatch(
      /\.ms-sheet-list-toolbar[\s\S]*?>\s*\.ms-sheet-toolbar-action\s*\{[^}]*display:\s*inline-flex;[^}]*visibility:\s*visible;[^}]*opacity:\s*1;/s,
    );
    expectScoped('.manuscript-studio-sheet-list .ms-sheet-list-toolbar > .ms-sheet-toolbar-action', 'visibility', 'visible');
    expect(winningDeclaration(cascade, '.ms-sheet-toolbar-action', 'display')).toMatchObject({
      selector: '.manuscript-studio-sheet-list .ms-sheet-list-toolbar > .ms-sheet-toolbar-action',
      value: 'inline-flex', important: false, context: [],
    });
    expect(winningDeclaration(cascade, '.ms-sheet-toolbar-action', 'opacity')).toMatchObject({
      selector: '.manuscript-studio-sheet-list .ms-sheet-list-toolbar > .ms-sheet-toolbar-action',
      value: '1', important: false, context: [],
    });
  });

  it('keeps the mounted writing leaf and uses a CM6 scroll fallback for Outline jumps', () => {
    expect(mainSource).toContain('mountedView instanceof MarkdownView');
    expect(mainSource).toContain('codeMirror.dispatch({');
    expect(mainSource).toContain('scrollIntoView: true');
  });

  it('hides the root Obsidian tab strip for the active Ulixes document group', () => {
    expect(mainSource).toContain('writingTabsByPath');
    expect(mainSource).toContain("toggleClass('manuscript-studio-document-tabs'");
    expect(styles).toMatch(
      /\.workspace-tabs\.manuscript-studio-document-tabs\s*>\s*\.workspace-tab-header-container[^{]*\{\s*display:\s*none;/s,
    );
    expectScoped('body:not(.is-mobile) .workspace-tabs.manuscript-studio-document-tabs > .workspace-tab-header-container', 'display', 'none');
  });
});
