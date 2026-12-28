import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseStylesheet, specificityList } from '../scripts/css-cascade.mjs';
import { expandWorkspaceSelectors } from '../scripts/workspace-selectors.mjs';

it('keeps the distributed stylesheet free of relational queries', () => {
  const styles = readFileSync('styles.css', 'utf8');
  expect(styles.match(/:has\s*\(/ig) ?? []).toHaveLength(0);
});

it('groups workspace alternatives without increasing their selector weight', () => {
  // Replay the five grouped rules used by archived workspace snapshots.
  const styles = [
    'body:not(.is-mobile)\n.workspace-tabs:where(:not(.ms-native-front)):has(.view-content.manuscript-studio-library, .view-content.ms-dashboard-view)\n> .workspace-tab-header-container',
    ':is(.workspace-split, .workspace-tabs, .workspace-tab-container):has(.manuscript-studio-library, .ms-writing-leaf, .ms-dashboard-view)',
    ...['.workspace-ribbon', '.manuscript-studio-sheet-list', '.manuscript-studio-library'].map(scope =>
      ':is(' + scope + ', .workspace-tabs:has(.manuscript-studio-sheet-list, .manuscript-studio-library))'),
  ].map(selector => selector + ' {display:none}').join('\n');
  const changes = [];
  const original = parseStylesheet(styles).rules;
  const reference = parseStylesheet(expandWorkspaceSelectors(styles)).rules;
  expect(original).toHaveLength(reference.length);
  for (const [i, { selector }] of original.entries()) {
    const expanded = reference[i].selector;
    if (expanded === selector) continue;
    const weights = (text: string) => [...new Set(specificityList(text)
      .map(({ specificity }: { specificity: number[] }) => specificity.join(',')))].sort();
    expect(weights(selector)).toEqual(weights(expanded));
    changes.push(selector);
  }
  expect(changes).toHaveLength(5);
});

it('leaves a different child relationship visible in the comparison', () => {
  const different = '.workspace-tabs:has(> .manuscript-studio-sheet-list, .manuscript-studio-library)';
  expect(expandWorkspaceSelectors(different)).toBe(different);
});
