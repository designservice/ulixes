import { getLanguage } from 'obsidian';

export type OdysseyLanguage = 'auto' | 'zh-CN' | 'en';

export function activeLanguage(preference: OdysseyLanguage): 'zh-CN' | 'en' {
  if (preference !== 'auto') return preference;
  return getLanguage().toLocaleLowerCase('en-US').startsWith('zh') ? 'zh-CN' : 'en';
}

export function localized(
  preference: OdysseyLanguage,
  chinese: string,
  english: string,
): string {
  return activeLanguage(preference) === 'zh-CN' ? chinese : english;
}

export function localeForSorting(preference: OdysseyLanguage): string {
  return activeLanguage(preference);
}
