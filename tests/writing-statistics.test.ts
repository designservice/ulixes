import { describe, expect, it } from 'vitest';
import {
  formatReadingDuration,
  formatStatisticDecimal,
  writingStatistics,
} from '../src/writing-statistics';

describe('writing statistics', () => {
  it('builds the Ulysses-style counter and reading-time summary', () => {
    const stats = writingStatistics('Hello world.\n\nSecond line!');

    expect(stats.words).toBe(4);
    expect(stats.sentences).toBe(2);
    expect(stats.paragraphs).toBe(2);
    expect(stats.lines).toBe(3);
    expect(stats.characters).toBe(24);
    expect(stats.charactersWithoutSpaces).toBe(22);
    expect(stats.pages).toBe(0.2);
    expect(stats.averageSeconds).toBeGreaterThan(0);
  });

  it('formats compact decimals and localized reading durations', () => {
    const t = (chinese: string, _english: string): string => chinese;

    expect(formatStatisticDecimal(2)).toBe('2');
    expect(formatStatisticDecimal(2.25)).toBe('2.3');
    expect(formatReadingDuration(75, t)).toBe('1 分 15 秒');
  });
});

it('counts supplementary characters, whitespace and mixed line endings without per-character arrays', () => {
  const body = '🌲\r\n标 点\n\t𠀀\rZ';
  const stats = writingStatistics(body);
  expect(stats.characters).toBe(Array.from(body.replace(/\r?\n/g, '')).length);
  expect(stats.charactersWithoutSpaces).toBe(Array.from(body.replace(/\s/g, '')).length);
});
