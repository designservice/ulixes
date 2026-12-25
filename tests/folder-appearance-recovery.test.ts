import { describe, expect, it } from 'vitest';
import ManuscriptStudioPlugin, { libraryRelativePath } from '../src/main';

describe('folder appearance path recovery', () => {
  it('keeps a stable identity when Notes and Projects move under Ulysses', () => {
    expect(libraryRelativePath('Notes/SKETCHES')).toBe('sketches');
    expect(libraryRelativePath('Ulysses/Notes/SKETCHES')).toBe('sketches');
    expect(libraryRelativePath('Projects/My Book/Research')).toBe('my book/research');
    expect(libraryRelativePath('Ulysses/Projects/My Book/Research')).toBe('my book/research');
  });

  it('also recovers project appearances from the legacy Writing root', () => {
    expect(libraryRelativePath('Writing/Private Novel')).toBe('private novel');
    expect(libraryRelativePath('Ulysses/Projects/Private Novel')).toBe('private novel');
  });

  it('does not guess identities for unrelated external folders', () => {
    expect(libraryRelativePath('External/Research')).toBeNull();
  });
});

describe('a moved folder only inherits an appearance on strong evidence', () => {
  /* This had no test, which is why removing a hard-coded name list widened it
     silently and 578 tests still passed. A one-segment match says only that
     some archived folder ended with this name; archive entries are never
     deleted, so a stale `Projects/My Book/Research` would hand its icon to a
     brand new `Notes/Research`. Two segments or more, or nothing. */
  const plugin = (archive: Record<string, { icon: string | null; color: string | null }>) => {
    const instance = Object.create(ManuscriptStudioPlugin.prototype) as ManuscriptStudioPlugin
      & { findMovedFolderAppearance(path: string): unknown };
    Object.assign(instance, {
      settings: { folderAppearances: {}, folderAppearanceArchive: archive },
    });
    return instance;
  };

  it('refuses a match that shares only the folder name', () => {
    const p = plugin({ 'Ulixes/Projects/My Book/Research': { icon: 'microscope', color: '#0a84ff' } });
    expect(p.findMovedFolderAppearance('Ulixes/Notes/Research')).toBeNull();
  });

  it('accepts a match that shares the name and its parent', () => {
    const p = plugin({ 'Ulixes/Projects/My Book/Research': { icon: 'microscope', color: '#0a84ff' } });
    expect(p.findMovedFolderAppearance('Archive/My Book/Research'))
      .toEqual({ icon: 'microscope', color: '#0a84ff' });
  });

  it('refuses when two archived folders end the same way', () => {
    const p = plugin({
      'Ulixes/Projects/A/Drafts': { icon: 'pen', color: null },
      'Ulixes/Projects/B/Drafts': { icon: 'book', color: null },
    });
    expect(p.findMovedFolderAppearance('Ulixes/Notes/Drafts')).toBeNull();
  });
});
