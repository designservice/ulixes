import { describe, expect, it } from 'vitest';
import { findMissingAssetReferences, rewriteAssetReferences } from '../src/importer/asset-links';

/**
 * A Ulysses export names files after the export itself, so parentheses in a
 * filename are ordinary — "Sample Report (2000-01-01).pdf". Markdown
 * therefore wraps the destination in angle brackets.
 *
 * The link-destination regex used to end the payload at the first ')', which is
 * the one inside the date. The truncated path matched no asset, so the embed
 * kept its textbundle-relative "assets/…" path and rendered as "could not be
 * found" even though the file had been copied into the vault correctly.
 */

const VAULT = 'Ulysses/Notes/_assets/1a2b3c4d/Sample Report (2000-01-01).58d0.pdf';
const SOURCE = 'assets/Sample Report (2000-01-01).58d0.pdf';

describe('asset destinations containing parentheses', () => {
  it('rewrites an angle-bracketed embed whose filename contains parentheses', () => {
    const markdown = `Pdf file:\n![](<${SOURCE}>)\n`;

    const rewritten = rewriteAssetReferences(markdown, [
      { originalPath: SOURCE, reference: VAULT },
    ]);

    expect(rewritten).toBe(`Pdf file:\n![](<${VAULT}>)\n`);
  });

  it('still rewrites the plain form and one carrying a title', () => {
    const plain = rewriteAssetReferences('![](assets/a.png)', [
      { originalPath: 'assets/a.png', reference: 'Notes/_assets/x/a.png' },
    ]);
    expect(plain).toBe('![](Notes/_assets/x/a.png)');

    const titled = rewriteAssetReferences('![](<assets/b (1).png> "Caption")', [
      { originalPath: 'assets/b (1).png', reference: 'Notes/_assets/x/b (1).png' },
    ]);
    expect(titled).toBe('![](<Notes/_assets/x/b (1).png> "Caption")');
  });

  it('leaves an unrelated link with parentheses alone', () => {
    const markdown = '[a](https://example.com/x_(y))';
    expect(rewriteAssetReferences(markdown, [])).toBe(markdown);
  });

  it('reports a parenthesised asset as missing when it really is', () => {
    const missing = findMissingAssetReferences(`![](<${SOURCE}>)`, []);
    expect(missing).toEqual([SOURCE]);
  });

  it('does not report it as missing once the asset is present', () => {
    expect(findMissingAssetReferences(`![](<${SOURCE}>)`, [SOURCE])).toEqual([]);
  });
});

describe('other destination forms the rewriter has to reach', () => {
  it('closes an attribute on the quote it opened with', () => {
    // Terminating on either quote truncated the path at the apostrophe.
    const markdown = `<img src="assets/Dad's photo.png">`;

    const rewritten = rewriteAssetReferences(markdown, [
      { originalPath: "assets/Dad's photo.png", reference: 'Notes/_assets/x/photo.png' },
    ]);

    expect(rewritten).toBe('<img src="Notes/_assets/x/photo.png">');
  });

  it('rewrites an unquoted attribute value', () => {
    const rewritten = rewriteAssetReferences('<img src=assets/a.png>', [
      { originalPath: 'assets/a.png', reference: 'Notes/_assets/x/a.png' },
    ]);
    expect(rewritten).toBe('<img src=Notes/_assets/x/a.png>');
  });

  it('keeps a wikilink subpath after rewriting the file part', () => {
    // Ulysses exports PDFs as embeds and readers add "#page=".
    const rewritten = rewriteAssetReferences('![[assets/report.pdf#page=4]]', [
      { originalPath: 'assets/report.pdf', reference: 'Notes/_assets/x/report.pdf' },
    ]);
    expect(rewritten).toBe('![[Notes/_assets/x/report.pdf#page=4]]');
  });

  it('still honours a wikilink alias', () => {
    const rewritten = rewriteAssetReferences('![[assets/a.png|Cover]]', [
      { originalPath: 'assets/a.png', reference: 'Notes/_assets/x/a.png' },
    ]);
    expect(rewritten).toBe('![[Notes/_assets/x/a.png|Cover]]');
  });
});

describe('substituting a path that a bare destination cannot hold', () => {
  it('wraps a rewritten reference containing a parenthesis', () => {
    // A bare destination ends at the parenthesis, so the link would resolve to
    // a truncated path even though the rewrite itself succeeded.
    const rewritten = rewriteAssetReferences('![](assets/a.png)', [
      { originalPath: 'assets/a.png', reference: 'Notes/_assets/x/Draft (final).png' },
    ]);
    expect(rewritten).toBe('![](<Notes/_assets/x/Draft (final).png>)');
  });

  it('wraps a rewritten reference containing a space', () => {
    const rewritten = rewriteAssetReferences('![](assets/a.png)', [
      { originalPath: 'assets/a.png', reference: 'Notes/_assets/x/Cover art.png' },
    ]);
    expect(rewritten).toBe('![](<Notes/_assets/x/Cover art.png>)');
  });

  it('leaves an ordinary reference bare', () => {
    const rewritten = rewriteAssetReferences('![](assets/a.png)', [
      { originalPath: 'assets/a.png', reference: 'Notes/_assets/x/a.png' },
    ]);
    expect(rewritten).toBe('![](Notes/_assets/x/a.png)');
  });
});
