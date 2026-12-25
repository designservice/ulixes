// Values from YAML, JSON, IndexedDB and device preferences are untrusted.
export function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
