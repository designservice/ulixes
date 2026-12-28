import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyse, winningValue } from '../scripts/css-cascade.mjs';
import { scopedStyles } from './scoped-styles';
import { desktopWinners } from '../scripts/desktop-cascade.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const expectScoped = scopedStyles(analyse(readFileSync(path.join(root, 'styles.css'), 'utf8')));

function json(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(root, file), 'utf8')) as Record<string, unknown>;
}

/* Read once, at module scope, the way every other contract file here does.
   These seven reads used to sit inside the test body, where they competed
   with 85 other test files for synchronous I/O and blew the 15s timeout often
   enough to be noise — a contract that cries wolf is a contract people learn
   to ignore. Collection is not on the clock; the assertions are. */
const BRANDED_FILES = [
  'src/main.ts',
  'src/settings.ts',
  'src/views/library-view.ts',
  'manifest.json',
  'package.json',
  'README.md',
  'README.zh-CN.md',
  'LICENSE',
  'esbuild.config.mjs',
  /* `outputs/` is a build product and gitignored, so a fresh clone does not
     have it — reading it unconditionally made this contract fail for anyone
     who had not packaged a release locally, reviewers included. It is still
     checked when it happens to be there. */
  'outputs/迁移与安装说明.md',
];
/* Only the build product may be absent; every other entry must exist, or
   renaming a file out from under this contract would silently empty it. */
const OPTIONAL_BRANDED = new Set(['outputs/迁移与安装说明.md']);
const brandedContent = BRANDED_FILES
  .filter((file) => !OPTIONAL_BRANDED.has(file) || existsSync(path.join(root, file)))
  .map((file) => readFileSync(path.join(root, file), 'utf8'))
  .join('\n');

describe('Ulixes release contract', () => {
  it('ships one identity across manifest, package and versions', () => {
    const manifest = json('manifest.json');
    const packageJson = json('package.json');
    const versions = json('versions.json');

    /* The id is what Obsidian installs into and keeps settings under, so it
       matches the product rather than trailing an older working name. */
    expect(manifest.id).toBe('ulixes');
    expect(manifest.name).toBe('Ulixes');
    expect(packageJson.name).toBe('obsidian-ulixes');
    expect(packageJson.version).toBe(manifest.version);
    expect(versions[String(manifest.version)]).toBe(manifest.minAppVersion);
  });

  it('keeps the former product names out of user-facing files', () => {
    /* Rewriting this as a positive assertion once removed the contract
       entirely: `manifest.json` alone contains the current name, so it passed
       whatever the other files said. The superseded names are working names,
       not anything private, and guarding them means writing them. */
    expect(brandedContent).not.toMatch(/Odyssey Writer|odyssey-writer|Ulysses Mode|稿坊|Manuscript Studio|obsidian-ulysses-mode/);
    expect(brandedContent).toMatch(/Ulixes/);
    // Empty content would pass the negative assertion without checking anything.
    expect(brandedContent.length).toBeGreaterThan(10_000);
  });

  it('keeps library navigation flat across Obsidian themes', () => {
    const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
    const resetStart = styles.indexOf('.manuscript-studio-library button.ms-home-entry,');
    const resetEnd = styles.indexOf('}', resetStart);
    const reset = styles.slice(resetStart, resetEnd);

    expect(resetStart).toBeGreaterThan(-1);
    expect(reset).toContain('.manuscript-studio-library button.ms-group-main');
    expect(reset).toContain('.manuscript-studio-library button.ms-sheet-main');
    expect(reset).toContain('appearance: none');
    expect(reset).toContain('box-shadow: none');
    expect(reset).toContain('background-image: none');
    expect(styles).toMatch(/\.ms-home-entry\s*\{[^}]*justify-content: flex-start;/s);
    expect(styles).toMatch(/\.ms-group-main\s*\{[^}]*justify-content: flex-start;/s);
    expect(styles).toMatch(/\.ms-sheet-main\s*\{[^}]*display: block;[^}]*width: 100%;/s);
  });

  it('hides the filename on every Ulixes Markdown pane independent of import metadata', () => {
    const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
    const source = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
    expect(styles).toMatch(/\.ms-sheet-editor\s+\.inline-title\s*\{[^}]*display:\s*none;/s);
    expectScoped('.ms-sheet-editor .inline-title', 'display', 'none');
    expect(source).toContain("toggleClass('ms-sheet-editor', isWritingLeaf)");
    expect(source).toContain("removeClass('ms-writing-leaf', 'ms-sheet-editor'");
    expect(styles).not.toContain('.ms-ulysses-import-leaf');
  });

  it('mounts navigation and the stable middle sheet list as independent Obsidian leaves', () => {
    const view = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
    const sheetView = readFileSync(path.join(root, 'src/views/sheet-list-view.ts'), 'utf8');
    const main = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
    const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

    expect(view).toContain("'f7-panel-left'");
    expect(view).toContain('leftSplit.collapse()');
    expect(view).toContain('leftSplit.expand()');
    expect(sheetView).toContain('extends ItemView');
    expect(sheetView).toContain("'f7-panel-left'");
    expect(sheetView).not.toContain("'panel-left-open'");
    expect(main).toContain("createLeafBySplit(editorAnchor, 'vertical', true)");
    expect(main).toContain('VIEW_TYPE_WRITER_SHEET_LIST');
    expect(styles).toMatch(/\.manuscript-studio-sheet-list\s*>\s*\.ms-sheet-list-host/s);
    expect(styles).toMatch(/\.manuscript-studio-library:not\(\.manuscript-studio-sheet-list\)/s);
  });

  it('keeps the navigation and sheet-list boundaries natively resizable', () => {
    const sheetView = readFileSync(path.join(root, 'src/views/sheet-list-view.ts'), 'utf8');
    const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
    const leftDockRules = [...styles.matchAll(
      /\.workspace-split\.mod-left-split\s*\{([^}]*)\}/gs,
    )].map((match) => match[1]).join('\n');

    expect(leftDockRules).not.toMatch(/(?:^|\n)\s*width\s*:[^;]+!important/);
    expect(sheetView).toContain(".closest<HTMLElement>('.workspace-tabs')");
    expect(sheetView).toContain("addClass('ms-sheet-list-tabs')");
    expect(sheetView).toContain("removeClass('ms-sheet-list-tabs')");
    expect(styles).toContain(
      '.workspace-split[data-ms-layout~="pane-parent"][data-ms-layout~="sheet-tabs"]',
    );
    expect(styles).toContain(
      '.workspace-leaf-resize-handle[data-ms-layout~="before-pane"][data-ms-layout~="sheet-tabs"]',
    );
    expect(styles).toContain('width: 9px;');
    expect(styles).toContain('cursor: col-resize;');
    expectScoped('body:not(.is-mobile):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .workspace-split > .workspace-leaf-resize-handle[data-ms-layout~="before-pane"]:is([data-ms-layout~="library-tabs"], [data-ms-layout~="sheet-tabs"])', 'pointer-events', 'auto');
    expect(styles).toContain('max-width: none;');
  });

  it('separates the sheet toolbar from the selected group heading', () => {
    const view = readFileSync(path.join(root, 'src/views/sheet-list-view.ts'), 'utf8');
    const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

    expect(view).toContain('promoteHeadingActionsToToolbar(staging)');
    expect(view).toContain("toolbar.className = 'ms-sheet-list-toolbar'");
    expect(view).toContain("column.querySelector<HTMLElement>('.ms-sheets .ms-section-heading')");
    expect(view).toContain("item.classList.contains('ms-sheet-toolbar-action')");
    expect(view).toContain('toolbar.dataset.actionCount = String(toolbarActions.length)');
    expect(view).not.toContain('toolbar.append(actions)');

    // Row one: the toolbar is a fixed band that neither grows nor shrinks.
    // Asserted as cascade outcomes — the literal `flex: 0 0 52px` the old regex
    // matched is a dead 2-class rule; the band is driven by the shared toolbar
    // token now, and the winning declarations say so.
    expect(winningValue(styles, '.ms-sheet-list-toolbar', 'display')).toBe('flex');
    expect(winningValue(styles, '.ms-sheet-list-toolbar', 'flex')).toBe(
      '0 0 var(--ms-ulysses-toolbar-height)',
    );
    expect(winningValue(styles, '.ms-sheet-list-toolbar', 'height')).toBe(
      'var(--ms-ulysses-toolbar-height)',
    );
    expect(winningValue(styles, '.ms-sheet-list-toolbar', 'min-height')).toBe(
      'var(--ms-ulysses-toolbar-height)',
    );
    // The edge between the two rows. The winning `border-bottom` still declares
    // the hairline, but the same selector's `border: 0 !important` is written
    // later, so the browser draws no rule and the band separates by its own
    // fill. Both facts are pinned: whichever one moves, this test speaks.
    expect(winningValue(styles, '.ms-sheet-list-toolbar', 'border-bottom')).toBe(
      '1px solid var(--ms-ulysses-hairline)',
    );
    expect(winningValue(styles, '.ms-sheet-list-toolbar', 'border')).toBe('0');

    // Row two: the selected group heading is a separate, differently sized row
    // stacked under the toolbar (toolbar order 0 by default → heading 1 → list 2).
    expect(winningValue(styles, '.ms-section-heading', 'order')).toBe('1');
    /* Desktop contract: the phone slots its search row between the heading and
       the list, so the list is one further down there. */
    expect(desktopWinners(styles).get('.ms-sheet-list {order}')).toBe('2');
    expect(winningValue(styles, '.ms-sheet-list-toolbar', 'order')).toBeNull();
    /* Desktop contract: the phone gives this heading its own geometry, and a
       flat cascade query cannot tell the two platforms apart. */
    const desktop = desktopWinners(styles);
    expect(desktop.get('.ms-section-heading {height}')).toBe('var(--ms-list-heading, 48px)');
    expectScoped('body.manuscript-light .manuscript-studio-sheet-list .ms-section-heading', 'height', 'var(--ms-list-heading, 48px)');
    expect(desktop.get('.ms-section-heading {min-height}')).toBe('var(--ms-list-heading, 48px)');
    expectScoped('body.manuscript-light .manuscript-studio-sheet-list .ms-section-heading', 'min-height', 'var(--ms-list-heading, 48px)');
    // The winning rule writes the `padding` shorthand, then a later rule on the
    // same selector re-writes only the bottom longhand — assert both, or the
    // measured 9px gap under the title can drift unnoticed.
    expect(desktop.get('.ms-section-heading {padding}')).toBe('0 16px');
    expect(desktop.get('.ms-section-heading {padding-bottom}')).toBe('9px');
    /* Also a desktop contract: the phone centres this heading, because there it
       is a nav bar rather than a caption sitting on the list's top edge. */
    expect(desktop.get('.ms-section-heading {align-items}')).toBe('flex-end');
  });

  it('separates the inspector window control from its compact five-tab ribbon', () => {
    const dashboard = readFileSync(path.join(root, 'src/views/dashboard-view.ts'), 'utf8');
    const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

    expect(dashboard).toContain("cls: 'ms-dashboard-toolbar'");
    expect(dashboard).toContain("cls: 'clickable-icon ms-dashboard-close'");
    expect(dashboard.indexOf("cls: 'ms-dashboard-toolbar'")).toBeLessThan(
      dashboard.indexOf("cls: 'ms-dashboard-tabs'"),
    );
    // The window-control row and the tab ribbon are two separate bands, each on
    // the shared Ulysses toolbar datum. The 0.7.39 marker the old regex anchored
    // on was only saying "the rule below wins"; the cascade answers that itself.
    expect(winningValue(styles, '.ms-dashboard-toolbar', 'display')).toBe('flex');
    expect(winningValue(styles, '.ms-dashboard-toolbar', 'height')).toBe(
      'var(--ms-ulysses-toolbar-height)',
    );
    expect(winningValue(styles, '.ms-dashboard-toolbar', 'min-height')).toBe(
      'var(--ms-ulysses-toolbar-height)',
    );
    // Compact five-tab ribbon: one equal column per tab, five unless the view
    // overrides the count.
    expect(winningValue(styles, '.ms-dashboard-tabs', 'display')).toBe('grid');
    expect(winningValue(styles, '.ms-dashboard-tabs', 'grid-template-columns')).toBe(
      'repeat(var(--ms-inspector-tab-count, 5), minmax(0, 1fr))',
    );
    expect(winningValue(styles, '.ms-dashboard-tabs', 'height')).toBe(
      'var(--ms-ulysses-toolbar-height)',
    );
  });

  it('uses one Ulysses-style document toolbar without a duplicate filename bar', () => {
    const main = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
    const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

    expect(main).toContain("'.ms-sheet-export-toggle'");
    expect(main).toContain("setIcon(exportToggle, 'f7-square-arrow-up')");
    expect(main).toContain('void this.exportWritingFile(current)');
    expect(main).toContain("'.ms-sheet-find-toggle'");
    expect(main).toContain("'.ms-dashboard-toggle'");
    expect(styles).toMatch(
      /\.ms-writing-leaf \.view-header-title-container\s*\{[^}]*display:\s*none\s*;/s,
    );
  });

  it('lets Obsidian Live Preview hide Markdown punctuation', () => {
    const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

    expect(styles).not.toMatch(/\.cm-formatting-(?:header|list|quote)[\s\S]{0,220}opacity:\s*0\.96\s*!important/);
    expect(styles).toContain("never\n   forces #, -, >, or inline punctuation to stay on screen");
  });
});
