import { describe, expect, it, vi } from 'vitest';
import { createDetachedEl } from '../src/windows';

describe('detached elements', () => {
  it('creates the node in its own window, even when the main window has focus', () => {
    const owner = { createElement: vi.fn() } as unknown as Document;
    const node = { ownerDocument: owner, parentNode: null };
    const createEl = vi.fn(() => node);
    Object.assign(owner, { defaultView: { document: owner, createEl } });
    expect(createDetachedEl(owner, 'input')).toBe(node);
    expect(createEl).toHaveBeenCalledWith('input');
    expect(owner.createElement).not.toHaveBeenCalled();
  });

  it('never returns a node owned by another window', () => {
    const node = {};
    const owner = { createElement: vi.fn(() => node) } as unknown as Document;
    Object.assign(owner, { defaultView: { document: owner, createEl: () => ({ ownerDocument: {} }) } });
    expect(createDetachedEl(owner, 'div')).toBe(node);
    expect(owner.createElement).toHaveBeenCalledWith('div');
  });
});
