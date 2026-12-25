import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { TFile, WorkspaceLeaf, type MockElement } from './mocks/obsidian';
import { WriterDashboardView } from '../src/views/dashboard-view';

/**
 * Regression cover for the Inspector collapse button needing two clicks.
 *
 * Obsidian activates a sidebar leaf on mousedown, and activating a leaf that
 * lives in a collapsed split expands that split again. Collapsing on click
 * alone therefore undid itself on the first press. The button has to stop the
 * press at mousedown, and closeDashboard has to re-assert the collapse in case
 * a later activation still slips through.
 */

function descendants(element: MockElement): MockElement[] {
  return element.children.flatMap((child) => [child, ...descendants(child)]);
}

function stubPlugin(closeDashboard: () => void) {
  return {
    app: {
      metadataCache: {
        getFileCache: () => ({}),
        getFirstLinkpathDest: () => null,
        resolvedLinks: {},
      },
      vault: {
        cachedRead: async () => '',
        getResourcePath: () => '',
        getAbstractFileByPath: () => null,
      },
    },
    t: (_zh: string, en: string) => en,
    closeDashboard,
    openFile: vi.fn(async () => undefined),
    setWritingFileGoal: vi.fn(async () => undefined),
    setWritingFileCreationDate: vi.fn(async () => undefined),
    editWritingFileKeywords: vi.fn(async () => undefined),
    setWritingFileNotes: vi.fn(async () => undefined),
    addWritingFileAttachments: vi.fn(async () => undefined),
    removeWritingFileAttachment: vi.fn(async () => undefined),
    revealWritingHeading: vi.fn(async () => undefined),
  };
}

async function renderCloseButton(closeDashboard: () => void): Promise<MockElement> {
  const view = new WriterDashboardView(new WorkspaceLeaf(), stubPlugin(closeDashboard) as never);
  await view.setSource(new TFile('Notes/Essay.md'));
  const root = view.contentEl as unknown as MockElement;
  const close = descendants(root).find((element) => element.hasClass('ms-dashboard-close'));
  expect(close).toBeDefined();
  return close as MockElement;
}

describe('Inspector collapse', () => {
  it('swallows the mousedown so Obsidian cannot re-expand the sidedock', async () => {
    const close = await renderCloseButton(vi.fn());

    const mousedown = close.trigger('mousedown');

    // If this press reached Obsidian it would activate the leaf, and activating
    // a leaf inside a collapsed split expands it — the second-click bug.
    expect(mousedown.defaultPrevented).toBe(true);
    expect(mousedown.propagationStopped).toBe(true);
  });

  it('collapses on the first click', async () => {
    const closeDashboard = vi.fn();
    const close = await renderCloseButton(closeDashboard);

    close.trigger('mousedown');
    close.click();

    expect(closeDashboard).toHaveBeenCalledOnce();
  });

  it('re-asserts the collapse a frame later if something expanded it again', () => {
    const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    const start = source.indexOf('  closeDashboard(): void');
    expect(start).toBeGreaterThan(-1);
    const method = source.slice(start, source.indexOf('\n  }', start));

    expect(method).toContain('this.app.workspace.rightSplit.collapse()');
    expect(method).toContain('requestAnimationFrame');
    expect(method).toContain('rightSplit.collapsed === false');
  });
});
