import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownView, TFile } from 'obsidian';
import ManuscriptStudioPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/types';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('writing inspector placement', () => {
  it('mounts the inspector control in the native view actions instead of the editor body', () => {
    const view = new MarkdownView();
    view.file = new TFile('Notes/Essay.md');
    const tracker = {
      addEventListener: vi.fn(),
      setAttribute: vi.fn(),
      remove: vi.fn(),
    };
    const inspector = {
      addEventListener: vi.fn(),
      setAttribute: vi.fn(),
      remove: vi.fn(),
    };
    const viewActions = { querySelector: () => null, createEl: vi.fn(() => inspector) };
    const container = {
      toggleClass: vi.fn(),
      querySelector: vi.fn((selector: string) => (
        selector === '.view-actions' ? viewActions : null
      )),
      createEl: vi.fn(() => tracker),
    };
    view.containerEl = container as never;
    const body = { toggleClass: vi.fn() };
    vi.stubGlobal('document', { body });
    const leaf = { view };
    const plugin = new ManuscriptStudioPlugin();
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

    plugin.syncWritingLeafClasses();

    expect(container.createEl).toHaveBeenCalledTimes(2);
    expect(container.createEl).toHaveBeenCalledWith('button', expect.objectContaining({
      cls: 'ms-writing-tracker',
    }));
    expect(container.createEl).toHaveBeenCalledWith('button', expect.objectContaining({
      cls: 'ms-writing-goal-indicator',
    }));
    expect(viewActions.createEl).toHaveBeenCalledWith('button', expect.objectContaining({
      cls: expect.stringContaining('ms-dashboard-toggle'),
    }));
    expect(body.toggleClass).toHaveBeenCalledWith('manuscript-studio-document-active', true);
  });
});
