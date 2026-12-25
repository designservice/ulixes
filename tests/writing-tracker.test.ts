import { getActiveViewOfType } from './mocks/obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownView, TFile } from 'obsidian';
import ManuscriptStudioPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/types';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('writing tracker', () => {
  it.each(['base', 'canvas'])('keeps the native %s toolbar clear of sheet layout and controls', extension => {
    const file = new TFile('Projects/Novel/Chapters/Index.' + extension);
    const containerEl = { toggleClass: vi.fn(), querySelector: vi.fn(() => null), createEl: vi.fn() };
    const leaf = { view: { file, containerEl, getViewType: () => extension === 'base' ? 'bases' : 'canvas' } };
    vi.stubGlobal('document', { body: { toggleClass: vi.fn() } });
    const plugin = new ManuscriptStudioPlugin();
    plugin.settings = { ...DEFAULT_SETTINGS, rootFolder: 'Projects', notesFolder: 'Notes' };
    plugin.repository = { rootPath: 'Projects' } as never;
    plugin.app = {
      workspace: {
        iterateAllLeaves: (callback: (item: typeof leaf) => void) => callback(leaf),
        getActiveFile: () => file,
        getMostRecentLeaf: () => leaf,
      },
    } as never;

    plugin.syncWritingLeafClasses();

    expect(containerEl.toggleClass).toHaveBeenCalledWith('ms-native-document-leaf', true);
    expect(containerEl.toggleClass).toHaveBeenCalledWith('ms-writing-leaf', false);
    expect(containerEl.toggleClass).toHaveBeenCalledWith('ms-sheet-editor', false);
    expect(containerEl.createEl).not.toHaveBeenCalled();
  });

  it('opens live statistics for the file currently shown by a reused Markdown leaf', () => {
    const first = new TFile('Projects/Novel/Chapters/First.md');
    const second = new TFile('Projects/Novel/Chapters/Second.md');
    const view = new MarkdownView();
    view.file = first;
    let click: (() => void) | null = null;
    const tracker = {
      addEventListener: vi.fn((_event: string, callback: () => void) => { click = callback; }),
      setAttribute: vi.fn(),
      remove: vi.fn(),
    };
    const inspectorToggle = {
      addEventListener: vi.fn(),
      setAttribute: vi.fn(),
      remove: vi.fn(),
    };
    const tabs = {
      removeClass: vi.fn(),
      toggleClass: vi.fn(),
    };
    const container = {
      toggleClass: vi.fn(),
      querySelector: vi.fn(() => null),
      closest: vi.fn(() => tabs),
      createEl: vi.fn((_tag: string, options?: { cls?: string }) => (
        options?.cls?.includes('ms-writing-tracker') ? tracker : inspectorToggle
      )),
    };
    view.containerEl = container as never;
    const body = { toggleClass: vi.fn() };
    vi.stubGlobal('document', { body });
    const leaf = { view };
    const plugin = new ManuscriptStudioPlugin() as ManuscriptStudioPlugin & {
      toggleWritingStatsPopover(leaf: typeof leaf, tracker: typeof tracker): void;
    };
    plugin.settings = { ...DEFAULT_SETTINGS, rootFolder: 'Projects', notesFolder: 'Notes' };
    plugin.repository = { rootPath: 'Projects' } as never;
    plugin.app = {
      workspace: {
        iterateAllLeaves: (callback: (item: typeof leaf) => void) => callback(leaf),
        getActiveFile: () => view.file,
        getMostRecentLeaf: () => leaf,
      },
      metadataCache: { getFileCache: () => null },
    } as never;
    plugin.toggleWritingStatsPopover = vi.fn();

    plugin.syncWritingLeafClasses();
    view.file = second;
    expect(click).not.toBeNull();
    (click as unknown as () => void)();

    expect(plugin.toggleWritingStatsPopover).toHaveBeenCalledWith(leaf, tracker);
    expect(view.file).toBe(second);
    expect(body.toggleClass).toHaveBeenCalledWith('manuscript-studio-document-active', true);
    expect(tabs.toggleClass).toHaveBeenCalledWith('manuscript-studio-document-tabs', true);
  });

  it('does not hide a non-file root view just because the last file was an Ulixes document', () => {
    const staleFile = new TFile('Projects/Novel/Chapters/Last.md');
    const tabs = { removeClass: vi.fn(), toggleClass: vi.fn() };
    const container = {
      toggleClass: vi.fn(),
      querySelector: vi.fn(() => null),
      closest: vi.fn(() => tabs),
    };
    const graphLeaf = { view: { containerEl: container } };
    const body = { toggleClass: vi.fn() };
    vi.stubGlobal('document', { body });
    const plugin = new ManuscriptStudioPlugin();
    plugin.settings = { ...DEFAULT_SETTINGS, rootFolder: 'Projects', notesFolder: 'Notes' };
    plugin.repository = { rootPath: 'Projects' } as never;
    plugin.app = {
      workspace: {
        iterateAllLeaves: (callback: (item: typeof graphLeaf) => void) => callback(graphLeaf),
        getActiveFile: () => staleFile,
        getMostRecentLeaf: () => graphLeaf,
      },
      metadataCache: { getFileCache: () => null },
    } as never;

    plugin.syncWritingLeafClasses();

    expect(tabs.toggleClass).toHaveBeenCalledWith('manuscript-studio-document-tabs', false);
    expect(body.toggleClass).toHaveBeenCalledWith('manuscript-studio-document-active', false);
  });
});

it.each(['md','canvas','base'])('retains document controls on a shared Trash %s leaf',ext=>{
  const plugin=new ManuscriptStudioPlugin() as any;
  const file=new TFile('Ulixes/Trash/Group/Sheet.'+ext);
  const tabs={toggleClass:vi.fn()};
  const body={toggleClass:vi.fn()};
  vi.stubGlobal('document',{body});
  const containerEl={closest:()=>tabs,toggleClass:vi.fn(),querySelector:()=>null,
    createEl:()=>({addEventListener:vi.fn(),setAttribute:vi.fn()})};
  const leaf={view:Object.assign(ext==='md'?new MarkdownView():{},{file,containerEl})};
  plugin.settings={...DEFAULT_SETTINGS,notesFolder:'Ulixes/Notes'};
  plugin.repository={rootPath:'Ulixes/Projects'};
  plugin.notesRepository={trashPath:'Ulixes/Trash'};
  plugin.app={workspace:{iterateAllLeaves:(visit:Function)=>visit(leaf),getActiveFile:()=>file,
    getMostRecentLeaf:()=>leaf},metadataCache:{getFileCache:()=>null}};
  plugin.syncWritingLeafClasses();
  expect(body.toggleClass).toHaveBeenCalledWith('manuscript-studio-document-active',true);
  expect(tabs.toggleClass.mock.calls).toEqual([['manuscript-studio-document-tabs',true]]);
});

it('clears the focus button immediately on exit, including a second entry via the shortcut', () => {
  const button = {setAttribute:vi.fn(),classList:{toggle:vi.fn()}};
  const doc = {body:{toggleClass:vi.fn(),querySelector:()=>null},querySelectorAll:()=>[]};
  vi.stubGlobal('document',doc);
  const view = Object.assign(new MarkdownView(),{
    containerEl:{ownerDocument:doc,toggleClass:vi.fn(),querySelector:()=>button},
  });
  const plugin = new ManuscriptStudioPlugin({
    workspace:{getActiveViewOfType:()=>view,getLeavesOfType:()=>[{view}]},
  } as never) as any;
  for (const exit of ['exitFocusMode','toggleFocusMode']) {
    plugin.toggleFocusMode();
    expect(button.classList.toggle).toHaveBeenLastCalledWith('is-active',true);
    plugin[exit]();
    expect(button.classList.toggle).toHaveBeenLastCalledWith('is-active',false);
    expect(button.setAttribute).toHaveBeenLastCalledWith('aria-pressed','false');
  }
});

it('returns the original phone action and its handlers when the editor is reused', () => {
  const adopted = {replaceWith:vi.fn()};
  const original = {click:vi.fn()};
  const host = {querySelector:()=>adopted};
  const plugin = new ManuscriptStudioPlugin({} as never) as any;
  plugin.originalPhoneMenus.set(adopted,original);
  plugin.restorePhoneMenu(host);
  plugin.restorePhoneMenu(host);
  expect(adopted.replaceWith).toHaveBeenCalledExactlyOnceWith(original);
});

it.each([null,'true','false','plaintext-only'])('restores original editable=%s without unlocking read-only hosts', original => {
  const plugin = new ManuscriptStudioPlugin({} as never) as any;
  const attrs = new Map<string,string>();
  if (original) attrs.set('contenteditable',original);
  if (original==='false') attrs.set('aria-readonly','true');
  const before = new Map(attrs);
  const editor = {dataset:{},getAttribute:(key:string)=>attrs.get(key) ?? null,
    setAttribute:attrs.set.bind(attrs),removeAttribute:attrs.delete.bind(attrs)};
  plugin.syncArchiveReadOnly(editor,true);
  plugin.syncArchiveReadOnly(editor,true);
  expect(attrs.get('contenteditable')).toBe('false');
  plugin.syncArchiveReadOnly(editor,false);
  expect(attrs).toEqual(before);
  expect(editor.dataset).toEqual({});
});

it('updates translated labels on reused buttons only when the text changes', () => {
  const plugin = new ManuscriptStudioPlugin({} as never) as any;
  let value = 'Find in Sheet';
  const button = {getAttribute:()=>value,setAttribute:vi.fn((key, label)=>{value=label;})};
  plugin.syncControlLabel(button,'Find in Sheet');
  plugin.syncControlLabel(button,'在稿片中查找');
  plugin.syncControlLabel(button,'在稿片中查找');
  expect(button.setAttribute).toHaveBeenCalledExactlyOnceWith('aria-label','在稿片中查找');
});

it('recovers only a visible and unambiguous desktop sheet during startup', () => {
  const plugin = new ManuscriptStudioPlugin() as any;
  const file = new TFile('Projects/Book/Sample.md');
  const rootSplit = {};
  const activeLeaf = {view:{getViewType:()=> 'ulixes-sheet-list'},getRoot:()=>rootSplit};
  const tabs = {toggleClass:vi.fn()};
  const pane = {hidden:false,style:{display:''}};
  vi.stubGlobal('document',{body:{toggleClass:vi.fn()}});
  const containerEl = {isConnected:true,ownerDocument:document,toggleClass:vi.fn(),querySelector:()=>null,
    closest:(s:string)=>s==='.workspace-leaf'?pane:tabs,
    createEl:()=>({addEventListener:vi.fn(),setAttribute:vi.fn()})};
  const leaf = {view:Object.assign(new MarkdownView(),{file,containerEl}),getRoot:()=>rootSplit};
  const leaves = [leaf];
  plugin.settings = {...DEFAULT_SETTINGS,notesFolder:'Notes'};
  plugin.repository = {rootPath:'Projects'};
  plugin.app = {workspace:{rootSplit,activeLeaf,getActiveViewOfType,getActiveFile:()=>null,
    iterateAllLeaves:(visit:()=>void)=>leaves.forEach(visit)},
    vault:{getAbstractFileByPath:()=>file},metadataCache:{getFileCache:()=>null}};
  plugin.syncWritingLeafClasses();
  expect(tabs.toggleClass).toHaveBeenLastCalledWith('manuscript-studio-document-tabs',true);
  pane.style.display = 'none';
  plugin.syncWritingLeafClasses();
  expect(tabs.toggleClass).toHaveBeenLastCalledWith('manuscript-studio-document-tabs',false);
  pane.style.display = '';
  leaves.push({...leaf});
  expect(plugin.displayedWorkbenchFile()).toBeNull();
  leaves.pop();
  plugin.clearingRequest = plugin.navigationRequest;
  expect(plugin.displayedWorkbenchFile()).toBeNull();
});
