// Vault operations must survive closing the popout that started them.
// Standalone import tools run outside the browser.
export function hostTimers() {
  return typeof window !== 'undefined' && typeof window.setTimeout === 'function'
    && typeof window.clearTimeout === 'function' ? window : {setTimeout,clearTimeout};
}

export function yieldToHost(): Promise<void> {
  return new Promise<void>(resolve => { hostTimers().setTimeout(resolve, 0); });
}
