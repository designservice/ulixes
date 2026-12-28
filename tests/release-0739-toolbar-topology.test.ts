import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { scopedStyles } from './scoped-styles';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dashboard = readFileSync(path.join(root, 'src/views/dashboard-view.ts'), 'utf8');
const library = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const expectScoped = scopedStyles(analyse(styles));
const release = styles.slice(styles.lastIndexOf('0.7.39 — authoritative toolbar topology lock'));

describe('0.7.39 Ulysses toolbar topology', () => {
  it('renders Inspector visibility chrome above, not inside, the tab ribbon', () => {
    expect(dashboard).toContain("cls: 'ms-dashboard-toolbar'");
    expect(dashboard).toContain("cls: 'clickable-icon ms-dashboard-close'");
    expect(dashboard).toContain("setIcon(close, 'f7-panel-right')");
    expect(dashboard.indexOf("cls: 'ms-dashboard-toolbar'")).toBeLessThan(
      dashboard.indexOf("cls: 'ms-dashboard-tabs'"),
    );
    expect(release).toMatch(/\.ms-dashboard-toolbar\s*\{[^}]*flex:\s*0 0 var\(--ms-ulysses-toolbar-height\)/s);
    expect(release).toMatch(/\.ms-dashboard-tabs\s*\{[^}]*flex:\s*0 0 44px/s);
  });

  it('uses a real source-pane toolbar and one project close control', () => {
    expect(library).toContain("toolbar.className = 'ms-library-toolbar'");
    expect(library).toContain("'odyssey-exit'");
    expect(library).toContain("closeProject.addClass('ms-project-close-corner')");
    expect(library).not.toContain("back.addClass('ms-project-back-button')");
    expect(release).toMatch(/\.ms-library-shell::before\s*\{[^}]*display:\s*none;/s);
    expectScoped('body:not(.is-mobile) .workspace-tabs.ms-library-tabs .manuscript-studio-library:not(.manuscript-studio-sheet-list) > .ms-library-shell::before', 'display', 'none');
    expect(release).toMatch(/\.ms-library-toolbar,[\s\S]*?\.ms-dashboard-toolbar\s*\{[^}]*-webkit-app-region:\s*drag/s);
  });

  it('shares one material between the history capsule and round desktop controls', () => {
    const rule = /body\.manuscript-light:not\(\.is-mobile\) :is\(([^{}]+)\)::before\s*\{([^{}]*--ms-toolbar-face[^{}]*)\}/u.exec(release);
    expect(release).toContain('--ms-toolbar-size: 28px;');
    // Full-size radial backgrounds and filters on the hit box used to
    // paint a second, wider disc underneath the small glass face.
    const toolbarRules = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
      .filter(([, selector]) => /ms-sheet-list-toolbar|view-header-nav-buttons|ms-dashboard-toolbar/u.test(selector!));
    for (const [, , declarations] of toolbarRules) expect(declarations).not.toMatch(/drop-shadow\(/u);
    expect(rule?.[1]).toContain('.ms-library-toolbar > button.ms-icon-button');
    expect(rule?.[1]).not.toContain('.view-header-nav-buttons >');
    expect(release).toMatch(/\.view-header-nav-buttons::before,\s*body\.manuscript-light:not\(\.is-mobile\) :is\([^{}]*\)::before\s*\{[^{}]*--ms-toolbar-face[^{}]*--ms-toolbar-edge/u);
    expect(release).toMatch(/\.view-header-nav-buttons::before\s*\{[^}]*width: calc\(100% - 4px\);[^}]*border-radius: 999px;/u);
    expect(release).not.toContain('translate: 0 -3px;');
    expect(release).toContain('--ms-ulysses-toolbar-height: 42px;');
    expect(release).toMatch(/button\.ms-sheet-export-toggle > svg\s*\{\s*translate: 0 -1px;/u);
    for (const host of ['.ms-sheet-list-toolbar',
      '.view-actions >', '.ms-dashboard-toolbar']) expect(rule?.[1]).toContain(host);
    for (const declaration of ['width: var(--ms-toolbar-size)', 'height: var(--ms-toolbar-size)', 'border-radius: 50%', 'corner-shape: round',
      'pointer-events: none', 'display: block;']) expect(rule?.[2]).toContain(declaration);
    const inRelease = scopedStyles(analyse(release));
    inRelease('body.manuscript-light:not(.is-mobile) .ms-writing-leaf .view-header .view-header-nav-buttons', 'border', '1px solid transparent');
    inRelease('body.manuscript-light:not(.is-mobile) .ms-writing-leaf .view-header .view-header-nav-buttons', 'background', 'transparent');
    expectScoped('body.manuscript-light:not(.is-mobile) .ms-writing-leaf .view-header .view-header-nav-buttons', 'border', '1px solid transparent');
    expectScoped('body.manuscript-light:not(.is-mobile) .ms-writing-leaf .view-header .view-header-nav-buttons', 'background', 'transparent');
    expect(release).toContain('> .ms-dashboard-toggle.is-active');
    expect(styles.trimEnd().endsWith('}')).toBe(true);
  });
});
