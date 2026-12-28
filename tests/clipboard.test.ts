import { afterEach, expect, it, vi } from 'vitest';
import { canCopyText, copyText } from '../src/clipboard';

afterEach(() => vi.unstubAllGlobals());
it('does not read or write on a capability check and writes only the supplied text', async () => {
  const clipboard = { writeText: vi.fn(), readText: vi.fn() };
  vi.stubGlobal('navigator', { clipboard });
  expect(canCopyText()).toBe(true);
  expect(clipboard.writeText).not.toHaveBeenCalled();
  await copyText(' draft\n');
  expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(' draft\n');
  expect(clipboard.readText).not.toHaveBeenCalled();
});
it('handles missing, denied and failed clipboard access without retrying', async () => {
  vi.stubGlobal('navigator', { get clipboard() { throw new Error('denied'); } });
  expect(canCopyText()).toBe(false);
  await expect(copyText('draft')).rejects.toThrow('Clipboard unavailable');
  const writeText = vi.fn().mockRejectedValue(new Error('blocked'));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await expect(copyText('draft')).rejects.toThrow('blocked');
  expect(writeText).toHaveBeenCalledOnce();
});
it('rejects a detached or closed command and uses only the initiating window', async () => {
  const main = vi.fn(), local = vi.fn();
  vi.stubGlobal('navigator', { clipboard: {writeText: main} });
  const win = { closed:false, navigator: {clipboard:{writeText: local}} };
  const action = {isConnected:true, ownerDocument:{defaultView:win}};
  const copy = () => copyText('example', action as unknown as HTMLElement);
  await copy();
  action.isConnected=false;
  await expect(copy()).rejects.toThrow();
  action.isConnected=true;
  win.closed=true;
  await expect(copy()).rejects.toThrow();
  expect(main).not.toHaveBeenCalled();
  expect(local).toHaveBeenCalledExactlyOnceWith('example');
});
