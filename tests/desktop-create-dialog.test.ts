import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';

/**
 * The desktop had its own Add Group dialog but was using the iOS one: creating
 * went through the iOS panel while editing went through the desktop dialog.
 *
 * The inline appearance band was built for the PHONE, where the reference asks
 * for colour and icon while you name the thing. It went to both surfaces, and
 * left the desktop creating a group through an iOS sheet and editing one
 * through the desktop dialog — two shapes for one act.
 *
 * On the desktop, the dialog that creates is the dialog that edits. Only the
 * title and the confirm button differ, which is what a create is.
 *
 * Source contracts: neither modal can be opened in jsdom.
 */

const root = path.resolve(__dirname, '..');
const prompts = readFileSync(path.join(root, 'src/modals/prompts.ts'), 'utf8');
const dialog = readFileSync(path.join(root, 'src/modals/folder-appearance-modal.ts'), 'utf8');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

const entriesFor = (key: string, property: string): Array<{ selector: string; value: string }> =>
  analyse(styles).groups.get(`${key} {${property}}`)?.entries ?? [];

describe('the desktop creates through the dialog it edits through', () => {
  it('sends both create prompts to FolderAppearanceModal off the phone', () => {
    expect(prompts).toContain("import { FolderAppearanceModal } from './folder-appearance-modal';");
    for (const entry of ['promptForProject', 'promptForGroupAppearance']) {
      const body = prompts.slice(
        prompts.indexOf(`export function ${entry}(`),
        prompts.indexOf('\n}\n', prompts.indexOf(`export function ${entry}(`)),
      );
      expect(body, entry).toMatch(/if \(Platform\.isPhone\)/);
      expect(body, entry).toContain('new FolderAppearanceModal(');
      /* The dialog is a plain Modal, not one of the PromiseModals in this file:
         without wrapping onClose, cancelling leaves the caller awaiting. */
      expect(body, entry).toMatch(/modal\.onClose = \(\): void => \{[\s\S]*?if \(!settled\) resolve\(null\)/);
    }
  });

  it('keeps the phone on its own sheet', () => {
    // Both classes stay, and stay reachable, so the phone is untouched.
    expect(prompts).toContain('new ProjectPromptModal(app, resolve, rootFolder, t)');
    expect(prompts).toContain('new GroupPromptModal(app, resolve, heading, placeholder, t)');
  });

  it('titles and labels the button by what the caller is doing', () => {
    /* The dialog names itself after its caller — Review caught "Edit Project"
       reading "Edit Group" when it did not. A create says so too. */
    expect(dialog).toContain("const confirm = this.wording.confirm ?? ['完成', 'Done'];");
    expect(prompts).toContain("confirm: ['创建', 'Create']");
    expect(prompts).toContain("confirm: ['创建项目', 'Create Project']");
  });

  it('carries New Project’s one extra field as an option, not a second dialog', () => {
    expect(dialog).toMatch(/private readonly goalField\?: \{ label: \[string, string\]/);
    expect(dialog).toContain('this.editedGoal = !goal.value.trim() && !this.goalField?.value ? 0 : parseGoalInput(goal.value)');
    expect(dialog).toContain('}, this.editedGoal);');
    expect(prompts).toContain("{ label: ['项目目标字数', 'Project word goal'], placeholder: '80000', value: 0 }");
  });

  it('lines the two fields up on one label column, and only there', () => {
    /* Measured in the running dialog: "Project word goal" wants 103px on one
       line, "项目目标字数" 69px. A shared 108px column holds both; without it
       the second input starts 49px right of the first. */
    /* Scoped to the dialog that grew a second field; one-field dialogs keep
       their pixels (measured: their input still starts at the same x). The
       band's own labels share this group and must keep their auto width. */
    const flex = entriesFor('.ms-picker-label', 'flex');
    const column = flex.filter((entry) => entry.selector.includes('.has-goal'));
    expect(column.length).toBeGreaterThan(0);
    expect(column.every((entry) => entry.value.startsWith('0 0 108px'))).toBe(true);
    expect(flex.filter((entry) => !entry.selector.includes('.has-goal'))
      .every((entry) => entry.value.startsWith('0 0 auto'))).toBe(true);
    const align = entriesFor('.ms-picker-label', 'text-align');
    expect(align.length).toBeGreaterThan(0);
    expect(align.every((entry) => entry.selector.includes('.has-goal'))).toBe(true);
    expect(dialog).toContain("this.modalEl.toggleClass('has-goal', Boolean(this.goalField))");
  });

  it('offers the same icon catalogue the phone was cut down to', () => {
    const picker = readFileSync(path.join(root, 'src/modals/appearance-picker.ts'), 'utf8');
    expect(picker).toContain('APPEARANCE_ICON_GROUPS');
    expect(dialog).toContain('pickerGroups(available, this.query, this.selectedIcon)');
    expect(picker).toContain('setIcon(symbol, odysseyIcon(icon));');
    expect(dialog).toContain('setIcon(symbol, odysseyIcon(icon));');
  });
});
