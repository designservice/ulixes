/**
 * The desktop half of the cascade, isolated.
 *
 * Mobile work must not move a single pixel on the desktop. "Be careful" is not
 * a guarantee, so this computes what the browser resolves for every
 * (selector group, property) pair using ONLY the rules that can apply on a
 * desktop — everything else is dropped before the winner is picked:
 *
 *   - selectors carrying .is-mobile / .is-phone / .is-tablet
 *   - selectors inside a phone/tablet width media query
 *
 * Snapshot it, add mobile rules, run it again: any difference means a mobile
 * change reached the desktop.
 *
 *   node scripts/desktop-cascade.mjs --snapshot   # write the baseline
 *   node scripts/desktop-cascade.mjs              # report differences
 */
import { expandWorkspaceSelectors } from './workspace-selectors.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { analyse } from './css-cascade.mjs';

const MOBILE_SELECTOR = /\.is-mobile\b|\.is-phone\b|\.is-tablet\b/;
/* Obsidian turns the phone layout on at these widths; a rule that only exists
   inside one of them cannot reach a desktop window. */
const MOBILE_MEDIA = /max-width:\s*(\d+)px/;
const MOBILE_MAX_WIDTH = 900;

/**
 * `body:not(.is-mobile)` is how a desktop-only rule is written here, and it
 * contains the very string that marks a phone rule — so every one of them was
 * read as "phone" and dropped, and the gate reported 0/0/0 over 300 rules it
 * had never looked at. A negation says the opposite of what it contains; take
 * the negations out before asking the question.
 */
function withoutNegations(selector) {
  let out = selector;
  let previous;
  do {
    previous = out;
    out = out.replace(/:not\([^()]*\)/g, '');
  } while (out !== previous);
  return out;
}

/** Whether this declaration can ever apply in a desktop window. */
export function reachesDesktop(entry) {
  if (MOBILE_SELECTOR.test(withoutNegations(entry.selector))) return false;
  for (const context of entry.context ?? []) {
    const match = MOBILE_MEDIA.exec(context);
    if (match && Number(match[1]) <= MOBILE_MAX_WIDTH) return false;
  }
  return true;
}

/** `key {property}` → the value a desktop browser resolves, as written. */
export function desktopWinners(css) {
  const winners = new Map();
  for (const bucket of analyse(expandWorkspaceSelectors(css)).groups.values()) {
    const reachable = bucket.entries.filter(reachesDesktop);
    if (reachable.length === 0) continue;
    const winner = reachable[reachable.length - 1];
    winners.set(
      `${bucket.key} {${bucket.property}}`,
      `${winner.value}${winner.important ? ' !important' : ''}`,
    );
  }
  return winners;
}

export function compareToBaseline(css, baseline) {
  const winners = desktopWinners(css);
  const changed = [];
  const removed = [];
  for (const [id, value] of Object.entries(baseline)) {
    if (!winners.has(id)) { removed.push({ id, was: value }); continue; }
    if (winners.get(id) !== value) changed.push({ id, was: value, now: winners.get(id) });
  }
  const added = [...winners.keys()].filter((id) => !(id in baseline));
  return { changed, removed, added, total: winners.size };
}

/* ------------------------------------------------------------------------ CLI */

const stylesPath = fileURLToPath(new URL('../styles.css', import.meta.url));
const baselinePath = fileURLToPath(new URL('../tests/fixtures/desktop-cascade-baseline.json', import.meta.url));

function main(argv) {
  const css = readFileSync(stylesPath, 'utf8');
  if (argv[0] === '--snapshot') {
    const winners = Object.fromEntries([...desktopWinners(css).entries()].sort());
    writeFileSync(baselinePath, `${JSON.stringify(winners, null, 1)}\n`);
    console.log(`wrote ${Object.keys(winners).length} desktop winners to ${baselinePath}`);
    return 0;
  }
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  const { changed, removed, added, total } = compareToBaseline(css, baseline);
  for (const c of changed.slice(0, 20)) {
    console.log(`CHANGED ${c.id}\n   was: ${c.was}\n   now: ${c.now}`);
  }
  for (const r of removed.slice(0, 20)) console.log(`REMOVED ${r.id}  (was ${r.was})`);
  console.log(`\n${total} desktop winners | ${changed.length} changed | ${removed.length} removed | ${added.length} added`);
  return changed.length + removed.length === 0 ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exit(main(process.argv.slice(2)));
}
