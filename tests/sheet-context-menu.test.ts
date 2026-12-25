import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const librarySource = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const mainSource = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const dashboardSource = readFileSync(path.join(root, 'src/views/dashboard-view.ts'), 'utf8');

describe('Ulysses-style sheet context menu', () => {
  it('keeps sheet actions in the same restrained semantic order', () => {
    const normalProjectMenu = librarySource.slice(
      librarySource.indexOf("    menu.addItem((item) => item\n      .setTitle(sheet.favorite"),
      librarySource.indexOf('  private createSheetMenu(): Menu'),
    );
    const labels = [
      'Add to Favorites',
      'Mark as Material',
      'Keywords…',
      'Goal…',
      'Statistics…',
      'Duplicate',
      'Open in New Window',
      'Export…',
      'Share Text…',
      'Move to Trash',
    ];

    for (const label of labels) expect(librarySource).toContain(`'${label}'`);
    /* Splitting the pane or stacking a tab left editors Ulixes cannot close,
       so those two routes are gone; a new WINDOW closes itself. */
    expect(librarySource).not.toContain('Open in Second Editor');
    expect(librarySource).not.toContain('Open in New Tab');
    const orderedTokens = [
      '.setTitle(sheet.favorite',
      "this.plugin.t('从素材中移除', 'Remove from Material')",
      "this.plugin.t('关键字…', 'Keywords…')",
      "this.plugin.t('目标…', 'Goal…')",
      "this.plugin.t('统计…', 'Statistics…')",
      "this.plugin.t('复制文稿', 'Duplicate')",
      'this.addSheetOpenMenuItems(menu, sheet.file)',
      "this.plugin.t('导出…', 'Export…')",
      "this.plugin.t('共享正文…', 'Share Text…')",
      "this.plugin.t('移动到废纸篓', 'Move to Trash')",
    ];
    for (let index = 1; index < orderedTokens.length; index += 1) {
      expect(normalProjectMenu.indexOf(orderedTokens[index - 1]!))
        .toBeLessThan(normalProjectMenu.indexOf(orderedTokens[index]!));
    }
    expect(normalProjectMenu).not.toContain("this.plugin.t('打开文稿', 'Open sheet')");
  });

  it('uses native macOS menus and routes statistics, keywords, output, and open placements', () => {
    expect(librarySource).toContain('menu.setUseNativeMenu(true)');
    /* One open route survives: a new window, which the user can close. */
    expect(librarySource).not.toContain("this.plugin.openFileIn(file, 'split')");
    expect(librarySource).not.toContain("this.plugin.openFileIn(file, 'tab')");
    expect(librarySource).toContain("this.plugin.openFileIn(file, 'window')");
    expect(mainSource).toContain('async editWritingFileKeywords(file: TFile, anchor?: HTMLElement)');
    expect(mainSource).toContain('async exportWritingFile(file: TFile)');
    expect(mainSource).toContain('async shareWritingFile(file: TFile)');
    expect(mainSource).toContain("leaf.view.showTab('stats')");
    expect(dashboardSource).toContain('showTab(tab: DashboardTab)');
  });
});
