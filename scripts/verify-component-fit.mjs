// Compare each selector independently, including when multiple rules now share
// a declaration. Identifiers refer to the original inventory in 477ab0e.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readStyles } from './build-styles.mjs';
import { priorities } from './check-style-priorities.mjs';
import { analyse, findCascadeConflicts, splitSelectorList } from './css-cascade.mjs';
import { desktopWinners } from './desktop-cascade.mjs';

function exceptions(model, { removed = [], narrowed = [], shared = [] } = {}) {
  const skip = new Set(removed);
  const narrow = new Set(narrowed);
  const entries = new Map();
  let id = 0;
  for (const rule of model.rules) {
    for (const { property, value, important } of rule.declarations) {
      if (!important) continue;
      id++;
      if (skip.has(id)) continue;
      const members = [];
      for (const selector of splitSelectorList(rule.selector)) {
        if (narrow.has(id)) {
          if (id === 115 && !selector.endsWith(' .ms-sheet-preview')) continue;
          if ((id === 268 || id === 270) && /\.ms-dashboard-(tabs|toolbar) >/.test(selector)) continue;
          if (id === 535 && !selector.endsWith(' .ms-library-search')) continue;
        }
        members.push(JSON.stringify([rule.context, selector, property, value]));
      }
      entries.set(id, members);
    }
  }
  // A shared pair must still set the same property and value on exactly
  // the original selectors, including any enclosing media or container query.
  for (const [first, second] of shared) {
    entries.set(first, entries.get(first).concat(entries.get(second)));
    entries.delete(second);
  }
  return [...entries.values()].map(parts => JSON.stringify(parts.sort())).sort();
}

export function verifyComponentFit(base, read) {
  const previous = base('styles.css');
  const css = read('styles.css');
  const plan = JSON.parse(read('docs/component-fit.json'));
  const removed = new Set(plan.removed);
  assert.equal(createHash('sha256').update(css).digest('hex'), plan.sha256);
  assert.ok(css === readStyles(), 'Compiled CSS differs from the component sources');
  const early = text => text.match(/\/\* ulixes:early-start \*\/[\s\S]*?\/\* ulixes:early-end \*\//g);
  assert.deepEqual(early(css), early(previous));
  const old = priorities(previous);
  const active = priorities(css);
  assert.equal(old.length, 689);
  const ids = [...plan.removed, ...plan.narrowed, ...plan.shared.flat()];
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.ok(Number.isInteger(id) && id > 0 && id <= old.length);
  assert.equal(active.length, old.length - removed.size - plan.shared.length);
  const inventory = JSON.parse(read('docs/priority-inventory.json'));
  assert.deepEqual(active.map(({ line, property, signature }, index) => [index + 1, line, property, signature]),
    inventory.map(([id, line, property, , signature]) => [id, line, property, signature]));
  const before = analyse(previous);
  const after = analyse(css);
  assert.deepEqual(exceptions(after), exceptions(before, plan));

  // The desktop projection includes priority suffixes. No other value,
  // addition or disappearance is permitted.
  const previousDesktop = desktopWinners(previous);
  const desktop = desktopWinners(css);
  assert.equal(previousDesktop.size, desktop.size);
  for (const [key, value] of desktop) {
    const prior = previousDesktop.get(key);
    if (value !== prior) assert.equal(prior, value + ' !important', key);
  }
  assert.deepEqual(JSON.parse(read('tests/fixtures/desktop-cascade-baseline.json')), Object.fromEntries(desktop));

  // The static model groups by target, ignoring ancestor states. Only allow
  // equivalent values or branches that cannot be active at the same time.
  const known = new Set(findCascadeConflicts(before).map(row => row.id));
  const conflicts = findCascadeConflicts(after);
  const extra = conflicts.filter(c => !known.has(c.id) && !known.has(c.id + ' !important'));
  for (const { winner, lastWritten } of extra) {
    if (winner.value === lastWritten.value) continue;
    const desktopOnly = winner.selector.includes(':not(.is-mobile)') && lastWritten.selector.includes('body.is-phone');
    const catalogue = winner.selector.includes(':not(.is-catalogue)') && lastWritten.selector.includes('.ms-icon-picker-modal.is-catalogue');
    assert.ok(desktopOnly || catalogue, lastWritten.selector);
  }
  assert.deepEqual(JSON.parse(read('tests/fixtures/css-cascade-allowlist.json')).conflicts.map(c => c.id),
    conflicts.map(c => c.id));
  console.log('Removed:', removed.size, 'Shared pairs:', plan.shared.length, 'Remaining:', active.length,
    'Desktop entries:', desktop.size, 'New scoped or equal-value records:', extra.length);
}
