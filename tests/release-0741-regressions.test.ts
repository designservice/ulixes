import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { scopedStyles } from './scoped-styles';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const expectScoped = scopedStyles(analyse(styles));
const library = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const dashboard = readFileSync(path.join(root, 'src/views/dashboard-view.ts'), 'utf8');
const sheetList = readFileSync(path.join(root, 'src/views/sheet-list-view.ts'), 'utf8');
const main = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const releaseMarker = '0.7.41 — FINAL search, fixed Sheet List, Hide Interface';
const release = styles.slice(styles.lastIndexOf(releaseMarker));

describe('0.7.41 search, inspector, and focus regressions', () => {
  it('keeps scope and keyword controls visibly synchronized with real state', () => {
    expect(library).toContain('private keywordFilter: string | null = null;');
    // the tag control toggles the keyword rail instead of a menu.
    expect(library).toContain('this.keywordStripVisible = !this.keywordStripVisible');
    expect(library).toContain("container.createDiv({ cls: 'ms-keyword-strip' })");
    expect(library).toContain("sourceDocuments.flatMap((document)");
    expect(library).toContain("currentScope.replaceWith(nextScope)");
    expect(library).toContain("currentFilter.replaceWith(nextFilter)");
    expect(library).toContain('this.keywordFilter?.toLocaleLowerCase()');
  });

  it('omits created and modified rows from the Inspector without deleting metadata', () => {
    expect(dashboard).not.toContain("cls: 'ms-dashboard-dates'");
    expect(dashboard).not.toContain("this.plugin.t('创建时间', 'Created')");
    expect(dashboard).not.toContain("this.plugin.t('修改时间', 'Modified')");
  });

  it('treats the Sheet List as recoverable Ulixes structure rather than a closeable tab', () => {
    expect(sheetList).toContain('this.plugin.handleSheetListViewClosed(this)');
    expect(main).toContain('handleSheetListViewClosed(view: WriterSheetListView)');
    expect(main).toMatch(/handleSheetListViewClosed\(view: WriterSheetListView\)[\s\S]*?void this\.repairSheetList\(\)/);
    expect(main).toMatch(/private async repairSheetList\(\)[\s\S]*?await this\.activateSheetList\(\);[\s\S]*?await this\.refreshLibraryViews\(\)/);
    expect(release).toContain('.workspace-tabs.ms-sheet-list-tabs :is(');
    expect(release).toContain('.workspace-tab-header-inner-close-button');
  });

  it('provides a reversible sheet-only Hide Interface mode with native material controls', () => {
    /* The command exists; its wording follows Obsidian's sentence-case
       guidance rather than being pinned here. */
    expect(main).toContain("name: this.t('隐藏界面 / 专注写作',");
    expect(main).toContain("if (event.key === 'Escape' && (this.focusMode || this.mainDocument.body.hasClass('manuscript-studio-focus')))");
    expect(main).toContain("cls: 'view-action clickable-icon ms-hide-interface-toggle'");
    expect(main).not.toContain("cls: 'ms-focus-exit-button'");
    expect(main).toContain("this.mainDocument.querySelectorAll('.ms-focus-exit-button').forEach((element) => element.remove())");
    expect(release).toContain('body.manuscript-studio-focus:not(.is-mobile)');
    expect(release).toContain('.workspace-tabs.ms-sheet-list-tabs');
    expect(release).toMatch(/border-radius:\s*50%;/);
    expectScoped('body.manuscript-light .ms-writing-leaf .view-actions > :is(.ms-sheet-find-toggle, .ms-dashboard-toggle).is-active', 'border-radius', '50%');
    expectScoped('body.manuscript-light .manuscript-studio-sheet-list .ms-sheet-list-toolbar > .ms-sheet-toolbar-action.is-active', 'border-radius', '50%');
    expect(release).toMatch(/backdrop-filter:\s*blur\(18px\) saturate\(145%\);/);
    expectScoped('body.manuscript-light :is( .manuscript-studio-sheet-list .ms-sheet-list-toolbar > .ms-sheet-toolbar-action, .manuscript-studio-sheet-list .ms-sheet-list-toolbar > .ms-sheet-list-navigation-reveal, .ms-writing-leaf .view-actions > .ms-sheet-export-toggle, .ms-writing-leaf .view-actions > .ms-sheet-find-toggle, .ms-writing-leaf .view-actions > .ms-hide-interface-toggle, .ms-writing-leaf .view-actions > .ms-dashboard-toggle )', 'backdrop-filter', 'blur(18px) saturate(145%)');
  });
});
