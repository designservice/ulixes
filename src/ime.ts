// Some keyboards clear isComposing before sending the final Enter.
// Keep the 229 fallback so confirming a candidate cannot submit a dialog.
export function isCompositionKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

// Desktop and mobile hosts can both send a plain Event for an input change.
export function isComposingInput(event: Event): boolean {
  return 'isComposing' in event && event.isComposing === true;
}
