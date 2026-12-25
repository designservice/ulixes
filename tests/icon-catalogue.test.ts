import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { odysseyIcon } from '../src/appearance-icons';
import { ODYSSEY_F7_ICONS } from '../src/icons';
import { WRITER_GLYPHS } from '../src/writer-glyphs';
import { catalogue } from '../src/icon-catalogue';
import { CATALOGUE_DRAWINGS } from '../src/catalogue-drawings';
import { iconAriaLabel, iconForPicker, pickerGroups } from '../src/icon-search';

const previous: Record<string, string> = JSON.parse(readFileSync(new URL('./fixtures/icon-ids-1544.json', import.meta.url), 'utf8'));
const bundled = new Set([...Object.keys(ODYSSEY_F7_ICONS), ...Object.keys(WRITER_GLYPHS), 'odyssey-material']);
const ids = (q = '', selected: string | null = null) => pickerGroups(bundled,q,selected).flatMap(g=>g.icons);

describe('portable appearance catalogue', () => {
  it('offers all sections in reference order even with no host extras', () => {
    const choices = ids();
    expect(pickerGroups(bundled, '', null).map(g=>g.icons.length)).toEqual([38,12,10,54,24,51,101,41,26,24]);
    expect(choices).toHaveLength(381);
    expect(new Set(choices.map(odysseyIcon)).size).toBe(381);
    expect(choices.filter(id => !bundled.has(odysseyIcon(id)))).toEqual([]);
    for (const group of catalogue) for (const [id,zh,en] of group.entries) {
      expect(id).toMatch(/^[a-z0-9_-]{1,90}$/);
      expect(zh.trim()).toBeTruthy();
      expect(en.trim()).toBeTruthy();
      expect(iconAriaLabel(id,(a,b)=>a+b)).toBe(zh+en);
    }
    expect(Object.keys(CATALOGUE_DRAWINGS).filter(id => !choices.includes(id))).toEqual([]);
    expect(new Set(Object.values(CATALOGUE_DRAWINGS)).size).toBe(Object.keys(CATALOGUE_DRAWINGS).length);
  });

  it('preserves all previous rendering IDs and selected variants, even on a different device', () => {
    expect(Object.keys(previous)).toHaveLength(108);
    for (const [id, drawing] of Object.entries(previous)) {
      expect(odysseyIcon(id)).toBe(drawing);
      expect(ids('',id).filter(choice=>choice===id)).toHaveLength(1);
      expect(iconForPicker(id, new Set([...bundled,drawing]))).toBeUndefined();
    }
    expect(ids('', 'extension-missing')[0]).toBe('extension-missing');
    expect(iconForPicker('extension-missing', bundled)).toBe('ow-symbol-circle-question-mark');
  });

  it('ranks symbol names above host extensions and partial keywords', () => {
    expect(ids('数字')).toHaveLength(41);
    expect(ids('字母 ')).toContain('ow-letter-z');
    expect(ids(' ３８ ')[0]).toBe('ow-number-38');
    expect(ids('a')[0]).toBe('ow-letter-a');
    expect(ids('场记板')[0]).toBe('ow-symbol-clapperboard');
    expect(ids('clapperBOARD')[0]).toBe('ow-symbol-clapperboard');
    expect(ids('相机')).toContain('f7-x-camera');
    expect(ids('大脑')[0]).toBe('ow-symbol-brain');
    expect(ids('筛选器')).toContain('folder-search');
    expect(ids('no such symbol')).toEqual([]);
    expect(pickerGroups(new Set([...bundled,'host-extension']), 'host-extension', null)[0]?.icons).toEqual(['host-extension']);
  });
});
