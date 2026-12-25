// Keep older imports readable without rewriting a vault or modifying Obsidian's cache.
type Fields = Record<string, unknown>;
export const oldImportKey = (key: string): string => key.replace(/^ulixes-/, 'ulysses-');

export function importValue(fields: Fields | null | undefined, key: string): unknown {
  if (!fields) return undefined;
  return Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : fields[oldImportKey(key)];
}

export function importString(fields: Fields | null | undefined, key: string): string | undefined {
  const value = importValue(fields, key);
  return typeof value === 'string' ? value : undefined;
}

export function clearImportValue(fields: Fields, key: string): void {
  delete fields[key];
  delete fields[oldImportKey(key)];
}
