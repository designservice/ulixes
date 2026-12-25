import { describe, expect, it } from 'vitest';
import { odysseyIcon, projectIcon, availableIcons } from '../src/appearance-icons';
import { WRITER_GLYPHS } from '../src/writer-glyphs';
import { ODYSSEY_F7_ICONS } from '../src/icons';
import { APPEARANCE_ICON_GROUPS } from '../src/modals/folder-appearance-modal';

describe('Writer appearance icons', () => {
  it('uses the spine for old and new project defaults while keeping explicit choices', () => {
    for (const id of [null, 'book-open', 'book-closed']) {
      expect(odysseyIcon(projectIcon(id))).toBe('odyssey-project');
    }
    expect(odysseyIcon(projectIcon('f7-book-open'))).toBe('f7-book-open');
    expect(odysseyIcon(projectIcon('drama'))).toBe('odyssey-theater');
    expect(odysseyIcon('notebook-tabs')).toBe(odysseyIcon('files'));
    expect(odysseyIcon('x-tray_full')).not.toBe(odysseyIcon('archive'));
    expect(WRITER_GLYPHS['odyssey-goal']?.match(/<circle/g)).toHaveLength(3);
  });

  it('keeps portable IDs whose actual drawing is available and deduplicates them by drawing', () => {
    const registered = new Set([...Object.keys(ODYSSEY_F7_ICONS), ...Object.keys(WRITER_GLYPHS), 'odyssey-material']);
    const choices = APPEARANCE_ICON_GROUPS.flatMap(group => group.icons).filter(availableIcons(registered));
    for (const id of ['drama','podcast','youtube','tv','files','book-closed','target','copy','signature','inbox']) {
      expect(choices).toContain(id);
    }
    expect(choices.map(odysseyIcon).every(id => registered.has(id))).toBe(true);
    expect(['files', 'notebook-tabs', 'unknown', 'f7-files'].filter(availableIcons(registered))).toEqual(['files']);
  });
});
