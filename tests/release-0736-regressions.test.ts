import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyse, winningDeclaration } from '../scripts/css-cascade.mjs';
import { scopedStyles } from './scoped-styles';
import { desktopWinners } from '../scripts/desktop-cascade.mjs';

const styles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const expectScoped = scopedStyles(analyse(styles));
const finalStyles = styles.slice(styles.lastIndexOf('0.7.36 — stable source controls and semantic Inspector dots'));
const appearance = readFileSync(
  new URL('../src/modals/folder-appearance-modal.ts', import.meta.url),
  'utf8',
);
const library = readFileSync(new URL('../src/views/library-view.ts', import.meta.url), 'utf8');
const dashboard = readFileSync(new URL('../src/views/dashboard-view.ts', import.meta.url), 'utf8');

describe('0.7.36 source controls and Inspector semantics', () => {
  it('offers the exact built-in Project purple', () => {
    expect(appearance).toContain("englishLabel: 'Project purple', value: '#5b5ce2'");
  });

  it('uses one directionless library toggle glyph in both states', () => {
    expect(library).toContain("setIcon(button, 'f7-panel-left')");
    expect(library).not.toContain("collapsed ? 'panel-left-open' : 'panel-left-close'");
  });

  it('gives outline, links, and media semantic color dots', () => {
    expect(dashboard).toContain('--ms-outline-color:var(--h${headingLevel}-color,var(--ms-editor-accent))');
    expect(dashboard).toContain("cls: 'ms-dashboard-link-bullet'");
    expect(dashboard).toContain("cls: 'ms-dashboard-attachment-bullet'");
    expect(finalStyles).toContain('border-color: var(--ms-outline-color, var(--ms-editor-accent));');
    expect(finalStyles).toContain('border-color: var(--ms-editor-link, var(--text-muted))');
    expect(finalStyles).toContain('border-color: var(--ms-editor-strong, var(--ms-magenta))');
  });

  it('owns note height and cancels the doubled section-action translation', () => {
    expect(winningDeclaration(styles, '.ms-dashboard-source-note', 'height')).toMatchObject({
      selector: 'body.manuscript-light .ms-dashboard-panel .ms-dashboard-notes-list > .ms-dashboard-source-note',
      value: 'auto',
      important: false,
    });
    const desktop = desktopWinners(styles);
    expect(desktop.get('.ms-structure-heading-actions {translate}')).toBe('none');
    expectScoped('body:not(.is-mobile):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .ms-structure-heading-actions', 'translate', 'none');
    expect(desktop.get('.ms-structure-heading-actions {transform}')).toBe('translateY(-50%)');
  });
});
