import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseStylesheet, specificityList } from '../scripts/css-cascade.mjs';
import { expandWorkspaceSelectors } from '../scripts/workspace-selectors.mjs';

it('groups workspace alternatives without increasing their selector weight', () => {
  const styles = readFileSync('styles.css', 'utf8');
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
