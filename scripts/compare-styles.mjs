// Usage: node scripts/compare-styles.mjs path/to/previous/styles.css [styles.css] [--strict-order]
// Supplement the desktop snapshot with a comparison for every selector,
// including phone, hover, pseudo-elements and conditional rules. This checks
// the source cascade, not DOM membership or browser support.
import { expandWorkspaceSelectors } from './workspace-selectors.mjs';
import { readFileSync } from 'node:fs';
import { analyse, parseStylesheet, specificityList } from './css-cascade.mjs';

function compare(name, a, b) {
  const keys = new Set([...a.keys(), ...b.keys()]);
  const changed = [...keys].filter(k => a.get(k) !== b.get(k));
  console.log(name, keys.size, 'checked,', changed.length, 'differences');
  for (const key of changed.slice(0, 10)) console.log(key, a.get(key), '->', b.get(key));
  if (changed.length) process.exitCode = 1;
}

function declarations(source) {
  const results = new Map();
  for (const rule of parseStylesheet(source).rules) {
    for (const { selector, specificity } of specificityList(rule.selector)) {
      for (const { property, important, value } of rule.declarations) {
        // Compare each priority independently, so a normal fallback cannot
        // silently disappear behind an important declaration.
        const key = JSON.stringify([rule.context, selector, specificity, property, important]);
        results.set(key, value);
      }
    }
  }
  return results;
}

function winners(source) {
  const results = new Map();
  for (const [key, group] of analyse(source).groups) {
    const { value, specificity, important } = group.entries.at(-1);
    results.set(key, JSON.stringify([value, specificity, important]));
  }
  return results;
}

const args = process.argv.slice(2);
const [previous, candidate = 'styles.css'] = args.filter(arg => arg !== '--strict-order');
if (!previous) throw new Error('Provide the previous styles.css path.');
// Row metadata is now set by the renderer. The DOM tests cover populated,
// hidden and re-used rows. Match the four former selectors for this comparison.
const before = expandWorkspaceSelectors(readFileSync(previous, 'utf8'))
  .replaceAll('.ms-sheet-row:has(.ms-sheet-created-stamp)', '.ms-sheet-row[data-ms-dated]')
  .replaceAll('.ms-sheet-row:has(.ms-sheet-keywords)', '.ms-sheet-row[data-ms-keywords]')
  .replaceAll('.ms-sheet-main:has(.ms-sheet-keywords)', '[data-ms-keywords] > .ms-sheet-main');
const after = expandWorkspaceSelectors(readFileSync(candidate, 'utf8'));
compare('Selector declarations', declarations(before), declarations(after));
compare('Cascade groups', winners(before), winners(after));

// Use after grouping declarations, with a baseline that already includes
// any deletions. Detect a value crossing a competing selector anywhere in
// the sheet, even when the selector groups have different final classes.
// Moving a padding declaration past padding-inline can change a button's
// hit area even if the two properties separately keep their original order.
// Conservatively group related properties for the controls and layout rules
// we consolidate. This is not a full expansion of every CSS shorthand.
function propertyFamily(property) {
  if (property.startsWith('--')) return property;
  const name = property.replace(/^-(webkit|moz)-/, '');
  if (/^(?:top|bottom|left|right|inset(?:-|$))/.test(name)) return 'inset';
  if (/^(?:min-|max-)?(?:width|height|inline-size|block-size)$/.test(name)) {
    return name.replace(/(?:width|height|inline-size|block-size)$/, 'size');
  }
  if (/^border-.*radius$/.test(name)) return 'border-radius';
  if (/^(?:align|justify|place)-/.test(name)) return 'alignment';
  if (/^(?:gap|column-gap|row-gap|grid)(?:-|$)/.test(name)) return 'grid';
  if (/^(?:font|line-height)(?:-|$)/.test(name)) return 'font';
  return /^(?:padding|margin|background|border|flex|overflow|mask|transition|animation|scroll-padding|scroll-margin|outline)(?=-|$)/.exec(name)?.[0] ?? name;
}

function order(source, family = property => property) {
  const runs = new Map();
  for (const rule of parseStylesheet(source).rules) {
    const selectors = specificityList(rule.selector);
    for (const { property, important, value } of rule.declarations) {
      for (const { selector, specificity } of selectors) {
        const key = JSON.stringify([family(property), important, specificity]);
        if (!runs.has(key)) runs.set(key, []);
        const list = runs.get(key);
        // Only adjacent identical values commute at a given priority.
        if (list.at(-1)?.property !== property || list.at(-1)?.value !== value) {
          list.push({ property, value, matches: [] });
        }
        list.at(-1).matches.push(JSON.stringify([rule.context, selector]));
      }
    }
  }
  const result = new Map();
  for (const [key, list] of runs) {
    for (const run of list) run.matches.sort();
    result.set(key, JSON.stringify(list));
  }
  return result;
}
if (args.includes('--strict-order')) {
  compare('Equal-priority source order', order(before), order(after));
  compare('Related property order', order(before, propertyFamily), order(after, propertyFamily));
}
