import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The phone opened to a blank page on every launch.
 *
 * Measured on a phone launch before writing anything: the main pane held one
 * `empty` leaf at full width and Ulixes's library leaf sat in the left drawer
 * at zero width. Not a corrupted layout — that is simply what Obsidian shows
 * with no file open. On the desktop the same empty leaf sits between three
 * columns and reads as "nothing open"; on a phone it IS the screen.
 *
 * The first suspect was `ensureEditorAfterSheetList`, a desktop pane-order
 * contract that runs on every load. Reproducing cleared it: on a phone there
 * is neither a sheet-list leaf nor a markdown leaf, so it returns at its first
 * guard. Worth the ten minutes — the guess would have shipped a change to a
 * function that was doing nothing wrong.
 */

const root = path.resolve(__dirname, '..');
const main = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const settings = readFileSync(path.join(root, 'src/settings.ts'), 'utf8');

describe('a phone opens to the library, never to nothing', () => {
  it('runs on the way in, after the layout exists', () => {
    expect(main).toMatch(/onLayoutReady\([\s\S]{0,900}?await this\.openPhoneLibraryAtStartup\(\)/);
  });
});

describe('the phone is told how to lock, because iOS will not let us do it', () => {
  it('keeps iOS instructions to a single Home Screen action', () => {
    const guide=settings.split('const mobileLock =')[1]!.split('const lock = this.plugin.lock')[0]!;
    expect(guide).toContain('Home Screen');
    expect(guide).toContain('主屏幕');
    expect(guide).toContain('iPadOS 18');
    expect(guide.split('const steps =')[0]).not.toMatch(/Face ID|Touch ID|面容 ID|触控 ID/);
    expect(guide).toContain('Require Face ID');
    expect(guide).toContain('需要面容 ID');
    expect(guide.match(/row\(t\('系统级 App 锁/g)).toHaveLength(1);
  });
});

describe('the phone empty pane is not a void', () => {
  it('says what is true and offers the one useful action', () => {
    /* Swiping left in the Library arrived at a blank page — the same leaf as the blank
       launch screen, reached by swiping the drawer shut instead.

       It read as dead because we made it so: styles.css hides Obsidian's own
       call-to-action inside an empty leaf, deliberately and rightly for the
       DESKTOP, where closing a Project leaves a quiet column framed by the
       library and the Inspector. On a phone that leaf is the whole screen. */
    const body = main.slice(
      main.indexOf('private dressPhoneEmptyLeaves'),
      main.indexOf('private async openPhoneLibraryAtStartup'),
    );
    expect(body).toMatch(/if \(!Platform\.isPhone \|\|/);
    expect(body).toContain("this.t('没有打开的文稿', 'No sheet open')");
    expect(body).toContain("this.t('返回文库', 'Back to Library')");
    expect(body).toContain('void this.activateLibrary()');
    // Mounted once per leaf, and re-checked whenever the layout moves.
    expect(body).toContain("if (state.querySelector('.ms-phone-empty')) continue;");
    expect(main).toMatch(/on\('layout-change'[\s\S]{0,200}?this\.dressPhoneEmptyLeaves\(\);/);
  });

  it('does not unhide the host action that would write outside the roots', () => {
    /* Obsidian's own empty state offers "Create new note", which writes
       outside the Notes and Projects roots — the one thing the library exists
       to guarantee. So the rule that hides it stays hidden, and this is
       Ulixes's line instead. */
    const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
    expect(styles).toMatch(/data-type='empty'\] :is\(\.empty-state-title, \.empty-state-action-list, \.empty-state-action\)/);
    expect(styles).toContain("body.is-phone .workspace-leaf-content[data-type='empty'] .ms-phone-empty");
  });
});
