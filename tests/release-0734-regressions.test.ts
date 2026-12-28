import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyse, winningDeclaration, winningValue } from '../scripts/css-cascade.mjs';
import { expectWinner, scopedStyles } from './scoped-styles';

const source = readFileSync(new URL('../src/views/library-view.ts', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
// Parse once; every winning*() call below accepts the analysed model.
const sheet = analyse(styles);
const expectScoped = scopedStyles(sheet);

describe('0.7.34 quieter Ulysses source list', () => {
  it('keeps trailing sheet menus on touch devices only', () => {
    const binder = source.slice(source.indexOf('  private bindSheetActions('), source.indexOf('  private addPhoneMove('));
    expect(source.split('this.bindSheetActions(row, document,')).toHaveLength(3);
    expect(binder).toMatch(/if \(this\.isPhoneLayout\(\)\) \{[\s\S]*phoneActions\(row,[\s\S]*return;/);
    expect(binder).toMatch(/if \(Platform\.isMobile\) \{\s*const actions = row\.createDiv\(\{cls:'ms-sheet-actions'\}\)/);
    expect(source.match(/cls:\s*'ms-sheet-actions'/g)).toHaveLength(1);
    // The old form asserted that the text "body:not(.is-mobile) … .ms-sheet-actions"
    // and "display: none !important" both appear after the 0.7.34 marker. What it
    // meant is that the trailing menu is hidden, and hidden by a desktop-only rule.
    const hidden = winningDeclaration(sheet, '.ms-sheet-actions', 'display');
    expect(hidden?.value).toBe('none');
    expectWinner(hidden, 'body:not(.is-mobile).manuscript-light .manuscript-studio-sheet-list .ms-sheet-actions', 'none');
    expect(hidden?.selector).toContain('body:not(.is-mobile)');
    expect(hidden?.selector).toContain('.manuscript-studio-sheet-list .ms-sheet-actions');
  });

  it('gives the sheet list the blue selection and the navigator the quiet one', () => {
    // Superseded contract: 0.7.34 used a neutral grey selected sheet and
    // reserved blue for the navigator. Ulysses does the opposite, and the two
    // contracts coexisting in one stylesheet is what produced a blue fill with
    // dark text. The single selection contract at the end of the file now owns
    // this, so assert against that rather than the 0.7.34 block.
    //
    // Deliberately NOT rewritten as a cascade fact: both halves are
    // state-conditional. `body.ms-focus-zone-sheet-list` and
    // `body:not(.ms-focus-zone-sheet-list)` are mutually exclusive rules of equal
    // specificity, so the cascade helper — which cannot know which body state is
    // live — collapses them to whichever is written last and would report the
    // UNFOCUSED soft fill as "the" winner. The focused blue row is what this test
    // is about, and it is not expressible as a single winning declaration.
    const contract = styles.slice(styles.lastIndexOf('/* Ulysses selection contract.'));
    expect(contract).toMatch(
      /\.manuscript-studio-sheet-list \.ms-sheet-row\.is-active \{[\s\S]*?color:\s*#fff;[\s\S]*?background:\s*var\(--ms-ulysses-blue-selection\);/,
    );
    expectScoped('body.manuscript-light.ms-focus-zone-sheet-list .manuscript-studio-sheet-list .ms-sheet-row.is-active', 'color', '#fff');
    expectScoped('body.manuscript-light.ms-focus-zone-sheet-list .manuscript-studio-sheet-list .ms-sheet-row.is-active', 'background', 'var(--ms-ulysses-blue-selection)');
    expect(contract).toMatch(
      /:is\(\.ms-group-row\.is-active, \.ms-notes-project-row\.is-active\) \{[\s\S]*?color:\s*var\(--ms-ink, #1c1c1e\);[\s\S]*?background:\s*var\(--ms-ulysses-soft-selection\);/,
    );
    expectScoped('body.manuscript-light:not(.ms-focus-zone-library) .manuscript-studio-library:not(.manuscript-studio-sheet-list) :is(.ms-group-row.is-active, .ms-notes-project-row.is-active)', 'color', 'var(--ms-ink, #1c1c1e)');
    expectScoped('body.manuscript-light:not(.ms-focus-zone-library) .manuscript-studio-library:not(.manuscript-studio-sheet-list) :is(.ms-group-row.is-active, .ms-notes-project-row.is-active)', 'background', 'var(--ms-ulysses-soft-selection)');
  });

  it('aligns the full-height sidebar with the sheet column', () => {
    expect(winningValue(sheet, '.ms-library-tabs.workspace-tabs', 'margin')).toBe('0');
    expect(winningValue(sheet, '.ms-library-tabs.workspace-tabs', 'margin-right')).toBe('0');
    expect(winningValue(sheet, '.ms-library-tabs.workspace-tabs', 'border-radius')).toBe('0');

    const borderRight = winningDeclaration(sheet, '.manuscript-studio-library', 'border-right');
    expect(borderRight?.value).toBe('0');
    expect(borderRight?.important).toBe(false);
    expect(borderRight?.selector).toContain(
      '.manuscript-studio-library:not(.manuscript-studio-sheet-list)',
    );

    const shadow = winningDeclaration(sheet, '.manuscript-studio-library', 'box-shadow');
    expect(shadow?.value).toBe('none');
    expect(shadow?.important).toBe(false);
    expect(shadow?.selector).toContain(
      '.manuscript-studio-library:not(.manuscript-studio-sheet-list)',
    );
  });
});
