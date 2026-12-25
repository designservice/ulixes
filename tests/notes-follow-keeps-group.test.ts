import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Selecting a sheet inside the group you are already looking at must not move
 * you to another group.
 *
 * followNote used to decide this by looking for the row in the DOM, and fell
 * through to switching groups whenever that lookup missed. The list re-renders
 * around a click, so a lookup landing mid-render sent the user back to the
 * sheet's own folder — opening a sheet inside a group jumped to Inbox.
 * The scope decision now comes from the path, which no render can invalidate.
 */

const source = readFileSync(new URL('../src/views/library-view.ts', import.meta.url), 'utf8');

function method(name: string): string {
  const start = source.indexOf(`  ${name}(`);
  expect(start, `no method ${name}`).toBeGreaterThan(-1);
  const end = source.indexOf('\n  }', start);
  return source.slice(start, end);
}

const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');

describe('stale follow events', () => {
  it('ignores any follow that is not the explicit destination', () => {
    // While a row click is in flight Obsidian still emits events for the sheet
    // in the editor. Following that stale file moved the navigator back to the
    // group it belonged to.
    const sync = main.slice(main.indexOf('  private async syncVisibleLibrarySelection('));
    const guard = sync.indexOf("this.explicitNavigationPath !== file.path) return");
    const work = sync.indexOf('this.repository.findProjectRoot(file)');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(work);
  });
});

describe('following an opened note', () => {
  it('checks the current scope before changing groups', () => {
    const follow = source.slice(source.indexOf('  async followNote('));
    const guard = follow.indexOf('showsNoteInCurrentScope');
    const switchGroup = follow.indexOf('this.selectedGroupPath = dirname(file.path)');

    expect(guard).toBeGreaterThan(-1);
    expect(switchGroup).toBeGreaterThan(-1);
    // The guard has to run first, otherwise the group is already gone.
    expect(guard).toBeLessThan(switchGroup);
  });

  it('treats a group as covering its descendants', () => {
    // SKETCHES shows the sheets of Openings, Line, Verses and Staging, so a sheet in
    // any of them is already on screen and must not move the selection.
    expect(method('private showsNoteInCurrentScope')).toContain('isWithinPath(path, scope)');
  });

  it('treats the recent and favourite scopes as covering everything', () => {
    const scope = method('private showsNoteInCurrentScope');
    expect(scope).toContain('this.notesRecentOnly');
    expect(scope).toContain("this.filter === 'favorite'");
  });
});

describe('refresh does not undo the scope decision', () => {
  it('keeps a group that already contains the sheet being opened', () => {
    // Every guard upstream is pointless if refresh reduces the selection to the
    // sheet's own folder: followNote can decide to stay put and refresh moves
    // anyway. This is what made the jump survive three separate fixes.
    const refresh = source.slice(source.indexOf('  async refresh('));
    const guard = refresh.indexOf('staysInScope');
    const assign = refresh.indexOf('this.selectedGroupPath = parentPath');

    expect(guard).toBeGreaterThan(-1);
    expect(assign).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(assign);
    expect(refresh.slice(guard, assign)).toContain('isWithinPath(activeSheetPath, this.selectedGroupPath)');
  });
});

describe('activating an Ulixes pane', () => {
  it('never follows the file left in the editor', () => {
    // Clicking the sheet list activates its leaf before the row's click handler
    // claims the navigation, and at that instant the active file is still the
    // sheet from the group the user was in before. Following it dragged the
    // navigator back there.
    const handler = main.slice(main.indexOf("on('active-leaf-change'"));
    const guard = handler.indexOf('this.isOdysseyAuxiliaryLeaf(leaf)) return');
    const follow = handler.indexOf('syncVisibleLibrarySelection');
    expect(guard).toBeGreaterThan(-1);
    expect(follow).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(follow);
  });
});
