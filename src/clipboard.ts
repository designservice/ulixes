// Called synchronously from a copy action, never from a timer or a preview.
// Keep the source window's permission boundary, including in pop-outs.
function writer(source?: HTMLElement): Pick<Clipboard, 'writeText'> | undefined {
  try {
    if (source && !source.isConnected) return;
    const win = source?.ownerDocument?.defaultView;
    if (win?.closed) return;
    const api = (win ? win.navigator : typeof navigator === 'undefined' ? undefined : navigator)?.clipboard;
    if (typeof api?.writeText === 'function') return api;
  } catch { /* Some WebViews deny access even to the property. */ }
  return undefined;
}

export function canCopyText(): boolean {
  return !!writer();
}

export function copyText(text: string, source?: HTMLElement): Promise<void> {
  const target = writer(source);
  if (!target) return Promise.reject(new Error('Clipboard unavailable'));
  try { return target.writeText(text); }
  catch { return Promise.reject(new Error('Clipboard unavailable')); }
}
