import {expect, it, vi} from 'vitest';
import {markdownSearchText, searchHit} from '../src/sheet-search';
import {OdysseyLock} from '../src/lock';

it('excludes embedded files from links and preserves adjacent link offsets', () => {
  const source = '![[private]][[public]]![label](img.jpg)[ref](note.md)';
  expect(markdownSearchText(source,'link')).toBe('public\nref\nnote.md');
  expect(searchHit(source,{query:'private',scope:'link'})).toBeNull();
  expect(searchHit(source,{query:'public',scope:'link'})?.from).toBe(source.indexOf('public'));
});
it('invalidates pending operations on page exit and resumes on return', () => {
  const handlers: Record<string,()=>void> = {};
  const cancelPrivateRequests = vi.fn();
  const lock = new OdysseyLock({app:{workspace:{on:vi.fn()},loadLocalStorage:()=>null},registerEvent:vi.fn(),register:vi.fn(),cancelPrivateRequests,registerDomEvent:(_:unknown,name:string,fn:()=>void)=>handlers[name]=fn} as never);
  vi.stubGlobal('window', {});
  vi.stubGlobal('document', {});
  try {
    lock.start();
    handlers.pagehide!();
    expect(lock.isLocked()).toBe(true);
    handlers.pageshow!();
    expect(lock.isLocked()).toBe(false);
    expect(cancelPrivateRequests).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});

it.each([null, 'mac-v1:'+'3'.repeat(32), '1'.repeat(32)+':'+'a'.repeat(64), 'damaged'])(
  'covers protected documents synchronously and cleans up on unload (%s)', record => {
    const cleanup: Array<()=>void> = [];
    const doc = () => {
      const curtain = {setAttribute:vi.fn(),addEventListener:vi.fn(),showModal:vi.fn(),remove:vi.fn()};
      const body = {classList:{toggle:vi.fn()},createEl:vi.fn(()=>curtain)};
      const existing = {};
      const replaceSync = vi.fn();
      const defaultView = {CSSStyleSheet: class {replaceSync = replaceSync;}};
      return {body,curtain,defaultView,adoptedStyleSheets:[existing],existing,replaceSync};
    };
    const main = doc(), popout = doc();
    const workspace = {on:vi.fn(),iterateAllLeaves:(visit:(leaf:unknown)=>void)=>{
      for(const ownerDocument of [main, popout, popout]) visit({view:{containerEl:{ownerDocument}}});
    }};
    const lock = new OdysseyLock({app:{loadLocalStorage:()=>record,workspace},registerEvent:vi.fn(),
      register:(fn:()=>void)=>cleanup.push(fn)} as never);
    vi.stubGlobal('document',main);
    try {
      lock.protectStartup();
      expect(lock.isLocked()).toBe(record!==null);
      if (record===null) expect(main.body.classList.toggle).not.toHaveBeenCalled();
      else expect(main.body.classList.toggle).toHaveBeenCalledWith('ms-private-preview',true);
      for (const {curtain} of [main,popout]) {
        expect(curtain.showModal).toHaveBeenCalledTimes(record===null?0:1);
        if (record!==null) expect(curtain.setAttribute).toHaveBeenCalledWith('closedby','none');
      }
      if (record!==null) expect(main.replaceSync).toHaveBeenCalledWith(expect.stringContaining('ms-startup-curtain'));
      cleanup.forEach(fn=>fn());
      expect(main.body.classList.toggle).toHaveBeenLastCalledWith('ms-private-preview',false);
      expect(main.adoptedStyleSheets).toEqual([main.existing]);
      expect(popout.adoptedStyleSheets).toEqual([popout.existing]);
      for (const {curtain} of [main,popout]) expect(curtain.remove).toHaveBeenCalledTimes(record===null?0:1);
    } finally { vi.unstubAllGlobals(); }
  },
);
