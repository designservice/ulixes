import { describe, expect, it } from 'vitest';
import { findMissingAssetReferences, rewriteAssetReferences } from '../src/importer/asset-links';

describe('TextBundle asset links', () => {
  it('rewrites ./assets before the shorter assets variant', () => {
    expect(rewriteAssetReferences('![](./assets/rain%20night.png)', [{
      originalPath: 'assets/rain night.png',
      reference: '../_assets/id/rain%20night.png',
    }])).toBe('![](../_assets/id/rain%20night.png)');
  });

  it('reports only references missing from the package', () => {
    expect(findMissingAssetReferences(
      '![](assets/present.png) ![](assets/missing.png)',
      ['assets/present.png'],
    )).toEqual(['assets/missing.png']);
  });

  it('does not rewrite prose, inline code, fenced code, or longer path prefixes', () => {
    const source = [
      '正文提到 assets/image.png。',
      '`![](assets/image.png)`',
      '```md',
      '![](assets/image.png)',
      '```',
      '![](assets/image.png.backup)',
      '![](assets/image.png)',
    ].join('\n');
    const rewritten = rewriteAssetReferences(source, [{
      originalPath: 'assets/image.png',
      reference: '../_assets/id/image.png',
    }]);
    expect(rewritten).toBe([
      '正文提到 assets/image.png。',
      '`![](assets/image.png)`',
      '```md',
      '![](assets/image.png)',
      '```',
      '![](assets/image.png.backup)',
      '![](../_assets/id/image.png)',
    ].join('\n'));
  });

  it('matches encoded special characters and HTML image sources', () => {
    expect(rewriteAssetReferences(
      '<img src="Assets/a%23b%29.png">',
      [{ originalPath: 'assets/a#b).png', reference: '../safe/a%23b%29.png' }],
    )).toBe('<img src="../safe/a%23b%29.png">');
  });

  it('rewrites wikilinks and embeds while preserving their aliases', () => {
    const assets = [{
      originalPath: 'assets/Reference Copy.pdf',
      reference: '../_assets/id/Reference%20Copy.pdf',
    }];
    expect(rewriteAssetReferences(
      '![[assets/Reference%20Copy.pdf]] [[./assets/Reference%20Copy.pdf|Open reference]]',
      assets,
    )).toBe(
      '![[../_assets/id/Reference%20Copy.pdf]] [[../_assets/id/Reference%20Copy.pdf|Open reference]]',
    );
  });

  it('finds missing wikilink assets without treating the alias as part of the path', () => {
    expect(findMissingAssetReferences(
      '![[assets/present.pdf|Preview]] [[assets/missing.pdf|Open]]',
      ['assets/present.pdf'],
    )).toEqual(['assets/missing.pdf']);
  });

  it('does not rewrite wikilinks inside inline or fenced code', () => {
    const source = [
      '`![[assets/reference.pdf]]`',
      '```md',
      '![[assets/reference.pdf]]',
      '```',
      '![[assets/reference.pdf|Preview]]',
    ].join('\n');
    expect(rewriteAssetReferences(source, [{
      originalPath: 'assets/reference.pdf',
      reference: '../_assets/id/reference.pdf',
    }])).toBe([
      '`![[assets/reference.pdf]]`',
      '```md',
      '![[assets/reference.pdf]]',
      '```',
      '![[../_assets/id/reference.pdf|Preview]]',
    ].join('\n'));
  });
});
