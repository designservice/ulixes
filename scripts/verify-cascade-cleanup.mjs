// Compare the candidate with Gesture721b without regenerating either snapshot.
// This audit needs the local QA history and a production build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { analyse, parseStylesheet, splitSelectorList } from './css-cascade.mjs';
import { compareToBaseline, reachesDesktop } from './desktop-cascade.mjs';
import { expandWorkspaceSelectors } from './workspace-selectors.mjs';

const base = '2848c18168c41251a591c33968d49dc7f2cc8f2e';
const cwd = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, cwd), 'utf8');
const original = file => execFileSync('git', ['show', base + ':' + file], { cwd, encoding: 'utf8' });
const before = original('styles.css');
// Hold the intermediate QA artifact to the original contract, then verify
// the current CSS against that artifact in verify-priority-batch.mjs.
const reviewed = file => execFileSync('git', ['show', '8fc4c721d350d7e6f40f829b170d4f48a6877779:' + file],
  {cwd, encoding: 'utf8'});
const after = reviewed('styles.css');
const baseline = 'tests/fixtures/desktop-cascade-baseline.json';
const retired = new Set([
  'ms-collection-copy',
  'ms-collection-header',
  'ms-collection-row',
  'ms-dashboard-add-link',
  'ms-dashboard-document-header',
  'ms-dashboard-document-title',
  'ms-dashboard-goal-copy',
  'ms-dashboard-goal-fill',
  'ms-dashboard-goal-track',
  'ms-dashboard-link-icon',
  'ms-dashboard-metric-action',
  'ms-filter-row',
  'ms-home-empty',
  'ms-home-entry-icon',
  'ms-home-entry-name',
  'ms-home-project-list',
  'ms-home-section-heading',
  'ms-home-toolbar',
  'ms-library-workspace',
  'ms-project-add-group-button',
  'ms-project-back-button',
  'ms-project-goal',
  'ms-project-goal-actions',
  'ms-project-picker',
  'ms-project-symbol',
  'ms-search-scope-button',
  'ms-sheet-action-button',
  'ms-sheet-pagination',
  'ms-sheet-search-controls',
  'ms-sheet-search-wrap',
  'ms-version-actions',
  'ms-version-auto',
  'ms-version-detail',
  'ms-version-empty',
  'ms-version-help',
  'ms-version-preview',
  'ms-version-summary',
]);
const production = read('main.js');
for (const name of retired) assert.ok(!production.includes(name), 'Review restored class ' + name);

// An optional alternative or a negation does not require the element to exist.
// Only count a positive class outside functions. Keep container fallbacks.
function obsolete(selector, context) {
  if (context.some(at => at.startsWith('@container'))) return false;
  while (/\([^()]*\)/.test(selector)) selector = selector.replace(/\([^()]*\)/g, '');
  return [...selector.matchAll(/\.(ms-[\w-]+)/g)].some(match => retired.has(match[1]));
}

// Compare in source order, expanding comma lists without changing specificity.
// An earlier plain value may disappear only if the identical selector has
// a later unconditional assignment for the very same property.
function sequence(css, prune) {
  const result = [];
  const parsed = parseStylesheet(css);
  assert.ok(parsed.stats.balanced);
  for (const {selector, context, declarations} of parsed.rules) {
    for (const part of splitSelectorList(selector)) {
      if (prune && obsolete(part, context)) continue;
      for (const {property, value, important} of declarations) {
        result.push({key: JSON.stringify([context, part, property]), value, important, top: !context.length});
      }
    }
  }
  return result;
}
const prior = sequence(before, true);
const current = sequence(after, false);
const later = new Map();
let cursor = current.length;
for (const entry of prior.reverse()) {
  const match = current[cursor - 1];
  if (match && match.key === entry.key && match.important === entry.important && match.value === entry.value) {
    later.set(match.key, match.value);
    cursor--;
  } else {
    const value = later.get(entry.key);
    assert.ok(entry.top && !entry.important && value !== undefined &&
      (value === entry.value || /^(none|transparent|auto|0|\d+(?:\.\d+)?px|100%|50%)$/.test(value)),
      'Unexpected deletion or change in ' + entry.key);
  }
}
assert.equal(cursor, 0, 'Unexpected addition');
const early = css => css.match(/\/\* ulixes:early-start \*\/[\s\S]*?\/\* ulixes:early-end \*\//g);
assert.deepEqual(early(after), early(before));

// Independently derive the desktop baseline from the original selectors.
// When a retired ancestor used to win a shared bucket, the next surviving
// entry in the original cascade supplies the expected value.
const expected = JSON.parse(original(baseline));
for (const [key, {entries}] of analyse(expandWorkspaceSelectors(before)).groups) {
  if (!(key in expected)) continue;
  const winner = entries.filter(e => reachesDesktop(e) && !obsolete(e.selector, e.context)).at(-1);
  if (!winner) delete expected[key];
  else expected[key] = winner.value + (winner.important ? ' !important' : '');
}
assert.deepEqual(JSON.parse(reviewed(baseline)), expected);
assert.deepEqual(compareToBaseline(after, expected), {
  changed: [], removed: [], added: [], total: Object.keys(expected).length,
});
console.log('Source order, priority, startup styles and desktop expectations verified.');
await import('./verify-priority-batch.mjs');
