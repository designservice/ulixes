import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyse, compareSpecificity, winningDeclaration, winningValue } from '../scripts/css-cascade.mjs';
import { componentSelector, expectWinner, scopedStyles } from './scoped-styles';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const cascade = analyse(styles);
const expectScoped = scopedStyles(cascade);

const dashboardSource = readFileSync(path.join(root, 'src/views/dashboard-view.ts'), 'utf8');
const mainSource = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const finalInspector = styles.slice(
  styles.indexOf('0.7.22 — definitive Ulysses Inspector geometry'),
);

describe('Ulysses Inspector and toolbar contract', () => {
  it('keeps one five-item Inspector ribbon on desktop', () => {
    expect(finalInspector).toContain('grid-template-columns: repeat(5, minmax(32px, 1fr))');
    expect(dashboardSource).toContain("cls: 'ms-dashboard-toolbar'");
    expect(dashboardSource.indexOf("cls: 'ms-dashboard-toolbar'")).toBeLessThan(
      dashboardSource.indexOf("cls: 'ms-dashboard-tabs'"),
    );
  });

  it('gives direct and action headings the same first-row geometry', () => {
    // The contract is a geometry the browser resolves to, not a rule that happens
    // to be written somewhere in the file: assert the winning declaration for the
    // plain <h3> heading and for the action heading that carries a trailing control.
    const headingKeys = ['.ms-dashboard-section h3', '.ms-dashboard-section-heading'];
    for (const key of headingKeys) {
      expect(winningValue(styles, key, 'height')).toBe('18px');
      expect(winningValue(styles, key, 'min-height')).toBe('20px');
      expect(winningValue(styles, key, 'max-height')).toBe('18px');
      expect(winningValue(styles, key, 'line-height')).toBe('20px');
      expect(winningValue(styles, key, 'padding')).toBe('0');
      // This group mixes the `margin` shorthand with the `margin-bottom` longhand.
      // Both declarations have normal priority. Check that the shorthand
      // outranks the earlier bottom gap for each type of heading.
      const margin = winningDeclaration(styles, key, 'margin');
      expect(margin?.value).toBe('0 0 8px');
      expect(margin).toMatchObject({
        selector: key === '.ms-dashboard-section h3'
          ? 'body.manuscript-light .ms-dashboard-panel .ms-dashboard-section > h3'
          : 'body.manuscript-light .ms-dashboard-panel .ms-dashboard-section-heading',
        important: false, context: [],
      });
      expect(winningDeclaration(styles, key, 'margin-bottom')?.important).toBe(false);
      const bottom = winningDeclaration(styles, key, 'margin-bottom');
      expect(compareSpecificity(margin?.specificity, bottom?.specificity)).toBeGreaterThan(0);
    }
    // "the same first-row geometry" is the actual claim: both keys land on one value.
    for (const property of ['height', 'min-height', 'max-height', 'line-height', 'margin', 'padding']) {
      expect(winningValue(styles, headingKeys[0], property)).toBe(
        winningValue(styles, headingKeys[1], property),
      );
    }
    // The first section opens the panel on a 12px top pad. The same group also
    // carries a normal-priority padding shorthand. Specificity decides which wins.
    // the :first-child rule outranks it and the 12px is what a first section gets.
    const firstChildPad = winningDeclaration(styles, '.ms-dashboard-section', 'padding-top');
    expect(firstChildPad?.value).toBe('12px');
    expect(firstChildPad).toMatchObject({
      selector: 'body.manuscript-light .ms-dashboard-panel > .ms-dashboard-section:first-child',
      context: [], important: false,
    });
    expect(firstChildPad?.selector).toContain(':first-child');
    const sectionPadding = winningDeclaration(styles, '.ms-dashboard-section', 'padding');
    expect(sectionPadding).toMatchObject({ value: '10px 0 9px', selector: 'body.manuscript-light .ms-dashboard-panel > section.ms-dashboard-section', context: [], important: false });
    expect(
      compareSpecificity(firstChildPad?.specificity, sectionPadding?.specificity),
    ).toBeGreaterThan(0);
  });

  it('aligns Created and Modified with one fixed label column', () => {
    expect(finalInspector).toMatch(
      /\.ms-dashboard-dates \.ms-dashboard-metric\s*\{[^}]*grid-template-columns:\s*62px minmax\(0, 1fr\);/s,
    );
    // The fixed-width fallback above is superseded in the mounted Inspector.
    expect(winningDeclaration(cascade, '.ms-dashboard-metric', 'grid-template-columns')).toMatchObject({
      selector: 'body.manuscript-light .ms-dashboard-panel .ms-dashboard-metric',
      value: 'minmax(0, 1fr) auto', important: false, context: [],
    });
    expect(finalInspector).toMatch(
      /\.ms-dashboard-dates \.ms-dashboard-metric > :first-child\s*\{[^}]*justify-self:\s*start;[^}]*text-align:\s*left/s,
    );
  });

  it('keeps outline rows ordinary-click targets', () => {
    expect(dashboardSource).toContain("jump.addEventListener('click'");
    expect(dashboardSource).toContain('revealWritingHeading(source, heading.line)');
    expect(mainSource).toContain("getLeavesOfType('markdown')");
    expect(mainSource).toContain("leaf.view.file?.path === file.path");
    expect(mainSource).toContain("leaf.view.containerEl.hasClass('ms-writing-leaf')");
    expect(mainSource).toContain('window.requestAnimationFrame(() => reveal(remainingFrames - 1))');
    expect(finalInspector).toMatch(
      /button\.ms-dashboard-outline-jump\s*\{[^}]*display:\s*block;[^}]*width:\s*100%/s,
    );
  });

  it('uses compact independent notes and a thumbnail attachment strip', () => {
    expect(dashboardSource).toContain("this.snapshot.notes.forEach((note, index)");
    expect(finalInspector).toMatch(
      /\.ms-dashboard-notes-list \.ms-dashboard-source-note\s*\{[^}]*border-bottom:/s,
    );
    expect(finalInspector).toMatch(
      /\.ms-dashboard-panel \.ms-dashboard-attachments\s*\{[^}]*grid-template-columns:\s*repeat\(3,/s,
    );
    expect(finalInspector).toMatch(
      /\.ms-dashboard-panel \.ms-dashboard-attachment-copy\s*\{[^}]*display:\s*none/s,
    );
  });

  it('renders aligned outline controls and untruncated note blocks', () => {
    expect(dashboardSource).toContain("cls: 'ms-dashboard-outline-bullet'");
    expect(dashboardSource).toContain("cls: 'ms-dashboard-outline-label'");
    // Outline rows are a two-column grid: a bullet gutter and the label.
    const jumpDisplay = winningDeclaration(styles, '.ms-dashboard-outline-jump', 'display');
    expect(jumpDisplay?.value).toBe('grid');
    expect(jumpDisplay).toMatchObject({
      selector: 'body.manuscript-light .ms-dashboard-panel button.ms-dashboard-outline-jump',
      context: [], important: false,
    });
    const jumpColumns = winningDeclaration(styles, '.ms-dashboard-outline-jump', 'grid-template-columns');
    expect(jumpColumns?.value).toBe('8px minmax(0, 1fr)');
    expect(jumpColumns).toMatchObject({
      selector: 'body.manuscript-light .ms-dashboard-panel button.ms-dashboard-outline-jump',
      context: [], important: false,
    });
    // The bullet is a square dot sized to that gutter.
    expect(winningValue(styles, '.ms-dashboard-outline-bullet', 'width')).toBe('9px');
    expect(winningValue(styles, '.ms-dashboard-outline-bullet', 'height')).toBe('9px');
    // Mixed shorthand/longhand again: the group writes both `margin` and
    // `margin-top`. The more specific shorthand sets the offset to zero.
    // The layout grid handles the vertical alignment.
    const bulletMargin = winningDeclaration(styles, '.ms-dashboard-outline-bullet', 'margin');
    expect(bulletMargin?.value).toBe('0');
    expectWinner(bulletMargin, 'body.manuscript-light .ms-dashboard-outline-bullet', '0');
    expect(winningDeclaration(styles, '.ms-dashboard-outline-bullet', 'margin-top')?.important).toBe(false);
    const bulletOffset = winningDeclaration(cascade, '.ms-dashboard-outline-bullet', 'margin-top');
    expect(compareSpecificity(bulletMargin?.specificity, bulletOffset?.specificity)).toBeGreaterThan(0);
    // Notes are never clamped: no height cap, no hidden overflow, no line clamp.
    const note: Array<[string, string]> = [
      ['max-height', 'none'],
      ['overflow', 'visible'],
      ['white-space', 'pre-wrap'],
      ['-webkit-line-clamp', 'unset'],
    ];
    for (const [property, value] of note) {
      const decl = winningDeclaration(styles, '.ms-dashboard-source-note', property);
      expect(decl?.value).toBe(value);
      expect(decl).toMatchObject({ important: false, context: [] });
      expect(componentSelector(decl!.selector)).toBe(
        'body.manuscript-light .ms-dashboard-panel .ms-dashboard-notes-list > button.ms-dashboard-source-note',
      );
    }
    expectScoped('body.manuscript-light .ms-dashboard-panel .ms-dashboard-notes-list > .ms-dashboard-source-note', 'overflow', 'visible');
  });

  it('anchors Material to the 52px document bar and exports from its toolbar', () => {
    const finalPass = styles.slice(styles.lastIndexOf('0.7.28 — export and Inspector alignment pass'));
    expect(finalPass).toMatch(
      /\.ms-writing-leaf\.ms-material-sheet::before\s*\{[^}]*display:\s*none;/s,
    );
    expectScoped('body.manuscript-light .ms-writing-leaf.ms-material-sheet::before', 'display', 'none');
    expect(finalPass).toMatch(
      /\.ms-writing-leaf\.ms-material-sheet \.view-header::after\s*\{[^}]*bottom:\s*-5px;[^}]*height:\s*5px/s,
    );
    expect(mainSource).toContain('ms-sheet-export-toggle ms-sheet-share-toggle');
    expect(mainSource).toContain("setIcon(exportToggle, 'f7-square-arrow-up')");
    expect(mainSource).toContain('void this.exportWritingFile(current)');
  });

  it('owns one shared document bar with Ulysses actions', () => {
    expect(finalInspector).toMatch(
      /\.ms-writing-leaf \.view-header\s*\{[^}]*height:\s*var\(--ms-ulysses-toolbar-height\);/s,
    );
    expect(winningDeclaration(cascade, '.view-header', 'height')).toMatchObject({
      selector: 'body:not(.is-mobile).manuscript-light .ms-writing-leaf .view-header',
      value: 'var(--ms-ulysses-toolbar-height)', important: false, context: [],
    });
    expect(finalInspector).toMatch(
      /\.ms-writing-leaf \.view-header-title-container\s*\{[^}]*display:\s*none;/s,
    );
    expect(winningDeclaration(cascade, '.view-header-title-container', 'display')).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf .view-header-title-container',
      value: 'none', important: false, context: [],
    });
    expect(finalInspector).toContain('.ms-sheet-share-toggle');
    expect(finalInspector).toContain('.ms-sheet-find-toggle');
    expect(finalInspector).toContain('.ms-dashboard-toggle');
  });

  it('locks host-theme-sensitive geometry at the physical stylesheet end', () => {
    // One Inspector ribbon: the winning grid is the var-driven one whose fallback
    // is five, and the view supplies the real tab count.
    expect(winningValue(styles, '.ms-dashboard-tabs', 'grid-template-columns')).toBe(
      'repeat(var(--ms-inspector-tab-count, 5), minmax(0, 1fr))',
    );
    expect(dashboardSource).toContain('--ms-inspector-tab-count:${tabs.length}');
    // Created and Modified resolve to one shared metric grid.
    const metric = winningDeclaration(styles, '.ms-dashboard-metric', 'grid-template-columns');
    expect(metric?.value).toBe('minmax(0, 1fr) auto');
    expect(metric).toMatchObject({
      selector: 'body.manuscript-light .ms-dashboard-panel .ms-dashboard-metric',
      context: [], important: false,
    });
    // One shared document bar, and the min-height that keeps the var-based
    // max-height from shrinking it.
    const headerHeight = winningDeclaration(styles, '.view-header', 'height');
    expect(headerHeight?.value).toBe('var(--ms-ulysses-toolbar-height)');
    expect(headerHeight).toMatchObject({
      selector: 'body:not(.is-mobile).manuscript-light .ms-writing-leaf .view-header',
      context: [], important: false,
    });
    expect(headerHeight?.selector).toContain('.ms-writing-leaf');
    expect(winningValue(styles, '.view-header', 'min-height')).toBe('var(--ms-ulysses-toolbar-height)');
    expect(styles.trimEnd().endsWith('}')).toBe(true);
    expect(styles.indexOf('0.7.22 — release cascade lock')).toBeGreaterThan(
      styles.indexOf('0.7.22 — Ulysses-native materials'),
    );
  });
});
