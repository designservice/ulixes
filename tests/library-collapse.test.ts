import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceLeaf } from 'obsidian';
import { WriterLibraryView } from '../src/views/library-view';

type CollapsibleLibraryView = WriterLibraryView & {
  setStructureCollapsed(collapsed: boolean, pane: 'groups' | 'sheets'): void;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('library structure collapse', () => {
  it('collapses the real left dock while leaving the independent sheet view mounted', () => {
    const sheetList = { setNavigationCollapsed: vi.fn() };
    const plugin = {
      projectMode: { isActive: () => false },
      settings: { notesFolder: 'Notes' },
      getSheetListView: () => sheetList,
    };
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin as never);
    const leftSplit = { collapse: vi.fn(), expand: vi.fn() };
    const contentEl = {
      querySelectorAll: vi.fn(() => []),
    };
    const body = { addClass: vi.fn(), removeClass: vi.fn() };
    Object.defineProperty(view, 'contentEl', { value: contentEl });
    Object.defineProperty(view, 'app', { value: { workspace: { leftSplit } } });
    vi.stubGlobal('document', { body });
    const refresh = vi.spyOn(view, 'refresh').mockResolvedValue();

    (view as CollapsibleLibraryView).setStructureCollapsed(true, 'sheets');

    expect(leftSplit.collapse).toHaveBeenCalledOnce();
    expect(leftSplit.expand).not.toHaveBeenCalled();
    expect(sheetList.setNavigationCollapsed).toHaveBeenCalledWith(true);
    expect(body.addClass).toHaveBeenCalledWith('manuscript-studio-structure-collapsed');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('expands the real left dock synchronously without rebuilding either view', () => {
    const sheetList = { setNavigationCollapsed: vi.fn() };
    const view = new WriterLibraryView(new WorkspaceLeaf(), {
      projectMode: { isActive: () => false },
      settings: { notesFolder: 'Notes' },
      getSheetListView: () => sheetList,
    } as never);
    const leftSplit = { collapse: vi.fn(), expand: vi.fn() };
    const body = { addClass: vi.fn(), removeClass: vi.fn() };
    Object.defineProperty(view, 'contentEl', {
      value: {
        querySelectorAll: vi.fn(() => []),
      },
    });
    Object.defineProperty(view, 'app', { value: { workspace: { leftSplit } } });
    vi.stubGlobal('document', { body });
    const refresh = vi.spyOn(view, 'refresh').mockResolvedValue();

    (view as CollapsibleLibraryView).setStructureCollapsed(false, 'groups');

    expect(leftSplit.expand).toHaveBeenCalledOnce();
    expect(leftSplit.collapse).not.toHaveBeenCalled();
    expect(sheetList.setNavigationCollapsed).toHaveBeenCalledWith(false);
    expect(body.removeClass).toHaveBeenCalledWith('manuscript-studio-structure-collapsed');
    expect(refresh).not.toHaveBeenCalled();
  });
});
