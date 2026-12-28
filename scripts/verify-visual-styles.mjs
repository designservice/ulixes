// The generated sheet must reproduce the previous release candidate exactly,
// apart from the reviewed marker removals and whitespace on one comment line.
import assert from 'node:assert/strict';
import { readStyles } from './build-styles.mjs';
import { priorities } from './check-style-priorities.mjs';
import { analyse, findCascadeConflicts } from './css-cascade.mjs';
import { desktopWinners } from './desktop-cascade.mjs';

export function verifyVisualStyles(base, read) {
  const previous = base('styles.css');
  const current = read('styles.css');
  const ids = JSON.parse(read('docs/visual-priorities.json'));
  const removed = new Set(ids);
  const ledger = 'docs/priority-inventory.json';
  const prior = JSON.parse(base(ledger));
  assert.equal(prior.length, 857);
  assert.equal(removed.size, ids.length);
  for (const id of removed) assert.ok(Number.isInteger(id) && id > 0 && id <= prior.length);
  let n = 0;
  const expected = previous.replace(/\/\*[\s\S]*?\*\/|[ \t]*!important/g,
    token => token.startsWith('/*') ? token.replaceAll('\n \n', '\n\n') : removed.has(++n) ? '' : token);
  assert.equal(n, prior.length);
  assert.ok(expected === current && current === readStyles(), 'Unexpected change while assembling styles');
  const early = css => css.match(/\/\* ulixes:early-start \*\/[\s\S]*?\/\* ulixes:early-end \*\//g);
  assert.deepEqual(early(current), early(previous));
  const kept = prior.filter(([id]) => !removed.has(id)).map(([, ...rest], i) => [i + 1, ...rest]);
  assert.deepEqual(JSON.parse(read(ledger)), kept);
  assert.deepEqual(priorities(current).map(d => d.signature), kept.map(r => r[4]));

  const before = analyse(previous);
  const after = analyse(current);
  assert.equal(before.groups.size, after.groups.size);
  for (const [key, group] of before.groups) {
    assert.equal(after.groups.get(key).entries.at(-1).order, group.entries.at(-1).order, key);
  }
  // The conflict IDs include the loser's priority. A downgraded loser may
  // change that suffix only. Even one additional conflict fails this check.
  const from = findCascadeConflicts(before);
  const to = findCascadeConflicts(after);
  assert.equal(to.length, from.length);
  const allow = 'tests/fixtures/css-cascade-allowlist.json';
  const approved = new Set(JSON.parse(base(allow)).conflicts.map(x => x.id));
  for (const [i, conflict] of to.entries()) {
    assert.ok(approved.has(from[i].id));
    assert.ok(conflict.id === from[i].id || conflict.id + ' !important' === from[i].id);
    assert.equal(conflict.lastWritten.line, from[i].lastWritten.line);
  }
  assert.deepEqual(JSON.parse(read(allow)).conflicts.map(c => c.id), to.map(c => c.id));

  const fixture = 'tests/fixtures/desktop-cascade-baseline.json';
  const snapshot = JSON.parse(base(fixture));
  const actual = Object.fromEntries(desktopWinners(current));
  assert.equal(Object.keys(actual).length, Object.keys(snapshot).length);
  let desktopChanges = 0;
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === actual[key]) continue;
    assert.equal(value, actual[key] + ' !important', key);
    desktopChanges++;
  }
  assert.deepEqual(JSON.parse(read(fixture)), actual);
  console.log('Removed:', n - kept.length, 'Remaining:', kept.length, 'Desktop priority-only changes:', desktopChanges);
}
