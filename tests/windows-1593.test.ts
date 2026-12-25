import { afterEach, expect, it, vi } from 'vitest';
import { TFile, View } from 'obsidian';
import { OdysseyLock } from '../src/lock';
import { ProjectModeController } from '../src/project-mode';
import { focusedLeaf, domType } from '../src/windows';
import { userMessage } from '../src/user-message';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('uses the actual active view, even if a stale editor is still available', () => {
  const view = {leaf:{}};
  const query = vi.fn((): typeof view | null => view);
  const workspace = {getActiveViewOfType:query,activeLeaf:{stale:true}};
  expect(focusedLeaf(workspace as never)).toBe(view.leaf);
  expect(query).toHaveBeenCalledWith(View);
  expect(focusedLeaf({activeLeaf: {stale:true}} as never)).toBeNull();
  query.mockReturnValue(null);
  expect(focusedLeaf(workspace as never)).toBeNull();
  expect(domType({instanceOf:()=>true},class {} as never)).toBe(true);
});

it('does not auto-lock a writer in another window but locks after leaving all windows', () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', {setTimeout,clearTimeout});
  vi.stubGlobal('document', {hasFocus:()=>false});
  const lock = new OdysseyLock({app:{},settings:{lockIdleMinutes:1}} as never) as any;
  lock.enabled=()=>true;
  lock.lock=vi.fn();
  const popout={hasFocus:()=>true, defaultView:{closed:false}};
  lock.popouts.add(popout);
  lock.scheduleIdle();
  vi.advanceTimersByTime(60001);
  expect(lock.lock).not.toHaveBeenCalled();
  popout.hasFocus=()=>false;
  lock.scheduleIdle();
  vi.advanceTimersByTime(60001);
  expect(lock.lock).toHaveBeenCalledExactlyOnceWith(true);
});

it('leaves pinned and separate windows intact when exiting the same project sheet', async () => {
  vi.stubGlobal('document', {});
  const file = new TFile('Projects/A/Draft.md');
  const leaf = (ownerDocument: unknown, pinned: boolean) => ({
    view: {file,containerEl:{ownerDocument}}, getViewState:()=>({pinned}), setViewState:vi.fn()
  });
  const active=leaf(document,false), pinned=leaf(document,true), popout=leaf({},false);
  const second=leaf(document,false);
  const workspace={getActiveFile:()=>file,getActiveViewOfType:()=>({leaf:active}),getLeavesOfType:()=>[pinned,popout,second,active]};
  const mode = new ProjectModeController({app:{workspace},canCloseSheet:async()=>true,exitFocusMode:vi.fn(),syncWritingLeafClasses:vi.fn()} as never);
  Object.assign(mode,{activeProjectRoot:'Projects/A'});
  await mode.exit({destination:'none'});
  expect(second.setViewState).not.toHaveBeenCalled();
  expect(active.setViewState).toHaveBeenCalledExactlyOnceWith({type:'empty'});
  expect(pinned.setViewState).not.toHaveBeenCalled();
  expect(popout.setViewState).not.toHaveBeenCalled();
});

it('reports partial host trash progress without promising recovery or exposing a path', () => {
  const problem=new Error('已移出 2 个项目；清空在 secret.md 失败：EACCES');
  expect(userMessage(problem,zh=>zh)).toContain('已移出 2 项');
  expect(userMessage(problem,(_,en)=>en)).toMatch(/^Removed 2 items/);
  expect(userMessage(problem,(_,en)=>en)).not.toContain('secret');
});
