// Expand only the equal-specificity alternatives that the workspace groups
// together. Keep the original selector keys for comparing older releases.
// Matching exact selector strings makes a change to a combinator, class,
// or pseudo-class visible in both comparisons.
export function expandWorkspaceSelectors(css) {
  const hosts = ['.workspace-split', '.workspace-tabs', '.workspace-tab-container'];
  const views = ['.manuscript-studio-library', '.ms-writing-leaf', '.ms-dashboard-view'];
  const tabs = '.workspace-tabs:where(:not(.ms-native-front))';
  const header = '> .workspace-tab-header-container';
  const contents = ['.view-content.manuscript-studio-library', '.view-content.ms-dashboard-view'];
  const desktop = 'body:not(.is-mobile)\n' + tabs;
  return css
    .replaceAll(`${desktop}:has(${contents.join(', ')})\n${header}`,
      contents.map(content => `${desktop}:has(${content})\n${header}`).join(',\n'))
    .replaceAll(`:is(${hosts.join(', ')}):has(${views.join(', ')})`,
      ':is(\n  ' + hosts.flatMap(host => views.map(view => `${host}:has(${view})`)).join(',\n  ') + '\n)')
    .replaceAll('.workspace-tabs:has(.manuscript-studio-sheet-list, .manuscript-studio-library)',
      '.workspace-tabs:has(.manuscript-studio-sheet-list),\n  .workspace-tabs:has(.manuscript-studio-library)');
}
