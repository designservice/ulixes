import { expect, it } from 'vitest';
import { isDefaultThemeControl, themeControl, type ThemeControlTab } from '../src/views/theme-control';

function element() {
  return {
    isConnected: true, hidden: false, getBoundingClientRect: () => ({width: 120}),
    ownerDocument: {defaultView: {getComputedStyle: () => ({visibility:'visible'})}},
    querySelector: (_key: string): unknown => null,
  };
}

function select(custom='Slate', initial='Default', value='') {
  return {...element(), tagName:'SELECT', selectedIndex:1,
    options:[{label:initial, value}, {label:custom, value:custom}]};
}

function button(text: string) {
  return {...element(), tagName:'BUTTON', textContent:text};
}

function row(label: string, ...controls: unknown[]) {
  return {...element(), closest: () => null,
    querySelector: (selector: string) => selector === '.setting-item-name' ? {textContent:label}
      : {querySelectorAll: () => controls}};
}

function tab(...rows: unknown[]): ThemeControlTab {
  return {containerEl:{querySelectorAll:()=>rows, contains:(el:unknown)=>rows.includes(el)} as unknown as HTMLElement};
}

it('prefers the nested cssTheme definition, ignoring rows from a stale tab',()=>{
  const picker=select();
  const expected=row('Thème',picker);
  const target={control:{key:'cssTheme'}};
  const host=tab(row('Themes',select()),expected);
  host.settingItems=[{items:[{items:[target]}, {control:{key:'cssTheme'}}]}];
  host.getElementForDefinition=d=>(d===target?expected:row('Themes',select())) as unknown as HTMLElement;
  expect(themeControl(host,'Slate')?.control).toBe(picker);
});

it.each([['Themes','Default'], ['主题','默认'], ['佈景主題','預設主題'], ['Community themes','Default'],
  ['社区主题','默认'], ['社群主題','預設']])('tracks the chooser in %s independently of Manage',(label,initial)=>{
  const picker=select('Slate',initial,'builtin');
  const expected=row(label,button('Manage'),picker);
  const host=tab(row('Base color scheme',select()),row('Current community themes',button('Check for updates')),expected);
  const result = themeControl(host,'Slate')!;
  expect(result).toEqual({row:expected,control:picker,isDefault:false});
  expect(isDefaultThemeControl(result.control)).toBe(false);
  picker.selectedIndex=0;
  expect(isDefaultThemeControl(result.control)).toBe(true);
  expect(themeControl(host,'Slate')?.isDefault).toBe(true);
});

it('uses the selected option and an empty Default value in another language, only with a unique match',()=>{
  const picker=select('Slate','Par défaut');
  const other=select('Slate','Black','black');
  const expected=row('Thèmes',picker);
  const host=tab(row('Polices',other),expected);
  expect(themeControl(host,'Slate')?.control).toBe(picker);
  expect(themeControl(host,'Black')).toBeUndefined();
  expect(themeControl(tab(expected,row('Fonts',select())),'Slate')).toBeUndefined();
  picker.selectedIndex=0;
  expect(themeControl(host,'Slate')?.isDefault).toBe(true);
});

it('matches a labelled button if the select is hidden and tracks subsequent Default',()=>{
  const picker=select();
  picker.hidden=true;
  const choice=button('Slate');
  const host=tab(row('Themes',button('Manage'),picker,choice));
  const result=themeControl(host,'Slate')!;
  expect(result.control).toBe(choice);
  choice.textContent='Default';
  expect(isDefaultThemeControl(result.control)).toBe(true);
  expect(themeControl(host,'Slate')?.isDefault).toBe(true);
  choice.isConnected=false;
  expect(themeControl(host,'Slate')).toBeUndefined();
});

it('reads the visible combobox label and avoids unattached, unmeasurable or empty controls',()=>{
  const combo=button('Slate ▼');
  combo.querySelector=()=>({textContent:'Slate'});
  const host=tab(row('Themes',combo));
  expect(themeControl(host,'Slate')?.control).toBe(combo);
  combo.getBoundingClientRect=()=>({width:0});
  expect(themeControl(host,'Slate')).toBeUndefined();
  const pending=select();
  pending.selectedIndex=-1;
  expect(themeControl(tab(row('Themes',pending)), 'Slate')).toBeUndefined();
});
