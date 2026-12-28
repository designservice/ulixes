// Removal numbers refer to the non-comment priorities in 3f0a9f6, in source order.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readStyles } from './build-styles.mjs';
import { priorities } from './check-style-priorities.mjs';
import { analyse, findCascadeConflicts } from './css-cascade.mjs';
import { desktopWinners } from './desktop-cascade.mjs';

export function verifyComponentDefaults(base, read) {
  const previous = base('styles.css');
  const css = read('styles.css');
  const plan = JSON.parse(read('docs/component-defaults.json'));
  const removed = new Set(plan.removed);
  assert.equal(priorities(previous).length, 499);
  assert.equal(removed.size, 200);
  assert.equal(removed.size, plan.removed.length);
  assert.ok(css === readStyles(), 'Compiled CSS differs from the component sources');
  assert.equal(createHash('sha256').update(css).digest('hex'), plan.sha256);

  // Replay the entire file byte for byte, including comments and quoted strings.
  let id = 0;
  const expected = previous.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[ \t]*!important\b/g,
    token => token.trim() === '!important' && removed.has(++id) ? '' : token);
  assert.equal(id, 499);
  assert.ok(css === expected, 'Only the approved priority suffixes may change');
  const early = text => text.match(/\/\* ulixes:early-start \*\/[\s\S]*?\/\* ulixes:early-end \*\//g);
  assert.deepEqual(early(css), early(previous));
  const active = priorities(css);
  assert.equal(active.length, 299);
  const inventory = JSON.parse(base('docs/priority-inventory.json'))
    .filter(([number]) => !removed.has(number))
    .map(([, ...row], index) => [index + 1, ...row]);
  assert.deepEqual(JSON.parse(read('docs/priority-inventory.json')), inventory);
  assert.deepEqual(active.map(row => row.signature), inventory.map(row => row[4]));

  const before = analyse(previous);
  const after = analyse(css);
  assert.equal(before.groups.size, after.groups.size);
  for (const [key, group] of before.groups) {
    assert.equal(after.groups.get(key)?.entries.at(-1).value, group.entries.at(-1).value, key);
  }
  const prior = desktopWinners(previous);
  const desktop = desktopWinners(css);
  assert.equal(prior.size, desktop.size);
  for (const [key, value] of desktop) {
    if (prior.get(key) !== value) assert.equal(prior.get(key), value + ' !important', key);
  }
  assert.deepEqual(JSON.parse(read('tests/fixtures/desktop-cascade-baseline.json')), Object.fromEntries(desktop));

  // The static conflict model also flags equal values when priority changes.
  const known = new Set(findCascadeConflicts(before).map(c => c.id));
  const conflicts = findCascadeConflicts(after);
  const extra = conflicts.filter(c => !known.has(c.id) && !known.has(c.id + ' !important'));
  for (const { winner, lastWritten } of extra) assert.equal(winner.value, lastWritten.value, lastWritten.selector);
  assert.deepEqual(JSON.parse(read('tests/fixtures/css-cascade-allowlist.json')).conflicts.map(c => c.id),
    conflicts.map(c => c.id));
  console.log('Removed:', removed.size, 'Remaining:', active.length, 'Unchanged group values:', after.groups.size,
    'Desktop entries:', desktop.size, 'New equal-value records:', extra.length);
}
