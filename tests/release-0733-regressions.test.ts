import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { explain, winningValue } from '../scripts/css-cascade.mjs';
import {
  canonicalExternalLinkKey,
  extractExternalLinks,
} from '../src/views/dashboard-view';

const styles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const dashboard = readFileSync(
  new URL('../src/views/dashboard-view.ts', import.meta.url),
  'utf8',
);

type CascadeEntry = { value: string; selector: string; context: string[] };
type CascadeBucket = { key: string; property: string; entries: CascadeEntry[] };

/**
 * The value the browser uses on a RESTING element in the DEFAULT environment.
 *
 * `winningValue` groups a `:hover` variant and an `@media`-conditional rule into
 * the same bucket as the base rule on purpose — a static file cannot know which
 * state or environment the reader is in. So "the corner toggle has no fill until
 * you point at it" and "the Inspector is glass unless transparency is reduced"
 * have to say which side of that they mean, rather than accept whichever rule
 * happens to sort last.
 */
function restingValue(key: string, property: string): string | null {
  const bucket = (explain(styles, key, property) as CascadeBucket[]).find(
    (candidate) => candidate.key === key,
  );
  if (!bucket) return null;
  // analyse() sorts every bucket weakest → strongest, so the last entry that can
  // apply here is the winner among them.
  const applicable = bucket.entries.filter(
    (entry) =>
      entry.context.length === 0 &&
      !/:hover|:focus|:active|\.is-active/.test(entry.selector),
  );
  return applicable.length ? applicable[applicable.length - 1]!.value : null;
}

describe('0.7.33 Ulysses pane hierarchy', () => {
  it('treats the library and Inspector as glass panes rather than glass buttons', () => {
    // Not a cascade fact: this asserts the release note is still in the file.
    expect(styles).toContain('0.7.33 — pane glass, not button glass');

    expect(winningValue(styles, '.ms-library-tabs.workspace-tabs', 'margin')).toBe(
      '0',
    );
    expect(
      winningValue(styles, '.ms-library-tabs.workspace-tabs', 'margin-right'),
    ).toBe('0');
    expect(
      winningValue(styles, '.ms-library-tabs.workspace-tabs', 'border-radius'),
    ).toBe('0');
    expect(
      winningValue(styles, '.ms-library-tabs.workspace-tabs', 'backdrop-filter'),
    ).toBe('saturate(1.18) blur(24px)');

    // The Inspector split is a narrow translucent utility pane. Its glass is
    // 0.7.33's own and still wins in the default environment; only
    // `@media (prefers-reduced-transparency: reduce)` turns it off, which is why
    // the blur is read as a resting/default fact.
    expect(restingValue('.mod-right-split.workspace-split', 'backdrop-filter')).toBe(
      'blur(38px) saturate(125%)',
    );
    expect(winningValue(styles, '.mod-right-split.workspace-split', 'background')).toBe(
      'var(--ms-ulysses-inspector)',
    );
    // The density floor survives; the 248px ceiling does not. A later release
    // handed the width back to the host splitter, so the browser computes
    // `max-width: none`. Pinned as such: re-introducing a cap must be a decision,
    // not a silent one.
    expect(winningValue(styles, '.mod-right-split.workspace-split', 'min-width')).toBe(
      '194px',
    );
    expect(winningValue(styles, '.mod-right-split.workspace-split', 'max-width')).toBe(
      'none',
    );

    // The source-list visibility icon is a plain toolbar item, not a glass pill:
    // no fill and no shadow at rest, and a small radius rather than a capsule.
    expect(restingValue('.ms-structure-corner-toggle', 'background')).toBe(
      'transparent',
    );
    expect(winningValue(styles, '.ms-structure-corner-toggle', 'box-shadow')).toBe(
      'none',
    );
    expect(winningValue(styles, '.ms-structure-corner-toggle', 'border-radius')).toBe(
      '6px',
    );

    // Export / find / Inspector and the sheet-list toolbar actions are plain
    // buttons too — the three keys are the three parts of the one selector list
    // the old regex spanned.
    const toggles = '.view-actions *:is(.ms-sheet-share-toggle,.ms-sheet-find-toggle,.ms-dashboard-toggle)';
    expect(restingValue(toggles, 'background')).toBe('transparent');
    expect(restingValue(toggles, 'background-image')).toBe('none');
    expect(restingValue(toggles, 'box-shadow')).toBe('none');
    expect(restingValue('.ms-sheet-toolbar-action', 'background-image')).toBe('none');
    expect(restingValue('.ms-sheet-toolbar-action', 'box-shadow')).toBe('none');
    expect(restingValue('.ms-sheet-list-navigation-reveal', 'background-image')).toBe(
      'none',
    );
    expect(restingValue('.ms-sheet-list-navigation-reveal', 'box-shadow')).toBe('none');
  });

  it('renders current-sheet links separately from incoming links', () => {
    expect(dashboard).toContain('outgoingLinks: DashboardLink[]');
    expect(dashboard).toContain('renderOutgoingLinksSection(container)');
    expect(dashboard).toContain("this.plugin.t('链接', 'Links')");
    expect(dashboard).toContain("this.plugin.t('传入链接', 'Incoming Links')");
    expect(styles).toContain('.ms-dashboard-link-label');
  });

  it('extracts and de-duplicates bare external URLs without trailing punctuation', () => {
    expect(extractExternalLinks([
      'See https://example.com/path?q=1.',
      'Again: https://example.com/path?q=1',
      'Open obsidian://open?vault=Writing&file=Draft',
    ].join('\n'))).toEqual([
      'https://example.com/path?q=1',
      'obsidian://open?vault=Writing&file=Draft',
    ]);
  });

  it('uses one Inspector identity for protocol and www variants', () => {
    expect(canonicalExternalLinkKey('https://www.youtube.com/watch?v=abc')).toBe(
      canonicalExternalLinkKey('http://youtube.com/watch?v=abc'),
    );
    expect(extractExternalLinks([
      'https://www.youtube.com/watch?v=abc',
      'https://youtube.com/watch?v=abc',
    ].join('\n'))).toEqual(['https://youtube.com/watch?v=abc']);
  });
});
