import { describe, expect, it } from 'vitest';
import { activeLanguage, localized } from '../src/i18n';

describe('Ulixes language selection', () => {
  it('supports explicit Chinese and English preferences', () => {
    expect(localized('zh-CN', '中文', 'English')).toBe('中文');
    expect(localized('en', '中文', 'English')).toBe('English');
  });

  it('follows the Obsidian language in automatic mode', () => {
    expect(activeLanguage('auto')).toBe('en');
  });
});
