#!/usr/bin/env node
/**
 * css-cascade.mjs — ask the file who actually wins, instead of guessing.
 *
 * styles.css is ~17.6k lines with thousands of !important. Appending a rule at
 * the bottom is NOT a reliable override: the cascade sorts by
 * (importance, specificity, source order) IN THAT ORDER, so an earlier rule that
 * is !important — or merely more specific — silently beats the fix you just
 * wrote. Five consecutive rounds of "fixed, but nothing changed" came from that.
 *
 * This module reports every (element-key, property) group whose LAST-WRITTEN
 * declaration is not the winner, and can print the whole competing stack for one
 * key/property so the next person edits the winning rule at its source line.
 *
 * Deliberate simplifications, so the output is read correctly:
 *  - @media / @supports / @container conditions do not change specificity, so a
 *    conditional rule is treated as competing with every other rule; when the
 *    condition does not match the browser simply drops it. The condition chain
 *    is printed for both sides so the reader can judge.
 *  - Rules are grouped by the selector's LAST compound (trailing class plus any
 *    pseudo-element). Ancestor context and pseudo-class state are printed, never
 *    inferred — that is what makes "who wins" answerable without a browser.
 *  - @keyframes children are not cascade rules and are excluded.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

/* Characters allowed inside a CSS identifier (non-ASCII idents included). */
const IDENT = /[A-Za-z0-9_\-\u00a0-\uffff]/;
/* Single-colon spellings that are pseudo-ELEMENTS, not pseudo-classes. */
const LEGACY_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter']);
/* Functional pseudo-classes whose specificity is the MAX of their arguments. */
const MAX_OF_ARGS = new Set(['is', 'matches', '-webkit-any', '-moz-any', 'any', 'not', 'has']);
const COMBINATOR = /[\s>+~]/;

const nl = (s) => (s.match(/\n/g) ?? []).length;

function skipString(src, i) {
  const quote = src[i];
  for (let j = i + 1; j < src.length; j += 1) {
    if (src[j] === '\\') j += 1;
    else if (src[j] === quote) return j + 1;
  }
  return src.length;
}

/** Index of the closer matching the opener at `i`; nesting and strings respected. */
function matchPair(src, i, open, close) {
  let depth = 0;
  for (let j = i; j < src.length; j += 1) {
    const ch = src[j];
    if (ch === '\\') j += 1;
    else if (ch === '"' || ch === "'") j = skipString(src, j) - 1;
    else if (ch === open) depth += 1;
    else if (ch === close && (depth -= 1) === 0) return j;
  }
  return src.length - 1;
}

/* ------------------------------------------------------------------ parsing */

/**
 * Split the sheet into style rules. A brace inside a comment, a string or a
 * url() is never a block boundary, and at-rules keep their children.
 */
export function parseStylesheet(css) {
  const rules = [];
  const topLevelBlocks = [];
  const stack = [];
  let i = 0;
  let line = 1;
  let text = '';
  let textStart = 0;
  let order = 0;
  let maxDepth = 0;

  while (i < css.length) {
    const ch = css[i];

    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      const stop = end === -1 ? css.length : end + 2;
      const skipped = nl(css.slice(i, stop));
      text += '\n'.repeat(skipped); /* keep the newlines so line numbers stay true */
      line += skipped;
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'" || (ch.toLowerCase() === 'u' && /^url\(/i.test(css.slice(i, i + 4)) && !IDENT.test(css[i - 1] ?? ' '))) {
      const end = ch === '"' || ch === "'" ? skipString(css, i) : matchPair(css, i + 3, '(', ')') + 1;
      text += css.slice(i, end);
      line += nl(css.slice(i, end));
      i = end;
      continue;
    }

    if (ch === '{') {
      const prelude = text.trim().replace(/\s+/g, ' ');
      const lead = text.length - text.trimStart().length;
      const parent = stack[stack.length - 1];
      const raw = css.slice(textStart, i);
      const frame = {
        kind: prelude.startsWith('@') ? 'at' : parent?.at === 'keyframes' ? 'keyframe' : 'style',
        prelude,
        selectorLine: line - nl(text) + nl(text.slice(0, lead)),
        bodyStartLine: line,
        context: stack.filter((f) => f.kind === 'at').map((f) => f.prelude),
        savedText: text,
        /* Offset of the prelude's first real character, measured on the RAW
           source — `text` has had comment bodies removed. */
        start: textStart + (raw.length - raw.trimStart().length),
      };
      frame.at = frame.kind === 'at' ? prelude.slice(1).split(/[\s({]/)[0].toLowerCase() : null;
      if (stack.length === 0) topLevelBlocks.push(frame);
      stack.push(frame);
      maxDepth = Math.max(maxDepth, stack.length);
      text = '';
      textStart = i + 1;
      i += 1;
      continue;
    }

    if (ch === '}') {
      const frame = stack.pop();
      if (frame?.kind === 'style') {
        rules.push({
          selector: frame.prelude,
          line: frame.selectorLine,
          context: frame.context,
          declarations: parseDeclarations(text, frame.bodyStartLine).map((d) => ({ ...d, order: order++ })),
        });
      }
      if (frame && stack.length === 0) frame.end = i + 1;
      text = stack[stack.length - 1]?.kind === 'style' ? frame.savedText : '';
      textStart = i + 1;
      i += 1;
      continue;
    }

    if (ch === ';' && stack[stack.length - 1]?.kind !== 'style') {
      text = ''; /* statement at-rule (@import, @charset) — nothing to collect */
      textStart = i + 1;
      i += 1;
      continue;
    }

    if (ch === '\n') line += 1;
    text += ch;
    i += 1;
  }

  return {
    rules,
    topLevelBlocks,
    stats: {
      balanced: stack.length === 0,
      finalDepth: stack.length,
      maxDepth,
      topLevelBlocks: topLevelBlocks.length,
      styleRules: rules.length,
      declarations: order,
    },
  };
}

/**
 * Parse sanity. A splitter that silently swallowed one brace would shift every
 * later rule and quietly invalidate the whole report, so: depth must return to
 * zero, each recorded top-level block must re-parse to exactly itself, and the
 * text between blocks must be nothing but whitespace and comments.
 */
export function verifyParse(css) {
  const { topLevelBlocks, stats } = parseStylesheet(css);
  let roundTrip = true;
  let gapsClean = true;
  let cursor = 0;
  const clean = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').trim() === '';
  for (const block of topLevelBlocks) {
    if (!clean(css.slice(cursor, block.start))) gapsClean = false;
    const again = parseStylesheet(css.slice(block.start, block.end));
    if (again.topLevelBlocks.length !== 1 || again.topLevelBlocks[0].prelude !== block.prelude) roundTrip = false;
    cursor = block.end;
  }
  if (!clean(css.slice(cursor))) gapsClean = false;
  return { ...stats, roundTrip, gapsClean };
}

function parseDeclarations(body, startLine) {
  const out = [];
  let depth = 0;
  let segStart = 0;
  let segLine = startLine;
  let line = startLine;

  const flush = (end) => {
    const raw = body.slice(segStart, end);
    if (!raw.trim()) return;
    const decl = readDeclaration(raw.trim());
    const lead = raw.length - raw.trimStart().length;
    if (decl) out.push({ ...decl, line: segLine + nl(raw.slice(0, lead)) });
  };

  for (let i = 0; i <= body.length; i += 1) {
    if (i === body.length) {
      flush(i);
      break;
    }
    const ch = body[i];
    if (ch === '"' || ch === "'") {
      const end = skipString(body, i);
      line += nl(body.slice(i, end));
      i = end - 1;
    } else if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === '\n') line += 1;
    else if (ch === ';' && depth === 0) {
      flush(i);
      segStart = i + 1;
      segLine = line;
    }
  }
  return out;
}

function readDeclaration(segment) {
  let depth = 0;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (ch === '"' || ch === "'") i = skipString(segment, i) - 1;
    else if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    else if (ch === ':' && depth === 0) {
      const property = segment.slice(0, i).trim();
      if (!property) return null;
      let value = segment.slice(i + 1).trim();
      const important = /!\s*important$/i.test(value);
      if (important) value = value.replace(/!\s*important$/i, '').trim();
      return {
        property: property.startsWith('--') ? property : property.toLowerCase(),
        value: value.replace(/\s+/g, ' '),
        important,
      };
    }
  }
  return null;
}

/* ------------------------------------------------------------------ selectors */

/** Split on commas that are not inside (), [] or a string. */
export function splitSelectorList(selector) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (ch === '"' || ch === "'") i = skipString(selector, i) - 1;
    else if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(selector.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(selector.slice(start).trim());
  return parts.filter(Boolean);
}

/** One token per simple selector; combinators are emitted as separators. */
function* simpleSelectors(selector) {
  const sel = selector.trim();
  const ident = (from) => {
    let j = from;
    while (j < sel.length) {
      if (sel[j] === '\\') j += 2;
      else if (IDENT.test(sel[j])) j += 1;
      else break;
    }
    return j;
  };
  let i = 0;
  while (i < sel.length) {
    const ch = sel[i];
    if (COMBINATOR.test(ch)) {
      while (i < sel.length && COMBINATOR.test(sel[i])) i += 1;
      yield { type: 'combinator' };
    } else if (ch === '[') {
      const end = matchPair(sel, i, '[', ']');
      yield { type: 'attr', text: sel.slice(i, end + 1) };
      i = end + 1;
    } else if (ch === '#' || ch === '.') {
      const end = ident(i + 1);
      yield { type: ch === '#' ? 'id' : 'class', text: sel.slice(i, end) };
      i = end;
    } else if (ch === ':') {
      const double = sel[i + 1] === ':';
      const start = i + (double ? 2 : 1);
      let j = ident(start);
      const name = sel.slice(start, j).toLowerCase();
      let args = null;
      if (sel[j] === '(') {
        const close = matchPair(sel, j, '(', ')');
        args = sel.slice(j + 1, close);
        j = close + 1;
      }
      yield { type: double || LEGACY_ELEMENTS.has(name) ? 'element-pseudo' : 'class-pseudo', name, args, text: sel.slice(i, j) };
      i = j;
    } else if (ch === '*' || ch === '|' || ch === '"' || ch === "'") {
      /* Universal and namespace prefixes contribute nothing. */
      i = ch === '"' || ch === "'" ? skipString(sel, i) : i + 1;
    } else if (IDENT.test(ch) || ch === '\\') {
      const end = Math.max(ident(i), i + 1);
      yield { type: 'type', text: sel.slice(i, end) };
      i = end;
    } else i += 1;
  }
}

const stronger = (a, b) => (a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2]);
const maxSpecificity = (list) =>
  splitSelectorList(list).reduce((best, part) => {
    const s = specificity(part);
    return stronger(s, best) ? s : best;
  }, [0, 0, 0]);

/** Specificity of ONE complex selector as [ids, classes, elements]. */
export function specificity(selector) {
  const total = [0, 0, 0];
  const add = (s) => s.forEach((n, i) => { total[i] += n; });
  for (const token of simpleSelectors(String(selector))) {
    if (token.type === 'id') total[0] += 1;
    else if (token.type === 'class' || token.type === 'attr') total[1] += 1;
    else if (token.type === 'type' || token.type === 'element-pseudo') total[2] += 1;
    else if (token.type === 'class-pseudo') {
      /* :where() is always zero; :is()/:not()/:has() take the MAX of their
         arguments — that is how four classes hide inside one :is() and
         silently outrank the rule you appended later. */
      if (token.name === 'where') continue;
      if (MAX_OF_ARGS.has(token.name)) {
        if (token.args) add(maxSpecificity(token.args));
        continue;
      }
      total[1] += 1;
      if (/^nth-(last-)?child$/.test(token.name) && token.args && /\sof\s/i.test(token.args)) {
        add(maxSpecificity(token.args.replace(/^[\s\S]*?\sof\s/i, '')));
      }
    }
  }
  return total;
}

/** Every comma-separated part is scored on its own. */
export function specificityList(selector) {
  return splitSelectorList(selector).map((part) => ({ selector: part, specificity: specificity(part) }));
}

export function compareSpecificity(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * Group key: the trailing compound's most specific class plus any pseudo-element.
 * Two rules sharing a key are aimed at the same box, which is what makes "who
 * wins" a fair question to ask of a static file.
 */
export function groupKey(selector) {
  // Keep every compound so a class-less trailing one (`svg`, `pre`) can borrow
  // identity from the nearest classed ancestor. Without that, "svg { color }"
  // lumps every icon in the product into one bucket and reports rules that can
  // never meet as conflicts — the fastest way to make this gate ignorable.
  const compounds = [[]];
  for (const token of simpleSelectors(selector)) {
    if (token.type === 'combinator') compounds.push([]);
    else compounds[compounds.length - 1].push(token);
  }
  let compound = compounds[compounds.length - 1] ?? [];
  let prefix = '';
  if (!compound.some((t) => t.type === 'class' || t.type === 'id' || t.type === 'attr')) {
    for (let i = compounds.length - 2; i >= 0; i -= 1) {
      const classes = compounds[i].filter((t) => t.type === 'class').map((t) => t.text).sort();
      if (classes.length) { prefix = classes.join('') + ' '; break; }
    }
  }
  // Every class in the trailing compound, not just the last one. Keying on a
  // single class grouped rules that can never match the same element —
  // `.ms-sheet-find-toggle.is-active` and `.ms-sheet-toolbar-action.is-active`
  // are different buttons, and reporting them as a conflict is noise.
  const classes = compound.filter((t) => t.type === 'class').map((t) => t.text).sort();
  const last = (type) => compound.filter((t) => t.type === type).pop()?.text;
  let base = classes.length ? classes.join('') : (last('id') ?? last('attr') ?? last('type') ?? '*');
  // A trailing :is()/:where()/:not() carries the only identity this compound
  // has. Without folding its argument list into the key, every selector that
  // ends in a different :is(...) shares one bucket and the gate reports rules
  // that can never match the same element.
  if (!classes.length) {
    const functional = compound
      .filter((t) => t.type === 'class-pseudo' && t.args)
      .map((t) => `:${t.name}(${t.args.replace(/\s+/g, '')})`)
      .join('');
    if (functional) base += functional;
  }
  return prefix + base + compound.filter((t) => t.type === 'element-pseudo').map((t) => `::${t.name}`).join('');
}

/* -------------------------------------------------------------------- cascade */

/** The cascade itself: importance, then specificity, then source order. */
function cascadeCompare(a, b) {
  if (a.important !== b.important) return a.important ? 1 : -1;
  return compareSpecificity(a.specificity, b.specificity) || a.order - b.order;
}

export function analyse(css) {
  const parsed = parseStylesheet(css);
  const groups = new Map();
  for (const rule of parsed.rules) {
    for (const part of specificityList(rule.selector)) {
      const key = groupKey(part.selector);
      for (const decl of rule.declarations) {
        const id = `${key} {${decl.property}}`;
        let bucket = groups.get(id);
        if (!bucket) groups.set(id, (bucket = { key, property: decl.property, entries: [] }));
        bucket.entries.push({ ...decl, key, specificity: part.specificity, selector: part.selector, context: rule.context });
      }
    }
  }
  for (const bucket of groups.values()) bucket.entries.sort(cascadeCompare);
  return { ...parsed, groups };
}

const model = (css) => (typeof css === 'string' ? analyse(css) : css);

/**
 * Every group whose LAST-WRITTEN declaration is not the winner — i.e. every
 * place where writing one more line at the bottom of the file did nothing.
 */
export function findCascadeConflicts(css) {
  const conflicts = [];
  for (const bucket of model(css).groups.values()) {
    if (bucket.entries.length < 2) continue;
    const winner = bucket.entries[bucket.entries.length - 1];
    const maxOrder = Math.max(...bucket.entries.map((e) => e.order));
    /* One physical declaration can appear twice when a rule's comma parts land
       on the same key; the strongest of those IS the last-written one. */
    const written = bucket.entries.filter((e) => e.order === maxOrder).sort(cascadeCompare).pop();
    if (written === winner) continue;
    conflicts.push({
      id: conflictId(bucket.key, bucket.property, written),
      key: bucket.key,
      property: bucket.property,
      competing: bucket.entries.length,
      winner: brief(winner),
      lastWritten: brief(written),
    });
  }
  return conflicts.sort((a, b) => a.lastWritten.line - b.lastWritten.line);
}

/**
 * Identity of a conflict. No line numbers, so unrelated edits do not churn the
 * allowlist — but it does include the LOSING declaration, so appending yet
 * another dead override to a known-bad group counts as a new conflict.
 */
export function conflictId(key, property, loser) {
  return [key, property, loser.selector, `${loser.value}${loser.important ? ' !important' : ''}`].join(' | ');
}

const brief = (e) => ({
  line: e.line,
  selector: e.selector,
  value: e.value,
  important: e.important,
  specificity: e.specificity,
  context: e.context,
});

/** Every competing declaration for one key/property, weakest → strongest. */
export function explain(css, key, property) {
  return [...model(css).groups.values()].filter(
    (b) => b.property === property && (b.key === key || b.key.startsWith(`${key}::`)),
  );
}

/**
 * The declaration the browser actually uses for `key { property }`, or null if
 * the stylesheet never sets it. This is what a regression test should assert:
 * "the winning height for the sheet toolbar is 52px" is a fact about the
 * cascade, while "the file contains height: 52px after this comment" is a fact
 * about the file, and de-duplication changes the second without changing the
 * first.
 */
export function winningDeclaration(css, key, property) {
  const buckets = explain(css, key, property).filter((b) => b.key === key);
  const entries = buckets.flatMap((b) => b.entries);
  if (entries.length === 0) return null;
  // analyse() already sorts each bucket by the cascade, so the last entry wins.
  return entries.sort(cascadeCompare)[entries.length - 1];
}

/** The winning value as written, without the !important marker. */
export function winningValue(css, key, property) {
  return winningDeclaration(css, key, property)?.value ?? null;
}

/* ------------------------------------------------------------------------ CLI */

const stylesPath = fileURLToPath(new URL('../styles.css', import.meta.url));
const spec = (s) => `(${s.join(',')})`;
const bang = (e) => (e.important ? ' !important' : '');
const show = (e, tag) =>
  `  L${String(e.line).padStart(5)} ${spec(e.specificity).padEnd(8)} ${tag} ${e.selector}\n` +
  `            → ${e.value}${bang(e)}${e.context?.length ? `  [${e.context.join(' / ')}]` : ''}`;

function main(argv) {
  const css = readFileSync(stylesPath, 'utf8');
  const sheet = analyse(css);

  if (argv[0] === '--snapshot') {
    const out = argv[1] ?? fileURLToPath(new URL('../tests/fixtures/css-cascade-allowlist.json', import.meta.url));
    const conflicts = findCascadeConflicts(sheet);
    writeFileSync(out, `${JSON.stringify({
      generatedFrom: 'styles.css',
      note: 'Cascade conflicts known at snapshot time. Shrink this list; do not grow it without a reason.',
      regenerate: 'node scripts/css-cascade.mjs --snapshot',
      count: conflicts.length,
      conflicts: conflicts.map((c) => ({
        id: c.id,
        key: c.key,
        property: c.property,
        winner: `L${c.winner.line} ${c.winner.selector} → ${c.winner.value}${bang(c.winner)}`,
        lastWritten: `L${c.lastWritten.line} ${c.lastWritten.selector} → ${c.lastWritten.value}${bang(c.lastWritten)}`,
      })),
    }, null, 2)}\n`);
    console.log(`wrote ${conflicts.length} conflicts to ${out}`);
    return 0;
  }

  if (argv.length >= 2) {
    const [key, property] = argv;
    const buckets = explain(sheet, key, property);
    if (!buckets.length) {
      console.log(`No declaration of "${property}" is attributed to ${key}.`);
      return 1;
    }
    for (const bucket of buckets) {
      console.log(`\n${bucket.key} { ${bucket.property} } — ${bucket.entries.length} competing declaration(s), weakest first:\n`);
      bucket.entries.forEach((e, i) => console.log(show(e, i === bucket.entries.length - 1 ? '★ WINS ' : '       ')));
      const winner = bucket.entries[bucket.entries.length - 1];
      console.log(`\n  Edit line ${winner.line} (${winner.selector}).`);
      console.log(`  A new rule appended below only wins if it is at least ${spec(winner.specificity)}${winner.important ? ' AND !important' : ''}.`);
    }
    return 0;
  }

  const conflicts = findCascadeConflicts(sheet);
  const contested = [...sheet.groups.values()].filter((b) => b.entries.length > 1).length;
  for (const c of conflicts) {
    console.log(`\n${c.key} { ${c.property} }  (${c.competing} competing)`);
    console.log(show(c.lastWritten, 'last-written LOSES'));
    console.log(show(c.winner, '★ actually WINS   '));
  }
  console.log(`\n${sheet.stats.styleRules} style rules, ${sheet.stats.declarations} declarations, ${contested} contested (key, property) groups.`);
  console.log(`${conflicts.length} group(s) where the last-written declaration is NOT the winner.`);
  console.log('Run:  node scripts/css-cascade.mjs <key> <property>   for the full stack behind one of them.');
  return 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exit(main(process.argv.slice(2)));
}
