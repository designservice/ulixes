import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { expectWinner } from './scoped-styles';
import { winningDeclaration, winningValue } from '../scripts/css-cascade.mjs';
import {
  canonicalExternalLinkKey,
  extractExternalLinks,
} from '../src/views/dashboard-view';

const styles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const appearanceModal = readFileSync(
  new URL('../src/modals/folder-appearance-modal.ts', import.meta.url),
  'utf8',
);
const finalMarker = '0.7.42 — ABSOLUTE FINAL 47–53 UI contract';

/**
 * The Inspector list rules are written as one `:is()` list, so the analyser
 * keys them on the functional pseudo rather than on `.ms-dashboard-outline`
 * itself. Both keys are asserted below — the element only sits flush if the
 * two of them agree.
 */
const OUTLINE_LISTS =
  '.ms-dashboard-panel *:is(.ms-dashboard-outline,.ms-dashboard-links,.ms-dashboard-incoming-links)';

describe('0.7.38 exact Favorites colour and Inspector rhythm', () => {
  it('offers the exact built-in Favorites magenta in Edit Group and Edit Project', () => {
    expect(appearanceModal).toContain("englishLabel: 'Favorites magenta', value: '#c23184'");
    expect(winningValue(styles, '.manuscript-light', '--ms-project-favorites')).toBe('#c23184');
  });

  it('keeps the authoritative Inspector cadence physically last', () => {
    /* Source-order contracts. These two are facts about the FILE — a comment
       position and the final byte — so the cascade helper cannot express them;
       they stay as text checks on purpose. */
    expect(styles.lastIndexOf(finalMarker)).toBeGreaterThan(styles.lastIndexOf('0.7.38 —'));
    expect(styles.trimEnd().endsWith('}')).toBe(true);

    /* Section label: one 18px heading datum with a fixed bottom margin.
       NOTE: the 0.7.38 pass writes `margin: 0 0 6px`, but a later block with the
       same selector and importance sets `0 0 8px`, so 8px is what the browser
       uses. The old text assertion matched the dead 6px declaration. */
    expect(winningValue(styles, '.ms-dashboard-section h3', 'height')).toBe('18px');
    expect(winningDeclaration(styles, '.ms-dashboard-section h3', 'height')?.important).toBe(false);
    expect(winningValue(styles, '.ms-dashboard-section h3', 'margin')).toBe('0 0 8px');
    expect(winningDeclaration(styles, '.ms-dashboard-section h3', 'margin')?.important).toBe(false);

    /* Every information row shares one 20px rhythm. */
    expect(winningValue(styles, '.ms-dashboard-metric', 'line-height')).toBe('20px');
    expect(winningDeclaration(styles, '.ms-dashboard-metric', 'line-height')?.important).toBe(false);

    /* Outline, links and incoming links are flush lists, not airy grids. */
    expect(winningValue(styles, OUTLINE_LISTS, 'gap')).toBe('0');
    expect(winningDeclaration(styles, OUTLINE_LISTS, 'gap')?.important).toBe(false);
    expect(winningValue(styles, '.ms-dashboard-outline', 'gap')).toBe('0');

    /* Outline rows keep the same 20px datum and add no margin of their own. */
    expect(winningValue(styles, '.ms-dashboard-outline-jump', 'min-height')).toBe('20px');
    expect(winningDeclaration(styles, '.ms-dashboard-outline-jump', 'min-height')?.important).toBe(false);
    expect(winningValue(styles, '.ms-dashboard-outline-jump', 'margin')).toBe('0');
    expectWinner(winningDeclaration(styles, '.ms-dashboard-outline-jump', 'margin'), 'body.manuscript-light .ms-dashboard-panel button.ms-dashboard-outline-jump', '0');

    /* The structure token the light Inspector paints with.
       NOTE: the 0.7.42 "ABSOLUTE FINAL" block declares
       `color-mix(in srgb, #f6f6f6 88%, transparent)`, but that block is not the
       physical end of the sheet: a later `body.theme-light.manuscript-light`
       rule sets #f7f7f7 94%, and that is the value the browser resolves. */
    expect(winningValue(styles, '.manuscript-light.theme-light', '--ms-ulysses-structure')).toBe(
      'color-mix(in srgb, #f7f7f7 94%, transparent)',
    );
  });

  it('deduplicates YouTube share and watch URLs by video identity', () => {
    expect(canonicalExternalLinkKey(
      'https://www.youtube.com/watch?v=DemoID00001&list=PL123',
    )).toBe(canonicalExternalLinkKey(
      'https://youtu.be/DemoID00001?si=tracking-token',
    ));
    expect(extractExternalLinks([
      'https://www.youtube.com/watch?v=DemoID00001&list=PL123',
      'https://youtu.be/DemoID00001?si=tracking-token',
    ].join('\n'))).toHaveLength(1);
  });
});
