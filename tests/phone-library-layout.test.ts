import { describe, expect, it } from 'vitest';
import { values } from './phone-style-values';

const library = 'body.is-phone .manuscript-studio-library';
const folders = library + ':not(.manuscript-studio-sheet-list) ';
const rows = ':is(.ms-group-row, .ms-notes-project-row)';

describe('phone library navigation', () => {
  it('centres both sets of controls while preserving the compact Extras caption', () => {
    for (const [suffix, height] of [[':not(.is-extras)', '32px'], ['.is-extras', '28px']]) {
      const heading = folders + '.ms-structure-heading' + suffix;
      const actions = heading + ' .ms-structure-heading-actions';
      const toggle = heading + ' .ms-structure-section-toggle';
      expect(values(heading, 'min-height')).toEqual([height]);
      expect(values(actions, 'top')).toEqual(['50%']);
      const offset = folders + ':where(.ms-structure-heading' + suffix + ') .ms-structure-heading-actions';
      expect(values(offset, 'translate')).toEqual(['0 -50%']);
      expect(values(toggle, 'width')).toEqual(['44px']);
      expect(values(toggle + ' svg', 'width')).toEqual(['17px']);
    }
  });

  it('keeps a full touch target for folders with children and hides the plain arrow', () => {
    const button = folders + rows + ' > .ms-group-disclosure';
    const arrow = folders + rows + ':has(> .ms-group-disclosure) > .ms-group-main::after';
    expect(values(button, 'min-width')).toEqual(['44px']);
    expect(values(button, 'min-height')).toEqual(['44px']);
    expect(values(arrow, 'display')).toEqual(['none']);
  });

  it('indents the inset separator with the nested group label', () => {
    const separator = folders + ':is(.ms-utility-card, .ms-structure-section-content) > ' + rows + ':not(:last-child)::after';
    expect(values(separator, 'left')).toEqual(['calc(var(--ms-phone-label-inset) + var(--ms-depth, 0) * 22px)']);
    expect(values(separator, 'pointer-events')).toEqual(['none']);
  });

  it('keeps the sheet list title centred and the header from shrinking', () => {
    const screen = library + ' .ms-phone-screen ';
    for (const part of ['.ms-section-heading', '.ms-sheet-heading-title']) {
      expect(values(screen + part, 'min-height')).toEqual(['44px']);
      expect(values(screen + part, 'justify-content')).toEqual(['center']);
    }
    expect(values(screen + '.ms-section-heading', 'flex')).toEqual(['0 0 auto']);
  });
});
