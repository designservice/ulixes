import { expect, it, vi } from 'vitest';
import { MockElement, TFile, WorkspaceLeaf } from 'obsidian';
import { WriterLibraryView } from '../src/views/library-view';

function render(phone = true, path = 'Notes/A', search = false) {
  const plugin = {
    settings: { notesFolder: 'Notes' }, notesRepository: { trashPath: 'Trash' },
    t: (_zh: string, en: string) => en,
  };
  const view = new WriterLibraryView(new WorkspaceLeaf(), plugin as never) as any;
  const container = new MockElement();
  const button = () => new MockElement('button');
  Object.assign(view, {
    app: { vault: { getAbstractFileByPath: () => null } },
    isPhoneLayout: () => phone, searchVisible: search, selectedGroupPath: path,
    iconButton: button, sheetFilterButton: button, sheetSortButton: button,
    renderPhoneListActions: vi.fn(), renderPhoneSearchResults: (list: MockElement) => list,
    canReorderNoteDocument: () => false, bindSheetActions: vi.fn(),
    renderSheetStamp: vi.fn(), renderSheetLead: vi.fn(), renderSheetKeywords: vi.fn(),
    renderPhoneSearchLocation: vi.fn(),
  });
  const docs = ['A','A/B','A/B','A/B/C','A/D'].map((name, i) => ({
    file: new TFile('Notes/' + name + '/' + i + '.md'), groupPath: 'Notes/' + name,
    documentType: 'markdown', sheet: {goalWords: 0}, words: 1,
  }));
  view.renderNoteSheets(container, docs, false, docs);
  const list = container.querySelector('.ms-sheet-list')!;
  expect(view.bindSheetActions).toHaveBeenCalledTimes(docs.length);
  return {list, view, docs};
}

it('keeps parent rows free and bounds each caption at the next group, including nested paths', () => {
  const {list, view, docs} = render();
  expect(list.children[0]?.hasClass('ms-sheet-row')).toBe(true);
  const groups = list.children.slice(1);
  expect(groups.map(el => el.hasClass('ms-phone-sheet-group'))).toEqual([true,true,true]);
  expect(groups.map(el => el.children[0]?.dataset.groupPath)).toEqual(['Notes/A/B','Notes/A/B/C','Notes/A/D']);
  expect(groups.map(el => el.children.length)).toEqual([3,2,2]);
  const rows = [list.children[0], ...groups.flatMap(el => el.children.slice(1))];
  expect(docs.map(doc => view.rowIndexes.get(list).rows.get(doc.file.path))).toEqual(rows);
});

it('leaves desktop captions as siblings and keeps All and search flat', () => {
  const desktop = render(false).list;
  expect(desktop.querySelector('.ms-phone-sheet-group')).toBeNull();
  expect(desktop.children.filter(el => el.hasClass('ms-sheet-group-heading'))).toHaveLength(3);
  for (const {list} of [render(true, 'Notes'), render(true, 'Notes/A', true)]) {
    expect(list.children).toHaveLength(5);
    expect(list.children.every(el => el.hasClass('ms-sheet-row'))).toBe(true);
  }
});

it('drops a subgroup caption when its last sheet leaves the list', () => {
  const {list, view} = render();
  const group = list.children[2]!;
  const only = group.children[1]!;
  const rows = [only, list.children[0]!];
  Object.assign(only, {parentElement: group});
  Object.assign(group, {
    classList: {contains: (name: string) => group.hasClass(name)},
    childElementCount: group.children.length,
    remove: () => { list.children.splice(2,1); rows.shift(); },
  });
  view.sheetContentRoot = () => Object.assign(list, {querySelectorAll: () => rows});
  view.removeVisibleDocument(only.dataset.sheetPath);
  expect(list.children).not.toContain(group);
  expect(list.children[2]?.children[0]?.dataset.groupPath).toBe('Notes/A/D');
});
