import { afterEach, expect, it, vi } from 'vitest';
import { MockElement, TFile, WorkspaceLeaf } from 'obsidian';
import { isComposingInput, isCompositionKey } from '../src/ime';
import Plugin from '../src/main';
import { onPromptEnter } from '../src/modals/prompts';
import { WriterLibraryView } from '../src/views/library-view';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('distinguishes an IME confirmation from an immediate keystroke with the same modern fields', () => {
  for (const key of ['Enter', 'Escape']) {
    const fields = { key, code: key, isComposing: false, repeat: false };
    expect(isCompositionKey({ ...fields, keyCode: 229 } as KeyboardEvent)).toBe(true);
    expect(isCompositionKey({ ...fields, keyCode: key === 'Enter' ? 13 : 27 } as KeyboardEvent)).toBe(false);
  }
});

it('leaves Enter to the IME in name, project, group, date and word goal prompts', () => {
  const input = new MockElement('input');
  const submit = vi.fn();
  onPromptEnter(input as never, submit);
  const press = (options = {}) => {
    const e = { key: 'Enter', preventDefault: vi.fn(), stopPropagation: vi.fn(), ...options };
    input.listeners.get('keydown')![0]!(e);
    return e;
  };
  input.trigger('compositionstart');
  expect(press().preventDefault).not.toHaveBeenCalled();
  input.trigger('compositionend');
  press({ keyCode: 229 });
  press({ isComposing: true });
  press({ repeat: true });
  expect(submit).not.toHaveBeenCalled();
  expect(press().preventDefault).toHaveBeenCalledOnce();
  expect(submit).toHaveBeenCalledOnce();
});

it.each([true, false])('cancels pending search when composition starts and commits only final text (phone %s)', phone => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.stubGlobal('document', { createElement: (tag: string) => new MockElement(tag) });
  const view = new WriterLibraryView(new WorkspaceLeaf(), { t: (zh: string) => zh } as never) as any;
  const root = new MockElement();
  const update = vi.fn();
  Object.assign(view, { searchVisible: true, rerenderCurrentSheets: update });
  if (phone) view.renderPhoneSearchField(root);
  else view.renderSearchAndFilters(root, update, []);
  const input = (phone ? root.querySelector('.ms-phone-bar-search-input')
    : root.querySelector('.ms-library-search')!.children.find(el => el.tagName === 'input')) as any;
  input.value = '北';
  input.trigger('input');
  input.trigger('compositionstart');
  input.value = '北jing';
  input.trigger('input');
  vi.advanceTimersByTime(500);
  expect(update).not.toHaveBeenCalled();
  input.value = '北京';
  input.trigger('compositionend');
  input.trigger('input');
  const blur = vi.fn();
  input.blur = blur;
  input.listeners.get('keydown')[0]({ key: phone ? 'Enter' : 'Escape', keyCode: 229 });
  expect(blur).not.toHaveBeenCalled();
  expect(view.searchVisible).toBe(true);
  vi.advanceTimersByTime(200);
  expect(update).toHaveBeenCalledOnce();
  expect(view.searchTerm).toBe('北京');
});

it('does not name or recount a half-composed heading or apply it to another file', () => {
  const file = new TFile('Writing/A.md');
  const target = { closest: () => true };
  const events = new Map<string, Function>();
  const on = (name: string, cb: Function) => events.set(name, cb);
  let active = file;
  vi.stubGlobal('document', {});
  vi.stubGlobal('Element', Object);
  const plugin = new Plugin({
    workspace: { on, getActiveFile: () => active },
    metadataCache: { on }, vault: { on },
  } as never) as any;
  Object.assign(plugin, {
    registerDomEvent: (_el: unknown, name: string, cb: Function) => on(name, cb),
    isOdysseyWritingFile: () => true,
    scheduleStatusUpdate: vi.fn(),
    history: { edited: vi.fn() },
    sheetNamer: { focus: vi.fn(), edited: vi.fn((_file, read) => read()) },
  });
  plugin.registerWorkspaceEvents();
  const editor = { lineCount: () => 1, getLine: vi.fn(() => '# cang') };
  events.get('compositionstart')!({ target });
  events.get('editor-change')!(editor, { file });
  expect(plugin.sheetNamer.edited).not.toHaveBeenCalled();
  expect(plugin.scheduleStatusUpdate).not.toHaveBeenCalled();
  editor.getLine.mockReturnValue('# 仓库');
  events.get('compositionend')!({ target });
  expect(plugin.sheetNamer.edited.mock.results[0].value).toBe('# 仓库');
  expect(plugin.scheduleStatusUpdate).toHaveBeenCalledOnce();
  events.get('compositionstart')!({ target });
  events.get('editor-change')!(editor, { file });
  active = new TFile('Writing/B.md');
  events.get('compositionend')!({ target });
  expect(plugin.sheetNamer.edited).toHaveBeenCalledOnce();
  expect(plugin.history.edited.mock.calls.map(([source]: [TFile]) => [source])).toEqual([[file],[file]]);
  active = file;
  events.get('compositionstart')!({ target });
  events.get('editor-change')!(editor, { file });
  events.get('focusout')!({ target });
  events.get('compositionend')!({ target });
  expect(plugin.history.edited.mock.calls.map(([source]: [TFile]) => [source])).toEqual([[file],[file],[file]]);
});

it('distinguishes composing input from ordinary input events', () => {
  expect(isComposingInput(new Event('input'))).toBe(false);
  expect(isComposingInput(Object.assign(new Event('input'), {isComposing:true}))).toBe(true);
  expect(isComposingInput(Object.assign(new Event('input'), {isComposing:false}))).toBe(false);
});
