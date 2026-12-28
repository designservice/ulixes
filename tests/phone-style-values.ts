import { readFileSync } from 'node:fs';
import { parseStylesheet, splitSelectorList } from '../scripts/css-cascade.mjs';
import { componentSelector } from './scoped-styles';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const rules = parseStylesheet(css).rules.map(rule => ({
  selectors: splitSelectorList(rule.selector).map(componentSelector),
  declarations: rule.declarations,
}));

// Check the exact phone selectors. Grouping only by the final class would mix
// the resting, keyboard and native drawer variants into the same state.
export function values(selector: string, property: string) {
  return rules.filter(rule => rule.selectors.includes(selector))
    .flatMap(rule => rule.declarations)
    .filter(declaration => declaration.property === property)
    .map(declaration => declaration.value);
}
