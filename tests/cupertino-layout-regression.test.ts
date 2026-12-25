import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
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
      /\.workspace-leaf-content:has\(>\s*\.view-content\.manuscript-studio-sheet-list\)[\s\S]*>\s*\.view-header\s*\{[^}]*display:\s*none\s*!important/s,
    );
    expect(styles).toMatch(
      /\.manuscript-studio-library:not\(\.manuscript-studio-sheet-list\)[\s\S]*>\s*\.ms-library-shell/s,
    );
  });

  it('disables competing sidedock entrance animation for Ulixes', () => {
    expect(styles).toMatch(
      /workspace-split\.mod-left-split\s*\{[^}]*animation:\s*none\s*!important/s,
    );
    expect(styles).toMatch(
      /workspace-leaf:has\([^)]*manuscript-studio-library\)\s*\{[^}]*animation:\s*none\s*!important/s,
    );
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
      /\.ms-group-row\s*>\s*\.ms-more-button\s*\{[^}]*position:\s*absolute;[^}]*top:\s*50%;[^}]*right:\s*3px;[^}]*transform:\s*none\s*!important;[^}]*translate:\s*0 -50%/s,
    );
  });

  it('keeps the compact touch ellipsis visually small with a 44px hit region', () => {
    expect(canonicalStyles).toMatch(
      /\.ms-group-row\s*>\s*\.ms-more-button::before\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*-8px/s,
    );
  });

  it('keeps disclosure gutters compact without shrinking their pointer target', () => {
    expect(canonicalStyles).toMatch(
      /:is\(\.ms-group-disclosure,\s*\.ms-group-disclosure-spacer\)\s*\{[^}]*flex:\s*0 0 14px\s*!important;[^}]*width:\s*14px\s*!important/s,
    );
    expect(styles).toMatch(
      /\.ms-group-disclosure::before\s*\{[^}]*inset:\s*0 -5px/s,
    );
  });

  it('forces Lucide icons to remain visible inside the picker under Cupertino', () => {
    expect(styles).toMatch(
      /\.ms-icon-picker-modal\s+\.ms-icon-choice svg\s*\{[^}]*display:\s*block\s*!important;[^}]*opacity:\s*1\s*!important;[^}]*visibility:\s*visible\s*!important;[^}]*stroke:\s*currentColor\s*!important/s,
    );
  });

  it('hides only the tab strip that contains the active Ulixes document', () => {
    expect(canonicalStyles).toMatch(
      /body:not\(\.is-mobile\)[^{}]*\.workspace-split\.mod-root[^{}]*>\s*\.workspace-tabs\.manuscript-studio-document-tabs[^{}]*>\s*\.workspace-tab-header-container\s*\{[^}]*display:\s*none/s,
    );
    expect(styles).toMatch(
      /body\.manuscript-studio-document-active:not\(\.is-mobile\)[\s\S]*>\s*\.workspace-tabs:has\(>\s*\.workspace-leaf-container\s+\.ms-writing-leaf\)[\s\S]*>\s*\.workspace-tab-header-container\s*\{[^}]*display:\s*none\s*!important/s,
    );
  });

  it('uses one continuous sheet stream without database-style pagination', () => {
    expect(libraryView).not.toContain('SHEET_PAGE_SIZE');
    expect(libraryView).not.toContain('ms-sheet-pagination');
    expect(libraryView).not.toContain('Page ${this.sheetPage + 1}');
  });

  it('docks native document Find and Replace to the Ulixes writing surface', () => {
    expect(styles).toMatch(
      /\.ms-writing-leaf \.document-search-container\s*\{[^}]*width:\s*100%;[^}]*margin:\s*0;[^}]*border-top:\s*1px solid[^;]+;[^}]*border-bottom:\s*1px solid[^;]+;[^}]*background:[^;]+!important;[^}]*box-shadow:\s*none !important/s,
    );
    expect(styles).toMatch(
      /\.document-search-container\s+:is\(\.document-search-input,\s*\.document-replace-input,\s*input\[type='text'\],\s*input\[type='search'\]\)\s*\{[^}]*border:\s*1px solid[^;]+!important;[^}]*border-radius:\s*8px !important;[^}]*box-shadow:\s*none !important/s,
    );
  });
});
