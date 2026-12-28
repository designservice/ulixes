// IDs count priorities in the supplied reference stylesheet, starting at 1.
// The two operations have different invariants. A shared selector list must
// preserve the priority for every member, even when the list crosses panes.
import assert from 'node:assert/strict';
import { additions, priorities } from './check-style-priorities.mjs';
import { analyse, findCascadeConflicts, parseStylesheet, specificityList } from './css-cascade.mjs';
import { compareToBaseline, desktopWinners } from './desktop-cascade.mjs';

function declarations(css) {
  const {rules, stats} = parseStylesheet(css);
  assert.ok(stats.balanced);
  return rules.flatMap(({selector, context, declarations}) =>
    declarations.map(({property, value, important}) => ({context, selector, property, value, important})));
}

function verifyWinners(original, relaxed, result) {
  const start = analyse(original);
  const known = new Set(findCascadeConflicts(start).map(c => c.id));
  const middle = analyse(relaxed);
  const end = analyse(result);
  for (const stage of [middle, end]) {
    assert.equal(stage.groups.size, start.groups.size);
    assert.deepEqual(findCascadeConflicts(stage).filter(c => !known.has(c.id)), []);
  }
  for (const [key, {entries}] of start.groups) {
    const before = entries.at(-1);
    const trial = middle.groups.get(key).entries.at(-1);
    const final = end.groups.get(key).entries.at(-1);
    assert.equal(before.order, trial.order, key);
    assert.equal(before.selector, trial.selector, key);
    for (const field of ['selector', 'value', 'important']) assert.equal(final[field], trial[field], key);
  }
}

// Check the relative order of potentially competing priorities, including
// common shorthand families. Higher specificity is independent of order.
function family(property) {
  const p = property.replace(/^-(webkit|moz)-/, '');
  if (/^(left|right|top|bottom|inset)(-|$)/.test(p)) return 'inset';
  if (/^(max-|min-)?(width|height|inline-size|block-size)$/.test(p)) return 'size';
  if (/^(align|place|justify)-/.test(p)) return 'align';
  if (/^(grid|gap|column|row|columns)(-|$)/.test(p)) return 'grid';
  if (/^(font|line-height)/.test(p)) return 'font';
  if (/^(white-space|text-wrap|overflow-wrap|word-wrap)/.test(p)) return 'wrap';
  if (/^flex/.test(p)) return 'flex';
  if (/^border.*radius$/.test(p)) return 'radius';
  if (/^(box-|line-clamp)/.test(p)) return p;
  return p.split('-')[0];
}

function verifyOrder(rows, positions) {
  const seen = new Map();
  for (const [id, position] of Array.from(positions).sort((a, b) => a[0] - b[0])) {
    const {selector, property, value} = rows[id];
    for (const {specificity} of specificityList(selector)) {
      const key = family(property) + '/' + specificity.join('/');
      const previous = seen.get(key) ?? [];
      for (const other of previous) {
        if (other.property !== property || other.value !== value) {
          assert.ok(other.position < position, 'Priority order changed at ' + id);
        }
      }
      previous.push({property, value, position});
      seen.set(key, previous);
    }
  }
}

function verifySharing(relaxed, result, rows, removed, shared) {
  const normal = css => declarations(css).filter(d => !d.important);
  assert.deepEqual(normal(result), normal(relaxed));
  const pending = new Map();
  const used = new Set(removed);
  const expect = (row, ids) => {
    const key = JSON.stringify(row);
    if (!pending.has(key)) pending.set(key, []);
    pending.get(key).push(ids);
  };
  for (const ids of shared) {
    assert.ok(ids.length > 1);
    const first = rows[ids[0]];
    const selectors = ids.map(id => {
      assert.ok(!used.has(id));
      used.add(id);
      const row = rows[id];
      assert.deepEqual({...row, selector: first.selector}, first);
      return row.selector;
    });
    expect({...first, selector: selectors.join(', ')}, ids);
  }
  for (const [id, row] of rows.entries()) if (id && !used.has(id)) expect(row, [id]);

  const positions = new Map();
  const groups = declarations(result).filter(d => d.important).map((row, i) => {
    const ids = pending.get(JSON.stringify(row))?.shift();
    assert.ok(ids, 'Unreviewed change in ' + row.selector + ' ' + row.property);
    for (const id of ids) positions.set(id, i);
    return ids;
  });
  assert.equal(positions.size, rows.length - 1 - removed.size);
  verifyOrder(rows, positions);
  return groups;
}

export function verifyComponents(base, read, planPath = 'docs/component-passes.json', count = 2098) {
  const original = base('styles.css');
  const result = read('styles.css');
  const plan = JSON.parse(read(planPath));
  const rows = [null, ...declarations(original).filter(d => d.important)];
  assert.equal(rows.length - 1, count);
  const removed = new Set(plan.removed);
  assert.equal(removed.size, plan.removed.length);
  for (const id of removed) assert.ok(Number.isInteger(id) && rows[id]);
  let index = 0;
  const relaxed = original.replace(/\/\*[\s\S]*?\*\/|[ \t]*!important/g,
    token => token.startsWith('/*') || !removed.has(++index) ? token : '');
  assert.equal(index, rows.length - 1);
  const startup = css => css.match(/\/\* ulixes:early-start \*\/[\s\S]*?\/\* ulixes:early-end \*\//g);
  assert.deepEqual(startup(result), startup(original));
  const groups = verifySharing(relaxed, result, rows, removed, plan.shared);
  verifyWinners(original, relaxed, result);

  const fixture = 'tests/fixtures/desktop-cascade-baseline.json';
  const expected = JSON.parse(base(fixture));
  const winners = desktopWinners(relaxed);
  let changes = 0;
  for (const [key, value] of Object.entries(expected)) {
    if (winners.get(key) === value) continue;
    assert.equal(winners.get(key) + ' !important', value, key);
    expected[key] = winners.get(key);
    changes++;
  }
  assert.deepEqual(JSON.parse(read(fixture)), expected);
  assert.deepEqual(compareToBaseline(result, expected),
    {changed: [], removed: [], added: [], total: Object.keys(expected).length});

  const prior = JSON.parse(base('docs/priority-inventory.json')).filter(r => r[3] !== 'removed');
  const inventory = priorities(result).map(({line, property, signature}, i) => {
    const ids = groups[i];
    const reason = ids.length === 1 ? prior[ids[0] - 1][3] : 'shared';
    return [i + 1, line, property, reason, signature];
  });
  assert.deepEqual(JSON.parse(read('docs/priority-inventory.json')), inventory);
  assert.deepEqual(additions(result, inventory), []);
  console.log('Priorities removed:', removed.size, 'Repeated declarations saved:',
    index - removed.size - groups.length, 'Remaining:', groups.length, 'Desktop priority-only changes:', changes);
}
