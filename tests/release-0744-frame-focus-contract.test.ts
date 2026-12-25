import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const main = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const library = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const marker = '0.7.46 — ABSOLUTE FINAL Ulysses interaction and chrome contract';
const release = styles.slice(styles.lastIndexOf(marker));

describe('0.7.44 Ulysses frame and focus regressions', () => {
  it('ships one physical final release contract', () => {
    expect(styles.lastIndexOf(marker)).toBeGreaterThan(styles.lastIndexOf('0.7.43 — ABSOLUTE FINAL'));
    expect(release.trimEnd().endsWith('}')).toBe(true);
  });

  it('hides both Ulixes navigation panes in focus mode and exits with Escape', () => {
    expect(release).toContain('.workspace-split.mod-left-split');
    expect(release).toContain('.workspace-tabs.ms-sheet-list-tabs');
    expect(release).toMatch(/\.ms-focus-exit-button\s*\{[^}]*display:\s*none\s*!important/s);
    expect(main).toContain("if (event.key === 'Escape' && (this.focusMode || this.mainDocument.body.hasClass('manuscript-studio-focus')))");
    expect(main).not.toContain("cls: 'ms-focus-exit-button'");
  });

  it('uses a native-share glyph and a single 50px toolbar datum', () => {
    expect(main).toContain("addIcon('odyssey-share'");
    expect(main).toContain("setIcon(exportToggle, 'f7-square-arrow-up')");
    expect(release).toContain('--ms-ulysses-toolbar-height: 50px');
    expect(release).toContain('box-shadow: var(--ms-ulysses-control-shadow) !important');
  });

  it('removes the Library outline while keeping host navigator chrome hidden', () => {
    expect(release).not.toContain('inset 0 0 0 1px');
    expect(release).toMatch(
      /\.workspace-tabs:is\(\.ms-library-tabs, \.ms-sheet-list-tabs\)[\s\S]*> \.workspace-tab-header-container[\s\S]*display:\s*none\s*!important/s,
    );
  });

  it('removes navigator dates and locks Inspector state to system blue', () => {
    expect(library).not.toContain("cls: 'ms-sheet-date'");
    expect(release).toMatch(/\.manuscript-studio-sheet-list \.ms-sheet-date\s*\{[^}]*display:\s*none\s*!important/s);
    expect(release).toContain('--ms-ulysses-blue-selection: var(--ms-system-blue, #007aff)');
    expect(release).toContain('color: var(--ms-system-blue, #007aff) !important');
  });
});
