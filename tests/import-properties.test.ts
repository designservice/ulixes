import { expect, it } from 'vitest';
import { clearImportValue, importString } from '../src/import-properties';
import { PROP_SOURCE_ID } from '../src/constants';

it('reads both generations of import metadata, preferring current fields and clearing both on copy', () => {
  const fields: Record<string, string> = { 'ulysses-source-id': 'old', title: 'Ulysses' };
  expect(importString(fields, PROP_SOURCE_ID)).toBe('old');
  fields['ulixes-source-id'] = 'new';
  expect(importString(fields, PROP_SOURCE_ID)).toBe('new');
  clearImportValue(fields, PROP_SOURCE_ID);
  expect(fields).toEqual({ title: 'Ulysses' });
});
