import { expect } from 'vitest';
import { type analyse, groupKey } from '../scripts/css-cascade.mjs';

// Compare the component after cascade order has been computed. Keep every
// platform, state, ancestor and combinator, including any theme-specific gate.
export function componentSelector(selector: string): string {
  return selector
    .replace(/^:root body:is\(\.obsidian-app,\.theme-light,\.theme-dark\)/, 'body')
    .replace(/^:root /, '');
}

export function expectWinner(
  winner: { selector: string } | null | undefined,
  selector: string,
  value: string,
): void {
  expect(winner, selector).toMatchObject({ value, important: false, context: [] });
  expect(componentSelector(winner!.selector)).toBe(componentSelector(selector));
}

// A flat bucket can include mutually exclusive states. Check the exact selector, including its state.
export function scopedStyles(cascade: ReturnType<typeof analyse>) {
  return function expectScoped(selector: string, property: string, value: string, context: string[] = []): { order: number } {
    const bucket = cascade.groups.get(`${groupKey(selector)} {${property}}`);
    const target = componentSelector(selector);
    const winner = bucket?.entries.filter((entry: { selector: string; context: string[] }) =>
      componentSelector(entry.selector) === target &&
      entry.context.length === context.length && entry.context.every((at, i) => at === context[i]),
    ).at(-1);
    expect(winner, `${selector} / ${property}`).toMatchObject({ value, important: false, context });
    return winner;
  };
}
