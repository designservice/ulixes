import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyse, groupKey, winningDeclaration } from '../scripts/css-cascade.mjs';
import { scopedStyles } from './scoped-styles';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const cascade = analyse(styles);

// Scope the competition to one selector when phone, hover or Project rules
// share its element key. Entries are ordered by priority, specificity and order.
const expectScoped = scopedStyles(cascade);

const libraryView = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const canonicalStyles = styles.slice(styles.indexOf('canonical Cupertino compatibility'));

describe('Cupertino layout regression contract', () => {
  it('keeps navigation selection independent from Cupertino purple accent', () => {
    expect(styles).toMatch(/--ms-nav-selection:\s*#0a84ff/);
  });

  it('keeps the middle sheet pane in a native leaf outside the collapsible structure rail', () => {
    const sheetView = readFileSync(path.join(root, 'src/views/sheet-list-view.ts'), 'utf8');
    expect(sheetView).toContain('manuscript-studio-sheet-list');
    expect(styles).toMatch(/\.manuscript-studio-sheet-list\s*\{[^}]*overflow:\s*hidden/s);
    expect(styles).toMatch(
      /\.workspace-leaf-content\[data-ms-layout~="view"\]\[data-ms-layout~="sheets"\]\s*>\s*\.view-header\s*\{[^}]*display:\s*none;/s,
    );
    // The native iOS header belongs to a different leaf.
    expectScoped('.workspace-leaf-content[data-ms-layout~="view"][data-ms-layout~="sheets"] > .view-header', 'display', 'none');
    expectScoped('body.is-phone.has-native-chrome .ms-writing-leaf.ms-sheet-navigation > .view-header', 'display', 'none');
    expect(styles).toMatch(
      /\.manuscript-studio-library:not\(\.manuscript-studio-sheet-list\)[\s\S]*>\s*\.ms-library-shell/s,
    );
  });

  it('disables competing sidedock entrance animation for Ulixes', () => {
    expect(styles).toMatch(
      /workspace-split\.mod-left-split\s*\{[^}]*animation:\s*none;/s,
    );
    expectScoped('body:not(.is-mobile):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .workspace-split.mod-left-split', 'animation', 'none');
    expect(styles).toMatch(
      /workspace-leaf\[data-ms-layout~="auxiliary"\]\[data-ms-layout~="view"\]\[data-ms-layout~="collection"\]\s*\{[^}]*animation:\s*none;/s,
    );
    expectScoped('body.manuscript-light .workspace-leaf[data-ms-layout~="auxiliary"][data-ms-layout~="view"][data-ms-layout~="collection"]', 'animation', 'none');
  });

  it('removes the redundant Notes identity block and starts directly with the compact navigation tree', () => {
    expect(libraryView).not.toContain('renderNotesHeader');
    expect(canonicalStyles).toMatch(
      /body\.manuscript-studio-notes-mode\s+\.ms-notes-groups\s*\{[^}]*padding-top:\s*6px/s,
    );
  });

  it('keeps middle-column row width stable while reserving rounding for selection', () => {
    expect(canonicalStyles).toMatch(
      /\.ms-sheet-row,\s*body\.manuscript-light[^{}]+\.ms-sheet-row:is\(:hover, \.is-active\)\s*\{[^}]*width:\s*calc\(100% - 8px\);[^}]*margin:\s*0 4px/s,
    );
    expect(styles).toMatch(
      /\.ms-note-sheets \.ms-sheet-row,\s*body\.manuscript-studio-project-mode \.ms-project-sheets-column \.ms-sheet-row\s*\{[^}]*border-bottom:\s*1px solid[^;]+;[^}]*border-radius:\s*0/s,
    );
    expect(styles).toMatch(
      /\.ms-note-sheets \.ms-sheet-row\.is-active,\s*body\.manuscript-studio-project-mode \.ms-project-sheets-column \.ms-sheet-row\.is-active\s*\{[^}]*border-bottom-color:\s*transparent;[^}]*border-radius:\s*8px/s,
    );
  });

  it('centers the floating ellipsis without inheriting Cupertino transforms', () => {
    expect(canonicalStyles).toMatch(
      /\.ms-group-row\s*>\s*\.ms-more-button\s*\{[^}]*position:\s*absolute;[^}]*top:\s*50%;[^}]*right:\s*3px;[^}]*transform:\s*none;[^}]*translate:\s*0 -50%/s,
    );
    expectScoped('body:is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .ms-group-row > .ms-more-button', 'transform', 'none');
    expectScoped('body:is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .ms-group-row > .ms-more-button', 'transform', 'none', ['@media (hover: none), (pointer: coarse)']);
  });

  it('keeps the compact touch ellipsis visually small with a 44px hit region', () => {
    expect(canonicalStyles).toMatch(
      /\.ms-group-row\s*>\s*\.ms-more-button::before\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*-8px/s,
    );
  });

  it('keeps disclosure gutters compact without shrinking their pointer target', () => {
    expect(canonicalStyles).toMatch(
      /:is\(\.ms-group-disclosure,\s*\.ms-group-disclosure-spacer\)\s*\{[^}]*flex:\s*0 0 14px;[^}]*width:\s*14px;/s,
    );
    const disclosure = 'body.manuscript-light .ms-group-row > :is(.ms-group-disclosure, .ms-group-disclosure-spacer)';
    expect(winningDeclaration(cascade, groupKey(disclosure), 'flex')).toMatchObject({
      selector: disclosure,
      value: '0 0 14px', important: false, context: [],
    });
    expect(winningDeclaration(cascade, groupKey(disclosure), 'width')).toMatchObject({
      selector: disclosure,
      value: '14px', important: false, context: [],
    });
    expect(winningDeclaration(cascade, groupKey(disclosure), 'min-width')).toMatchObject({
      selector: disclosure,
      value: '14px', important: false, context: [],
    });
    expect(styles).toMatch(
      /\.ms-group-disclosure::before\s*\{[^}]*inset:\s*0 -5px/s,
    );
  });

  it('forces Lucide icons to remain visible inside the picker under Cupertino', () => {
    expect(styles).toMatch(
      /\.ms-icon-picker-modal\s+\.ms-icon-choice svg\s*\{[^}]*display:\s*block;[^}]*opacity:\s*1;[^}]*visibility:\s*visible;[^}]*stroke:\s*currentColor;/s,
    );
    expectScoped('.ms-icon-picker-modal .ms-icon-choice svg', 'visibility', 'visible');
    expect(winningDeclaration(cascade, '.ms-icon-choice svg', 'display')).toMatchObject({
      selector: '.ms-icon-picker-modal .ms-icon-choice svg',
      value: 'block', important: false, context: [],
    });
    expect(winningDeclaration(cascade, '.ms-icon-choice svg', 'opacity')).toMatchObject({
      selector: '.ms-icon-picker-modal .ms-icon-choice svg',
      value: '1', important: false, context: [],
    });
    expect(winningDeclaration(cascade, '.ms-icon-choice svg', 'stroke')).toMatchObject({
      selector: '.ms-icon-picker-modal .ms-icon-choice svg',
      value: 'currentColor', important: false, context: [],
    });
  });

  it('hides only the tab strip that contains the active Ulixes document', () => {
    expect(canonicalStyles).toMatch(
      /body:not\(\.is-mobile\)[^{}]*\.workspace-split\.mod-root[^{}]*>\s*\.workspace-tabs\.manuscript-studio-document-tabs[^{}]*>\s*\.workspace-tab-header-container\s*\{[^}]*display:\s*none/s,
    );
    expect(styles).toMatch(
      /body\.manuscript-studio-document-active:not\(\.is-mobile\)\s+\.workspace-split\.mod-root\s*>\s*\.workspace-tabs:where\(:not\(\.ms-native-front\)\)\[data-ms-layout~="leaf-container"\]\[data-ms-layout~="writing"\]\s*>\s*\.workspace-tab-header-container\s*\{\s*display:\s*none;/s,
    );
    expectScoped('body.manuscript-studio-document-active:not(.is-mobile) .workspace-split.mod-root > .workspace-tabs:where(:not(.ms-native-front))[data-ms-layout~="leaf-container"][data-ms-layout~="writing"] > .workspace-tab-header-container', 'display', 'none');
  });

  it('uses one continuous sheet stream without database-style pagination', () => {
    expect(libraryView).not.toContain('SHEET_PAGE_SIZE');
    expect(libraryView).not.toContain('ms-sheet-pagination');
    expect(libraryView).not.toContain('Page ${this.sheetPage + 1}');
  });

  it('docks native document Find and Replace to the Ulixes writing surface', () => {
    expect(styles).toMatch(
      /\.ms-writing-leaf \.document-search-container\s*\{[^}]*width:\s*100%;[^}]*margin:\s*0;[^}]*border-top:\s*1px solid[^;]+;[^}]*border-bottom:\s*1px solid[^;]+;[^}]*background:[^;]+;[^}]*box-shadow:\s*none;/s,
    );
    expectScoped('body.manuscript-light .ms-writing-leaf .document-search-container', 'background', 'var(--ms-paper, var(--background-primary))');
    expectScoped('body.manuscript-light .ms-writing-leaf .document-search-container', 'box-shadow', 'none');
    expect(styles).toMatch(
      /\.document-search-container\s+:is\(\.document-search-input,\s*\.document-replace-input,\s*input\[type='text'\],\s*input\[type='search'\]\)\s*\{[^}]*border:\s*1px solid[^;]+;[^}]*border-radius:\s*8px;[^}]*box-shadow:\s*none;/s,
    );
    const findInput = "body.manuscript-light .ms-writing-leaf .document-search-container :is(.document-search-input, .document-replace-input, input[type='text'], input[type='search'])";
    expect(winningDeclaration(cascade, groupKey(findInput), 'border')).toMatchObject({
      selector: findInput,
      value: '1px solid var(--ms-shell-divider, var(--background-modifier-border))', important: false, context: [],
    });
    expect(winningDeclaration(cascade, groupKey(findInput), 'border-radius')).toMatchObject({
      selector: findInput,
      value: '8px', important: false, context: [],
    });
    expectScoped(findInput, 'box-shadow', 'none');
  });
});
