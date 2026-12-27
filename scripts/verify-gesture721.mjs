// Reproduce the QA package from the pre-trial code and independent audit.
// Requires both local branch histories. Reads the snapshot without updating it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { compareToBaseline } from './desktop-cascade.mjs';

// Verify the original QA artifact first, then the cleanup against that artifact.
const read = file => ref('2848c18168c41251a591c33968d49dc7f2cc8f2e', file);
const ref = (commit, file) => execFileSync('git', ['show', commit + ':' + file], {
  cwd: new URL('../', import.meta.url), encoding: 'utf8', maxBuffer: 10 * 1024 * 1024,
});
const audit = file => ref('fa4f274a6f1489444650a5e93fd4cdede8025454', file);
const before = file => ref('e8fd217800fe961ef9bfdc2936f3cdc918fbdde5', file);
const sha = value => createHash('sha256').update(value).digest('hex');
const baseline = 'tests/fixtures/desktop-cascade-baseline.json';
const original = JSON.parse(audit(baseline));
const expected = JSON.parse(before(baseline));

// Only the four dot declarations were added by the earlier gesture fix.
const extra = Object.keys(expected).filter(key => !(key in original));
assert.equal(extra.length, 4);
assert.ok(extra.every(key => key.startsWith('.ms-keyword-dots {')));
for (const [key, value] of Object.entries(original)) assert.equal(expected[key], value);

// Reuse the three recorded sets. The desktop audit withdrew two early candidates.
const records = name => audit('docs/important-audit/' + name + '.tsv')
  .trimEnd().split(/\r?\n/).slice(1).map(line => line.split('\t'));
const ids = new Set();
for (const file of ['declarations', 'desktop', 'unmatched']) {
  for (const row of records(file)) {
    if (file === 'declarations' && ['1513', '3089'].includes(row[0])) continue;
    if (row[4] === '候选') ids.add(Number(row[0]));
  }
}
assert.equal(ids.size, 721);

// Both pinned inputs have the same priority ordering. Comments are not markers.
function applyTrial(source) {
  let index = 0;
  const css = source.replace(/\/\*[\s\S]*?\*\/|[ \t]*!important/g, token => {
    if (token.startsWith('/*')) return token;
    return ids.has(++index) ? '' : token;
  });
  assert.equal(index, 3485);
  return css;
}

// Derive the expected priority differences from the older, audited build only.
const trial = applyTrial(audit('styles.css'));
assert.equal(sha(trial), '9522b9a788b6a83c174dc942732b2207abb3c411c6a76ea623c4aa7eeccc47fe');
const changes = compareToBaseline(trial, original);
assert.equal(changes.changed.length, 431);
assert.equal(changes.added.length + changes.removed.length, 0);
for (const { id, was, now } of changes.changed) {
  assert.equal(was, now + ' !important');
  assert.equal(expected[id], was);
  expected[id] = now;
}

const css = applyTrial(before('styles.css'));
assert.equal(sha(css), '4746474e4bab0983a592df629d3071b48cd1038f7d22ad562d8970deca020fb2');
assert.equal(sha(read('styles.css')), sha(css));
assert.deepEqual(JSON.parse(read(baseline)), expected);
assert.deepEqual(compareToBaseline(css, expected), { changed: [], added: [], removed: [], total: 7450 });
console.log('Gesture721 matches the audited 721 changes and all 7450 desktop expectations.');
await import('./verify-cascade-cleanup.mjs');
