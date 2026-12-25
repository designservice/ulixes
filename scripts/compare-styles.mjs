// Usage: node scripts/compare-styles.mjs path/to/previous/styles.css [styles.css]
// Supplement the desktop snapshot with a comparison for every selector,
// including phone, hover, pseudo-elements and conditional rules. This checks
// the source cascade, not DOM membership, shorthands or browser support.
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

const [, , previous, candidate = 'styles.css'] = process.argv;
if (!previous) throw new Error('Provide the previous styles.css path.');
// Row metadata is now set by the renderer. The DOM tests cover populated,
// hidden and re-used rows. Match the four former selectors for this comparison.
const before = readFileSync(previous, 'utf8')
  .replaceAll('.ms-sheet-row:has(.ms-sheet-created-stamp)', '.ms-sheet-row[data-ms-dated]')
  .replaceAll('.ms-sheet-row:has(.ms-sheet-keywords)', '.ms-sheet-row[data-ms-keywords]')
  .replaceAll('.ms-sheet-main:has(.ms-sheet-keywords)', '[data-ms-keywords] > .ms-sheet-main');
const after = readFileSync(candidate, 'utf8');
compare('Selector declarations', declarations(before), declarations(after));
compare('Cascade groups', winners(before), winners(after));
