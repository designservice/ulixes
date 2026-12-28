// This list is also the CSS cascade order. Parts are local build inputs only.
// Obsidian loads a single stylesheet. Do not sort by filename or use @import.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const styleFiles = [
  'theme/palettes.css',
  'editor/paper.css',
  'library/navigation.css',
  'library/appearance-picker.css',
  'inspector/overview.css',
  'workspace/projects.css',
  'workspace/shell.css',
  'inspector/cards.css',
  'workspace/host-controls.css',
  'workspace/panes.css',
  'workspace/materials.css',
  'workspace/toolbars.css',
  'workspace/layout.css',
  'workspace/interaction.css',
  'workspace/sheet-header.css',
  'workspace/selection.css',
  'mobile/surfaces.css',
  'mobile/library.css',
  'mobile/search-and-editor.css',
  'library/appearance-form.css',
  'privacy/launch.css',
  'mobile/navigation.css',
  'mobile/library-actions.css',
  'mobile/forms-and-rows.css',
  'editor/sheet-header.css',
  'dialogs/sheets.css',
  'mobile/inspector.css',
  'library/quick-search.css',
  'dialogs/icons-and-themes.css',
  'privacy/passwords.css',
  'settings/onboarding.css',
  'settings/history.css',
  'mobile/native-interface.css',
  'dialogs/comparison.css',
  'dialogs/setup-and-backups.css',
  'workspace/mac-hover.css',
  'settings/phone-controls.css',
].map(name => fileURLToPath(new URL('../styles/' + name, import.meta.url)));

export function readStyles() {
  return styleFiles.map(file => readFileSync(file, 'utf8')).join('\n');
}

export function buildStyles() {
  const output = new URL('../styles.css', import.meta.url);
  const css = readStyles();
  // Leave the mtime alone during script-only builds and tests.
  if (!existsSync(output) || readFileSync(output, 'utf8') !== css) writeFileSync(output, css);
  return css;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) buildStyles();
