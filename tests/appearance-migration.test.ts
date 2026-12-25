import { describe, expect, it, vi } from 'vitest';
import ManuscriptStudioPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/types';

describe('appearance initialization', () => {
  it('does not rewrite settings solely for old appearance migrations', async () => {
    const plugin = new ManuscriptStudioPlugin() as ManuscriptStudioPlugin & {
      initializeNotebookNavigator(): Promise<void>;
    };
    plugin.settings = { ...DEFAULT_SETTINGS };
    plugin.repository = {
      listProjects: vi.fn(async () => []),
    } as never;
    plugin.notebookNavigator = {
      bind: vi.fn(async () => true),
    } as never;
    plugin.saveSettings = vi.fn(async () => undefined);

    await plugin.initializeNotebookNavigator();

    expect(plugin.saveSettings).not.toHaveBeenCalled();
  });
});
