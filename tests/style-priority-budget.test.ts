import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { additions, priorities } from '../scripts/check-style-priorities.mjs';
import { scopeUsage } from '../scripts/verify-component-scopes.mjs';
import { splitSelectorList } from '../scripts/css-cascade.mjs';

const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const sample = '.card { color: red !important; }';
const key = priorities(sample)[0].signature;
const inventory = [[1, 1, 'color', 'theme', key]];

it('only permits reviewed exceptions in the shipped stylesheet', () => {
  expect(additions(read('styles.css'), JSON.parse(read('docs/priority-inventory.json')))).toEqual([]);
});

it('permits deleting a priority without spending it elsewhere', () => {
  expect(additions('.card { color: red; }', inventory)).toEqual([]);
  expect(additions(sample.replace('.card', '.other'), inventory)).toHaveLength(1);
  expect(additions(sample.replace('color', 'background'), inventory)).toHaveLength(1);
  expect(additions('@media print { ' + sample + ' }', inventory)).toHaveLength(1);
  expect(additions(sample + sample, inventory)).toHaveLength(1);
  expect(additions(sample, [[1, 1, 'color', 'removed', key]])).toHaveLength(1);
});

it('ignores comments, whitespace and value-only changes but catches missed syntax', () => {
  expect(additions('/* !important */\n' + sample.replace('red', 'blue'), inventory)).toEqual([]);
  expect(additions('.card { color: red !important }', inventory)).toEqual([]);
  expect(() => priorities('.card { color: red !important;')).toThrow(/unparsed/);
});

it('keeps normal document and host specificity within each component budget', () => {
  const { limits } = JSON.parse(read('docs/component-scopes.json'));
  for (const [file, counts] of Object.entries(scopeUsage())) {
    const cap = limits[file] ?? { scoped: 0, host: 0 };
    expect(counts.scoped, file).toBeLessThanOrEqual(cap.scoped);
    expect(counts.host, file).toBeLessThanOrEqual(cap.host);
  }
});

it('reserves priority for swipe settling, direct CodeMirror embeds and privacy covers', () => {
  const ledger = JSON.parse(read('docs/priority-inventory.json'));
  const active = priorities(read('styles.css'));
  expect(active.length).toBeLessThanOrEqual(5);
  expect(active.map(p=>p.signature)).toEqual(ledger.map((row: unknown[])=>row[4]));
  for (const item of active) {
    const category = ledger.find((row: unknown[]) => row[4] === item.signature)?.[3];
    if (category === 'privacy') {
      expect(splitSelectorList(item.selector).every(part => part.includes('ms-private-'))).toBe(true);
      expect(item.property).toMatch(/^(display|background)$/);
    } else if (category === 'cm6') {
      expect(item.selector).toContain('.markdown-source-view.mod-cm6 .cm-content > :is(.internal-embed, .cm-embed-block)');
      expect(item.property).toBe('margin-block');
    } else {
      expect(category).toBe('motion');
      expect(item.property).toBe('transition');
      expect(splitSelectorList(item.selector).every(part => part.includes('.ms-touch-row.is-sliding.is-settled'))).toBe(true);
    }
  }
});
