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
    const foreign = { ownerDocument: {} };
    const owner = { importNode: vi.fn(() => node) } as unknown as Document;
    const node = { ownerDocument: owner };
    Object.assign(owner, { defaultView: { document: owner, createEl: () => foreign } });
    expect(createDetachedEl(owner, 'div')).toBe(node);
    expect(owner.importNode).toHaveBeenCalledWith(foreign, false);
  });

  it('imports an empty element when the owning document has no window', () => {
    const empty = { ownerDocument: {} };
    const create = vi.fn(() => empty);
    const owner = { defaultView: null, importNode: vi.fn(() => local) } as unknown as Document;
    const local = { ownerDocument: owner };
    vi.stubGlobal('createEl', create);
    try {
      expect(createDetachedEl(owner, 'button')).toBe(local);
      expect(create).toHaveBeenCalledWith('button');
      expect(owner.importNode).toHaveBeenCalledWith(empty, false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
