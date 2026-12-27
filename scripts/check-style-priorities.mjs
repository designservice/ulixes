// A priority is local to one selector, at-rule context and property. Deleting
// one exception cannot silently buy a new exception on a different control.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseStylesheet } from './css-cascade.mjs';

export function priorities(css) {
  const rows = [];
  for (const rule of parseStylesheet(css).rules) {
    for (const { important, line, property } of rule.declarations) {
      if (!important) continue;
      const key = JSON.stringify([rule.context, rule.selector, property]);
      const signature = createHash('sha256').update(key).digest('hex').slice(0, 24);
      rows.push({ line, property, selector: rule.selector, signature });
    }
  }
  // Fail closed on unfamiliar syntax that the local cascade parser skipped.
  const bare = css.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
  if (rows.length !== (bare.match(/!\s*important\b/ig) ?? []).length) {
    throw new Error('Check unparsed CSS priorities before updating the inventory.');
  }
  return rows;
}

export function additions(css, inventory) {
  const counts = new Map();
  for (const [, , , reason, key] of inventory) {
    if (reason === 'removed') continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return priorities(css).filter(({signature}) => {
    const available = counts.get(signature) ?? 0;
    if (!available) return true;
    counts.set(signature, available - 1);
    return false;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
  const extra = additions(read('styles.css'), JSON.parse(read('docs/priority-inventory.json')));
  for (const row of extra) console.error(`styles.css:${row.line} ${row.selector} — ${row.property}`);
  console.log('Unreviewed priorities:', extra.length);
  if (extra.length) process.exitCode = 1;
}
