import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const main = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const prompts = readFileSync(path.join(root, 'src/modals/prompts.ts'), 'utf8');
const marker = '0.7.45 — editor-theme refresh, export flow and source-card finish';
const release = styles.slice(styles.lastIndexOf(marker));

describe('0.7.45 theme, export, Inspector and source-card regressions', () => {
  it('reapplies a saved editor theme to already-mounted writing views', () => {
    expect(main).toContain('this.refreshWritingAppearance();');
    expect(main).toContain("workspace.trigger?.('css-change')");
    expect(main).toContain('this.scheduleWritingLeafClassSync();');
  });

  it('uses the file-open payload so Inspector cannot remain one sheet behind', () => {
    expect(main).toContain('void this.syncDashboardSource(file);');
    expect(main).toContain('private async syncDashboardSource(preferredFile?: TFile | null)');
    expect(main).toContain('preferredFile === undefined');
  });

  it('offers current-sheet and current-Project export from one workflow', () => {
    expect(prompts).toContain("addOption('sheet'");
    expect(prompts).toContain("addOption('project'");
    expect(prompts).toContain('Project exports exclude material sheets.');
    expect(main).toContain('this.repository.compile(projectRoot, projectRoot)');
  });

  it('finishes the source list as a borderless elevated material', () => {
    expect(styles.lastIndexOf(marker)).toBeGreaterThan(styles.lastIndexOf('0.7.44 — ABSOLUTE FINAL'));
    expect(release).toMatch(/\.workspace-tabs\.ms-library-tabs\s*\{[^}]*border:\s*0\s*!important/s);
    expect(release).not.toContain('inset 0 0 0 1px');
    expect(release).toMatch(/\.ms-library-toolbar\s*\{[^}]*border-bottom:\s*0\s*!important/s);
  });
});
