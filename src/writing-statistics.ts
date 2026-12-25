import { countWords } from './utils';

export interface WritingStatistics {
  characters: number;
  charactersWithoutSpaces: number;
  words: number;
  sentences: number;
  paragraphs: number;
  lines: number;
  pages: number;
  slowSeconds: number;
  averageSeconds: number;
  fastSeconds: number;
  aloudSeconds: number;
}

export function writingStatistics(body: string): WritingStatistics {
  // Count Unicode code points without building per-character arrays.
  let characters = 0, charactersWithoutSpaces = 0;
  let previousCR = false;
  for (const character of body) {
    if (character === '\n') {
      if (previousCR) characters--;
    } else {
      characters++;
      if (!/\s/u.test(character)) charactersWithoutSpaces++;
    }
    previousCR = character === '\r';
  }
  const words = countWords(body);
  const sentences = body
    .split(/[.!?。！？]+(?:\s+|$)/u)
    .filter((sentence) => sentence.trim()).length;
  const paragraphs = body.split(/\r?\n\s*\r?\n/u).filter((paragraph) => paragraph.trim()).length;
  const lines = body ? body.split(/\r?\n/u).length : 0;
  const secondsAt = (wordsPerMinute: number): number => words === 0 ? 0 : (words / wordsPerMinute) * 60;
  return {
    characters,
    charactersWithoutSpaces,
    words,
    sentences,
    paragraphs,
    lines,
    pages: words === 0 ? 0 : Math.max(0.2, words / 600),
    slowSeconds: secondsAt(180),
    averageSeconds: secondsAt(250),
    fastSeconds: secondsAt(300),
    aloudSeconds: secondsAt(120),
  };
}

export function formatStatisticDecimal(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function formatReadingDuration(
  seconds: number,
  t: (chinese: string, english: string) => string,
): string {
  const rounded = Math.max(0, Math.round(seconds));
  if (rounded < 60) return t(`${rounded} 秒`, `${rounded} sec`);
  const minutes = Math.floor(rounded / 60);
  const remainder = rounded % 60;
  return remainder === 0
    ? t(`${minutes} 分钟`, `${minutes} min`)
    : t(`${minutes} 分 ${remainder} 秒`, `${minutes} min ${remainder} sec`);
}
