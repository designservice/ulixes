import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { scopedStyles } from './scoped-styles';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const expectScoped = scopedStyles(analyse(styles));
/* Anchored on the section heading. It is prose, which makes this brittle —
   renaming the heading once sliced an empty string and failed three
   assertions with no hint as to why — so if it moves again, move it here. */
const nativeMaterials = styles.slice(styles.indexOf('0.7.22 — pane materials'));

describe('Ulixes native Ulysses materials', () => {
  it('owns light and dark pane materials without a Cupertino selector', () => {
    expect(nativeMaterials).toContain('body.manuscript-light.theme-light');
    expect(nativeMaterials).toContain('body.manuscript-light.theme-dark');
    expect(nativeMaterials).toContain('--ms-ulysses-structure');
    expect(nativeMaterials).toContain('--ms-ulysses-list');
    expect(nativeMaterials).toContain('--ms-ulysses-paper');
    expect(nativeMaterials).toContain('--ms-ulysses-inspector');
    expect(nativeMaterials.toLowerCase()).not.toContain('cupertino');
  });

  it('uses restrained pane blur and stronger floating-control glass', () => {
    expect(nativeMaterials).toMatch(
      /\.manuscript-studio-library:not\(\.manuscript-studio-sheet-list\)[\s\S]*?background:\s*var\(--ms-ulysses-structure\)/,
    );
    expect(nativeMaterials).toMatch(
      /\.manuscript-studio-sheet-list[\s\S]*?background:\s*var\(--ms-ulysses-list\)/,
    );
    expect(nativeMaterials).toContain('blur(30px) saturate(150%)');
    expect(nativeMaterials).toContain('blur(26px) saturate(160%)');
    expect(nativeMaterials).toContain('var(--ms-ulysses-specular)');
  });

  it('keeps the selected sheet solid above the translucent panes', () => {
    // The sidebar row is deliberately NOT part of this: Ulysses fills the
    // sheet list selection solid blue and leaves the source list a quiet grey
    // pill with blue text. Painting both solid blue is what produced the
    // invisible blue-on-blue label in the navigator.
    const contract = styles.slice(styles.lastIndexOf('/* Ulysses selection contract.'));
    expect(contract).toMatch(
      /\.ms-sheet-row\.is-active \{[\s\S]*?background:\s*var\(--ms-ulysses-blue-selection\);/,
    );
    expectScoped('body.manuscript-light.ms-focus-zone-sheet-list .manuscript-studio-sheet-list .ms-sheet-row.is-active', 'background', 'var(--ms-ulysses-blue-selection)');
    expect(contract).toMatch(
      /\.ms-sheet-row\.is-active \{[\s\S]*?color:\s*#fff;/,
    );
    expectScoped('body.manuscript-light.ms-focus-zone-sheet-list .manuscript-studio-sheet-list .ms-sheet-row.is-active', 'color', '#fff');
    expect(styles).toContain('--ms-ulysses-blue-selection: var(--ms-system-blue, #007aff)');
  });

  it('honours the macOS reduced-transparency accessibility preference', () => {
    expect(nativeMaterials).toContain('@media (prefers-reduced-transparency: reduce)');
    expectScoped('body.manuscript-light :is( .manuscript-studio-library, .ms-writing-leaf, .ms-dashboard-view, .ms-library-header, .ms-section-heading, .ms-writing-leaf .view-header, .ms-inspector-header, .ms-inspector-tabs, .ms-dashboard-tabs, .ms-writing-tracker, .ms-dashboard-toggle )', '-webkit-backdrop-filter', 'none', ['@media (prefers-reduced-transparency: reduce)']);
    expectScoped('body.manuscript-light :is( .manuscript-studio-library, .ms-writing-leaf, .ms-dashboard-view, .ms-library-header, .ms-section-heading, .ms-writing-leaf .view-header, .ms-inspector-header, .ms-inspector-tabs, .ms-dashboard-tabs, .ms-writing-tracker, .ms-dashboard-toggle )', 'backdrop-filter', 'none', ['@media (prefers-reduced-transparency: reduce)']);
  });
});
