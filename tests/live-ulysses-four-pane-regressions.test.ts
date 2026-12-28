import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyse, groupKey, winningDeclaration, winningValue } from '../scripts/css-cascade.mjs';
import { expectWinner, scopedStyles } from './scoped-styles';
import { desktopWinners, reachesDesktop } from '../scripts/desktop-cascade.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const cascade = analyse(styles);
const expectScoped = scopedStyles(cascade);

const sheetListView = readFileSync(path.join(root, 'src/views/sheet-list-view.ts'), 'utf8');
const libraryView = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const main = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const acceptance = styles.slice(styles.lastIndexOf('0.7.23 — live Ulysses four-pane acceptance'));

describe('live Ulysses four-pane acceptance', () => {
  it('always mounts the independent middle toolbar before the group title', () => {
    expect(sheetListView).toContain("host.matches('.ms-project-sheets-column')");
    expect(sheetListView).toContain("column.querySelector(':scope > .ms-sheet-list-toolbar')?.remove()");
    expect(sheetListView).toContain("column.querySelector<HTMLElement>('.ms-sheets .ms-section-heading')");
    expect(sheetListView).toContain("toolbar.dataset.actionCount = String(toolbarActions.length)");
    expect(sheetListView).toContain('column.insertBefore(toolbar, column.firstChild)');

    // The mounted toolbar is an independent band, not a stretchy header: it
    // neither grows nor shrinks, and its height is the one toolbar datum.
    // The 0.7.23 block still spells 52px; a later pass with the same reach
    // replaced it with the token, so the token is what the browser uses.
    expect(winningValue(styles, '.ms-sheet-list-toolbar', 'flex')).toBe('0 0 var(--ms-ulysses-toolbar-height)');
    expect(winningValue(styles, '.ms-sheet-list-toolbar', 'height')).toBe('var(--ms-ulysses-toolbar-height)');
    expect(winningValue(styles, '.ms-sheet-list-toolbar', 'min-height')).toBe('var(--ms-ulysses-toolbar-height)');
    expect(winningDeclaration(cascade, '.ms-sheet-list-toolbar', 'flex')).toMatchObject({
      selector: 'body.manuscript-light .manuscript-studio-sheet-list .ms-sheet-list-toolbar',
      context: [], important: false,
    });
    expect(winningDeclaration(cascade, '.ms-sheet-list-toolbar', 'height')).toMatchObject({
      selector: 'body.manuscript-light .manuscript-studio-sheet-list .ms-sheet-list-toolbar',
      context: [], important: false,
    });
    // …and the token resolves to one number for the whole chrome.
    expect(winningValue(styles, '.manuscript-light', '--ms-ulysses-toolbar-height')).toBe('42px');
  });

  it('reserves a real macOS toolbar safety row above All in every desktop mode', () => {
    // The safety row above All is a real element now — .ms-library-toolbar —
    // aligned with the other panes, with a left inset that clears the
    // macOS traffic lights. The 0.7.23 spelling (52px of shell padding plus a
    // painted ::before band) is still in the file and loses on every property.
    expect(winningValue(styles, '.ms-library-toolbar', 'height')).toBe('var(--ms-ulysses-toolbar-height)');
    expect(winningValue(styles, '.ms-library-toolbar', 'min-height')).toBe('var(--ms-ulysses-toolbar-height)');
    expect(winningValue(styles, '.ms-library-toolbar', 'padding')).toBe('0 7px 0 70px');
    expect(winningValue(styles, '.ms-library-toolbar', 'border-bottom')).toBe('0');
    expect(winningDeclaration(cascade, '.ms-library-toolbar', 'height')).toMatchObject({
      selector: 'body:not(.is-mobile) .workspace-tabs.ms-library-tabs .ms-library-toolbar',
      context: [], important: false,
    });
    // The shell no longer reserves the row itself: its winning padding is the
    // shorthand, so the top edge is 0 and the earlier padding-top: 46px is dead.
    expect(winningValue(styles, '.ms-library-shell', 'padding')).toBe('0');
    // The ::before band keeps its geometry in the cascade but is switched off,
    // so the row can never be painted twice.
    expect(winningValue(styles, '.ms-library-shell::before', 'height')).toBe('48px');
    expect(winningValue(styles, '.ms-library-shell::before', 'border-bottom')).toBe('1px solid var(--ms-ulysses-hairline)');
    expect(winningValue(styles, '.ms-library-shell::before', 'display')).toBe('none');
    expect(winningValue(styles, '.ms-library-shell::before', 'content')).toBe('none');

    // "in every desktop mode" — nothing that decides the row's geometry is
    // gated on macOS-not-fullscreen, or on any @media/@supports condition.
    for (const [key, property] of [
      ['.ms-library-toolbar', 'height'],
      ['.ms-library-toolbar', 'padding'],
      ['.ms-library-shell', 'padding'],
    ] as const) {
      const decl = winningDeclaration(styles, key, property);
      expect(decl?.selector).not.toContain('mod-macos');
      expect(decl?.selector).not.toContain('is-fullscreen');
      expect(decl?.context).toEqual([]);
    }

    // The corner toggle stays pinned inside that row's right end. `inset` and
    // the later `inset-inline` are one box to the browser: the block edge comes
    // from the shorthand (12px), the inline edge from the logical longhand
    // (9px), which is written later at the same specificity and importance.
    expect(winningValue(styles, '.ms-structure-corner-toggle', 'inset')).toBe('12px 13px auto auto');
    expect(winningValue(styles, '.ms-structure-corner-toggle', 'inset-inline')).toBe('auto 9px');
    expect(winningValue(styles, '.ms-structure-corner-toggle', 'opacity')).toBe('1');
    expect(winningDeclaration(cascade, '.ms-structure-corner-toggle', 'inset')).toMatchObject({
      selector: 'body:not(.is-mobile):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .ms-library-shell > .ms-structure-corner-toggle',
      context: [], important: false,
    });
    expect(winningDeclaration(cascade, '.ms-structure-corner-toggle', 'opacity')).toMatchObject({
      selector: 'body:not(.is-phone):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .ms-library-shell:is(:hover, :focus-within) > .ms-structure-corner-toggle',
      context: [], important: false,
    });
  });

  it('keeps library selection inset and Inspector dates on one shared grid', () => {
    // The selection pill fills its scroller exactly (overflowing it clipped the
    // rounded corners); the inset that keeps it clear of the pane edge is the
    // scroller's own 10px padding.
    expect(winningValue(styles, '.ms-group-row', 'width')).toBe('100%');
    expect(winningValue(styles, '.ms-group-row', 'margin-inline')).toBe('0');
    /* Desktop contract: a phone Project draws its rows as one card and squares
       the corners of every row but the run's ends, so a flat cascade query
       reads the phone's 0 as the winner. */
    expect(desktopWinners(styles).get('.ms-group-row {border-radius}')).toBe('7px');
    expect(cascade.groups.get('.ms-group-row {border-radius}').entries.filter(reachesDesktop).at(-1)).toMatchObject({
      selector: 'body.manuscript-light:is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .manuscript-studio-library:not(.manuscript-studio-sheet-list) .ms-group-row',
      value: '7px', important: false, context: [],
    });
    expect(winningValue(styles, '.ms-library-shell', 'padding')).toBe('0');

    // The Inspector's tab strip sits on the same toolbar datum as the panes.
    expect(winningValue(styles, '.ms-dashboard-tabs', 'height')).toBe('var(--ms-ulysses-toolbar-height)');
    expect(winningValue(styles, '.ms-dashboard-tabs', 'min-height')).toBe('var(--ms-ulysses-toolbar-height)');
    expect(winningDeclaration(cascade, '.ms-dashboard-tabs', 'height')).toMatchObject({
      selector: 'body.manuscript-light .ms-dashboard-tabs',
      context: [], important: false,
    });

    // One metric grid: a single grid-template-columns wins for every
    // .ms-dashboard-metric, so Created and Modified split identically.
    expect(winningValue(styles, '.ms-dashboard-metric', 'grid-template-columns')).toBe('minmax(0, 1fr) auto');
    expect(winningDeclaration(cascade, '.ms-dashboard-metric', 'grid-template-columns')).toMatchObject({
      selector: 'body.manuscript-light .ms-dashboard-panel .ms-dashboard-metric',
      context: [], important: false,
    });
  });

  it('keeps the collapsed library recoverable from the visible sheet toolbar', () => {
    expect(sheetListView).toContain('event.preventDefault()');
    expect(sheetListView).toContain('event.stopPropagation()');
    expect(sheetListView).toContain("if (leftSplit.collapsed !== false && 'expand' in leftSplit) leftSplit.expand()");
    expect(sheetListView).toContain('this.setNavigationCollapsed(false)');
    expect(sheetListView).toContain("host.querySelector<HTMLElement>('.ms-sheet-list-toolbar') ?? host");
    expect(sheetListView).toContain('toolbar.insertBefore(button, toolbar.firstChild)');
    expect(styles).toMatch(
      /\.ms-sheet-list-toolbar[\s\S]*?> \.ms-sheet-list-navigation-reveal\s*\{[^}]*position:\s*static;[^}]*margin:\s*0 1px 0 auto;[^}]*pointer-events:\s*auto;/s,
    );
    expectScoped('.manuscript-studio-sheet-list .ms-sheet-list-toolbar > .ms-sheet-list-navigation-reveal', 'pointer-events', 'auto');
    expect(winningDeclaration(cascade, '.ms-sheet-list-navigation-reveal', 'position')).toMatchObject({
      selector: '.manuscript-studio-sheet-list .ms-sheet-list-toolbar > .ms-sheet-list-navigation-reveal',
      value: 'static', important: false, context: [],
    });
    expect(winningDeclaration(cascade, '.ms-sheet-list-navigation-reveal', 'margin')).toMatchObject({
      selector: '.manuscript-studio-sheet-list .ms-sheet-list-toolbar > .ms-sheet-list-navigation-reveal',
      value: '0 1px 0 auto', important: false, context: [],
    });
    expect(libraryView).toContain("':scope > .ms-sheet-list-navigation-reveal'");
    expect(libraryView).toContain('...(navigationReveal ? [navigationReveal] : [])');
    expect(libraryView).toContain('toolbar.dataset.actionCount = String(toolbarActions.length)');
  });

  it('marks both native tabs and leaves their two resize seams draggable', () => {
    expect(libraryView).toContain("?.addClass('ms-library-tabs')");
    expect(libraryView).toContain("?.removeClass('ms-library-tabs')");
    expect(sheetListView).toContain("?.addClass('ms-sheet-list-tabs')");

    // Both marked tab containers may be dragged narrow and have no upper bound.
    // The winning min-width is 176px, written over the 180px the
    // 0.7.23 block asked for; the rule that wins covers both marked containers.
    expect(winningValue(styles, '.workspace-tabs', 'min-width')).toBe('176px');
    expect(winningValue(styles, '.workspace-tabs', 'max-width')).toBe('none');
    expect(winningDeclaration(cascade, '.workspace-tabs', 'max-width')).toMatchObject({
      selector: 'body:not(.is-mobile) .workspace-tabs:is(.ms-library-tabs, .ms-sheet-list-tabs)',
      context: [], important: false,
    });
    const width = winningDeclaration(styles, '.workspace-tabs', 'min-width');
    expect(width?.selector).toContain('.ms-library-tabs');
    expect(width?.selector).toContain('.ms-sheet-list-tabs');

    // …and the seam beside either of them stays a live col-resize target.
    expect(winningValue(styles, '.workspace-leaf-resize-handle', 'display')).toBe('block');
    expect(winningValue(styles, '.workspace-leaf-resize-handle', 'pointer-events')).toBe('auto');
    expect(winningValue(styles, '.workspace-leaf-resize-handle', 'cursor')).toBe('col-resize');
    expectWinner(winningDeclaration(cascade, '.workspace-leaf-resize-handle', 'pointer-events'), 'body:not(.is-mobile):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .workspace-split > .workspace-leaf-resize-handle[data-ms-layout~="before-pane"]:is([data-ms-layout~="library-tabs"], [data-ms-layout~="sheet-tabs"])', 'auto');
    expectWinner(winningDeclaration(cascade, '.workspace-leaf-resize-handle', 'cursor'), 'body:not(.is-mobile):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .workspace-split > .workspace-leaf-resize-handle[data-ms-layout~="before-pane"]:is([data-ms-layout~="library-tabs"], [data-ms-layout~="sheet-tabs"])', 'col-resize');
    const seam = winningDeclaration(styles, '.workspace-leaf-resize-handle', 'pointer-events');
    expect(seam?.selector).toContain('[data-ms-layout~="library-tabs"]');
    expect(seam?.selector).toContain('[data-ms-layout~="sheet-tabs"]');
  });

  it('keeps hidden-markup headings restrained while tables follow body scale', () => {
    // Reading view and Live Preview are two keys for one contract, so assert
    // both: hiding the Markdown hashes must not change the heading scale.
    expect(winningValue(styles, '.markdown-preview-view h1', 'font-size')).toBe('18px');
    expect(winningValue(styles, '.HyperMD-header-1', 'font-size')).toBe('18px');
    // Level two was pulled down onto the body token by a later pass; the 16.5px
    // the 0.7.23 block wrote is still in the file and loses.
    expect(winningValue(styles, '.markdown-preview-view h2', 'font-size')).toBe('var(--ms-editor-font-size, 14.5px)');
    expect(winningValue(styles, '.HyperMD-header-2', 'font-size')).toBe('var(--ms-editor-font-size, 14.5px)');
    expect(winningValue(styles, '.markdown-preview-view h3', 'font-size')).toBe('15.5px');
    expect(winningValue(styles, '.HyperMD-header-3', 'font-size')).toBe('15.5px');
    expect(winningDeclaration(cascade, '.HyperMD-header-1', 'font-size')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .markdown-source-view.mod-cm6 .HyperMD-header-1',
      context: [], important: false,
    });
    expect(winningDeclaration(cascade, '.HyperMD-header-2', 'font-size')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .markdown-source-view.mod-cm6 .HyperMD-header-2',
      context: [], important: false,
    });
    expect(winningDeclaration(cascade, '.HyperMD-header-3', 'font-size')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .markdown-source-view.mod-cm6 .HyperMD-header-3',
      context: [], important: false,
    });

    // Tables follow the body scale in both modes. These rules end in :is(...),
    // so ask the analyser for the key rather than guessing it.
    const previewTables = groupKey(
      'body.manuscript-light .ms-writing-leaf .markdown-preview-view :is(table, thead, tbody, tr, th, td)',
    );
    const liveTables = groupKey(
      'body.manuscript-light .ms-writing-leaf .markdown-source-view.mod-cm6 :is(.HyperMD-table-row, .cm-table-widget, .cm-table-widget table, .cm-table-widget thead, .cm-table-widget tbody, .cm-table-widget tr, .cm-table-widget th, .cm-table-widget td)',
    );
    expect(winningValue(styles, previewTables, 'font-size')).toBe('13.25px');
    expect(winningValue(styles, liveTables, 'font-size')).toBe('13.25px');
    expect(winningDeclaration(cascade, previewTables, 'font-size')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .markdown-preview-view :is(table, thead, tbody, tr, th, td)',
      context: [], important: false,
    });
    expect(winningDeclaration(cascade, liveTables, 'font-size')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .markdown-source-view.mod-cm6 :is( .HyperMD-table-row, .cm-table-widget, .cm-table-widget table, .cm-table-widget thead, .cm-table-widget tbody, .cm-table-widget tr, .cm-table-widget th, .cm-table-widget td )',
      context: [], important: false,
    });

    const previewCells = groupKey('body.manuscript-light .ms-writing-leaf .markdown-preview-view :is(th, td)');
    const widgetCells = groupKey(
      'body.manuscript-light .ms-writing-leaf .markdown-source-view.mod-cm6 .cm-table-widget :is(th, td)',
    );
    expect(winningValue(styles, previewCells, 'padding')).toBe('5px 7px');
    expect(winningValue(styles, widgetCells, 'padding')).toBe('5px 7px');
    expect(winningDeclaration(cascade, previewCells, 'padding')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .markdown-preview-view :is(th, td)',
      context: [], important: false,
    });
    expect(winningDeclaration(cascade, widgetCells, 'padding')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .markdown-source-view.mod-cm6 .cm-table-widget :is(th, td)',
      context: [], important: false,
    });
  });

  it('locks the final writing chrome to one quiet Ulysses toolbar datum', () => {
    // The writing header uses the same desktop height for all constraints.
    expect(winningValue(styles, '.view-header', 'height')).toBe('var(--ms-ulysses-toolbar-height)');
    expect(winningValue(styles, '.view-header', 'min-height')).toBe('var(--ms-ulysses-toolbar-height)');
    expect(winningDeclaration(cascade, '.view-header', 'height')).toMatchObject({
      selector: 'body:not(.is-mobile).manuscript-light .ms-writing-leaf .view-header',
      context: [], important: false,
    });
    expect(winningValue(styles, '.view-header', 'max-height')).toBe('var(--ms-ulysses-toolbar-height)');
    expect(winningValue(styles, '.ms-dashboard-tabs', 'height')).toBe('var(--ms-ulysses-toolbar-height)');
    expect(winningValue(styles, '.manuscript-light', '--ms-ulysses-toolbar-height')).toBe('42px');

    // Compact circular hit regions in that row. The 0.7.27 block asked for
    // 32px; three later passes at the same reach settled on 30px.
    const toggles = groupKey(
      'body.manuscript-light .ms-writing-leaf .view-actions > :is(.ms-sheet-share-toggle, .ms-sheet-find-toggle, .ms-dashboard-toggle)',
    );
    expect(winningValue(styles, toggles, 'width')).toBe('30px');
    expect(winningValue(styles, toggles, 'height')).toBe('30px');
    expectWinner(winningDeclaration(cascade, toggles, 'width'), 'body.manuscript-light .ms-writing-leaf .view-actions > :is(.ms-sheet-share-toggle, .ms-sheet-find-toggle, .ms-dashboard-toggle)', '30px');
    expect(winningDeclaration(cascade, toggles, 'height')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .view-actions > :is(.ms-sheet-share-toggle, .ms-sheet-find-toggle, .ms-dashboard-toggle)',
      context: [], important: false,
    });

    expect(main).toContain("'aria-pressed': 'false'");
    expect(main).toContain("inspectorToggle.setAttribute('aria-pressed', String(dashboardOpen))");
    expect(main).toContain("findToggle.classList?.toggle('is-active', findOpen)");

    /* The pressed toggle reads as pressed. `.is-active` is a shared key, so
       check the winning rule is the one aimed at these two toggles: it paints
       them white, not var(--text-normal) as the 0.7.27 block wrote.

       Desktop contract: a phone has no pressed toggle to paint — its rows drop
       the selected state entirely and its Inspector button stops going blue
       when the sheet is up — so the winner is read off the desktop cascade. */
    expect(desktopWinners(styles).get('.is-active {color}')).toBe('#ffffff');
    const pressed = cascade.groups.get('.is-active {color}').entries.filter(reachesDesktop).at(-1);
    expectWinner(pressed, 'body.manuscript-light .ms-writing-leaf .view-actions > :is(.ms-sheet-find-toggle, .ms-dashboard-toggle).is-active', '#ffffff');
  });

  it('removes the host ribbon and purple tab pill from the mounted library toolbar', () => {
    expectScoped('body[data-ms-layout~="collection"][data-ms-layout~="library"]:where(:not(.ms-native-workspace)) .workspace-ribbon', 'display', 'none');
    expectScoped('body:not(.is-mobile).manuscript-light .workspace-tabs:is(.ms-library-tabs, .ms-sheet-list-tabs):where(:not(.ms-native-front)) > .workspace-tab-header-container', 'display', 'none');
    expect(acceptance).toMatch(
      /> \.workspace-tab-container\s*\{\s*height:\s*100%;/,
    );
    expectScoped('body:not(.is-mobile):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .workspace-tabs[data-ms-layout~="leaf-container"][data-ms-layout~="writing"] > .workspace-tab-container', 'height', '100%');
  });
});
