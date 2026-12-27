// Rebuild the four priority passes from the last reviewed QA commit.
// No source or fixture is written here. Requires the local research history.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { analyse, findCascadeConflicts, parseStylesheet } from './css-cascade.mjs';
import { compareToBaseline, desktopWinners } from './desktop-cascade.mjs';

const cwd = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, cwd), 'utf8');
const base = file => execFileSync('git', ['show', '8fc4c721d350d7e6f40f829b170d4f48a6877779:' + file],
  {cwd, encoding: 'utf8'});
const original = base('styles.css');
const fixture = 'tests/fixtures/desktop-cascade-baseline.json';
const expected = JSON.parse(base(fixture));
const passes = JSON.parse(read('docs/priority-passes.json'));
const declarations = parseStylesheet(original).rules.flatMap(rule => rule.declarations).filter(d => d.important);
assert.equal(declarations.length, 2715);
const prior = analyse(original);
const known = new Set(findCascadeConflicts(prior).map(c => c.id));
const selected = new Set();
const locks = css => css.match(/\/\* ulixes:early-start \*\/[\s\S]*?\/\* ulixes:early-end \*\//g);
let trial;
for (const [name, entries] of Object.entries(passes)) {
  assert.ok(entries.length);
  for (const [id, line, property] of entries) {
    assert.ok(!selected.has(id));
    const row = declarations[id - 1];
    assert.equal(row.line, line);
    assert.equal(row.property, property);
    selected.add(id);
  }
  let id = 0;
  trial = original.replace(/\/\*[\s\S]*?\*\/|[ \t]*!important/g,
    token => token.startsWith('/*') || !selected.has(++id) ? token : '');
  assert.equal(id, declarations.length);
  assert.deepEqual(locks(trial), locks(original));
  const after = analyse(trial);
  for (const [key, bucket] of prior.groups) {
    const first = bucket.entries.at(-1);
    const last = after.groups.get(key).entries.at(-1);
    assert.equal(last.order, first.order, key);
    assert.equal(last.selector, first.selector, key);
  }
  assert.deepEqual(findCascadeConflicts(after).filter(c => !known.has(c.id)), []);
  console.log(name, entries.length);
}
assert.equal(trial, read('styles.css'));
const winners = desktopWinners(trial);
let changes = 0;
for (const [key, value] of Object.entries(expected)) {
  if (winners.get(key) === value) continue;
  assert.equal(winners.get(key) + ' !important', value, key);
  expected[key] = winners.get(key);
  changes++;
}
assert.deepEqual(JSON.parse(read(fixture)), expected);
assert.deepEqual(compareToBaseline(trial, expected),
  {changed: [], removed: [], added: [], total: Object.keys(expected).length});
console.log('Priority markers removed:', selected.size, 'Desktop priority-only changes:', changes);
