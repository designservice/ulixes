import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Phase 1 of the phone layout: one screen at a time, inside ONE view.
 *
 * Obsidian renders every leaf as a tab on a phone, so a sheet-list leaf appears
 * in the tab switcher beside the manuscript — it could be closed by accident and
 * Ulysses has no such thing. The list therefore renders into the library view
 * there, and the navigation stack is the pane state this view already kept.
 *
 * These are source contracts: the phone layout cannot be exercised in jsdom
 * (Platform.isPhone is a host flag), so what is pinned here is that the branch
 * exists, that it is guarded, and that the desktop path is untouched — the
 * pixel-level guarantee lives in tests/desktop-untouched.test.ts.
 */

const root = path.resolve(__dirname, '..');
const librarySource = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const mainSource = readFileSync(path.join(root, 'src/main.ts'), 'utf8');

describe('the phone shows one screen at a time', () => {
  it('never gives the sheet list a leaf of its own on a phone', () => {
    const activate = mainSource.slice(
      mainSource.indexOf('async activateSheetList('),
      mainSource.indexOf('getSheetListView(): WriterSheetListView'),
    );
    expect(activate).toContain('Platform.isPhone');
    /* Not just "do not create" — detach whatever a previous desktop session
       left behind, or the tab survives the switch to a phone. */
    expect(activate).toMatch(/for \(const leaf of[^)]*VIEW_TYPE_WRITER_SHEET_LIST\)\) leaf\.detach\(\)/);
    expect(activate).toContain('return null');
    const guardAt = activate.indexOf('Platform.isPhone');
    const createAt = activate.indexOf('createLeafBySplit');
    expect(guardAt).toBeGreaterThan(-1);
    if (createAt > -1) expect(guardAt).toBeLessThan(createAt);
  });

  it('decides the phone screen from the pane the view already tracks', () => {
    expect(librarySource).toContain('private isPhoneLayout(): boolean');
    expect(librarySource).toContain('return Platform.isPhone;');
    expect(librarySource).toMatch(
      /showsPhoneSheets\(\): boolean \{\s*return this\.isPhoneLayout\(\) && this\.mobilePane === 'sheets';/,
    );
  });

  it('paints exactly one of the two columns on a phone, both on the desktop', () => {
    for (const marker of ['const paintSheets =', 'const paintNoteSheets =']) {
      expect(librarySource).toContain(marker);
    }
    /* The structure column is skipped once the stack has moved to the sheets,
       and the desktop still reaches activateSheetList. */
    expect(librarySource).toContain('if (!this.showsPhoneSheets()) {');
    expect(librarySource).toContain('if (this.isPhoneLayout()) {');
    expect(librarySource).toContain('const sheetList = await this.plugin.activateSheetList();');
  });

  it('treats back as navigation on a phone rather than collapsing a split', () => {
    const start = librarySource.indexOf('private setStructureCollapsed(');
    const setter = librarySource.slice(start, librarySource.indexOf('\n  private ', start + 10));
    const phoneBranch = setter.indexOf('this.isPhoneLayout()');
    const splitWork = setter.indexOf('this.app.workspace.leftSplit');
    expect(phoneBranch).toBeGreaterThan(-1);
    expect(splitWork).toBeGreaterThan(-1);
    /* The phone returns before any split handling: a drawer collapse there is
       both wrong and visible. */
    expect(phoneBranch).toBeLessThan(splitWork);
    expect(setter).toMatch(/isPhoneLayout\(\)\) \{[\s\S]{0,200}?void this\.refresh\(\);[\s\S]{0,40}?return;/);
  });

  it('keeps the drill-in on the group row it already had', () => {
    /* Tapping a group was already setting the pane; phase 1 makes that pane
       decide which screen renders, so this is the drill-in. */
    expect(librarySource).toMatch(/this\.selectedGroupPath = group\.path;[\s\S]{0,120}?this\.mobilePane = 'sheets';/);
  });

  it('gives a Canvas and a Base the same way out as a sheet', () => {
    /* A Canvas and a Base did not get the usual back control. The
       dressing used to live inside mountPhoneEditorBar, which only runs for a
       Markdown sheet, so a native document kept Obsidian's sidebar glyph and
       its "Expand" label. Only the BACK control is shared — the rest of that
       bar is Markdown's. */
    expect(mainSource).toContain('private dressPhoneBackControl(');
    expect(mainSource).toMatch(/dressPhoneBackControl\([\s\S]{0,160}?if \(!Platform\.isPhone\) return;/);
    expect(mainSource).toContain("setIcon(back, 'f7-chevron-left')");
    expect(mainSource).toMatch(/this\.t\('返回文库', 'Back to Library'\)/);
    // Both leaf kinds reach it, and a native document does NOT grow the bar.
    expect(mainSource).toContain('if (isNativeDocumentLeaf) this.dressPhoneBackControl(leaf);');
    expect(mainSource).toMatch(/mountPhoneEditorBar\([\s\S]*?this\.dressPhoneBackControl\(leaf\);/);
  });

  it('names the dialog after what it is editing', () => {
    /* Edit Project opened a dialog titled "Edit Group". FolderAppearanceModal is shared
       by both callers and was naming itself after the commoner of the two. */
    const modal = readFileSync(path.join(root, 'src/modals/folder-appearance-modal.ts'), 'utf8');
    expect(modal).toMatch(/private readonly wording: \{/);
    expect(modal).toContain('this.titleEl.setText(this.t(this.wording.title[0], this.wording.title[1]))');
    expect(modal).toContain("this.t(this.wording.name[0], this.wording.name[1])");
    // …and the Project caller says so.
    expect(mainSource).toMatch(/title: \['编辑项目', 'Edit Project'\]/);
    expect(mainSource).toMatch(/name: \['项目名称', 'Project name'\]/);
  });
});
