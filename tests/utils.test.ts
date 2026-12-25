import { describe, expect, it } from 'vitest';
import {
  countWords,
  combineMarkdownBodies,
  frontmatter,
  isWithinPath,
  orderBetween,
  needsPortableOrderBackfill,
  relativePath,
  rewriteRelativeMarkdownLinks,
  sanitizeName,
  stripFrontmatter,
} from '../src/utils';

describe('word counting', () => {
  it('counts CJK characters and Latin word groups predictably', () => {
    expect(countWords('你好，Obsidian writer 2.0！')).toBe(5);
  });

  it('ignores frontmatter and link destinations', () => {
    const source = '---\nwriter-goal-words: 500\n---\n[hello world](https://example.com/long-path) 你好';
    expect(countWords(source)).toBe(4);
    expect(stripFrontmatter(source)).toContain('[hello world]');
  });

  it('counts a wikilink alias once instead of counting its hidden target', () => {
    expect(countWords('[[Long internal target|显示名]]')).toBe(3);
  });
});

describe('paths and frontmatter', () => {
  it('keeps Chinese names and removes unsafe path characters', () => {
    expect(sanitizeName('  第一章：雨/夜?  ')).toBe('第一章 雨 夜');
  });

  it('checks real path boundaries', () => {
    expect(isWithinPath('Writing/Novel/Part 1', 'Writing/Novel')).toBe(true);
    expect(isWithinPath('Writing/Novel copy', 'Writing/Novel')).toBe(false);
  });

  it('builds relative paths and rewrites markdown assets for compiled output', () => {
    expect(relativePath('Writing/Novel/_exports', 'Writing/Novel/Part/_assets/a.png')).toBe('../Part/_assets/a.png');
    expect(
      rewriteRelativeMarkdownLinks('![雨](./_assets/a%20b.png)', 'Writing/Novel/Part', 'Writing/Novel/_exports'),
    ).toBe('![雨](../Part/_assets/a%20b.png)');
  });

  it('preserves query, fragment, and title while rebasing angle-bracket destinations', () => {
    expect(rewriteRelativeMarkdownLinks(
      '[跳转](./notes/chapter.md?mode=edit#第二节 "章节链接")\n![封面](<./assets/rain night.png#hero> \'封面图\')',
      'Writing/Novel/Part',
      'Writing/Novel/_exports',
    )).toBe(
      '[跳转](../Part/notes/chapter.md?mode=edit#第二节 "章节链接")\n![封面](<../Part/assets/rain%20night.png#hero> \'封面图\')',
    );
  });

  it('does not rewrite markdown-looking links inside inline or fenced code', () => {
    const markdown = [
      '`![inline](./asset.png)`',
      '```md',
      '![fenced](./asset.png)',
      '```',
      '~~~md',
      '[tilde](./note.md)',
      '~~~',
      '![live](./asset.png)',
    ].join('\n');

    expect(rewriteRelativeMarkdownLinks(
      markdown,
      'Writing/Novel/Part',
      'Writing/Novel/_exports',
    )).toBe([
      '`![inline](./asset.png)`',
      '```md',
      '![fenced](./asset.png)',
      '```',
      '~~~md',
      '[tilde](./note.md)',
      '~~~',
      '![live](../Part/asset.png)',
    ].join('\n'));
  });

  it('quotes string properties without inventing nested YAML', () => {
    expect(frontmatter({ 'writer-type': 'sheet', 'writer-order': 1000, 'writer-favorite': false }))
      .toBe('---\nwriter-type: "sheet"\nwriter-order: 1000\nwriter-favorite: false\n---\n');
  });

  it('combines bodies without trimming indentation or hard-break spaces', () => {
    expect(combineMarkdownBodies(['    code\nline  \n', '\nnext\n']))
      .toBe('    code\nline  \n\nnext');
  });

  it('allocates a sparse order with a one-sheet write when a gap exists', () => {
    expect(orderBetween(1000, 2000)).toBe(1500);
    expect(orderBetween(undefined, 1000)).toBeNull();
    expect(orderBetween(undefined, 2000)).toBe(1000);
    expect(orderBetween(3000, undefined)).toBe(4000);
    expect(orderBetween(1000, 1001)).toBeNull();
    expect(orderBetween(Number.MAX_SAFE_INTEGER, undefined)).toBeNull();
  });

  it('detects legacy, invalid, and duplicate Notebook Navigator ranks', () => {
    expect(needsPortableOrderBackfill([-1000, 0, 1000])).toBe(false);
    expect(needsPortableOrderBackfill([null])).toBe(true);
    expect(needsPortableOrderBackfill([1000, 2000, 3000])).toBe(false);
    expect(needsPortableOrderBackfill(['1000', '2000'])).toBe(false);
    expect(needsPortableOrderBackfill([undefined, undefined])).toBe(true);
    expect(needsPortableOrderBackfill([1000, 1000])).toBe(true);
    expect(needsPortableOrderBackfill([0, Number.MAX_SAFE_INTEGER + 1])).toBe(true);
  });
});
