// Each vault loads its own plugin bundle. Choose its identifiers once, before
// registering views or constructing stores. Keep using the original IndexedDB
// in place: copying its pointer alone would create an empty history database.
export let storageId = 'ulixes';
export let sheetListView = 'ulixes-sheet-list';
export let dashboardView = 'ulixes-dashboard';
export const historyFolder = '_Ulixes History';
export const currentFilters = '_Ulixes Filters';
export const legacyFilters = '_Odyssey Filters';
export let filterDirectory = currentFilters;

export function selectStorageProfile(legacy: boolean): void {
  storageId = legacy ? 'odyssey-writer' : 'ulixes';
  sheetListView = storageId + '-sheet-list';
  dashboardView = storageId + '-dashboard';
  filterDirectory = legacy ? legacyFilters : currentFilters;
}

export function localKey(suffix: string): string {
  return storageId + ':' + suffix;
}

// A deferred view reports the title saved by the previous plugin until it
// loads. Refresh that leaf without revealing the drawer or resetting its state.
export async function refreshLegacyLibraryTitle(
  leaf: Pick<import('obsidian').WorkspaceLeaf, 'isDeferred' | 'getDisplayText' | 'loadIfDeferred'>,
): Promise<boolean> {
  if (!leaf.isDeferred || leaf.getDisplayText() !== 'Odyssey Writer') return false;
  await leaf.loadIfDeferred();
  return leaf.getDisplayText() === 'Ulixes';
}
