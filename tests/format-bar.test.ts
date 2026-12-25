import { getActiveViewOfType } from './mocks/obsidian';
import { describe, it, expect, vi } from 'vitest';
import type { MarkdownView } from 'obsidian';
import { Menu } from './mocks/obsidian';
import { syncFormatBar } from '../src/views/format-bar';

function fixture() {
  const commands = { executeCommandById: vi.fn() };
  const workspace = { getActiveViewOfType, activeLeaf: null as unknown, setActiveLeaf(leaf: unknown) { this.activeLeaf = leaf; } };
  const view = {
    app: { commands, workspace }, editor: {focus: vi.fn()}, leaf: {view: null as unknown},
    file: {}, getMode: () => 'source',
  };
  view.leaf.view = view;
  let writable = true;
  class Node {
    children: Node[] = [];
    events: Record<string, Function> = {};
    attrs = new Map();
    isConnected = true;
    get firstElementChild() {return this.children[0];}
    setAttribute(k: string,v:string) {this.attrs.set(k,v);}
    getAttribute(k: string) {return this.attrs.get(k);}
    addEventListener(k: string, cb: Function) {this.events[k] = cb;}
    createEl() {const child = new Node(); this.children.push(child); return child;}
    getBoundingClientRect() {return {left:10,bottom:34};}
    getClientRects() {return [1];}
    remove() {this.isConnected = false;}
    click() {this.events.click!();}
  }
  const actions = {ownerDocument:{createElement:()=>new Node()},bars:[] as Node[],
    prepend(bar:Node){this.bars.push(bar);}, querySelector(){return this.bars.find(b=>b.isConnected);}};
  const sync = () => syncFormatBar(actions as unknown as HTMLElement, view as unknown as MarkdownView,
    (_,en)=>en,()=>writable);
  sync();
  return {sync,view,workspace,commands,actions,lock:()=>{writable=false;},buttons:actions.bars[0]!.children};
}

describe('format bar', () => {
  it('retains the selection, targets the correct pane and reuses the controls', () => {
    const f=fixture();
    f.sync();
    expect(f.actions.bars).toHaveLength(1);
    const preventDefault=vi.fn();
    f.buttons[0]!.events.mousedown!({preventDefault});
    expect(preventDefault).toHaveBeenCalledOnce();
    f.buttons.slice(0,3).forEach(b=>b.click());
    expect(f.workspace.activeLeaf).toBe(f.view.leaf);
    expect(f.commands.executeCommandById.mock.calls.flat()).toEqual(['editor:toggle-bold','editor:toggle-italics','editor:insert-link']);
    f.lock();
    f.buttons[0]!.click();
    expect(f.commands.executeCommandById).toHaveBeenCalledTimes(3);
  });
  it('collapses inline actions into the menu and drops stale menu commands', () => {
    const f=fixture();
    f.buttons[0]!.getClientRects=()=>[];
    f.buttons[3]!.click();
    const items=Menu.lastShown!.items.filter(x=>x!=='separator');
    expect(items.map(item=>item.icon)).toEqual(['bold','odyssey-italic','f7-link','odyssey-paragraph',
      'heading-1','heading-2','heading-3','heading-4','heading-5','heading-6','quote','list','list-ordered']);
    expect(items.slice(0,4).map(i=>i.title)).toEqual(['Bold','Italic','Insert link','Paragraph']);
    items[4]!.clickHandler!();
    expect(f.commands.executeCommandById).toHaveBeenCalledWith('editor:set-heading-1');
    f.view.file={};
    items[5]!.clickHandler!();
    f.view.getMode=()=>'preview';
    f.sync();
    expect(f.actions.querySelector()).toBeUndefined();
    f.buttons[0]!.click();
    expect(f.commands.executeCommandById).toHaveBeenCalledOnce();
  });
});

it('offers registered Markdown operations only and ignores stale and locked menu choices',()=>{
  const f=fixture();
  const ids=['set-heading-6','toggle-highlight','toggle-strikethrough','toggle-code','toggle-comments','insert-codeblock',
    'insert-horizontal-rule','insert-footnote','insert-table'];
  Object.assign(f.commands,{commands:Object.fromEntries(ids.map(id=>['editor:'+id,{}]))});
  f.buttons[3]!.click();
  const items=Menu.lastShown!.items.filter(i=>i!=='separator');
  expect(items.map(i=>i.title)).toEqual(['Heading 6','Highlight','Strikethrough','Inline code','Comment','Code block',
    'Horizontal rule','Footnote','Table']);
  for(const item of items) item.clickHandler!();
  expect(f.commands.executeCommandById.mock.calls.flat()).toEqual(ids.map(id=>'editor:'+id));
  f.lock();
  items[1]!.clickHandler!();
  expect(f.commands.executeCommandById).toHaveBeenCalledTimes(ids.length);
});
