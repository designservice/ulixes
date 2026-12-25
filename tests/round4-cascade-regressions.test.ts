import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { winningDeclaration, winningValue } from '../scripts/css-cascade.mjs';

const styles = readFileSync('styles.css', 'utf8');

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
      /body\.manuscript-light\n\.manuscript-studio-library:not\(\.manuscript-studio-sheet-list\)\n\.ms-project-structure-column \.ms-library-header \{[^}]*background: transparent !important;/su,
    );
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
    expect(navigator?.selector).toBe(
      'body.manuscript-light .manuscript-studio-library:not(.manuscript-studio-sheet-list) .ms-library-toolbar::before',
    );
    expect(navigator?.important).toBe(true);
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
    expect(editor?.selector).toBe('body.manuscript-light .ms-writing-leaf .view-header::before');
    expect(editor?.important).toBe(true);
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
    expect(styles).toMatch(/\.ms-writing-leaf \.view-content \{\s*margin-top: calc\(-1 \* var\(--ms-editor-lift, 48px\)\) !important;\s*\}/u);
    expect(styles).toMatch(
      /\.ms-writing-leaf\.ms-material-sheet \.view-content::before \{\s*top: var\(--ms-editor-lift, 48px\) !important;\s*\}/u,
    );
    expect(styles).toMatch(
      /\.ms-writing-leaf\.ms-material-sheet \.view-header::after \{\s*display: none !important;/u,
    );
  });

  it('answers Obsidian\'s button:not(.clickable-icon) rule for the icon catalogue', () => {
    expect(styles).toMatch(
      /body \.modal\.ms-icon-picker-modal \.ms-icon-choice \{[^}]*background-color: transparent !important;[^}]*\}/su,
    );
    expect(styles).toMatch(
      /body \.modal\.ms-icon-picker-modal \.ms-icon-choice \{[^}]*border-radius: 999px !important;/su,
    );
  });

  it('uses the native window shape and only one divider below Inspector tabs', () => {
    expect(winningValue(styles, '.workspace', 'border-radius')).not.toBe('24px');
    expect(styles).toContain(':is(.app-container, .workspace) {\n  border-radius: 0 !important;');
    expect(winningValue(styles, '.ms-dashboard-toolbar', 'border-bottom')).toBe('0');
    expect(winningValue(styles, '.ms-dashboard-tabs', 'border-top')).toBe('0');
    expect(winningValue(styles, '.ms-dashboard-tabs', 'border-bottom')).toBe('1px solid var(--ms-ulysses-hairline)');
  });

  it('gives the navigator rows the pill that reaches past the chevron', () => {
    // The pill fills its scroller exactly (overflowing it clipped the rounded
    // corners); padding belongs to the scroller so the scrollbar stays at the edge.
    expect(styles).toMatch(/width: 100% !important;[\s\S]{0,120}margin-inline: 0 !important;/u);
    expect(styles).toMatch(/padding-left: calc\(22px \+ var\(--ms-depth, 0\) \* 18px\) !important;/u);
    expect(styles).toMatch(/\.ms-project-structure-column > \.ms-groups \{[^}]*padding-inline: 10px !important;/su);
    expect(styles).not.toMatch(/width: calc\(100% \+ 10px\) !important;/u);
  });

  it('lets the navigator scroll to the bottom edge of its card', () => {
    expect(styles).not.toMatch(/\.ms-note-sheets \{\s*padding-bottom: 58px;/u);
  });

  it('shares the toolbar inset with the Inspector collapse button', () => {
    expect(styles).not.toContain('margin: 10px 12px 10px auto !important;');
    expect(styles).toMatch(/\.ms-dashboard-toolbar \{[^}]*padding-inline: var\(--ms-bar-inset\) !important;/u);
  });
});

describe('round 5 — shape, cursor and scope', () => {
  const library = readFileSync('src/views/library-view.ts', 'utf8');
  const dashboard = readFileSync('src/views/dashboard-view.ts', 'utf8');

  it('clips every circular control to a real circle', () => {
    expect(styles).toMatch(/clip-path: circle\(50%\) !important;/u);
    expect(styles).toMatch(/\.ms-library-toolbar > \.ms-icon-button,[\s\S]{0,600}clip-path: circle\(50%\)/u);
  });

  it('shows the arrow over the navigator, and the grab hand only while dragging', () => {
    expect(styles).toMatch(/:is\(\.ms-group-row, \.ms-group-row \*\) \{\s*cursor: default !important;/u);
    expect(styles).toMatch(/\.ms-group-row\.is-dragging \*? ?\{?[\s\S]{0,120}cursor: grabbing !important;/u);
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
    expect(styles).toMatch(/body\.is-phone \.manuscript-studio-library:not\(\.manuscript-studio-sheet-list\)\s+\.ms-structure-heading \.ms-structure-section-toggle \{[^}]*pointer-events: auto !important;/u);
  });

  it('confines editor content beneath the document top band', () => {
    expect(styles).toMatch(/\.ms-writing-leaf \.view-content \{[^}]*isolation: isolate !important;/su);
  });
});
