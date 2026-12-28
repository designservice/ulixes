// Reconcile the component scopes against e4f8314. Each selector in a comma
// list must still own the same declaration, including media and container gates.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readStyles, styleFiles } from './build-styles.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { relative, sep } from 'node:path';
import { priorities } from './check-style-priorities.mjs';
import { analyse, findCascadeConflicts, parseStylesheet, splitSelectorList } from './css-cascade.mjs';
import { desktopWinners } from './desktop-cascade.mjs';

const host = ':root body:is(.obsidian-app,.theme-light,.theme-dark)';
const cmEmbed = 'body.manuscript-light .ms-writing-leaf .markdown-source-view.mod-cm6 .cm-content > :is(.internal-embed, .cm-embed-block)';
const motion = '--ms-toolbar-motion';

// Count comma-separated branches, not rules. The host tier is a subset
// of document scope. A change in one component cannot fund another.
export function scopeUsage() {
  const folder = fileURLToPath(new URL('../styles/', import.meta.url));
  const usage = {};
  for (const file of styleFiles) {
    const { rules } = parseStylesheet(readFileSync(file, 'utf8'));
    const selectors = rules.flatMap(rule => splitSelectorList(rule.selector))
      .filter(selector => selector.startsWith(':root '));
    if (!selectors.length) continue;
    const name = relative(folder, file).split(sep).join('/');
    usage[name] = {
      scoped: selectors.length,
      host: selectors.filter(selector => selector.startsWith(host)).length,
    };
  }
  return usage;
}

function component(selector, originals) {
  if (!selector.startsWith(host)) return selector.replace(/^:root /, '');
  const suffix = selector.slice(host.length);
  // A host can qualify both a body state and a component without a body prefix.
  return suffix.startsWith(' ') && !originals.has('body' + suffix) ? suffix.trimStart() : 'body' + suffix;
}

function collect(model, originals) {
  const counts = new Map();
  for (const { selector, context, declarations } of model.rules) {
    for (const part of splitSelectorList(selector)) {
      const owner = originals ? component(part, originals) : part;
      for (const { property, value } of declarations) {
        const key = JSON.stringify([context, owner, property, value]);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
  }
  return counts;
}

function difference(a, b) {
  const delta = [];
  for (const [key, count] of a) {
    for (let i = b.get(key) || 0; i < count; i++) delta.push(JSON.parse(key));
  }
  return delta;
}

function exceptions(model) {
  return model.rules.flatMap(({ context, selector, declarations }) => declarations
    .filter(d => d.important)
    .map(d => [context, selector, d.property, d.value]));
}

function verifyExceptions(before, after) {
  const original = exceptions(before);
  assert.equal(original.length, 299);
  // Original IDs are one-based, including over comma groups. Only narrow
  // the CM6 margin and privacy cover, and share one phone transition.
  const retained = [65, 191, 216, 249, 250, 251, 253, 284, 285, 298];
  const [dock, editor, reduced] = [216, 217, 219].map(id => original[id - 1]);
  const expected = retained.map(id => {
    const [context, selector, property, value] = original[id - 1];
    if (id === 191) return [context, cmEmbed, property, value];
    if (id === 216) return [[], editor[1] + ', ' + dock[1], 'transition', 'var(' + motion + ', ' + editor[3] + ')'];
    if (id === 298) return [context, splitSelectorList(selector).slice(1).join(', '), property, value];
    return original[id - 1];
  });
  assert.deepEqual(exceptions(after), expected);
  const variables = after.rules.flatMap(rule => rule.declarations
    .filter(d => d.property === motion)
    .map(d => [rule.context, rule.selector, d.value, d.important]));
  assert.deepEqual(variables, [dock, reduced].map(([context, selector, , value]) => [context, selector, value, false]));
  return retained;
}

function verifyDesktop(previous, css) {
  const before = desktopWinners(previous);
  const after = desktopWinners(css);
  assert.equal(after.size, before.size);
  for (const [key, value] of after) {
    if (before.get(key) !== value) assert.equal(before.get(key), value + ' !important', key);
  }
  return after;
}

export function componentScopeReview(previous, css) {
  const before = analyse(previous);
  const after = analyse(css);
  assert.ok(after.stats.balanced);
  const early = text => text.match(/\/\* ulixes:early-start \*\/[\s\S]*?\/\* ulixes:early-end \*\//g);
  assert.deepEqual(early(css), early(previous));
  const originals = new Set(before.rules.flatMap(rule => splitSelectorList(rule.selector)));
  const first = collect(before);
  const second = collect(after, originals);
  const projected = [];
  for (const key of new Set([...before.groups.keys(), ...after.groups.keys()])) {
    const prior = before.groups.get(key)?.entries.at(-1).value ?? null;
    const next = after.groups.get(key)?.entries.at(-1).value ?? null;
    if (prior !== next) projected.push([key, prior, next]);
  }
  return {
    sha256: createHash('sha256').update(css).digest('hex'),
    retained: verifyExceptions(before, after),
    removed: difference(first, second),
    added: difference(second, first),
    projected,
  };
}

export function verifyComponentScopes(base, read) {
  const previous = base('styles.css');
  const css = read('styles.css');
  assert.ok(css === readStyles(), 'Compiled CSS differs from the component sources');
  const plan = JSON.parse(read('docs/component-scopes.json'));
  const { limits, ...review } = plan;
  assert.deepEqual(componentScopeReview(previous, css), review);
  assert.deepEqual(scopeUsage(), limits);
  const active = priorities(css);
  const inventory = JSON.parse(read('docs/priority-inventory.json'));
  assert.deepEqual(active.map(({ line, property, signature }, i) => [i + 1, line, property, signature]),
    inventory.map(([id, line, property, , signature]) => [id, line, property, signature]));
  assert.deepEqual(inventory.map(row => row[3]), [
    'motion', 'cm6', 'motion', 'privacy', 'privacy', 'privacy', 'motion', 'motion', 'motion', 'privacy',
  ]);
  const desktop = verifyDesktop(previous, css);
  assert.deepEqual(JSON.parse(read('tests/fixtures/desktop-cascade-baseline.json')), Object.fromEntries(desktop));
  // A host prefix changes the recorded selector name. Check that the
  // competing values themselves were already present for the same control.
  const oldConflicts = findCascadeConflicts(analyse(previous));
  const conflicts = findCascadeConflicts(analyse(css));
  for (const { key, property, winner, lastWritten } of conflicts) {
    if (winner.value === lastWritten.value) continue;
    assert.ok(oldConflicts.some(old => old.key === key && old.property === property &&
      old.winner.value === winner.value && old.lastWritten.value === lastWritten.value),
      'New conflicting values for ' + key + ' ' + property);
  }
  assert.deepEqual(JSON.parse(read('tests/fixtures/css-cascade-allowlist.json')).conflicts.map(c => c.id),
    conflicts.map(c => c.id));
  console.log('Priority rules:', active.length, 'Scoped declaration changes:', plan.removed.length,
    'to', plan.added.length, 'Desktop entries:', desktop.size);
}
