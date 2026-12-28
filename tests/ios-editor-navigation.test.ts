import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { scopedStyles } from './scoped-styles';

const source = readFileSync('src/main.ts', 'utf8');
const css = readFileSync('styles.css', 'utf8');
const expectScoped = scopedStyles(analyse(css));

it('keeps both original header actions on the web path and removes the duplicate lower menu', () => {
  const bar = source.slice(source.indexOf('private mountPhoneEditorBar('), source.indexOf('private readonly phoneBackControls'));
  expect(bar).toContain('this.dressPhoneBackControl(leaf)');
  expect(bar).toContain('this.adoptPhoneMoreButton(leaf)');
  expect(bar).not.toContain('ms-phone-sheet-actions');
  expect(css).not.toContain('ms-phone-sheet-actions');
});

it('withdraws web controls when either native chrome or the editing toolbar owns the bottom', () => {
  for (const state of ['has-native-chrome', 'mod-toolbar-open']) {
    const marker = 'body.is-phone.' + state + ' .ms-writing-leaf .ms-phone-editor-bar' + (state==='has-native-chrome' ? '.ms-ios-editor' : '');
    expect(css).toContain(marker);
    const rule = css.slice(css.indexOf(marker));
    expect(rule.slice(0,rule.indexOf('}'))).toContain('display: none;');
    expectScoped(marker, 'display', 'none');
  }
  expect(css).toContain('manuscript-studio-document-active:not(.has-native-chrome) .mobile-navbar');
});

it('keeps navigation commands scoped to a live sheet, with the selected document rechecked on menu dispatch', () => {
  const guard = source.slice(source.indexOf('private activePhoneSheet('),source.indexOf('private registerCommands('));
  for (const condition of ['!iosPhoneInterface()', 'this.lock?.isLocked()', 'this.unloading', 'view.containerEl.isConnected',
    'this.isOdysseyWritingFile(view.file)', 'this.app.workspace.getActiveFile() !== view.file',
    'this.app.vault.getAbstractFileByPath(view.file.path) !== view.file']) expect(guard).toContain(condition);
  expect(source).toContain('epoch === this.lockEpoch && view === this.activePhoneSheet() && file === view.file');
});
