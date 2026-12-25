import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The shipped version lives in three files that have to agree, or Obsidian
 * installs a package whose manifest disagrees with the update feed.
 *
 * This assertion used to be duplicated across four historical release-contract
 * tests, each pinned to the version current when it was written, so every bump
 * broke four unrelated suites. Those tests now cover only their own CSS
 * contract; the current release is checked once, here, without a hardcoded
 * number.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(path.join(root, file), 'utf8')) as T;
}

describe('release version consistency', () => {
  const manifest = readJson<{ version: string; minAppVersion: string }>('manifest.json');
  const pkg = readJson<{ version: string }>('package.json');
  const versions = readJson<Record<string, string>>('versions.json');

  it('uses one version across manifest, package and versions', () => {
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.version).toBe(manifest.version);
    expect(versions[manifest.version]).toBe(manifest.minAppVersion);
  });

  it('records the current release as the newest entry in versions.json', () => {
    const entries = Object.keys(versions);
    expect(entries.at(-1)).toBe(manifest.version);
  });
});
