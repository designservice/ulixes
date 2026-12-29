import { readStyles } from './build-styles.mjs';
import { verifyComponentScopes } from './verify-component-scopes.mjs';
import { verifyComponentDefaults } from './verify-component-defaults.mjs';
import { verifyComponentFit } from './verify-component-fit.mjs';
import { verifyVisualStyles } from './verify-visual-styles.mjs';
import { verifyComponents } from './verify-components.mjs';
// Rebuild each QA batch against its own baseline.
// No source or fixture is written here. Requires the local research history.
import { additions, priorities } from './check-style-priorities.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { analyse, findCascadeConflicts, parseStylesheet, specificityList, splitSelectorList } from './css-cascade.mjs';
import { compareToBaseline, desktopWinners } from './desktop-cascade.mjs';

const cwd = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, cwd), 'utf8');
const at = commit => file => execFileSync('git', ['show', commit + ':' + file],
  {cwd, encoding: 'utf8'});
const hover413 = at('ec475990668c85c796a217b0931b088bc0d310d8');
const component413 = at('d590b2f46b0c092ba26c1b1e48d795572c4892f0');
const cascade480 = at('376e54305598b5ee5fa22378034153d1ff52a638');
const cascade49 = at('8fc4c721d350d7e6f40f829b170d4f48a6877779');
const cascade137 = at('d07723015b8ab264782de451fe88149feb93d582');

function verifyBatch(base, reviewed, file, size) {
  const original = base('styles.css');
  const fixture = 'tests/fixtures/desktop-cascade-baseline.json';
  const expected = JSON.parse(base(fixture));
  const passes = JSON.parse(read(file));
  const declarations = parseStylesheet(original).rules.flatMap(rule => rule.declarations).filter(d => d.important);
  assert.equal(declarations.length, size);
  const prior = analyse(original);
  const known = new Set(findCascadeConflicts(prior).map(c => c.id));
  const selected = new Set();
  const locks = css => css.match(/\/\* ulixes:early-start \*\/[\s\S]*?\/\* ulixes:early-end \*\//g);
  let trial;
  for (const [name, entries] of Object.entries(passes)) {
    assert.ok(entries.length);
    for (const [id, line, property] of entries) {
      assert.ok(!selected.has(id));
      const row = declarations[id - 1];
      assert.equal(row.line, line);
      assert.equal(row.property, property);
      selected.add(id);
    }
    let id = 0;
    trial = original.replace(/\/\*[\s\S]*?\*\/|[ \t]*!important/g,
      token => token.startsWith('/*') || !selected.has(++id) ? token : '');
    assert.equal(id, declarations.length);
    assert.deepEqual(locks(trial), locks(original));
    const after = analyse(trial);
    for (const [key, bucket] of prior.groups) {
      const first = bucket.entries.at(-1);
      const last = after.groups.get(key).entries.at(-1);
      assert.equal(last.order, first.order, key);
      assert.equal(last.selector, first.selector, key);
    }
    assert.deepEqual(findCascadeConflicts(after).filter(c => !known.has(c.id)), []);
    console.log(name, entries.length);
  }
  assert.equal(trial, reviewed('styles.css'));
  const winners = desktopWinners(trial);
  let changes = 0;
  for (const [key, value] of Object.entries(expected)) {
    if (winners.get(key) === value) continue;
    assert.equal(winners.get(key) + ' !important', value, key);
    expected[key] = winners.get(key);
    changes++;
  }
  assert.deepEqual(JSON.parse(reviewed(fixture)), expected);
  assert.deepEqual(compareToBaseline(trial, expected),
    {changed: [], removed: [], added: [], total: Object.keys(expected).length});
  console.log('Priority markers removed:', selected.size, 'Desktop priority-only changes:', changes);
  return {original, trial, selected};
}

verifyBatch(cascade49, cascade137, 'docs/priority-passes.json', 2715);
const {original, trial, selected} = verifyBatch(cascade137, cascade480, 'docs/priority-extended.json', 2578);
const inventory = JSON.parse(cascade480('docs/priority-inventory.json'));
const originalRows = priorities(original);
assert.equal(inventory.length, originalRows.length);
const reasons = new Set(['sensitive', 'theme', 'contract', 'cascade', 'comparison', 'coverage']);
for (const [i, row] of originalRows.entries()) {
  const [id, line, property, disposition, signature] = inventory[i];
  assert.deepEqual([id, line, property, signature], [i + 1, row.line, row.property, row.signature]);
  if (selected.has(id)) assert.equal(disposition, 'removed');
  else assert.ok(reasons.has(disposition), 'Missing retention reason for ' + id);
}
assert.equal(priorities(trial).length, originalRows.length - selected.size);
assert.deepEqual(additions(trial, inventory), []);
console.log('Inventory reconciled:', inventory.length, 'Remaining:', priorities(trial).length);

verifyComponents(cascade480, component413);

// The Mac pointer pass only adds scoped hover rules after the audited CSS.
const baseCSS = component413('styles.css');
const css = hover413('styles.css');
assert.ok(css.startsWith(baseCSS));
const hover = parseStylesheet(css.slice(baseCSS.length));
assert.ok(hover.stats.balanced);
assert.equal(hover.rules.length, 6);
for (const {selector, context, declarations} of hover.rules) {
  assert.deepEqual(context, ['@media (hover: hover) and (pointer: fine)']);
  assert.match(selector, /^body\.mod-macos\.manuscript-light(?:\.theme-dark)?:not\(\.is-mobile\)/);
  for (const d of declarations.filter(d => d.important)) {
    assert.equal(d.property, 'background');
    assert.ok(d.value.includes('var(--ms-toolbar-hover)'));
  }
  if (!declarations.every(d => d.property === '--ms-toolbar-hover')) {
    assert.ok(selector.includes(':enabled:hover:not('));
  }
}
assert.equal(hover413('docs/component-passes.json'), component413('docs/component-passes.json'));
const prior = JSON.parse(component413('docs/priority-inventory.json'));
const current = JSON.parse(hover413('docs/priority-inventory.json'));
const extra = additions(css, prior);
assert.equal(extra.length, 1);
const [{line, property, signature}] = extra;
assert.deepEqual(current, [...prior, [prior.length + 1, line, property, 'theme', signature]]);
assert.deepEqual(additions(css, current), []);
const fixture = 'tests/fixtures/desktop-cascade-baseline.json';
const old = JSON.parse(component413(fixture));
const delta = compareToBaseline(css, old);
assert.deepEqual(delta.changed, []);
assert.deepEqual(delta.removed, []);
assert.equal(delta.added.length, 16);
assert.deepEqual(JSON.parse(hover413(fixture)), Object.fromEntries(desktopWinners(css)));
console.log('Verified Mac hover additions:', delta.added.length, 'Unchanged desktop entries:', Object.keys(old).length);

// Keep each earlier batch tied to its reviewed stylesheet.
const component691 = at('7392552300cabeded42c92e3556290b1c45bb9ea');
assert.ok(component691('styles.css').endsWith(css.slice(baseCSS.length)), 'Mac hover rules changed');
assert.equal(component691('docs/component-passes.json'), hover413('docs/component-passes.json'));
verifyComponents(hover413, component691, 'docs/component-sharing.json', 1686);
for (const file of ['docs/component-passes.json', 'docs/component-sharing.json']) {
  assert.equal(read(file), component691(file));
}

const themeGuide = at('645fd5ae35cd0a7a6bea7fe6c9c9786f0bd7dfd6');
// Only the reviewed phone settings addition is outside the priority removal plan.
const sheet = themeGuide('styles.css');
const phone = sheet.slice(sheet.indexOf('\n/* On phones the two theme links'));
assert.equal(createHash('sha256').update(phone).digest('hex'), '77bec7ca6f38db1ede95031b2f5381496530ac62687adb996494d9c49386ae13');
assert.ok(sheet.endsWith(css.slice(baseCSS.length) + phone), 'Mac hover rules changed');
const withPhoneSettings = file => file === 'styles.css' ? component691(file) + phone : component691(file);
verifyComponents(withPhoneSettings, themeGuide, 'docs/theme-priorities.json', 995);
assert.equal(read('docs/theme-priorities.json'), themeGuide('docs/theme-priorities.json'));
// The modular baseline stores the build order and its input files, not styles.css.
function modular(commit, sha256) {
  const files = at(commit);
  const sheet = Array.from(files('scripts/build-styles.mjs').matchAll(/^  '([^']+\.css)',/gm),
    ([, name]) => files('styles/' + name)).join('\n');
  assert.equal(createHash('sha256').update(sheet).digest('hex'), sha256);
  return file => file === 'styles.css' ? sheet : files(file);
}
const visualBase = modular('477ab0e0fa3a3f51cf1fe9b9846120b6df108d53',
  'b34b9260c71ca347c9e9bc5a62b1e516fbfb7ff72e554fd4a6f61c574825b480');
verifyVisualStyles(themeGuide, visualBase);
assert.equal(read('docs/visual-priorities.json'), visualBase('docs/visual-priorities.json'));
const componentFit = modular('3f0a9f6a9551c52649f4b327c65de96874bf6372',
  '006c4c0cb2569187fa57e38523b31f76ab69f73266f6377adfa344be90a691fe');
verifyComponentFit(visualBase, componentFit);
assert.equal(read('docs/component-fit.json'), componentFit('docs/component-fit.json'));
const componentDefaults = modular('e4f8314eca718a155a63e94fcd5af9e703016a85',
  '1ecec8b01ba11b855c61aeb7e91da3ac281e64caf085112d934938c88193039a');
verifyComponentDefaults(componentFit, componentDefaults);
assert.equal(read('docs/component-defaults.json'), componentDefaults('docs/component-defaults.json'));
const componentScopes = modular('3a226d13a74650bdd8a55aed6c45b15e0803aa12',
  'e8991c28ad6a7371ebc0144961ce68eae06924459e1cc6e26a209924a93e920e');
verifyComponentScopes(componentDefaults, componentScopes);

// Replay the phone settings change independently of the priority reduction.
const phoneWriting = modular('a975ae942da310fa423f92d4e548ddd223d86053',
  'a024d6182fef0b53c1b1f449ad5139210c93d274018a34eb4374a0af358b4675');
const controls = 'styles/settings/phone-controls.css';
const previousSheet = componentScopes('styles.css');
const previousControls = componentScopes(controls);
const phoneSheet = phoneWriting('styles.css');
assert.ok(previousSheet.endsWith(previousControls));
assert.ok(phoneSheet === previousSheet.slice(0, -previousControls.length) + phoneWriting(controls));
for (const rule of parseStylesheet(phoneWriting(controls)).rules) {
  for (const selector of splitSelectorList(rule.selector)) assert.match(selector, /^body\.is-(phone|mobile) /);
}
for (const file of ['docs/component-scopes.json', 'docs/priority-inventory.json',
  'tests/fixtures/desktop-cascade-baseline.json', 'tests/fixtures/css-cascade-allowlist.json']) {
  assert.ok(phoneWriting(file) === componentScopes(file), 'Modified baseline ' + file);
}
assert.deepEqual(priorities(phoneSheet), priorities(previousSheet));
assert.deepEqual(desktopWinners(phoneSheet), desktopWinners(previousSheet));
const conflictIds = sheet => findCascadeConflicts(analyse(sheet)).map(c => c.id);
assert.deepEqual(conflictIds(phoneSheet), conflictIds(previousSheet));
console.log('Mobile settings: unchanged priority rules, desktop winners and cascade conflicts.');

const phoneDetails = modular('69e51bd244e22c67fab3dc05d0f3befe652da365',
  'e7e936ea24bcaa8e240b354c90cc8c4fd22e8bee5624ee71b626c927113dad87');
// Replay just the four button priority removals and the two startup colors.
// Keep every other declaration byte-identical outside the phone controls module.
const detailsSheet = phoneDetails('styles.css');
const approved = new Set([1, 3, 8, 9]);
const lines = phoneSheet.split('\n');
const phonePriorities = priorities(phoneSheet);
for (const [i, row] of phonePriorities.entries()) {
  if (approved.has(i + 1)) {
    assert.match(row.property, /^transition(-duration)?$/);
    lines[row.line - 1] = lines[row.line - 1].replace(' !important;', ';');
  }
}
const expected = lines.join('\n')
  .replace('  background: #e5e3e4 !important;', '  background: var(--ms-private-preview-bg, #e5e3e4) !important;')
  .replace('  background: #242426 !important;', '  --ms-private-preview-bg: #242426;');
assert.ok(expected.endsWith(phoneWriting(controls)));
assert.ok(detailsSheet === expected.slice(0, -phoneWriting(controls).length) + phoneDetails(controls));
for (const rule of parseStylesheet(phoneDetails(controls)).rules) {
  for (const selector of splitSelectorList(rule.selector)) assert.match(selector, /^body\.is-(phone|mobile)\b/);
}
const keep = [2, 4, 5, 7, 10];
const ledger = JSON.parse(phoneWriting('docs/priority-inventory.json'));
assert.deepEqual(JSON.parse(phoneDetails('docs/priority-inventory.json')),
  keep.map((n, i) => [i + 1, ...ledger[n - 1].slice(1)]));
assert.deepEqual(priorities(detailsSheet), keep.map(n => phonePriorities[n - 1]));
assert.deepEqual(desktopWinners(detailsSheet), desktopWinners(expected));
assert.deepEqual(JSON.parse(phoneDetails(fixture)), Object.fromEntries(desktopWinners(detailsSheet)));
assert.deepEqual(conflictIds(detailsSheet), conflictIds(phoneSheet));
for (const file of ['docs/component-scopes.json', 'tests/fixtures/css-cascade-allowlist.json']) {
  assert.ok(phoneDetails(file) === phoneWriting(file), 'Modified baseline ' + file);
}
console.log('Five priorities: direct embeds, hidden workspace, startup background, swipe and hidden dialog.');

const libraryScope = modular('9247d1bee7378090c0acc1b0ed214de2b15cdc6c',
  '4928463d0a0f8e5113e00e5e765fd529194430de2ffb1e2f3fbf71e796a68c94');
// LibraryScope replaces relational selectors without moving declarations.
// Only the Mac history colors and the dark phone keyword rules may differ.
const currentSheet = libraryScope('styles.css');
const rank = rule => specificityList(rule.selector).map(entry => entry.specificity);
const declarations = rule => [rule.context, rule.declarations.map(d => [d.property, d.value, d.important])];
const relations = rule => rule.selector.match(/:has\(/g)?.length ?? 0;
const picker = rule => rule.selector.startsWith('body.is-phone.theme-dark .modal.ms-version-browser ');
const oldRules = parseStylesheet(detailsSheet).rules;
const newRules = parseStylesheet(currentSheet).rules;
const tabs = oldRules.filter(picker);
const darkTabs = newRules.filter(picker);
assert.equal(tabs.length, 2);
assert.deepEqual(darkTabs.map(declarations), tabs.map(declarations));
for (const [index, {selector}] of tabs.entries()) {
  assert.deepEqual(splitSelectorList(darkTabs[index].selector), [
    selector, selector.replace('body.is-phone.theme-dark', 'body.mod-macos.theme-dark:not(.is-mobile)'),
  ]);
}
const keywords = newRules.slice(-2);
assert.match(keywords[0].selector, /^body\.is-phone\.theme-dark :is\( \.ms-sheet-keywords /);
assert.equal(keywords[1].selector,
  'body.is-phone.theme-dark .modal.ms-phone-form .ms-single-field.ms-standalone-input textarea::placeholder');
const priorRules = oldRules.filter(r => !picker(r));
const scoped = newRules.slice(0,-2).filter(r => !picker(r));
assert.equal(scoped.length, priorRules.length);
for (const [i, rule] of scoped.entries()) {
  const old = priorRules[i];
  assert.deepEqual(declarations(rule), declarations(old), old.selector);
  if (rule.selector === old.selector) continue;
  assert.ok(relations(rule) < relations(old), old.selector);
  assert.deepEqual(rank(rule), rank(old), old.selector);
}
const relationCount = rules => rules.reduce((total, r) => total + relations(r), 0);
assert.equal(relationCount(oldRules), 196);
assert.ok(relationCount(newRules) <= 138);
const signatures = sheet => priorities(sheet).map(r => r.signature);
assert.deepEqual(signatures(currentSheet), signatures(detailsSheet));
const priorLedger = JSON.parse(phoneDetails('docs/priority-inventory.json'));
const rows = priorities(currentSheet);
assert.deepEqual(JSON.parse(libraryScope('docs/priority-inventory.json')),
  priorLedger.map(([i,,...rest]) => [i, rows[i-1].line, ...rest]));
assert.deepEqual(conflictIds(currentSheet), conflictIds(detailsSheet));
assert.equal(libraryScope('tests/fixtures/css-cascade-allowlist.json'), phoneDetails('tests/fixtures/css-cascade-allowlist.json'));
assert.deepEqual(JSON.parse(libraryScope(fixture)), Object.fromEntries(desktopWinners(currentSheet)));
console.log('LibraryScope:', relationCount(newRules), 'relational selectors, unchanged declaration order and specificity outside reviewed controls.');

// PaneState projects membership onto the owning panes. The screen-only
// drawer header case is included in the adjacent toolbar state.
const paneState = modular('686729cf5909a869405bf4a594508c3f87370ece',
  '81fad5ab63b240a0d8e41a4506d7a6dba86464cb2c074ee8397a468c1bfb085b');
const paneSheet = paneState('styles.css');
const panes = parseStylesheet(paneSheet).rules;
assert.equal(relationCount(newRules), 138);
assert.equal(relationCount(panes), 0);
const previousPaneRules = newRules.filter(rule => rule.declarations[0]?.line !== 14510);
assert.equal(previousPaneRules.length, newRules.length - 1);
assert.equal(panes.length, previousPaneRules.length);
const folded = newRules.find(rule => rule.declarations[0]?.line === 14510);
assert.match(folded.selector, /\.ms-phone-screen\) .*\.workspace-drawer-header$/);
assert.deepEqual(declarations(folded), declarations(panes.find(r => r.selector.includes('[data-ms-drawer~="toolbar"]'))));
for (const [i, rule] of panes.entries()) {
  const prior = previousPaneRules[i];
  assert.deepEqual(declarations(rule), declarations(prior), prior.selector);
  if (rule.selector === prior.selector) continue;
  assert.ok(relations(prior) > 0, prior.selector);
  // Phone drawer, form and toolbar markers can use lower specificity.
  // No desktop selectors may drift and no phone selector may grow stronger.
  if (!prior.selector.includes('body.is-phone') && !prior.selector.includes('.workspace-drawer')) {
    assert.deepEqual(rank(rule), rank(prior), prior.selector);
  } else {
    const weights = ranks => ranks.map(([a,b,c]) => a * 10000 + b * 100 + c);
    const from = weights(rank(prior));
    const to = weights(rank(rule));
    assert.ok(from.length === to.length || (from.length === 1 && prior.selector.includes('.ms-single-field')));
    assert.ok(to.every((value, j) => value <= (from[j] ?? from[0])), prior.selector);
  }
}
assert.deepEqual(signatures(paneSheet), signatures(currentSheet));
const paneRows = priorities(paneSheet);
assert.deepEqual(JSON.parse(paneState('docs/priority-inventory.json')),
  priorLedger.map(([i,,...rest]) => [i, paneRows[i-1].line, ...rest]));
const cascadeValues = sheet => findCascadeConflicts(analyse(sheet)).map(c =>
  [c.key, c.property, c.winner.value, c.winner.important, c.lastWritten.value, c.lastWritten.important]);
assert.deepEqual(cascadeValues(paneSheet), cascadeValues(currentSheet));
const snapshot = JSON.parse(paneState('tests/fixtures/css-cascade-allowlist.json'));
assert.deepEqual(snapshot.conflicts.map(c => c.id).sort(), conflictIds(paneSheet).sort());
const desktop = desktopWinners(paneSheet);
const comparison = compareToBaseline(paneSheet, Object.fromEntries(desktopWinners(currentSheet)));
assert.deepEqual(comparison.changed, []);
assert.equal(comparison.removed.length, 7);
assert.deepEqual(comparison.removed.map(x => x.was).sort(), comparison.added.map(k => desktop.get(k)).sort());
assert.deepEqual(JSON.parse(paneState(fixture)), Object.fromEntries(desktop));
console.log('PaneState: zero relational selectors, unchanged declaration values, priorities and desktop property values.');

// Phone group boundaries and the attachment overlay are the only UI changes.
const stickyGroups = modular('cd6d9c095a5f8f1ec8db260e283f17c3e20e63f7',
  '0ee3ab743bc6885b27e176e8fcbffb4c5533089556ea2038bd0f098ff7424879');
const stickySheet = stickyGroups('styles.css');
const stickyRules = parseStylesheet(stickySheet).rules;
assert.equal(relationCount(stickyRules), 0);
assert.deepEqual(signatures(stickySheet), signatures(paneSheet));
const stickyRows = priorities(stickySheet);
assert.deepEqual(JSON.parse(stickyGroups('docs/priority-inventory.json')),
  priorLedger.map(([i,,...rest]) => [i, stickyRows[i-1].line, ...rest]));
assert.deepEqual(cascadeValues(stickySheet), cascadeValues(paneSheet));
assert.equal(stickyGroups('tests/fixtures/css-cascade-allowlist.json'), paneState('tests/fixtures/css-cascade-allowlist.json'));
// Resolve the shared inset before checking the unchanged list padding.
const resolvedInset = stickySheet.replace('--ms-phone-list-top: 5px;\n  padding-top: var(--ms-phone-list-top);', 'padding-top: 5px;');
assert.notEqual(resolvedInset, stickySheet);
const unaffected = rules => rules.flatMap(rule => splitSelectorList(rule.selector)
  .filter(s => !s.includes('.ms-phone-sheet-group') &&
    s !== 'body.is-phone .manuscript-studio-library .ms-phone-screen .ms-sheet-group-heading' &&
    s !== ':is(.ms-media-tile,.ms-dashboard-attachment) > .ms-reference-label')
  .map(s => [s, ...declarations(rule)]));
assert.deepEqual(unaffected(parseStylesheet(resolvedInset).rules), unaffected(panes));
const media = compareToBaseline(stickySheet, Object.fromEntries(desktop));
assert.deepEqual(media.changed, []);
assert.deepEqual(media.added, []);
assert.deepEqual(media.removed.map(m => m.id).sort(),
  ['position','inset','background','padding','border-radius','pointer-events']
    .map(property => '.ms-reference-label {' + property + '}').sort());
assert.deepEqual(JSON.parse(stickyGroups(fixture)), Object.fromEntries(desktopWinners(stickySheet)));
console.log('StickyGroups: only phone subgroup captions and the thumbnail label changed.');

// Adding the theme guide may only introduce selectors scoped to its temporary row.
const appearanceGuide = modular('646be33d37deecb612efeb975b3f309752179408',
  'a031340f5db2fcbbf78241fbdee0edac91f34632f37522c38151723681eb3530');
const guideSheet = appearanceGuide('styles.css');
const guideRules = parseStylesheet(guideSheet).rules;
assert.equal(relationCount(guideRules), 0);
assert.deepEqual(signatures(guideSheet), signatures(stickySheet));
const guideRows = priorities(guideSheet);
assert.deepEqual(JSON.parse(appearanceGuide('docs/priority-inventory.json')),
  priorLedger.map(([i,,...rest]) => [i, guideRows[i-1].line, ...rest]));
assert.deepEqual(cascadeValues(guideSheet), cascadeValues(stickySheet));
assert.equal(appearanceGuide('tests/fixtures/css-cascade-allowlist.json'), stickyGroups('tests/fixtures/css-cascade-allowlist.json'));
const outsideThemeGuide = rules => rules.flatMap(rule => splitSelectorList(rule.selector)
  .filter(s => !s.includes('.ms-theme-target')).map(s => [s, ...declarations(rule)]));
assert.deepEqual(outsideThemeGuide(guideRules), outsideThemeGuide(stickyRules));
const beforeGuide = compareToBaseline(guideSheet, Object.fromEntries(desktopWinners(stickySheet)));
assert.deepEqual(beforeGuide.changed, []);
assert.deepEqual(beforeGuide.removed, []);
assert.deepEqual(JSON.parse(appearanceGuide(fixture)), Object.fromEntries(desktopWinners(guideSheet)));
console.log('AppearanceGuide: all selectors and declarations outside the highlighted theme row preserved.');

// Preserve every other declaration and only shorten the hidden phone sheet fade.
const reentry = modular('9381c04482c8566d6322a0e378d0afe8a946215c',
  '4a16cc3af02d87bf78b67654494cfa900928af37ebd49aef492a1413e3a514fe');
const reentrySheet = reentry('styles.css');
const reentryRules = parseStylesheet(reentrySheet).rules;
const fades = reentryRules.filter(r => r.declarations.some(d => d.property === '--view-top-fade-mask'));
assert.equal(fades.length, 1);
assert.equal(fades[0].selector.replace(/\s+/g, ' '),
  'body.is-phone.is-hidden-nav:is(.is-floating-nav,.auto-full-screen):not(.has-native-chrome) .ms-writing-leaf.ms-sheet-editor[data-type="markdown"] > .view-content');
assert.equal(fades[0].declarations.length, 1);
assert.match(fades[0].declarations[0].value, /min\(18px, var\(--safe-area-inset-top, 0px\)\)/);
const originalStyles = rules => rules.map(r => [r.selector, ...declarations(r)]);
assert.deepEqual(originalStyles(reentryRules.filter(r => r !== fades[0])), originalStyles(guideRules));
assert.deepEqual(signatures(reentrySheet), signatures(guideSheet));
const reentryRows = priorities(reentrySheet);
assert.deepEqual(JSON.parse(reentry('docs/priority-inventory.json')),
  priorLedger.map(([i,,...rest]) => [i, reentryRows[i-1].line, ...rest]));
assert.equal(relationCount(reentryRules), 0);
assert.deepEqual(cascadeValues(reentrySheet), cascadeValues(guideSheet));
assert.equal(reentry('tests/fixtures/css-cascade-allowlist.json'), appearanceGuide('tests/fixtures/css-cascade-allowlist.json'));
assert.deepEqual(JSON.parse(reentry(fixture)), Object.fromEntries(desktopWinners(reentrySheet)));
console.log('Reentry: only the top fade in phone sheets with the navigation hidden changed.');

// Both setup guides share one shadow. Nothing inside the highlight should change.
const guideContrast = modular('48e02381f10c7eb32491b58b7f6339c75f63f307',
  '671117f6cbaca225e3cc8453ac1f7cbb43675a9b9088d8ab714d7d705c440051');
const finalSheet = guideContrast('styles.css');
const shadow = '200vmax rgb(12 23 39 / 18%)';
assert.equal(reentrySheet.split(shadow).length, 2);
assert.ok(finalSheet === reentrySheet.replace(shadow, '200vmax rgb(28 30 34 / 44%)'),
  'Only the shared setup shade can change');
for (const file of ['docs/priority-inventory.json', 'tests/fixtures/css-cascade-allowlist.json']) {
  assert.equal(guideContrast(file), reentry(file));
}
assert.deepEqual(JSON.parse(guideContrast(fixture)), Object.fromEntries(desktopWinners(finalSheet)));
console.log('Guide contrast: only the shared shade changed, with unchanged priority and conflict inventories.');

// Keep the published cascade as the control. Check the ordered declarations
// including selector, context, priority and duplicate occurrences.
const review18 = modular('321996b00c03c1e3cab6ff64fb36feb547688c06',
  'cf99efe616e41cfabed83d248997a98a5853b8275b5bb68562cf51e4dfcb6ade');
const reviewSheet = review18('styles.css');
const reviewRules = parseStylesheet(reviewSheet).rules;
const records = rules => rules.flatMap(r => r.declarations.map(d => ({
  id: JSON.stringify([r.context, r.selector, d.property, d.value, d.important]),
  text: d.property + ': ' + d.value,
})));
function partition(rows, reference) {
  const counts = new Map();
  for (const {id} of reference) counts.set(id, (counts.get(id) ?? 0) + 1);
  const shared = [], changes = [];
  for (const {id, text} of rows) {
    const count = counts.get(id) ?? 0;
    if (!count) changes.push(text);
    else {
      shared.push(id);
      counts.set(id, count - 1);
    }
  }
  return { shared, changes };
}
const published = records(parseStylesheet(finalSheet).rules);
const candidate = records(reviewRules);
const beforeReview = partition(published, candidate);
const afterReview = partition(candidate, published);
assert.deepEqual(beforeReview.shared, afterReview.shared);
assert.deepEqual(beforeReview.changes, [
  'column-gap: 8px', 'column-gap: 4px', 'gap: 5px', 'column-gap: 7px', 'column-gap: 2px',
  'clip-path: circle(50%)', 'clip-path: none', 'text-indent: 10px', 'column-gap: 12px', 'display: contents',
]);
assert.deepEqual(afterReview.changes, [
  'gap: normal 8px', 'gap: normal 4px', 'gap: 5px 7px', 'gap: 8px 2px', 'gap: normal 2px',
  'clip-path: circle(50%)', 'padding-inline-start: 10px', 'gap: var(--size-4-4, 16px) 12px',
  'margin-inline-end: 0', 'align-self: center',
]);
assert.equal(relationCount(reviewRules), 0);
assert.deepEqual(signatures(reviewSheet), signatures(finalSheet));
const reviewPriorities = priorities(reviewSheet);
assert.deepEqual(JSON.parse(review18('docs/priority-inventory.json')),
  JSON.parse(guideContrast('docs/priority-inventory.json')).map(([i,,...rest]) =>
    [i, reviewPriorities[i-1].line, ...rest]));
assert.equal(review18('tests/fixtures/css-cascade-allowlist.json'), guideContrast('tests/fixtures/css-cascade-allowlist.json'));
assert.deepEqual(JSON.parse(review18(fixture)), Object.fromEntries(desktopWinners(reviewSheet)));
console.log('Review QA: gaps, outline, phone settings and cropping only. No new priorities or conflicts.');

// The structure experiment shares the privacy guard and control geometry.
// Check the exact rule changes and preserve all other declarations in order.
const prototype = modular('851d69f63039defc93f305e5b1251ba6b93196cd',
  'cd127210121c3a179d3b03a6347a88eb7d6fc16b0057a040bf259b72b8578eb1');
const structure = prototype('styles.css');
const structureRules = parseStylesheet(structure).rules;
const trialRecords = records(structureRules);
const beforeStructure = partition(candidate, trialRecords);
const afterStructure = partition(trialRecords, candidate);
assert.deepEqual(beforeStructure.shared, afterStructure.shared);
assert.deepEqual(beforeStructure.changes, [
  'clip-path: circle(50%)', 'display: none', 'background: var(--ms-private-preview-bg, #e5e3e4)',
  'transition: transform 180ms cubic-bezier(.18,.85,.25,1)', 'display: none', 'clip-path: inset(0 round 999px)',
]);
assert.deepEqual(afterStructure.changes, [
  'clip-path: var(--ms-control-crop, circle(50%))', 'display: none',
  '--ms-private-preview-bg: #e5e3e4', 'margin: 0', 'min-height: 100vh', 'background: var(--ms-private-preview-bg)',
  'box-shadow: inset 0 0 0 100vmax var(--ms-private-preview-bg)',
  'animation: var(--ms-swipe-settle, ms-reveal-row) 180ms cubic-bezier(.18,.85,.25,1)',
  '--ms-swipe-settle: ms-return-row', '--ms-control-crop: inset(0 round 999px)',
]);
assert.equal(relationCount(structureRules), 0);
assert.deepEqual(priorities(structure).map(r => r.property), ['margin-block', 'display']);
assert.deepEqual(additions(structure, JSON.parse(prototype('docs/priority-inventory.json'))), []);
assert.equal(prototype('tests/fixtures/css-cascade-allowlist.json'), review18('tests/fixtures/css-cascade-allowlist.json'));
assert.deepEqual(JSON.parse(prototype(fixture)), Object.fromEntries(desktopWinners(structure)));
console.log('Structure prototype: shared concealment, control crops and swipe animation.');

// The host controls anchor decoration. Only supply a base mark for editor
// tokens, keeping every other declaration, control and safeguard intact.
const structure6 = modular('8df59db9d104b5770d451b7cfec7ee491883178e',
  'cfdb45b2083c5a2e6d680a5d82311fc637a6b795fa8ab8107e32ac41c0642f0f');
const links = structure6('styles.css');
const linkRules = parseStylesheet(links).rules;
const linkRecords = records(linkRules);
const beforeLinks = partition(trialRecords, linkRecords);
const afterLinks = partition(linkRecords, trialRecords);
assert.deepEqual(beforeLinks.shared, afterLinks.shared);
assert.deepEqual(beforeLinks.changes, ['text-decoration-thickness: 1px']);
assert.deepEqual(afterLinks.changes, [
  '--ms-link-mark: none', 'text-decoration: var(--ms-link-mark) 1px', '--ms-link-mark: line-through',
  '--ms-host-link-width: var(--link-decoration-thickness, auto)',
  '--link-decoration-thickness: 1px', '--link-decoration-thickness: var(--ms-host-link-width)',
]);
assert.equal(relationCount(linkRules), 0);
assert.deepEqual(priorities(links).map(r => r.property), ['margin-block', 'display']);
assert.deepEqual(additions(links, JSON.parse(structure6('docs/priority-inventory.json'))), []);
assert.equal(structure6('tests/fixtures/css-cascade-allowlist.json'), prototype('tests/fixtures/css-cascade-allowlist.json'));
assert.deepEqual(JSON.parse(structure6(fixture)), Object.fromEntries(desktopWinners(links)));
console.log('Editor links: preserve host hover, nested marks and URL chips.');

// The iPhone editor may change its top inset, fade and Material marker only.
const phonePaper = readStyles();
assert.equal(read('styles.css'), phonePaper);
const paperRules = parseStylesheet(phonePaper).rules;
const paperRecords = records(paperRules);
const oldPaper = partition(linkRecords, paperRecords);
const newPaper = partition(paperRecords, linkRecords);
assert.deepEqual(oldPaper.shared, newPaper.shared);
assert.deepEqual(oldPaper.changes, [
  '--view-top-fade-mask: linear-gradient(to bottom, rgb(0 0 0 / var(--view-top-fade-opacity, .25)), #000 min(18px, var(--safe-area-inset-top, 0px)))',
]);
const outsidePhoneSheets = rules => records(rules.filter(r => !r.selector.startsWith('body.is-phone') ||
  !r.selector.includes('.ms-writing-leaf.ms-sheet-editor') || !r.selector.includes('[data-type="markdown"]')));
assert.deepEqual(outsidePhoneSheets(paperRules), outsidePhoneSheets(linkRules));
assert.deepEqual(newPaper.changes, [
  'margin-top: max(var(--view-header-top-offset, 0px), var(--safe-area-inset-top, 0px), env(safe-area-inset-top, 0px))',
  'transform: translateY(calc(-1 * var(--hidden-nav-offset)))',
  'padding-top: calc(var(--ms-editor-lift, 48px) + 4px)', '--ms-sheet-hidden-fade: 6px',
  '--view-top-fade-mask: linear-gradient(to bottom, rgb(0 0 0 / var(--view-top-fade-opacity, .25)), #000 calc(var(--ms-editor-lift, 48px) + 12px))',
  '--view-top-fade-mask: linear-gradient(to bottom, rgb(0 0 0 / var(--view-top-fade-opacity, .25)), #000 min(var(--ms-sheet-hidden-fade, 18px), var(--safe-area-inset-top, 0px)))',
  'content: none', 'content: ""', 'display: block', 'top: auto',
  'mask-image: var(--view-top-fade-mask, none)', 'mask-size: 100% calc(var(--ms-editor-lift, 48px) + 4px)',
  'mask-position: bottom', '--ms-editor-lift: 0px',
]);
assert.equal(relationCount(paperRules), 0);
assert.deepEqual(signatures(phonePaper), signatures(links));
assert.deepEqual(additions(phonePaper, JSON.parse(read('docs/priority-inventory.json'))), []);
assert.equal(read('tests/fixtures/css-cascade-allowlist.json'), structure6('tests/fixtures/css-cascade-allowlist.json'));
assert.equal(read(fixture), structure6(fixture));
assert.deepEqual(JSON.parse(read(fixture)), Object.fromEntries(desktopWinners(phonePaper)));
console.log('iPhone editor inset, toolbar marker and fade checked. Desktop unchanged.');
