import { describe, expect, it } from 'vitest';
import { markdownSearchText } from '../src/views/library-view';

const sample = [
  '# Book',
  '## Chapter',
  '',
  '**bold idea** and *quiet emphasis* with ==light==.',
  '> quoted thought',
  '> [!note] Research note',
  '- draft item',
  '1. numbered item',
  '[site](https://example.com) ![cover](cover.png)',
  '[^one]: Footnote copy',
  '$energy = mass$',
  '| Name | Value |',
  '%%private comment%%',
  '`inlineCode()`',
].join('\n');

describe('Ulysses-style Markup search scopes', () => {
  it('extracts heading levels independently', () => {
    expect(markdownSearchText(sample, 'headings')).toContain('Book');
    expect(markdownSearchText(sample, 'headings')).toContain('Chapter');
    expect(markdownSearchText(sample, 'heading-1')).toBe('Book');
    expect(markdownSearchText(sample, 'heading-2')).toBe('Chapter');
  });

  it('extracts writing markup without treating callouts as ordinary quotes', () => {
    expect(markdownSearchText(sample, 'strong')).toBe('bold idea');
    expect(markdownSearchText(sample, 'emphasis')).toBe('quiet emphasis');
    expect(markdownSearchText(sample, 'highlight')).toBe('light');
    expect(markdownSearchText(sample, 'quote')).toBe('quoted thought');
    expect(markdownSearchText(sample, 'annotation')).toContain('Research note');
  });

  it('extracts structural and embedded markup', () => {
    expect(markdownSearchText(sample, 'dashed-list')).toContain('draft item');
    expect(markdownSearchText(sample, 'numbered-list')).toContain('numbered item');
    expect(markdownSearchText(sample, 'link')).toContain('https://example.com');
    expect(markdownSearchText(sample, 'image')).toContain('cover.png');
    expect(markdownSearchText(sample, 'footnote')).toContain('Footnote copy');
    expect(markdownSearchText(sample, 'equation')).toContain('energy = mass');
    expect(markdownSearchText(sample, 'table')).toContain('Value');
    expect(markdownSearchText(sample, 'comment')).toContain('private comment');
    expect(markdownSearchText(sample, 'code')).toContain('inlineCode()');
  });
});
