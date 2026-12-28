import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { Menu, TFile, WorkspaceLeaf } from 'obsidian';
import { analyse, groupKey, winningDeclaration, winningValue } from '../scripts/css-cascade.mjs';
import { expectWinner, scopedStyles } from './scoped-styles';

import type { LibraryDocumentRecord, NotesSortPreference } from '../src/types';
import { WriterLibraryView } from '../src/views/library-view';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const librarySource = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const appearanceSource = readFileSync(path.join(root, 'src/modals/folder-appearance-modal.ts'), 'utf8');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const cascade = analyse(styles);

// Scope the competition to one selector when phone, hover or Project rules
// share its element key. Entries are ordered by priority, specificity and order.
const expectScoped = scopedStyles(cascade);

type SortTestView = WriterLibraryView & {
  selectedGroupPath: string | null;
  notesRecentOnly: boolean;
  searchTerm: string;
  filter: 'all' | 'favorite' | 'material';
  currentVisibleDocuments: LibraryDocumentRecord[];
  currentSheetRerender: (() => void) | null;
  sortNotesDocuments(documents: LibraryDocumentRecord[]): LibraryDocumentRecord[];
  setNotesSortPreference(groupPath: string, preference: NotesSortPreference): Promise<void>;
  moveNotesDocument(path: string, targetPath: string, insertAfter: boolean): Promise<void>;
};

function nativeDocument(
  filePath: string,
  title: string,
  order: number,
  modified: number,
  created = modified,
): LibraryDocumentRecord {
  const file = new TFile(filePath);
  file.stat.mtime = modified;
  file.stat.ctime = created;
  return {
    id: filePath,
    title,
    excerpt: '',
    file,
    groupPath: filePath.slice(0, filePath.lastIndexOf('/')),
    documentType: 'canvas',
    order,
    words: 0,
    sheet: null,
  };
}

function harness() {
  const settings = {
    notesFolder: 'Ulysses/Notes',
    showMaterialsInLibrary: true,
    notesSorts: {} as Record<string, NotesSortPreference>,
    notesDocumentOrders: {} as Record<string, string[]>,
    navigationOrders: {},
  };
  const plugin = {
    settings,
    notesRepository: { trashPath: 'Ulysses/Trash', listExternalRoots: () => [] },
    projectMode: { isActive: () => false },
    saveSettings: vi.fn(async () => undefined),
    t: (_chinese: string, english: string) => english,
  };
  const view = new WriterLibraryView(new WorkspaceLeaf(), plugin as never) as SortTestView;
  view.notesRecentOnly = false;
  view.searchTerm = '';
  view.filter = 'all';
  return { plugin, settings, view };
}

describe('Ulysses-style Notes sorting', () => {
  it('keeps manual order for ordinary groups and sorts the All root by its mode', () => {
    const { view } = harness();
    const alpha = nativeDocument('Ulysses/Notes/Ideas/Alpha.canvas', 'Alpha', 2000, 300);
    const beta = nativeDocument('Ulysses/Notes/Ideas/Beta.canvas', 'Beta', 1000, 100);
    view.selectedGroupPath = 'Ulysses/Notes/Ideas';

    expect(view.sortNotesDocuments([alpha, beta]).map((document) => document.title))
      .toEqual(['Beta', 'Alpha']);

    /* Sorting by created and by modified did not run newest to oldest. The All
       root used to sort by FOLDER first and only then by the chosen mode, so a
       root-level file came before a newer one in a subfolder and the dates
       walked up and down the list. The headings that would explain a
       group-first order are explicitly off for this scope —
       `showsSubgroupHeadings` is `!isAllScope` — so on BOTH surfaces it was a
       flat list ordered by something invisible. All sorts by its mode now. */
    const rootOld = nativeDocument('Ulysses/Notes/Old.canvas', 'Old', 1000, 100);
    const rootNew = nativeDocument('Ulysses/Notes/Child/New.canvas', 'New', 2000, 400);
    view.selectedGroupPath = 'Ulysses/Notes';
    expect(view.sortNotesDocuments([rootOld, rootNew]).map((document) => document.title))
      .toEqual(['New', 'Old']);
  });

  it('persists each group sort preference and a manual document move', async () => {
    const { plugin, settings, view } = harness();
    const alpha = nativeDocument('Ulysses/Notes/Ideas/Alpha.canvas', 'Alpha', 1000, 100);
    const beta = nativeDocument('Ulysses/Notes/Ideas/Beta.canvas', 'Beta', 2000, 200);
    view.selectedGroupPath = 'Ulysses/Notes/Ideas';
    const rerender = vi.fn();
    view.currentSheetRerender = rerender;

    await view.setNotesSortPreference('Ulysses/Notes/Ideas', {
      mode: 'title',
      reverse: true,
    });
    expect(settings.notesSorts['Ulysses/Notes/Ideas']).toEqual({
      mode: 'title',
      reverse: true,
    });
    expect(view.sortNotesDocuments([alpha, beta]).map((document) => document.title))
      .toEqual(['Beta', 'Alpha']);

    settings.notesSorts['Ulysses/Notes/Ideas'] = { mode: 'manual', reverse: false };
    view.currentVisibleDocuments = [alpha, beta];
    await view.moveNotesDocument(alpha.file.path, beta.file.path, true);
    expect(settings.notesDocumentOrders['Ulysses/Notes/Ideas'])
      .toEqual([beta.file.path, alpha.file.path]);
    expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
    expect(rerender).toHaveBeenCalledTimes(2);
  });
});

describe('final visual polish contracts', () => {
  it('uses an archive-style All icon and exposes rename actions', () => {
    expect(librarySource).toContain("'archive'");
    expect(librarySource).toContain("this.plugin.t('编辑项目', 'Edit Project')");
    expect(librarySource).toContain("this.plugin.t('编辑组…', 'Edit Group…')");
    expect(librarySource).not.toContain("this.plugin.t('编辑图标与颜色…', 'Edit icon and color…')");
    expect(librarySource).toContain("row.addEventListener('contextmenu'");
    expect(librarySource).toContain('this.showNoteGroupMenu(event, group, libraryRoot, orderKey, treeKind)');
  });

  it('lets Project Trash keep its independently edited color', () => {
    expect(librarySource).toContain('const iconColor = appearance.color;');
    expect(librarySource).not.toContain(
      'const iconColor = isProjectTrash ? projectAppearance.color : appearance.color;',
    );
  });

  it('keeps Close Project in the real source toolbar instead of the Project title', () => {
    expect(librarySource).toContain("closeProject.addClass('ms-project-close-corner')");
    expect(librarySource).not.toContain("back.addClass('ms-project-back-button')");
    expect(styles).toMatch(/\.ms-library-toolbar\s*>\s*\.ms-project-close-corner\s*\{/s);
  });

  it('centres an arrow on the triangle it draws, not on its ink', () => {
    /* An arrow is centred on the triangle it draws, not on its ink —
       the visual centre, not the pixel centre.
       The play-button rule: a chevron reads as the triangle it outlines, and a
       triangle's optical centre is its centroid \u2014 two thirds of the way from
       the apex to the base, not the middle of the box and not the centre of
       mass of the stroke. Measured on the rendered glyphs: apex at 29.5, base
       at 70.38, so the triangle's centre is 56.75, which is 6.75 right of the
       50 the earlier ink-centroid numbers put it on.

       Verified in the running phone app after the change: the back button's
       triangle centre and its disc centre are the same point, offset 0.00px. */
    const icons = readFileSync(path.join(root, 'src/icons.ts'), 'utf8');
    const shift = (name: string): number => {
      const start = icons.indexOf(`'${name}': "`);
      const glyph = icons.slice(start, icons.indexOf('",\n', start));
      const match = /data-optical-centroid[^>]*translate\((-?[\d.]+),/.exec(glyph);
      expect(match, name).not.toBeNull();
      return Number(match![1]);
    };
    // Left-pointing: the apex is on the left, so the shape moves left.
    expect(shift('f7-chevron-left')).toBeCloseTo(-6.75, 2);
    expect(shift('f7-chevrons-left')).toBeCloseTo(-6.75, 2);
    // Two identical triangles average to the same centre as one of them.
    expect(shift('f7-chevron-left')).toBe(shift('f7-chevrons-left'));
    // Right-pointing mirrors it.
    expect(shift('f7-chevron-right')).toBeCloseTo(6.88, 2);
    /* A tick is not an arrow \u2014 it outlines no triangle, so it keeps the ink
       centroid it was measured on. */
    expect(shift('f7-check')).toBeCloseTo(-1.05, 2);
  });

  it('draws the sort control with the host\u2019s own glyph, not our filled one', () => {
    /* The sort arrow never sat with the icons around it, on either surface.
       Measured in the running phone app after the change: the button renders
       `svg.svg-icon.lucide-arrow-up-down`, fill none, stroke-width 2 \u2014 which
       also proves the name exists in this Obsidian's set, the one way this
       reroute could have failed (a missing name draws nothing at all). */
    const icons = readFileSync(path.join(root, 'src/icons.ts'), 'utf8');
    expect(icons).toMatch(/PREFER_LUCIDE = new Set\(\[[\s\S]{0,600}?'arrow-up-down',/);
    // Every use site routes through odysseyIcon, so the choice lives in one place.
    expect(librarySource).not.toContain("'f7-arrow-up-down'");
    expect(librarySource).toContain("odysseyIcon('arrow-up-down')");
  });

  it('keeps picker glyphs visible and uses the picker ink for filled paths', () => {
    expect(appearanceSource).toContain("button.createSpan({ cls: 'ms-icon-choice-symbol' })");
    expect(appearanceSource).toContain('setIcon(symbol, odysseyIcon(icon))');
    expect(appearanceSource).toContain('this.stabilizeChoiceIcon(button');
    expect(appearanceSource).toContain("svg.classList.add('ms-choice-fallback')");
    expect(styles).toContain('svg.ms-choice-fallback [fill="none"]');

    // The stylesheet half of the same contract, asked of the cascade instead of
    // the file: visibility, opacity and fill take
    // their values from normal-priority picker rules.
    const glyphs = groupKey('body .modal.ms-icon-picker-modal .ms-icon-choice :is(svg, svg *)');
    expectWinner(winningDeclaration(styles, glyphs, 'visibility'), 'body .modal.ms-icon-picker-modal .ms-icon-choice :is(svg, svg *)', 'visible');
    expect(winningDeclaration(styles, glyphs, 'opacity')).toMatchObject({
      value: '1',
      selector: 'body .modal.ms-icon-picker-modal .ms-icon-choice :is(svg, svg *)', context: [], important: false,
    });
    // Release 405 moved the ink from stroke to fill (the catalogue glyphs are
    // filled paths), so `currentColor` is what the browser resolves for fill and
    // `none` is what it resolves for stroke — the earlier `stroke: currentColor`
    // on this same selector has never applied since.
    const filled = groupKey('body .modal.ms-icon-picker-modal .ms-icon-choice :is(svg, svg *):not([data-odyssey-line], [data-odyssey-line] *)');
    expect(winningDeclaration(styles, filled, 'fill')).toMatchObject({
      value: 'currentColor',
      selector: 'body .modal.ms-icon-picker-modal .ms-icon-choice :is(svg, svg *):not([data-odyssey-line], [data-odyssey-line] *)', context: [], important: false,
    });
    expect(winningValue(styles, filled, 'stroke')).toBe('none');
    // The older, less specific `.ms-icon-choice svg` rules land in their own
    // group; they must not weaken the visibility guarantee for the same element.
    expectWinner(winningDeclaration(styles, groupKey('.ms-icon-picker-modal .ms-icon-choice svg'), 'visibility'), '.ms-icon-picker-modal .ms-icon-choice svg', 'visible');
    expectWinner(winningDeclaration(styles, groupKey('.ms-icon-picker-modal .ms-icon-choice svg *'), 'visibility'), '.ms-icon-picker-modal .ms-icon-choice svg *', 'visible');
  });

  it('keeps both library columns visible in a common resized desktop split', () => {
    expect(styles).toMatch(
      /@container \(min-width: 340px\) and \(max-width: 459px\)[\s\S]*body:not\(\.is-mobile\)[\s\S]*grid-template-columns:\s*minmax\(142px, 0\.82fr\) minmax\(178px, 1\.18fr\);/s,
    );
    expect(winningDeclaration(cascade, '.ms-library-workspace', 'grid-template-columns')).toMatchObject({
      selector: 'body:not(.is-mobile) .ms-library-workspace',
      value: 'minmax(142px, 0.82fr) minmax(178px, 1.18fr)', important: false, context: ['@container (min-width: 340px) and (max-width: 459px)'],
    });
  });

  it('groups aggregated Notes sheets under sticky directory headings', () => {
    expect(librarySource).toContain('ms-sheet-group-heading');
    expect(librarySource).toContain(
      "visible.some((document) => document.groupPath !== primaryGroupPath)",
    );
    expect(librarySource).toContain('compareNoteGroupPaths(');
    expect(librarySource).toContain('this.navigationFolderOrderKey(parent)');
    expect(librarySource).toContain('if (!primary)');
    expect(librarySource).not.toContain("cls: `ms-sheet-group-heading${primary ? ' is-primary' : ''}`");
    expect(styles).toMatch(
      /\.ms-project-sheets-column \.ms-sheet-list\s*\{[^}]*overflow-y:\s*auto/s,
    );
    expect(styles).toMatch(
      /\.ms-note-sheets \.ms-sheet-group-heading\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0/s,
    );
    expect(styles).toMatch(
      /\.ms-note-sheets \.ms-sheet-list\.has-group-headings\s*\{[^}]*padding-top:\s*0;/s,
    );
    expectScoped('body.manuscript-studio-notes-mode .ms-note-sheets .ms-sheet-list.has-group-headings', 'padding-top', '0');
  });

  it('renders untitled sheets as quiet body copy instead of inventing a bold title', () => {
    expect(librarySource).toContain(
      "? [document.title, document.excerpt].filter(Boolean).join('\\n')",
    );
    expect(librarySource).toContain("cls: bodyLed ? 'ms-sheet-body-preview' : 'ms-sheet-title'");
    expect(styles).toMatch(
      /\.manuscript-studio-sheet-list \.ms-sheet-body-preview\s*\{[^}]*font-weight:\s*450;[^}]*white-space:\s*pre-line;/s,
    );
  });

  it('keeps the directory title separate from the persistent list toolbar', () => {
    expect(librarySource).toContain('text: selectedName');
    expect(librarySource).toContain("'has-subgroup-headings'");
    expect(librarySource).not.toContain("section.createEl('nav', { attr: { 'aria-label': 'Notes' } })");
    expect(styles).toMatch(
      /\.ms-sheet-list-toolbar \.ms-sheet-heading-actions\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto/s,
    );
    expect(styles).toMatch(
      /\.ms-sheet-heading-title > span:last-child\s*\{[^}]*font-size:\s*17px;[^}]*font-weight:\s*720;/s,
    );
    expect(styles).toMatch(
      /\.ms-note-sheets \.ms-section-heading\.has-subgroup-headings\s*\{[^}]*border-bottom-color:\s*var\(--ms-shell-divider/s,
    );
    expect(styles).toMatch(
      /\.ms-project-sheets-column \.ms-section-heading\s*\{[^}]*min-height:\s*44px/s,
    );
  });

  it('does not let hidden section actions consume the External Folders label width', () => {
    expect(styles).toMatch(
      /\.manuscript-studio-library:not\(\.manuscript-studio-sheet-list\)\s*\.ms-structure-heading-actions\s*\{[^}]*position:\s*absolute;[^}]*right:\s*0;[^}]*translate:\s*0 -50%/s,
    );
  });

  it('keeps one persistent collapse control in the bottom workspace corner without a footer row', () => {
    expect(librarySource).toContain("toggle.addClass('ms-structure-corner-toggle')");
    expect(librarySource).not.toContain('ms-structure-footer');
    expect(styles).toMatch(
      /\.ms-library-shell\s*>\s*\.ms-structure-corner-toggle\s*\{[^}]*position:\s*absolute;[^}]*left:\s*8px;[^}]*bottom:\s*8px/s,
    );
    expect(styles).toMatch(
      /\.ms-library-shell\s*>\s*\.ms-structure-corner-toggle\s*\{[^}]*display:\s*inline-flex;[^}]*width:\s*28px;[^}]*height:\s*28px/s,
    );
    expectScoped('body:not(.is-phone):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .ms-library-shell > .ms-structure-corner-toggle', 'display', 'inline-flex');
  });

  it('preserves Obsidian PDF viewer flex layout so rendered pages remain visible', () => {
    // Asked of the cascade rather than of a slice of the file. The group key
    // carries the whole :is() arm list, so "the PDF box still covers a linked
    // .pdf internal embed" is part of the key instead of a substring search.
    const pdfEmbed = groupKey(
      "body.manuscript-light .ms-writing-leaf :is(.pdf-embed, .internal-embed[src$='.pdf' i], .markdown-embed[src$='.pdf' i])",
    );
    expect(pdfEmbed).toContain(".internal-embed[src$='.pdf'i]");
    expect(winningValue(styles, pdfEmbed, 'display')).toBe('flex');
    expect(winningValue(styles, pdfEmbed, 'flex-direction')).toBe('column');
    expect(winningValue(styles, pdfEmbed, 'height')).toBe('min(70vh, 760px)');
  });

  it('keeps every Notes and Project sheet on a fixed Ulysses-style row rhythm', () => {
    expect(styles).toMatch(
      /\.ms-note-sheets \.ms-sheet-row\s*\{[^}]*height:\s*104px;[^}]*min-height:\s*104px;[^}]*max-height:\s*104px;[^}]*overflow:\s*hidden/s,
    );
    expect(styles).toMatch(
      /\.ms-note-sheets\s+button\.ms-sheet-main\s*\{[^}]*display:\s*grid;[^}]*grid-template-rows:\s*15px minmax\(0, auto\) minmax\(0, 1fr\);[^}]*height:\s*100%;/s,
    );
    expectScoped('body.manuscript-studio-notes-mode .manuscript-studio-library .ms-note-sheets button.ms-sheet-main', 'display', 'grid');
    expectScoped('body.manuscript-studio-notes-mode .manuscript-studio-library .ms-note-sheets button.ms-sheet-main', 'height', '100%');
    expect(styles).toMatch(
      /\.ms-project-sheets-column \.ms-sheet-row\s*\{[^}]*height:\s*76px;[^}]*min-height:\s*76px;[^}]*max-height:\s*76px/s,
    );
  });

  it('uses straight resting dividers and hides them inside selected sheets', () => {
    expect(styles).toMatch(
      /\.ms-note-sheets \.ms-sheet-row,\s*body\.manuscript-studio-project-mode \.ms-project-sheets-column \.ms-sheet-row\s*\{[^}]*border-bottom:\s*1px solid[^;]+;[^}]*border-radius:\s*0/s,
    );
    expect(styles).toMatch(
      /\.ms-note-sheets \.ms-sheet-row\.is-active,\s*body\.manuscript-studio-project-mode \.ms-project-sheets-column \.ms-sheet-row\.is-active\s*\{[^}]*border-bottom-color:\s*transparent;[^}]*border-radius:\s*8px/s,
    );
  });
});

it.each([true,false])('sorts a saved filter independently of its manually ordered group, phone=%s', phone=>{
  const {view,settings}=harness() as any;
  const group='Ulysses/Notes/Ideas';
  Object.assign(view,{isPhoneLayout:()=>phone,selectedGroupPath:group,smart:{id:'test',group}});
  const older=nativeDocument(group+'/A.canvas','A',1,200);
  const newer=nativeDocument(group+'/B.canvas','B',2,300);
  const menu=new Menu();
  view.appendNotesSortItems(menu,group);
  const pick=(title:string)=>menu.items.find((i:any)=>i.title===title) as any;
  expect(pick('Manually')).toMatchObject({disabled:true,checked:false});
  expect(pick('By Modification Date').checked).toBe(true);
  expect(view.sortNotesDocuments([older,newer])).toEqual([newer,older]);
  pick('By Title').clickHandler();
  expect(view.sortNotesDocuments([newer,older])).toEqual([older,newer]);
  expect(settings.notesSorts[group]).toBeUndefined();
  view.smart=undefined;
  expect(view.listSortPreference(group).mode).toBe('manual');
});

it('clears project-only favorites and dismisses statistics when leaving the project',()=>{
  const {view}=harness() as any;
  const dismissStatistics=vi.fn();
  Object.assign(view,{renderedProjectRoot:'Books/A',projectFavoritesOnly:true,filter:'favorite',dismissStatistics});
  expect(view.listSortPreference('Books/A').mode).toBe('modified');
  view.syncProjectSession(null);
  expect(view.filter).toBe('all');
  expect(view.projectFavoritesOnly).toBe(false);
  expect(dismissStatistics).toHaveBeenCalledOnce();
});
