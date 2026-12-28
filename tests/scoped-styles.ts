import { expect } from 'vitest';
import { type analyse, groupKey } from '../scripts/css-cascade.mjs';

// A flat bucket can include mutually exclusive states. Check the exact selector, including its state.
export function scopedStyles(cascade: ReturnType<typeof analyse>) {
  return function expectScoped(selector: string, property: string, value: string): void {
    const bucket = cascade.groups.get(`${groupKey(selector)} {${property}}`);
    const winner = bucket?.entries.filter((entry: { selector: string }) => entry.selector === selector).at(-1);
    expect(winner, `${selector} / ${property}`).toMatchObject({ value, important: false, context: [] });
  };
}
