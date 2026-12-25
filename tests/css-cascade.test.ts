import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyse,
  conflictId,
  findCascadeConflicts,
  groupKey,
  parseStylesheet,
  specificity,
  specificityList,
  verifyParse,
} from '../scripts/css-cascade.mjs';

const root = path.resolve(__dirname, '..');
const css = readFileSync(path.join(root, 'styles.css'), 'utf8');
const allowlist = JSON.parse(
  readFileSync(path.join(root, 'tests/fixtures/css-cascade-allowlist.json'), 'utf8'),
) as {
  count: number;
  conflicts: Array<{ id: string; key: string; property: string; winner: string; lastWritten: string }>;
};

describe('specificity', () => {
  const table: Array<[string, [number, number, number]]> = [
    ['*', [0, 0, 0]],
    ['li', [0, 0, 1]],
    ['ul li', [0, 0, 2]],
    ['.ms-row', [0, 1, 0]],
    ['#app', [1, 0, 0]],
    ['li.item::before', [0, 1, 2]],
    ['li.item:before', [0, 1, 2]], // legacy single colon is still a pseudo-ELEMENT
    ['.ms-row::after', [0, 1, 1]],
    ['a:hover', [0, 1, 1]], // pseudo-classes weigh as classes
    ['input[type="text"]', [0, 1, 1]], // attribute selectors weigh as classes
    ['[data-state]', [0, 1, 0]],
    ['body.x > .a + .b ~ .c', [0, 4, 1]], // combinators themselves contribute nothing
    [':where(.a, #b) .c', [0, 1, 0]], // :where() is always zero
    ['.a:where(#b)', [0, 1, 0]],
    [':is(.a, #b)', [1, 0, 0]], // :is() takes the MAX of its arguments
    ['body.x :is(.a .b > .c)', [0, 4, 1]], // the trap: 4 classes hide inside one :is()
    ['a:not(.x)', [0, 1, 1]],
    ['a:not(.x, #y)', [1, 0, 1]], // :not() also takes the max
    [':has(> .child)', [0, 1, 0]],
    ['li:nth-child(2n + 1)', [0, 1, 1]],
    ['.ms-icon svg[width]', [0, 2, 1]],
  ];

  for (const [selector, expected] of table) {
    it(`scores ${selector} as (${expected.join(',')})`, () => {
      expect(specificity(selector)).toEqual(expected);
    });
  }

  it('scores each part of a selector list separately', () => {
    expect(specificityList('a, .b .c, #d')).toEqual([
      { selector: 'a', specificity: [0, 0, 1] },
      { selector: '.b .c', specificity: [0, 2, 0] },
      { selector: '#d', specificity: [1, 0, 0] },
    ]);
  });

  it('does not split on commas inside :is() or attribute values', () => {
    expect(specificityList(':is(.a, .b) .c').length).toBe(1);
    expect(specificityList('[title="a,b"]').length).toBe(1);
  });
});

describe('group key', () => {
  it('is the trailing class plus any pseudo-element', () => {
    expect(groupKey('body.x .ms-row:hover::before')).toBe('.ms-row::before');
    expect(groupKey('.a > .b')).toBe('.b');
    expect(groupKey('.manuscript-studio-library button.ms-group-main:focus')).toBe('.ms-group-main');
    // A class-less trailing compound borrows the nearest classed ancestor, so
    // every <svg> in the product does not land in one bucket and report rules
    // that can never match the same element as conflicts.
    expect(groupKey('body .modal svg')).toBe('.modal svg');
  });
});

describe('block splitter', () => {
  it('never treats a brace inside a string, url() or comment as a boundary', () => {
    const sample = `
      /* a comment with { and } in it */
      .a { content: "}{"; background: url(data:image/svg+xml;utf8,<svg>{}</svg>); }
      @media (max-width: 520px) {
        .b { color: red; }
        .c { color: blue !important; }
      }
      @supports (display: grid) { .d { display: grid; } }
      @keyframes spin { from { transform: rotate(0); } to { transform: rotate(1turn); } }
    `;
    const { rules, stats } = parseStylesheet(sample);
    expect(stats.balanced).toBe(true);
    expect(stats.finalDepth).toBe(0);
    expect(rules.map((r) => r.selector)).toEqual(['.a', '.b', '.c', '.d']); // keyframe steps excluded
    expect(rules[0]?.declarations.map((d) => d.property)).toEqual(['content', 'background']);
    expect(rules[2]?.declarations[0]).toMatchObject({ property: 'color', value: 'blue', important: true });
    expect(rules[1]?.context).toEqual(['@media (max-width: 520px)']);
  });

  it('reports honest line numbers past multi-line comments', () => {
    const { rules } = parseStylesheet('.a {\n  /* two\n     lines */\n  color: red;\n}\n');
    expect(rules[0]?.line).toBe(1);
    expect(rules[0]?.declarations[0]?.line).toBe(4);
  });

  it('parses the real styles.css without losing a brace', () => {
    const stats = verifyParse(css);
    expect(stats.balanced).toBe(true);
    expect(stats.finalDepth).toBe(0);
    expect(stats.roundTrip).toBe(true); // every top-level block re-parses to itself
    expect(stats.gapsClean).toBe(true); // nothing but whitespace/comments between blocks
    expect(stats.topLevelBlocks).toBeGreaterThan(1000);
    expect(stats.styleRules).toBeGreaterThan(1000);
    expect(stats.declarations).toBeGreaterThan(5000);
  });
});

describe('cascade winner', () => {
  it('prefers importance, then specificity, then source order', () => {
    const conflicts = findCascadeConflicts(`
      .a .target { color: red !important; }
      .target { color: green; }
    `);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      key: '.target',
      property: 'color',
      winner: { value: 'red', important: true },
      lastWritten: { value: 'green', important: false },
    });
  });

  it('does not flag a later rule that legitimately wins', () => {
    expect(findCascadeConflicts('.target { color: red; }\n.target { color: green; }')).toEqual([]);
    expect(findCascadeConflicts('.target { color: red; }\n.a .target { color: green; }')).toEqual([]);
  });

  it('does not flag a rule whose own stronger comma-part wins', () => {
    // Both parts are the same physical declaration; the file is not lying to anyone.
    expect(findCascadeConflicts('.a .target { color: red; }\n.target, .b .target { color: green; }')).toEqual([]);
  });
});

describe('styles.css cascade gate', () => {
  it('adds no cascade conflict that is not in the committed allowlist', () => {
    const model = analyse(css);
    const conflicts = findCascadeConflicts(model);
    const allowed = new Set(allowlist.conflicts.map((entry) => entry.id));
    const unexpected = conflicts.filter((conflict: { id: string }) => !allowed.has(conflict.id));

    const report = unexpected
      .map(
        (c: {
          key: string;
          property: string;
          winner: { line: number; selector: string; value: string; important: boolean };
          lastWritten: { line: number; selector: string; value: string; important: boolean };
        }) =>
          [
            `  ${c.key} { ${c.property} }`,
            `    your rule (line ${c.lastWritten.line}) LOSES:  ${c.lastWritten.selector} → ${c.lastWritten.value}${c.lastWritten.important ? ' !important' : ''}`,
            `    the winner (line ${c.winner.line}) is:      ${c.winner.selector} → ${c.winner.value}${c.winner.important ? ' !important' : ''}`,
            `    node scripts/css-cascade.mjs '${c.key}' ${c.property}`,
          ].join('\n'),
      )
      .join('\n\n');

    expect(
      unexpected,
      [
        '',
        `${unexpected.length} new cascade conflict(s) in styles.css: the declaration you wrote LAST is not the one the browser uses.`,
        'Appending another rule at the bottom of the file will not fix this — that is what created the conflict.',
        '',
        report,
        '',
        'Run the "who wins" command above, then EDIT THE WINNING RULE AT ITS SOURCE LINE.',
        'If the conflict is genuinely intended, re-snapshot it with:  node scripts/css-cascade.mjs --snapshot',
        '',
      ].join('\n'),
    ).toEqual([]);
  });

  it('keeps the allowlist honest: no duplicates, count matches, entries are well formed', () => {
    const ids = allowlist.conflicts.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(allowlist.count).toBe(ids.length);
    for (const entry of allowlist.conflicts) {
      expect(entry.id.startsWith(`${entry.key} | ${entry.property} | `)).toBe(true);
      expect(entry.winner).toMatch(/^L\d+ /);
      expect(entry.lastWritten).toMatch(/^L\d+ /);
    }
  });

  it('identifies a conflict without line numbers, so unrelated edits do not churn the allowlist', () => {
    const loser = { selector: '.target', value: 'green', important: false };
    expect(conflictId('.target', 'color', loser)).toBe('.target | color | .target | green');
  });
});
