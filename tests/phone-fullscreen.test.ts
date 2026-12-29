import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { scopedStyles } from './scoped-styles';
import { reachesDesktop } from '../scripts/desktop-cascade.mjs';

/**
 * The phone runs one FULL-SCREEN screen at a time.
 *
 * Before this, the library was Obsidian's left drawer at 84% of the width: the
 * manuscript sat dimmed behind it, the host's tab switcher and vault footer
 * stacked under the list, and a tap on a sheet opened the file BEHIND the
 * drawer — the reader tapped a row and nothing appeared to happen.
 *
 * Like tests/phone-navigation.test.ts these are source and cascade contracts:
 * Platform.isPhone is a host flag and the drawer does not exist in jsdom, so
 * what is pinned here is that the rules are scoped, keyed and ordered the way
 * the running app needs them. tests/desktop-untouched.test.ts holds the pixels.
 */

const root = path.resolve(__dirname, '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const expectScoped = scopedStyles(analyse(styles));
const librarySource = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const mainSource = readFileSync(path.join(root, 'src/main.ts'), 'utf8');

/* The cascade buckets by the RIGHTMOST compound selector with its classes
   sorted, so `.workspace-drawer.mod-left` is stored as `.mod-left.workspace-
   drawer`. Look the key up rather than spelling it, or a rename turns these
   into assertions about an empty list. */

/** Every declaration written for (bucket key, property), in cascade order. */
const entriesFor = (key: string, property: string): Array<{ selector: string; value: string }> =>
  analyse(styles).groups.get(`${key} {${property}}`)?.entries ?? [];

const selectorsFor = (key: string, property: string): string[] =>
  entriesFor(key, property).map((entry) => entry.selector);

describe('the phone library is the whole screen', () => {
  it('reserves one top inset when floating navigation is off', () => {
    const rule = styles.split('/* In classic non-floating mode')[1]!.split('}')[0]!;
    expect(rule).toContain('body.is-phone.manuscript-light:not(.is-floating-nav,.has-native-chrome');
    expect(rule).toContain('.ms-writing-leaf > .view-header');
    expect(rule).toContain('margin-top: max(var(--view-header-top-offset');
    expect(rule).toContain('env(safe-area-inset-top');
  });

  it('reserves the same first-line space with the iPhone toolbar shown or hidden', () => {
    const phone = 'body.is-phone.manuscript-light:not(.has-native-chrome,.is-android,.is-sidebar-web-view,.is-native-sheet)';
    const sheet = '.ms-writing-leaf.ms-sheet-editor[data-type="markdown"]';
    const view = phone + ' ' + sheet + ' > .view-content';
    expectScoped(view + ' .markdown-source-view.mod-cm6 > .cm-editor > .cm-scroller',
      'padding-top', 'calc(var(--ms-editor-lift, 48px) + 4px)');
    expectScoped(view, '--ms-sheet-hidden-fade', '6px');
    expectScoped(phone + ' .ms-writing-leaf.ms-sheet-editor.ms-nav-no-header[data-type="markdown"]',
      '--ms-editor-lift', '0px');
    const hidden = 'body.is-phone.manuscript-light.is-hidden-nav:not(.is-floating-nav,.auto-full-screen,.has-native-chrome,.is-android,.is-sidebar-web-view,.is-native-sheet)';
    expectScoped(hidden + ' ' + sheet + ' > .view-header', 'transform', 'translateY(calc(-1 * var(--hidden-nav-offset)))');
  });

  it('moves the single Material stripe with the iPhone header, leaving the fallback for a missing header', () => {
    const header = 'body.is-phone.manuscript-light:not(.has-native-chrome,.is-android,.is-sidebar-web-view,.is-native-sheet) ' +
      '.ms-writing-leaf.ms-sheet-editor.ms-material-sheet[data-type="markdown"] > .view-header';
    expectScoped(header + ' ~ .view-content::before', 'content', 'none');
    expectScoped(header + '::after', 'content', '""');
    expectScoped(header + '::after', 'display', 'block');
    expectScoped(header + '::after', 'top', 'auto');
  });

  it('hides the host bar for the active iPhone Library throughout native handoff', () => {
    const rule = styles.split('/* Obsidian 1.16 separated')[1]!.split('}')[0]!;
    expect(rule).toContain('body.is-phone .workspace-drawer.mod-left');
    expect(rule).toContain('.workspace-drawer-active-tab-container[data-ms-drawer~="ios"]');
    expect(rule).toContain('.workspace-drawer-tab-bar {');
    expect(rule).not.toMatch(/ms-classic-ios-bar|has-native-chrome|tab-menu|tab-options/);
    expect(librarySource).toMatch(/if \(iosPhoneInterface\(\)\) \{\s*this.contentEl.addClass\('ms-ios-library'\)/);
    expect(rule).toContain('display: none;');
    expectScoped('body.is-phone .workspace-drawer.mod-left .workspace-drawer-active-tab-container[data-ms-drawer~="ios"] .workspace-drawer-tab-bar', 'display', 'none');
  });

  it('keeps the host tab menu out of the phone settings shortcuts', () => {
    const shortcuts = librarySource.split('private showPhoneSettings(')[1]!.split('private renderPhoneListActions(')[0]!;
    expect(shortcuts.match(/menu\.addItem\(/g)).toHaveLength(5);
    expect(shortcuts).not.toMatch(/workspace-drawer-tab-menu|Sidebar options|侧栏选项|['"]Close['"]|['"]关闭['"]/);
  });
  it('takes the drawer to full width from a body class, never from :has()', () => {
    /* Obsidian MEASURES the drawer to decide how far to push the manuscript.
       A width that arrives a frame late — which is what a :has() on the leaf's
       own content does — is measured at the old 84%, and the push and the
       drawer disagree for the rest of the session. */
    const width = entriesFor('.mod-left.workspace-drawer', 'width')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    /* Every phone rule that touches this width must agree on 100% and may exclude an active native tab
       without waiting for a positive match on a mounted Library. Counting them was a proxy for that and stopped
       being one when the blank-Project repair added its own pin — a second
       rule saying exactly the same thing, from a second body class. */
    expect(width.length).toBeGreaterThan(0);
    for (const entry of width) {
      expect(entry.value).toBe('100%');
      expect(entry.selector).not.toContain(':has(');
      if (entry.selector.includes('manuscript-studio-library-mounted')) {
        expect(entry.selector).toContain(':where(:not([data-ms-drawer~="foreign"]))');
      }
    }
    expect(width.map((entry) => entry.selector).join('\n'))
      .toContain('body.is-phone.manuscript-studio-library-mounted');

    // The class is on the body before the leaf is ever revealed, and comes off
    // with the view — a stale one would widen the file explorer's drawer.
    expect(librarySource).toMatch(
      /async onOpen\(\)[\s\S]*?this\.owner\.body\.addClass\('manuscript-studio-library-mounted'\)[\s\S]*?await this\.refresh\(\)/,
    );
    expect(librarySource).toMatch(
      /async onClose\(\)[\s\S]*?this\.owner\.body\.removeClass\('manuscript-studio-library-mounted'\)/,
    );
  });

  it('drops the dimming film and lets the surface own the notch and home indicator', () => {
    /* Two phone rules speak to the dimming film, and they say opposite things
       on purpose: the LEFT drawer is the whole screen, so there is nothing
       behind it to dim; the Inspector sheet rises over a manuscript that is
       still there, and iOS dims that. */
    const backdrop = selectorsFor('.workspace-drawer-backdrop', 'display')
      .filter((selector) => /\.is-phone\b/.test(selector));
    expect(backdrop).toHaveLength(2);
    expect(backdrop[0]).toContain('manuscript-studio-library-mounted');
    expect(backdrop[0]).toContain('.workspace:where([data-ms-drawer~="visible"])');
    expect(backdrop[1]).toContain('.workspace[data-ms-drawer~="dashboard"]');

    /* The drawer's own inset bands are what made our surface read as a panel
       sitting inside something else: the CONTENT clears the insets instead. */
    const inner = entriesFor('.workspace-drawer-inner', 'padding-top')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(inner.at(-1)?.value).toBe('0');
    const content = entriesFor('.manuscript-studio-library', 'padding-top')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(content.at(-1)?.value).toContain('var(--safe-area-inset-top');
  });

  it('hides only the host chrome that names the screen you are already on', () => {
    /* These two must NOT fire for a file explorer sharing the same drawer, so
       unlike the width they stay guarded on the drawer's ACTIVE tab. Stripping
       the vault footer off someone else's pane is not ours to do. */
    for (const [key, property] of [
      ['.workspace-drawer-tab-options', 'display'],
      ['.workspace-drawer-header-left', 'display'],
    ] as const) {
      const phone = selectorsFor(key, property).filter((selector) => /\.is-phone\b/.test(selector));
      expect(phone).toHaveLength(1);
      expect(phone[0]).toContain('.workspace-drawer.mod-left[data-ms-drawer~="library"]');
    }
    // Settings survives the footer it used to live in.
    expect(selectorsFor('.workspace-drawer-header', 'position'))
      .not.toHaveLength(0);
  });

  it('leaves every one of these rules unreachable from a desktop window', () => {
    const ours = analyse(styles).groups.values();
    const leaked: string[] = [];
    for (const bucket of ours) {
      for (const entry of bucket.entries) {
        if (!/manuscript-studio-library-mounted|workspace-drawer-active-tab-container|data-ms-drawer/.test(entry.selector)) continue;
        if (reachesDesktop(entry)) leaked.push(`${entry.selector} {${bucket.property}}`);
      }
    }
    expect(leaked).toEqual([]);
  });
});

describe('the phone pushes to the manuscript and can always come back', () => {
  it('collapses the drawer on the ROW TAP, not inside openFile', () => {
    /* Entering a Project, restoring from the trash and duplicating a sheet all
       open a file and all mean "stay in the library, on the sheets screen".
       Collapsing inside openFile fought the reveal that follows those, and left
       the screen blank: drawer hidden, manuscript pushed a full width off. */
    expect(librarySource).toMatch(
      /private openVisibleDocument\(file: TFile, reveal = true\): void \{[\s\S]{0,500}?this\.plugin\.showManuscriptOnPhone\(\);[\s\S]{0,450}?this\.plugin\.openFile\(file, \{ query, scope \}\) : this\.plugin\.openFile\(file\)/,
    );
    /* And again once the open settles: the reveal chain inside openFile can
       re-open the drawer behind us, and Obsidian's close animation then
       finishes into that — `collapsed` false, the drawer element display:none,
       the manuscript pushed a full screen width off. A black screen with the
       reader's document off-stage. */
    expect(librarySource).toContain('ticket === this.plugin.phoneNavigationEpoch) this.plugin.showManuscriptOnPhone()');
    const collapseFn = mainSource.slice(
      mainSource.indexOf('  showManuscriptOnPhone()'),
      mainSource.indexOf('  async openFileIn('),
    );
    expect(collapseFn).toContain('requestAnimationFrame');
    const openFile = mainSource.slice(
      mainSource.indexOf('  async openFile(file: TFile,'),
      mainSource.indexOf('  showManuscriptOnPhone()'),
    );
    expect(openFile).toContain('await leaf.openFile(file)');
    expect(openFile).not.toContain('showManuscriptOnPhone');

    const collapse = mainSource.slice(
      mainSource.indexOf('  showManuscriptOnPhone()'),
      mainSource.indexOf('  async openFileIn('),
    );
    expect(collapse).toContain('if (!Platform.isPhone) return;');
    expect(collapse).toContain("typeof leftSplit.collapse !== 'function'");
  });

  it('gives the Project screen back the control that leaves it', () => {
    /* 1.3.7 hid the whole library toolbar to be rid of an orphaned "+" above
       the Notes title. Close Project lives in that toolbar, so entering a
       Project on a phone became a one-way door. */
    const display = entriesFor('.ms-library-toolbar', 'display')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(display.map((entry) => entry.value)).toEqual(['none', 'flex']);
    expect(display.at(-1)?.selector).toContain('.ms-library-shell.is-project');

    /* The desktop's own 48px toolbar contract must stay the winner of the
       properties it owns — this rule re-declares none of them. */
    const projectRule = display.at(-1)?.selector ?? '';
    for (const property of ['height', 'min-height', 'padding', 'border-bottom']) {
      expect(selectorsFor('.ms-library-toolbar', property)).not.toContain(projectRule);
    }
  });

  it('stops the sheets header collapsing onto the first row', () => {
    /* `flex: 0 1 auto` against a list that overflows shrank the 56px header box
       to 13px, and the back disc and title printed on top of row one. */
    const flex = entriesFor('.ms-section-heading', 'flex');
    expect(flex.at(-1)?.value).toBe('0 0 auto');
    expect(flex.at(-1)?.selector).toContain('body.is-phone');
  });
});

describe('the phone gives feedback, not state', () => {
  it('drops the selected paint and flashes the press instead', () => {
    /* a phone row is a door — the tap opens the next screen, so a selected
       state describes somewhere the reader has already left, and a grey one
       left behind on the way back is worse. */
    const selected = entriesFor('.is-active.ms-group-row', 'background')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.every((entry) => !/blue|selection/.test(entry.value))).toBe(true);

    /* The flash must be written AFTER the hover resets: a finger sets :hover as
       well as :active, so a reset that lands later erases the one piece of
       feedback a tap is supposed to give. */
    const row = 'body.is-phone.manuscript-studio-library-mounted .manuscript-studio-library .ms-library-shell :is(.ms-groups > nav .ms-group-row, button.ms-search-group).ms-phone-pressed';
    const hover = expectScoped('body.is-phone .manuscript-studio-library :is(.ms-group-row, .ms-notes-project-row, .ms-sheet-row):hover', 'background', 'transparent');
    const press = expectScoped(row, 'background', 'var(--ms-row-pressed, #c9c9ce)');
    expectScoped(row, 'transition', 'none');
    expect(press.order).toBeGreaterThan(hover.order);
  });

  it('turns hover off for everything a phone screen actually shows', () => {
    for (const selector of [
      ':is(.ms-group-row, .ms-notes-project-row, .ms-sheet-row):hover',
      ':is(button.ms-group-main, button.ms-sheet-main, button.ms-home-entry):hover',
      ':is(.ms-icon-button, .clickable-icon):hover',
      ':is(.ms-color-swatch, .ms-icon-choice):hover',
    ]) {
      const at = styles.indexOf(selector);
      expect(at, selector).toBeGreaterThan(-1);
      // Every one of them is phone-scoped: hover still works with a mouse.
      expect(styles.slice(Math.max(0, at - 200), at)).toContain('body.is-phone');
    }
  });

  it('leaves the editor with back, Find and the Inspector — and nothing on top of them', () => {
    /* Measured before the cut: the word pill floated at (313,66) 73×30 directly
       over Find at (315,68) and Focus mode at (359,68). */
    expectScoped('body.is-phone .ms-writing-leaf .ms-writing-tracker', 'display', 'none');
    expectScoped('body.is-phone .ms-writing-leaf .ms-writing-goal-indicator', 'display', 'none');
    expectScoped('body.is-phone .ms-writing-leaf .view-actions > .ms-hide-interface-toggle', 'display', 'none');
    // The Inspector comes back off the bench 1.3.8 put it on.
    const toggle = entriesFor('.ms-dashboard-toggle', 'display')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(toggle.at(-1)?.value).toBe('inline-flex');
  });

  it('raises the Inspector as a sheet without sliding the manuscript out from under it', () => {
    /* Obsidian pushes the page sideways by whatever the drawer MEASURES, so the
       sheet is a zero-width drawer with a fixed inner. Both of the numbers that
       make that work were found by asking the browser, not by reading CSS:
       `min-width: 300px` kept the used width at 300, and `contain: content`
       made the drawer the containing block for the fixed sheet. */
    expectScoped('body.is-phone .workspace-drawer.mod-right[data-ms-drawer~="dashboard"]', 'width', '0');
    expectScoped('body.is-phone .workspace-drawer.mod-right[data-ms-drawer~="dashboard"]', 'min-width', '0');
    expectScoped('body.is-phone .workspace-drawer.mod-right[data-ms-drawer~="dashboard"]', 'contain', 'none');

    const inner = entriesFor('.workspace-drawer-inner', 'position')
      .filter((entry) => /mod-right/.test(entry.selector));
    expect(inner.at(-1)?.value).toBe('fixed');
  });
});

describe('the phone pushes and pops between screens', () => {
  it('derives the direction from depth, so a re-render in place does not slide', () => {
    /* Ten places set `mobilePane`; asking each to remember "this is a push"
       is how one of them ends up sliding backwards. Depth answers it once:
       Library 0 → its sheets 1 → a Project's structure 1 → its sheets 2. */
    const fn = librarySource.slice(
      librarySource.indexOf('private phoneTransitionDirection()'),
      librarySource.indexOf('private setStructureCollapsed('),
    );
    expect(fn).toContain("projectMode.isActive() ? 1 : 0");
    expect(fn).toContain('showsPhoneSheets() ? 1 : 0');
    expect(fn).toContain('previous === depth) return null');
    // A screen nobody is looking at must not spend its animation off-stage.
    expect(fn).toContain('leftSplit.collapsed) return null');
  });

  it('animates the element itself rather than trusting the cascade', () => {
    /* Two CSS routes failed on a pane that rebuilds its children: a class-driven
       @keyframes reported a computed animation-name with an EMPTY
       getAnimations(), and an inline transition arrived already at its end
       value. The Web Animations API is the one that measures. */
    const fn = librarySource.slice(
      librarySource.indexOf('private runPhoneTransition('),
      librarySource.indexOf('private phoneTransitionDirection()'),
    );
    expect(fn).toContain('screen.animate(');
    expect(fn).toContain("layer.animate([outgoing(1 - travel), outgoing(1)]");
    expect(fn).toContain('prefers-reduced-motion: reduce');
    // Press feedback stays on the outgoing layer without stalling navigation.
    expect(fn).not.toContain('delay:');
    expect(fn).not.toContain("fill: 'backwards'");
    expect(fn).not.toContain("fill: 'forwards'");
  });

  it('leaves the bottom bar out of the slide', () => {
    // The bar belongs to the frame, not to the screen moving inside it.
    const entries = entriesFor('.ms-phone-bottom-bar', 'translate')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(entries.at(-1)?.value).toBe('none');
  });
});

describe('the phone stays out of the desktop, and out of its own way', () => {
  it('badges the Inbox on both surfaces, and gives the badge a margin on each', () => {
    /* The badge shipped phone-only after it appended itself to the DESKTOP row
       where no stylesheet gave it a margin and the label read "Inbox14". The
       desktop shows that count in the reference too — it badges its macOS
       sidebar as well — so the phone guard was never the fix; the margin was. Both are
       pinned here: the renderer must not re-acquire a phone guard, and the
       desktop must keep a rule that pushes the count off the label. */
    const badge = librarySource.slice(
      librarySource.indexOf('const inboxPath ='),
      librarySource.indexOf("cls: 'ms-group-count'") + 60,
    );
    expect(badge).toContain('ms-group-count');
    expect(badge).not.toContain('isPhoneLayout');
    const guard = librarySource.slice(0, librarySource.indexOf('const inboxPath ='));
    expect(guard.slice(-260)).not.toContain('if (this.isPhoneLayout())');
    /* The desktop rule is the one WITHOUT a phone qualifier, and it has to
       survive the desktop cascade — reachesDesktop is the honest test. */
    const desktop = entriesFor('.ms-group-count', 'margin-left')
      // reachesDesktop takes the entry, not its selector — it reads the media
      // context too. Passing the string silently half-worked until the gate
      // learned to read negations.
      .filter((entry) => reachesDesktop(entry));
    expect(desktop.at(-1)?.value).toBe('auto');
    const phone = entriesFor('.ms-group-count', 'margin-right')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(phone.at(-1)?.value).toBe('4px');
  });

  it('yields on a time budget rather than once per batch', () => {
    /* Measured on a 406-file vault: 34 batches x setTimeout(0) was ~136ms of a
       164ms listing, and that listing runs on every navigation — the quarter
       second between tapping a row and seeing anything. The yield exists so a
       COLD cache cannot freeze the UI, which a time budget still gives it.
       164ms -> 8ms, tap-to-paint 247ms -> 77ms. */
    for (const file of ['src/notes/notes-repository.ts', 'src/repository.ts']) {
      const source = readFileSync(path.join(root, file), 'utf8');
      expect(source, file).toMatch(/this\.(?:noteCache|previews)\.list\(files,/);
    }
    const shared = readFileSync(path.join(root, 'src/sheet-read-cache.ts'), 'utf8');
    expect(shared).toContain('let lastYield = performance.now();');
    expect(shared).toContain('performance.now() - lastYield >= 8');
    expect(shared).toContain('lastYield = performance.now();');
  });

  it('gives every trailing mark in a card the same column', () => {
    /* Rows carrying a hidden row-menu ended their label button 24px short of
       the ones that do not, so the "›" drawn inside that button stepped in and
       out down the card. Both marks anchor to the ROW now. */
    const caret = entriesFor('.ms-group-main::after', 'position')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(caret.at(-1)?.value).toBe('absolute');
    const disclosure = entriesFor('.ms-group-disclosure', 'right')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(disclosure.at(-1)?.value).toBe('0');
  });
  it('leaves nothing painted behind the section heading in any state', () => {
    /* This grey plate was reported repeatedly. Every probe forced `:hover` on
       the chevron or on the heading and read THAT element — transparent every
       time, and useless every time, because the painter is a third element and
       the state is on its PARENT: a desktop scrim on `.ms-structure-heading-
       actions`, keyed on the heading's `:hover`. iOS holds `:hover` on the last
       thing a finger touched, so a reveal-on-pointer became a plate that stays
       until the next tap. Pin the LAST writer for the phone, since that is what
       the cascade actually paints. */
    const scrim = entriesFor('.ms-structure-heading-actions', 'background')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(scrim.length).toBeGreaterThan(0);
    expect(scrim.at(-1)?.value).toContain('none');
    /* …and the desktop keeps the scrim it was written for. */
    const desktop = entriesFor('.ms-structure-heading-actions', 'background')
      .filter((entry) => entry.selector.includes(':hover') && !/\.is-phone\b/.test(entry.selector));
    expect(desktop.length).toBeGreaterThan(0);
  });

  it('sets the list one step below the nominal iOS sizes', () => {
    const row = entriesFor('.ms-group-main', 'font-size')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(row.at(-1)?.value).toBe('14px');
    /* The heading carries its type on the container AND on its own bare span;
       styling only the container left a desktop-sized word inside a phone-sized
       box, so both buckets are pinned. */
    for (const key of ['.ms-structure-heading', '.ms-structure-heading span:not(.ms-structure-heading-actions)']) {
      const heading = entriesFor(key, 'font-size')
        .filter((entry) => /\.is-phone\b/.test(entry.selector));
      expect(heading.at(-1)?.value, key).toBe('17px');
    }
    const title = entriesFor('.ms-phone-screen-title', 'font-size')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(title.at(-1)?.value).toBe('26px');
  });

  it('keeps the inactive and focused phone search hints consistent', () => {
    for (const key of ['.ms-phone-bar-search', '.ms-phone-bar-search-input']) {
      expect(entriesFor(key, 'font-size').at(-1)?.value).toBe('16px');
      expect(entriesFor(key, 'font-weight').at(-1)?.value).toBe('400');
    }
    expect(entriesFor('.ms-phone-bar-search', 'color').at(-1)?.value)
      .toBe(entriesFor('.ms-phone-bar-search-input::placeholder', 'color').at(-1)?.value);
  });

  it('sets the search pill against its leading edge', () => {
    /* The reference's search bar is left-aligned, its icon white.
       Centring the pair was our own idea, and it cost two points of optical correction
       to look right; the reference just puts them where a placeholder goes. */
    const justify = entriesFor('.ms-phone-bar-search', 'justify-content')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(justify.at(-1)?.value).toBe('flex-start');
    const icon = entriesFor('.ms-phone-bar-search-icon', 'color')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(icon.at(-1)?.value).toContain('--ms-phone-ink');
  });

  it('keeps the dock stationary and resumes a transition across settling renders', () => {
    const run = librarySource.slice(librarySource.indexOf('private runPhoneTransition'),
      librarySource.indexOf('private phoneTransitionDirection'));
    expect(run).toContain('.ms-phone-screen .ms-sheet-list, .ms-project-structure-column');
    expect(run).toContain('previous?.cancel()');
    expect(run).toContain('this.phoneScreenAnimation.currentTime = elapsed');
  });

  it('slides a list open and shut instead of cutting it', () => {
    /* Collapsing a list should slide. A section owns a content
       element, so it can be clipped and slid on its own; a group hides sibling
       rows, so the honest animation there is the list closing the gap. Both run
       on the phone only, and both stand down for reduced motion. */
    expect(librarySource).toContain('private animateSectionCollapse(');
    expect(librarySource).toContain('private animateGroupCollapse(');
    const motion = librarySource.slice(
      librarySource.indexOf('private phoneCollapseMotion'),
      librarySource.indexOf('private turnDisclosure'),
    );
    expect(motion).toContain('if (!this.isPhoneLayout()) return false;');
    expect(motion).toContain('prefers-reduced-motion: reduce');
    /* `cancel()` QUEUES its event, so a second tap landing the previous tap's
       class was an expand that stayed collapsed. Identity is the guard. */
    expect(librarySource).toContain('if (this.phoneCollapseAnimation !== animation) return;');
  });
  it('gives every list chevron the same size, and lets colour carry the rest', () => {
    /* The reference's list arrows are one weight and size, only the colour varies.
       1.3.16 moved two variables where the reference moves one. They are the
       same glyph, so one size also gives them one stroke weight. */
    const caret = entriesFor('.ms-group-main::after', 'width')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    const disclosure = entriesFor('.ms-group-disclosure svg', 'width')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    const section = entriesFor('.ms-structure-section-toggle svg', 'width')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(caret.at(-1)?.value).toBe('17px');
    expect(disclosure.at(-1)?.value).toBe('17px');
    expect(section.at(-1)?.value).toBe('17px');
  });

  it('creates in the Inbox unless a real group is on screen', () => {
    /* Creating from the library page defaults to Inbox; creating inside
       的 group 里建则建在 group 内." Two things were wrong. `isWithinPath` is
       INCLUSIVE, so "the Notes root is selected" — the state All, Favorites and
       a cold start all leave behind — counted as a group and the sheet landed
       loose in the root. And the Library screen asked the resolver at all,
       when `selectedGroupPath` there is only whatever the last screen left. */
    const resolver = librarySource.slice(
      librarySource.indexOf('private noteCreationFolder()'),
      librarySource.indexOf('private notesLibraryRootFor'),
    );
    expect(resolver).toContain("selected !== joinPath(root)");
    expect(resolver).toContain('trashPath');
    expect(librarySource).toContain('private notesInboxFolder()');
    /* The Library screen's own disc names the Inbox rather than asking. The
       Project screen's disc keeps its own destination and is not this one, so
       anchor on the Library branch's bottom bar. */
    const libraryBar = librarySource.slice(
      librarySource.indexOf("const addGroup = this.iconButton('f7-folder-plus'"),
      librarySource.indexOf('onSearch: () => this.openPhoneSearch(root)'),
    );
    expect(libraryBar).toContain('this.notesInboxFolder()');
    expect(libraryBar).not.toContain('this.noteCreationFolder()');
  });

  it('carries the rows with the card it is folding', () => {
    /* Clipping alone left every row BELOW the fold at its old y for the whole
       260ms and then jumped it when the class landed. Rows cannot fold by
       height — `min-height` is !important on both the row and the phone card,
       and an author !important outranks a WAAPI animation — so the leaving
       rows fade and the staying rows translate by what the card loses. */
    const helper = librarySource.slice(
      librarySource.indexOf('private animateGroupCollapse('),
      librarySource.indexOf('private phoneTransitionDirection'),
    );
    expect(helper).toContain('const shift = after - before;');
    expect(helper).toContain("[{ opacity: 1 }, { opacity: 0 }]");
    expect(helper).toContain("translate: `0 ${shift}px`");
  });

  it('rises and falls the Inspector sheet on the element the phone draws', () => {
    /* Obsidian's expand tween moves the drawer by its own offsetWidth and the
       phone pins that width to 0, so the host animation moved the sheet
       nowhere. The fixed inner is the sheet. Down is 200ms because the host
       hides the drawer at exactly 200. */
    const slide = mainSource.slice(
      mainSource.indexOf('private slidePhoneInspector'),
      mainSource.indexOf('async toggleDashboard'),
    );
    expect(slide.match(/phoneDashboardInner\(this\.mainDocument\)/g)).toHaveLength(2);
    expect(slide).toContain("direction === 'up' ? 190 : 200");
    /* …and the drawer must not hold a transform, or its fixed child gets a new
       containing block and resolves off-screen for those 200ms. */
    const guard = entriesFor('.mod-right.workspace-drawer', 'transform')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(guard.at(-1)?.value).toBe('none');
  });
  it('shares archive visibility with the Projects menu, never the Add menu', () => {
    const start = librarySource.indexOf("const addGroup = this.iconButton('f7-folder-plus'");
    expect(start).toBeGreaterThan(0);
    const add = librarySource.slice(start,librarySource.indexOf('const create =',start));
    expect(add).toContain('this.showAddMenu(event.currentTarget as HTMLElement)');
    expect(add).not.toContain('setArchiveVisibilityFromUi(');
    const projects=librarySource.slice(librarySource.indexOf("projectsHeading.createSpan"),librarySource.indexOf("this.appendStructureSectionToggle(projectActions"));
    expect(projects).toContain('Show archived projects');
    expect(projects).toContain('setArchiveVisibilityFromUi(!this.plugin.settings.showArchivedProjects)');
    expect(librarySource).toContain('archivedProjects.length > 0 && this.plugin.settings.showArchivedProjects');
  });
  it('collapses the Archive the way every other disclosure collapses', () => {
    /* It was the last one rebuilding the whole navigator to open: its rows were
       rendered CONDITIONALLY and the row carried no `data-group-path`, so the
       helper that hides rows did not own them. Marked like every other group,
       it goes through the same helper — same slide, same quarter turn. */
    const archiveStart = librarySource.indexOf("cls: 'ms-group-row ms-project-archive-row'");
    const archive = librarySource.slice(
      archiveStart,
      librarySource.indexOf("for (const project of archivedProjects)", archiveStart),
    );
    expect(archive).toContain("'data-group-path': archivePath");
    expect(archive).toContain("'data-has-children': 'true'");
    expect(archive).toContain('this.animateGroupCollapse(projectsContent, nav, disclosure, archivePath');
    expect(archive).not.toContain('void this.refresh()');
    /* …and the archived rows render whether or not the section is open, or
       there is nothing for the helper to hide. */
    const rows = librarySource.slice(
      librarySource.indexOf('for (const project of archivedProjects)'),
      librarySource.indexOf('for (const project of archivedProjects)') + 400,
    );
    expect(rows).toContain("archivedRow.setAttribute('data-group-path', project.rootPath)");
  });
});

it('pins phone captions only within their own subgroup under the title bar', () => {
  const phone = entriesFor('.ms-sheet-group-heading','position').filter(entry=>entry.selector.includes('body.is-phone'));
  expect(phone.map(entry=>entry.value)).toEqual(['sticky']);
  expect(phone[0]!.selector).toContain('.ms-phone-sheet-group > .ms-sheet-group-heading');
  expectScoped(phone[0]!.selector, 'top', 'calc(0px - var(--ms-phone-list-top, 0px))');
  expectScoped(phone[0]!.selector, 'background', 'var(--ms-phone-surface, var(--background-primary))');
  expect(librarySource).not.toContain('ms-phone-bar-lead');
  expect(librarySource.match(/this\.renderPhoneListActions\(/g)).toHaveLength(2);
});
