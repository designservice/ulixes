import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';

/**
 * the editor's "…" is the SHEET's menu, not the host's file menu.
 *
 * Source and cascade contracts, like tests/phone-navigation.test.ts — the phone
 * header does not exist in jsdom, so what is pinned here is the shape the
 * running app was measured to need: the host button is CLONED (which is what
 * drops Obsidian's own click/mousedown/auxclick/contextmenu handlers), the menu
 * carries the actions we actually have in the reference's order, and every
 * one of them dispatches on the owning library rather than assuming Notes.
 */

const root = path.resolve(__dirname, '..');
const mainSource = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

const sliceFrom = (marker: string, end: string): string => {
  const start = mainSource.indexOf(marker);
  expect(start, `${marker} is gone`).toBeGreaterThan(-1);
  const stop = mainSource.indexOf(end, start);
  expect(stop, `${end} is gone`).toBeGreaterThan(start);
  return mainSource.slice(start, stop);
};

describe('the phone editor "…" opens the sheet menu', () => {
  it('adopts the host button by cloning it, and only on a phone', () => {
    const bar = sliceFrom('private mountPhoneEditorBar(', 'private adoptPhoneMoreButton(');
    // The whole method is behind the phone guard, and the adoption is its last
    // act — a desktop still gets Obsidian's own More options untouched.
    expect(bar).toContain('if (!Platform.isPhone) {');
    expect(bar).toContain('this.adoptPhoneMoreButton(leaf);');

    const adopt = sliceFrom('private adoptPhoneMoreButton(', 'private showPhoneSheetMenu(');
    /* cloneNode drops every listener Obsidian bound directly to the node.
       Adding our own on top of theirs would leave both menus racing. */
    expect(adopt).toContain('host.cloneNode(true)');
    expect(adopt).toContain('host.replaceWith(adopted)');
    expect(adopt).toContain("adopted.classList.add('ms-sheet-more-toggle')");
    // Idempotent: this runs on every writing-leaf sync.
    expect(adopt).toContain("actions.querySelector('.ms-sheet-more-toggle')");
    // The label is translated, which is only possible because the CSS selects
    // the class instead of the host's English aria-label.
    expect(adopt).toMatch(/setAttribute\('aria-label', this\.t\('更多操作', 'More actions'\)\)/);
  });

  it('keeps the adopted button visible on a phone from its class', () => {
    const display = analyse(styles).groups.get('.ms-sheet-more-toggle {display}')?.entries ?? [];
    expect(display.length).toBeGreaterThan(0);
    expect(display.some((entry) => (
      entry.value.startsWith('inline-flex') && /\.is-phone\b/.test(entry.selector)
    ))).toBe(true);
  });

  it('carries the sheet actions in four groups, with Trash red and last', () => {
    const menu = sliceFrom('private showPhoneSheetMenu(', 'private openFindInSheet(');
    const titles = [...menu.matchAll(/\.setTitle\(this\.t\('([^']+)', '([^']+)'\)\)/g)]
      .map((match) => match[2]);
    expect(menu).toContain("iosPhoneInterface() && anchor.ownerDocument.body.classList.contains('has-native-chrome')");
    expect(titles).toEqual(['Find in Sheet', 'Outline', 'Dashboard', 'Previous sheet', 'Next sheet', 'Versions…', 'Export…', 'Share Text…', 'Move to…', 'Duplicate', 'Move to Trash']);
    expect(menu.match(/menu\.addSeparator\(\)/g)).toHaveLength(3);
    expect(menu).toContain('if (previous || next)');
    expect(menu).not.toContain('addPinAction');
    const bar = sliceFrom('private mountPhoneEditorBar(', 'private adoptPhoneMoreButton(');
    expect(bar).not.toContain('ms-phone-bar-slot');
    expect(bar).not.toContain("action('find'");
    expect(menu).toContain('.setWarning(true)');
    // Already in the trash? Then there is nothing for this item to do.
    expect(menu).toContain('.setDisabled(this.isArchivedFile(file) || this.isTrashedWritingFile(file))');
  });

  it('sends a Project sheet to its OWN trash, never to the Notes trash', () => {
    const owner = sliceFrom('private writingFileTrashPath(', 'private isTrashedWritingFile(');
    /* The editor has no rendered row, so `noteProjectOwners` — which only the
       Notes list fills — cannot answer. The path can. */
    expect(owner).toContain('this.repository.findProjectRoot(file)');
    expect(owner).toMatch(/joinPath\(projectRoot, 'Extras', 'Trash'\)/);
    expect(owner).toContain('this.notesRepository.trashPath');

    const trash = sliceFrom('async trashWritingFileFromUi(', 'async duplicateWritingFileFromUi(');
    expect(trash).toContain('promptForConfirmation(');
    const dialog = trash.slice(trash.indexOf('promptForConfirmation('),trash.indexOf('if (!confirmed)'));
    expect(dialog).not.toMatch(/file\.(?:basename|name|path)|trashPath/);
    expect(dialog).toContain('You can restore it from Trash.');
    expect(dialog).not.toMatch(/Project trash|Ulixes Trash|vault trash|system trash/i);
    expect(trash).toContain('if (!confirmed) return;');
    // The repository move is the one that stamps the origin a restore needs.
    expect(trash).toContain('this.repository.moveSheetToTrash(file, projectRoot)');
    /* Closing the leaf is not tidiness: the vault's rename event refreshes the
       library around getActiveFile(), so a trashed sheet left open dragged the
       list into the Trash group a second later. */
    expect(trash).toContain("leaf.setViewState({ type: 'empty' })");
    expect(trash).toContain('this.refreshLibraryViews(projectRoot ?? undefined)');
  });

  it('duplicates and moves inside the library that owns the sheet', () => {
    const duplicate = sliceFrom('async duplicateWritingFileFromUi(', 'async moveWritingFileFromUi(');
    expect(duplicate).toContain('this.repository.duplicateSheetToGroup(');
    expect(duplicate).toContain('this.notesRepository.duplicateNote(');

    const move = sliceFrom('async moveWritingFileFromUi(', 'private async moveWritingFileToGroup(');
    expect(move).toContain('this.repository.listGroups(projectRoot)');
    expect(move).toContain('this.notesRepository.listGroups()');
    // A Project's Extras is machinery — Trash and Templates are not destinations.
    expect(move).toMatch(/isWithinPath\(group\.path, joinPath\(projectRoot, 'Extras'\)\)/);
    expect(move).toContain('isWithinPath(group.path, this.notesRepository.trashPath)');
    // Nowhere else to go is a sentence, not a menu of one dead row.
    expect(move).toMatch(/if \(!groups\.some\(\(group\) => group\.path !== currentGroup\)\)/);

    const apply = sliceFrom('private async moveWritingFileToGroup(', 'private returnToLibraryOnPhone(');
    expect(apply).toContain('this.repository.moveSheetToGroup(file, projectRoot, targetGroup)');
  });

  it('says everything it says in both languages', () => {
    const menu = sliceFrom('private adoptPhoneMoreButton(', 'private returnToLibraryOnPhone(');
    // No bare user-visible literal: every title, label and notice goes through t().
    for (const call of ['setTitle(', 'new Notice(']) {
      const index = menu.indexOf(call);
      if (index === -1) continue;
      expect(menu.slice(index, index + 220)).toMatch(/this\.t\(|userMessage\(error, this\.t\.bind\(this\)|errorMessage\(/);
    }
    expect(menu).toMatch(/new Notice\(this\.t\('没有其他组可以移动到。', '[^']+'\)\)/);
  });
});
