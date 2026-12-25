import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const main = readFileSync(path.join(root, 'src/main.ts'), 'utf8');

it('opens Library without a decorative curtain or a minimum display timer', () => {
  expect(main).not.toMatch(/PhoneLaunchCover|launchCover|ms-launch-cover/);
  expect(readFileSync(path.join(root, 'styles.css'), 'utf8')).not.toContain('.ms-launch-cover');
  expect(main.indexOf('this.lock.protectStartup()')).toBeGreaterThan(0);
});

it('reveals the phone navigator without migrating files or closing editors', () => {
  const mounted = main.indexOf('await this.openPhoneLibraryAtStartup()');
  const reveal = main.indexOf('this.phoneLaunchPending = false', mounted);
  expect(mounted).toBeGreaterThan(0);
  expect(reveal).toBeGreaterThan(mounted);
  const startup = main.slice(main.indexOf('async onload()'), main.indexOf('onunload():'));
  expect(startup).not.toMatch(/repairImported|closeExtraEditors|tidyExtraEditors|migrateLegacy/);
});
