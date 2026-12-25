// Some keyboards clear isComposing before sending the final Enter.
// Keep the 229 fallback so confirming a candidate cannot submit a dialog.
export function isCompositionKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}
