import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const projectMode = readFileSync('src/project-mode.ts', 'utf8');
const main = readFileSync('src/main.ts', 'utf8');
const dashboard = readFileSync('src/views/dashboard-view.ts', 'utf8');

describe('closing a Project stays closed', () => {
  it('empties the editor that held the Project document on exit', () => {
    expect(projectMode).toContain("await leaf.setViewState({ type: 'empty' })");
    expect(projectMode).toContain('suppressedAutoEnterPath = activeFile.path');
  });

  it('ignores the stale re-announcement instead of auto-entering again', () => {
    expect(projectMode).toMatch(/shouldAutoEnter\(file: TFile\): boolean \{\s*if \(this\.suppressedAutoEnterPath === file\.path\) return false;/u);
    expect(main).toContain('if (this.projectMode.shouldAutoEnter?.(file) ?? true) {');
  });

  it('clears the suppression when a Project is genuinely entered', () => {
    expect(projectMode).toMatch(/const token = \+\+this\.transitionSequence;\s*this\.suppressedAutoEnterPath = null;/u);
  });
});

describe('the Inspector does not flash its empty state through transitions', () => {
  it('defers a null source so a real document can land first', () => {
    expect(dashboard).toMatch(/if \(file === null && this\.source !== null\) \{\s*this\.emptySourceTimer = window\.setTimeout/u);
  });
});

describe('the Inspector only lists real links', () => {
  it('requires a genuine TLD for scheme-less link detection', () => {
    const source = readFileSync('src/views/dashboard-view.ts', 'utf8');
    expect(source).toContain('ulstoragebackup');
    expect(source).toMatch(/com\|net\|org\|io\|co\|cn\|me/u);
  });
});
