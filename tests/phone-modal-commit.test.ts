import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { reachesDesktop } from '../scripts/desktop-cascade.mjs';

/**
 * The create sheet commits from its nav row.
 *
 * The reference puts ✕ at the left of the sheet's nav row, the title centred
 * and a filled ✓ disc at the right, and carries nothing at the foot. Ours had
 * Obsidian's ✕ on the right and a CTA below the icon grid — on a phone, a
 * scroll away from the name you just typed.
 *
 * Source and cascade contracts: the phone modal cannot be exercised in jsdom.
 */

const root = path.resolve(__dirname, '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const promptSource = readFileSync(path.join(root, 'src/modals/prompts.ts'), 'utf8');

const entriesFor = (key: string, property: string): Array<{ selector: string; value: string }> =>
  analyse(styles).groups.get(`${key} {${property}}`)?.entries ?? [];

describe('the phone create sheet commits from its nav row', () => {
  it('mounts the ✓ only on a phone, and pairs it with the footer button', () => {
    expect(promptSource).toContain('protected mountPhoneCommit(');
    // The desktop keeps its footer button; tests/desktop-untouched holds those pixels.
    expect(promptSource).toMatch(/mountPhoneCommit\([\s\S]{0,400}?if \(!Platform\.isPhone/);
    expect(promptSource).toContain("setIcon(button, 'f7-check')");
    expect(promptSource).toContain("this.modalEl.addClass('ms-has-phone-commit')");
    // Both create sheets from the reference, plus the date sheet.
    const calls = promptSource.match(/this\.mountPhoneCommit\(/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(3);
    const footers = promptSource.match(/this\.footerCommit\(/g) ?? [];
    expect(footers.length).toBe(calls.length);
  });

  it('sends ✕ to one end and ✓ to the other, phone only', () => {
    const left = entriesFor('.modal-header-button', 'left')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(left.length).toBeGreaterThan(0);
    expect(left.every((entry) => entry.value.startsWith('16px'))).toBe(true);

    const right = entriesFor('.ms-modal-commit', 'right');
    expect(right.length).toBeGreaterThan(0);
    expect(right.every((entry) => /\.is-phone\b/.test(entry.selector))).toBe(true);

    // Nothing here may reach the desktop.
    for (const entry of [...left, ...right]) {
      expect(reachesDesktop(entry)).toBe(false);
    }
  });

  it('draws both discs as true circles, not the app-wide squircle', () => {
    /* Obsidian 1.12 sets `corner-shape: superellipse(1.33)` app-wide. Measured
       live: a 50% radius under it draws a rounded square, and the ✕ snapped to
       a circle the moment `corner-shape: round` was set with the radius
       untouched. The reference's discs are circles. */
    const corner = entriesFor('.ms-modal-commit', 'corner-shape');
    expect(corner.length).toBeGreaterThan(0);
    expect(corner.every((entry) => entry.value.startsWith('round'))).toBe(true);
  });

  it('drops the field captions ON THE PHONE ONLY', () => {
    /* Reviewing the desktop caught this: dropping the captions in
       TypeScript dropped them everywhere. The phone sheet has a title saying
       what the field is for; the desktop dialog is a form with room for a
       caption and nothing else doing that job. */
    expect(promptSource).toContain('protected caption(');
    expect(promptSource).toMatch(/caption\([\s\S]{0,240}?if \(!Platform\.isPhone\) setting\.setName/);
    const captioned = promptSource.match(/this\.caption\(new Setting\(this\.contentEl\)/g) ?? [];
    // Project name, Project word goal, Group name, Creation date.
    expect(captioned.length).toBeGreaterThanOrEqual(4);
  });

  it('keeps the aria-label whichever surface it is on', () => {
    /* drop the captions, keep the word-goal field. The reference's
       sheet is a name field and the appearance card; the caption goes, the field stays, and the name
       moves to the aria-label. */
    const sheet = promptSource.slice(
      promptSource.indexOf('class ProjectPromptModal'),
      promptSource.indexOf('class GroupPromptModal'),
    );
    expect(sheet).not.toMatch(/\.setName\(this\.t\('项目名称'/);
    expect(sheet).not.toMatch(/\.setName\(this\.t\('项目目标字数'/);
    expect(sheet).toMatch(/setAttribute\('aria-label', this\.t\('项目名称', 'Project name'\)\)/);
    expect(sheet).toMatch(/setAttribute\('aria-label', this\.t\('项目目标字数', '[^']+'\)\)/);
    /* The date sheet wants the same caption-free field for the same reason — its title
       has already said what the date is for — so the rule follows the ✓ rather
       than the appearance card. */
    const dates = promptSource.slice(promptSource.indexOf('class DateTimePromptModal'));
    expect(dates).not.toMatch(/\.setName\(this\.t\('创建日期'/);
    expect(dates).toContain("setAttribute('aria-label', this.heading)");
    // The rule that separated one caption from the next now separates nothing.
    const border = entriesFor('.setting-item', 'border-top')
      .filter((entry) => /ms-has-phone-commit/.test(entry.selector));
    expect(border.length).toBeGreaterThan(0);
    expect(border.every((entry) => entry.value.startsWith('0'))).toBe(true);
  });

  it('paints the appearance card lighter than the sheet, with its hairlines back', () => {
    const fill = entriesFor('.ms-appearance-band', 'background')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(fill.length).toBeGreaterThan(0);
    // The card was the sheet's own colour, so it was invisible on screen.
    expect(fill.every((entry) => entry.value.includes('--interactive-normal'))).toBe(true);
    /* …and painting it hid the band's own rules, which were that same colour.
       They take the host's menu divider, the hairline Obsidian already draws
       between items on a card of exactly this fill. */
    const rule = entriesFor('.ms-appearance-band-rule', 'background')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(rule.length).toBeGreaterThan(0);
    expect(rule.every((entry) => entry.value.includes('--menu-divider-color'))).toBe(true);
  });

  it('rings the chosen swatch and icon with a circle, and points More Icons on', () => {
    for (const key of ['.ms-color-swatch', '.ms-icon-choice']) {
      const corner = entriesFor(key, 'corner-shape');
      expect(corner.length, key).toBeGreaterThan(0);
      expect(corner.every((entry) => entry.value.startsWith('round'))).toBe(true);
    }
    const picker = readFileSync(path.join(root, 'src/modals/appearance-picker.ts'), 'utf8');
    expect(picker).toContain('ms-appearance-band-more-chevron');
    expect(picker).toContain("setIcon(chevron, 'f7-chevron-right')");
    expect(picker).toContain('FolderAppearanceModal.browse(');
  });

  it('keeps the search bar outside the grouped, scrollable phone grid', () => {
    const dialog = readFileSync(path.join(root, 'src/modals/folder-appearance-modal.ts'), 'utf8');
    const picker = readFileSync(path.join(root, 'src/modals/appearance-picker.ts'), 'utf8');
    expect(dialog).toContain('if (Platform.isPhone) this.contentEl.appendChild(searchWrap)');
    expect(dialog).toContain("section.setAttribute('aria-label', label)");
    expect(dialog).toContain("if (!Platform.isPhone) section.createEl('h3'");
    expect(styles).toContain('.ms-icon-groups section + section');
    expect(styles).toContain('grid-template-columns: repeat(6, minmax(44px, 1fr))');
    expect(picker).toContain('.slice(0, COMPACT_COUNT)');
  });

  it('hides the footer button wherever the ✓ took over', () => {
    const hidden = entriesFor('.ms-modal-footer-commit', 'display')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(hidden.length).toBeGreaterThan(0);
    expect(hidden.every((entry) => entry.value.startsWith('none'))).toBe(true);
    // Scoped to sheets that actually grew a ✓ — never a modal without one.
    expect(hidden.every((entry) => entry.selector.includes('ms-has-phone-commit'))).toBe(true);
  });
});
