import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyse, groupKey, winningDeclaration, winningValue } from '../scripts/css-cascade.mjs';
import { expectWinner, scopedStyles } from './scoped-styles';

const styles = readFileSync('styles.css', 'utf8');
const cascade = analyse(styles);

// Scope the competition to one selector when phone, hover or Project rules
// share its element key. Entries are ordered by priority, specificity and order.
const expectScoped = scopedStyles(cascade);

/**
 * Four rounds of fixes failed because a later, weaker rule was appended instead
 * of editing the rule that actually won. These assertions pin the source edits.
 */
describe('the cascade fixes stay fixed', () => {
  it('keeps the keyword filter button out of the glass control contract', () => {
    // The button may appear in other grouped selectors (it is a circle like the
    // rest); what it must never rejoin is the bordered glass material.
    const glassBlocks = styles.match(/[^{}]+\{[^{}]*border: 1px solid var\(--ms-control-glass-border\)[^{}]*\}/gu) ?? [];
    expect(glassBlocks.length).toBeGreaterThan(0);
    for (const block of glassBlocks) {
      expect(block).not.toContain('ms-library-filter-button');
    }
  });

  it('suppresses the Project identity glass without depending on the mode class', () => {
    expect(styles).toMatch(
      /body\.manuscript-light\n\.manuscript-studio-library:not\(\.manuscript-studio-sheet-list\)\n\.ms-project-structure-column \.ms-library-header \{[^}]*background: transparent;/su,
    );
    expect(winningDeclaration(cascade, '.ms-library-header', 'background')).toMatchObject({
      selector: 'body.manuscript-light .manuscript-studio-library:not(.manuscript-studio-sheet-list) .ms-project-structure-column .ms-library-header',
      value: 'transparent', important: false, context: [],
    });
    expect(styles).not.toContain('body.manuscript-light.manuscript-studio-project-mode\n.manuscript-studio-library');
  });

  it('leaves the sheet list without a gradient frost, so its headings can stick', () => {
    expect(styles).not.toContain('.manuscript-studio-sheet-list.is-scrolled .ms-section-heading::after');
    expect(styles).not.toMatch(/The sheet list's title band is the same gradient frost/u);
    expect(styles).not.toMatch(
      /\.manuscript-studio-sheet-list :is\(\.ms-sheet-group-heading, \.ms-section-heading\)\s*\{[^}]*position: relative !important/su,
    );
  });

  it('keeps the gradient frost on the navigator and the editor', () => {
    // Frost = a blurred backdrop behind a top-down gradient, painted by the
    // band's own ::before. Asked of the cascade, not of the file text: the old
    // regex only proved the characters "blur(14px)" appeared somewhere after
    // the selector, which stayed true while the rule was dead and went false
    // the moment a duplicate was cleaned up.

    // Navigator band — one rule, and it is the one that wins.
    const navigator = winningDeclaration(styles, '.ms-library-toolbar::before', 'backdrop-filter');
    expect(navigator).not.toBeNull();
    expectWinner(navigator, 'body.manuscript-light .manuscript-studio-library:not(.manuscript-studio-sheet-list) .ms-library-toolbar::before', 'blur(14px) saturate(1.15)');
    expect(winningValue(styles, '.ms-library-toolbar::before', 'backdrop-filter')).toBe('blur(14px) saturate(1.15)');
    // Safari needs the prefixed spelling; both must agree or the frost differs by engine.
    expect(winningValue(styles, '.ms-library-toolbar::before', '-webkit-backdrop-filter')).toBe(
      'blur(14px) saturate(1.15)',
    );
    expect(winningValue(styles, '.ms-library-toolbar::before', 'background')).toBe(
      'linear-gradient(to bottom, rgba(247, 247, 247, 0.96) 0%, rgba(247, 247, 247, 0.88) 58%, '
        + 'rgba(247, 247, 247, 0.30) 88%, rgba(247, 247, 247, 0) 100%)',
    );

    // Editor band — three rules stack here; the browser uses the 18px one, so
    // that is the number this test now pins. blur(14px) is written earlier at
    // the same selector and importance and has never once reached the screen.
    const editor = winningDeclaration(styles, '.view-header::before', 'backdrop-filter');
    expect(editor).not.toBeNull();
    expectWinner(editor, 'body.manuscript-light .ms-writing-leaf .view-header::before', 'blur(18px) saturate(1.6)');
    expect(winningValue(styles, '.view-header::before', 'backdrop-filter')).toBe('blur(18px) saturate(1.6)');
    expect(winningValue(styles, '.view-header::before', '-webkit-backdrop-filter')).toBe('blur(18px) saturate(1.6)');
    // The winning gradient is a third, later rule than the winning blur — one
    // more reason the "same block" reading of the file was never the contract.
    expect(winningValue(styles, '.view-header::before', 'background')).toBe(
      'linear-gradient( to bottom, rgba(255, 255, 255, 0.94) 0%, rgba(255, 255, 255, 0.88) 66%, '
        + 'rgba(255, 255, 255, 0.35) 88%, rgba(255, 255, 255, 0) 100% )',
    );
  });

  it('offsets the material bar by the same lift the editor frost applies', () => {
    expect(styles).toMatch(/\.ms-writing-leaf \.view-content \{\s*margin-top: calc\(-1 \* var\(--ms-editor-lift, 48px\)\);\s*\}/u);
    expectScoped('body.manuscript-light .ms-writing-leaf .view-content', 'margin-top', 'calc(-1 * var(--ms-editor-lift, 48px))');
    expect(styles).toMatch(
      /\.ms-writing-leaf\.ms-material-sheet \.view-content::before \{\s*top: var\(--ms-editor-lift, 48px\);\s*\}/u,
    );
    expect(winningDeclaration(cascade, '.view-content::before', 'top')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf.ms-material-sheet .view-content::before',
      value: 'var(--ms-editor-lift, 48px)', important: false, context: [],
    });
    expect(styles).toMatch(
      /\.ms-writing-leaf\.ms-material-sheet \.view-header::after \{\s*display: none;/u,
    );
    expectScoped('body.manuscript-light .ms-writing-leaf.ms-material-sheet .view-header::after', 'display', 'none');
  });

  it('answers Obsidian\'s button:not(.clickable-icon) rule for the icon catalogue', () => {
    expect(styles).toMatch(
      /body \.modal\.ms-icon-picker-modal \.ms-icon-choice \{[^}]*background-color: transparent;[^}]*\}/su,
    );
    expectScoped('body .modal.ms-icon-picker-modal .ms-icon-choice', 'background-color', 'transparent');
    expect(styles).toMatch(
      /body \.modal\.ms-icon-picker-modal \.ms-icon-choice \{[^}]*border-radius: 999px;/su,
    );
    expectScoped('body .modal.ms-icon-picker-modal .ms-icon-choice', 'border-radius', '999px');
  });

  it('uses the native window shape and only one divider below Inspector tabs', () => {
    expect(winningValue(styles, '.workspace', 'border-radius')).not.toBe('24px');
    expect(styles).toContain(':is(.app-container, .workspace) {\n  border-radius: 0;');
    expect(winningDeclaration(cascade, '.manuscript-light *:is(.app-container,.workspace)', 'border-radius')).toMatchObject({
      selector: 'body:not(.is-mobile).manuscript-light[data-ms-layout~="library-tabs"] :is(.app-container, .workspace)',
      value: '0', important: false, context: [],
    });
    expect(winningValue(styles, '.ms-dashboard-toolbar', 'border-bottom')).toBe('0');
    expect(winningValue(styles, '.ms-dashboard-tabs', 'border-top')).toBe('0');
    expect(winningValue(styles, '.ms-dashboard-tabs', 'border-bottom')).toBe('1px solid var(--ms-ulysses-hairline)');
  });

  it('gives the navigator rows the pill that reaches past the chevron', () => {
    // The pill fills its scroller exactly (overflowing it clipped the rounded
    // corners); padding belongs to the scroller so the scrollbar stays at the edge.
    expectScoped('body.manuscript-light:is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .manuscript-studio-library:not(.manuscript-studio-sheet-list) .ms-group-row', 'width', '100%');
    expect(winningDeclaration(cascade, '.ms-group-row', 'margin-inline')).toMatchObject({
      selector: 'body.manuscript-light:is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .manuscript-studio-library:not(.manuscript-studio-sheet-list) .ms-group-row',
      value: '0', important: false, context: [],
    });
    expect(styles).toMatch(/padding-left: calc\(22px \+ var\(--ms-depth, 0\) \* 18px\);/u);
    expect(winningDeclaration(cascade, '.ms-group-row.ms-group-row', 'padding-left')).toMatchObject({
      selector: 'body:not(.is-mobile).manuscript-light .ms-group-row.ms-group-row',
      value: 'calc(22px + var(--ms-depth, 0) * 18px)', important: false, context: [],
    });
    expect(styles).toMatch(/\.ms-project-structure-column > \.ms-groups \{[^}]*padding-inline: 10px;/su);
    expect(winningDeclaration(cascade, '.ms-groups', 'padding-inline')).toMatchObject({
      selector: 'body:not(.is-mobile).manuscript-light .workspace-tabs.ms-library-tabs .ms-project-structure-column > .ms-groups',
      value: '10px', important: false, context: [],
    });
    expect(styles).not.toMatch(/width: calc\(100% \+ 10px\) !important;/u);
  });

  it('lets the navigator scroll to the bottom edge of its card', () => {
    expect(styles).not.toMatch(/\.ms-note-sheets \{\s*padding-bottom: 58px;/u);
  });

  it('shares the toolbar inset with the Inspector collapse button', () => {
    expect(styles).not.toContain('margin: 10px 12px 10px auto !important;');
    expect(styles).toMatch(/\.ms-dashboard-toolbar \{[^}]*padding-inline: var\(--ms-bar-inset\);/u);
    expect(winningDeclaration(cascade, '.ms-dashboard-toolbar', 'padding-inline')).toMatchObject({
      selector: 'body:not(.is-mobile).manuscript-light .ms-dashboard-toolbar',
      value: 'var(--ms-bar-inset)', important: false, context: [],
    });
  });
});

describe('round 5 — shape, cursor and scope', () => {
  const library = readFileSync('src/views/library-view.ts', 'utf8');
  const dashboard = readFileSync('src/views/dashboard-view.ts', 'utf8');

  it('clips every circular control to a real circle', () => {
    const controlCrop = 'var(--ms-control-crop, circle(50%))';
    const pressed = 'body .modal.ms-version-browser :is(.ms-version-modes,.ms-pair-modes) > button[aria-pressed=true]';
    expect(winningDeclaration(cascade, groupKey(pressed), '--ms-control-crop')).toMatchObject({
      selector: pressed, value: 'inset(0 round 999px)', important: false,
    });
    expect(winningDeclaration(cascade, groupKey(pressed), 'clip-path')?.value).toBe(controlCrop);
    const pickerControls = 'body .modal.ms-icon-picker-modal .ms-icon-choice';
    expect(winningDeclaration(cascade, groupKey(pickerControls), 'clip-path')).toMatchObject({
      selector: pickerControls, value: controlCrop, important: false, context: [],
    });
    const toolbarControls = [...cascade.groups.values()]
      .flatMap(bucket => bucket.entries)
      .find(entry => entry.property === 'clip-path' && entry.selector.includes('.ms-library-toolbar'))!.selector;
    const [targets, exceptions] = toolbarControls.split('):where(:not(');
    for (const target of ['.ms-icon-button', '.ms-sheet-toolbar-action', '.ms-sheet-list-navigation-reveal',
      '.ms-sheet-heading-actions', '.ms-writing-leaf .view-actions > button', '.ms-dashboard-close', '.ms-library-filter-button']) {
      expect(targets).toContain(target);
    }
    for (const exception of ['.ms-sheet-more-toggle', '.ms-project-close-corner', 'body:not(.is-mobile)',
      'button.ms-icon-button', '.ms-sheet-list-toolbar', '.view-header .view-actions > button', 'button.ms-dashboard-close']) {
      expect(exceptions).toContain(exception);
    }
    expect(winningDeclaration(cascade, groupKey(toolbarControls), 'clip-path')).toMatchObject({
      selector: toolbarControls, value: controlCrop, important: false, context: [],
    });
    for (const control of ['.ms-eg-icon-well', '.ms-color-swatch']) {
      expect(winningDeclaration(cascade, groupKey(control), 'clip-path')).toBeNull();
    }
  });

  it('shows the arrow over the navigator, and the grab hand only while dragging', () => {
    expect(styles).toMatch(/:is\(\.ms-group-row, \.ms-group-row \*\) \{\s*cursor: default;/u);
    expectScoped('body.manuscript-light .manuscript-studio-library:not(.manuscript-studio-sheet-list) :is(.ms-group-row, .ms-group-row *)', 'cursor', 'default');
    expect(styles).toMatch(/\.ms-group-row\.is-dragging \*? ?\{?[\s\S]{0,120}cursor: grabbing;/u);
    expectScoped('body.manuscript-light .manuscript-studio-library .ms-group-row.is-dragging', 'cursor', 'grabbing');
    expectScoped('body.manuscript-light .manuscript-studio-library .ms-group-row.is-dragging *', 'cursor', 'grabbing');
  });

  it('renders All as one flat list, with no group captions', () => {
    expect(library).toContain('const isAllScope = primaryGroupPath === this.plugin.settings.notesFolder;');
    expect(library).toMatch(/showsSubgroupHeadings = !this\.notesRecentOnly\s*\n\s*&& !isAllScope/u);
  });

  it('detaches a draft when leaving its Sheet and only restores it for the same file', () => {
    expect(dashboard).toMatch(/this\.draft = null;\s*this\.source = file;/u);
    expect(dashboard).toContain('pendingNotes.get(this.source)');
  });

  it('lets the phone Library receive a first tap without hovering over the header', () => {
    expectScoped('body.is-phone .manuscript-studio-library:not(.manuscript-studio-sheet-list) .ms-structure-heading .ms-structure-section-toggle', 'pointer-events', 'auto');
  });

  it('confines editor content beneath the document top band', () => {
    expect(styles).toMatch(/\.ms-writing-leaf \.view-content \{[^}]*isolation: isolate;/su);
    expect(winningDeclaration(cascade, '.view-content', 'isolation')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .view-content',
      value: 'isolate', important: false, context: [],
    });
  });
});
