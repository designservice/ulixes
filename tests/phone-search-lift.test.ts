import { describe, expect, it } from 'vitest';
import { searchLift } from '../src/views/phone-find';

describe('phone library and current list search', () => {
  it('clears an overlay keyboard and returns to the dock when dismissed', () => {
    expect(searchLift(852, 852, 328)).toBe(328);
    expect(searchLift(852, 852, 0)).toBe(0);
  });
  it('does not count the keyboard twice in a resized drawer', () => {
    expect(searchLift(524, 852, 328)).toBe(0);
    expect(searchLift(540, 852, 328)).toBe(16);
  });
  it('tracks the visible bottom during keyboard animation and viewport panning', () => {
    expect(searchLift(852, 852, 0, 524)).toBe(328);
    expect(searchLift(852, 852, 328, 524 + 40)).toBe(288);
  });
});
