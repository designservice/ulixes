import { copyText } from '../clipboard';
import { Notice, setIcon } from 'obsidian';
import { historyHighlight } from '../history-diff';
import { comparisonDiff, type Dispute, type MergePlan, type Segment } from '../history-merge';
import type { Translator } from './prompts';

export type SourceLabel = { device: string; when: string };
type Sources = Record<'a'|'b',SourceLabel>;

function source(parent:HTMLElement, label:SourceLabel, current:string) {
  const head = parent.createDiv({cls:'ms-source-line'});
  if (label.when) {
    const icon = /iphone|phone/i.test(label.device) ? 'smartphone' : /ipad|tablet/i.test(label.device) ? 'tablet' : 'laptop';
    setIcon(head.createSpan({attr:{'aria-hidden':'true'}}),icon);
  }
  head.createEl('strong',{text:label.device});
  if (label.when) head.createEl('small',{text:label.when});
  if (current && label.when) head.createSpan({cls:'ms-current-badge',text:current});
}

function copyFragment(parent:HTMLElement, text:string, t:Translator) {
  const copy=parent.createEl('button',{cls:'ms-copy-change',attr:{type:'button'}});
  setIcon(copy.createSpan({attr:{'aria-hidden':'true'}}),'copy');
  copy.createSpan({text:t('复制','Copy')});
  const onCopy=async()=>{
    if (!copy.isConnected) return;
    try {
      await copyText(text, copy);
      if (copy.isConnected) new Notice(t('已复制修改','Change copied'),1600);
    } catch { if (copy.isConnected) new Notice(t('复制失败，请选择文字复制。','Select the text to copy it manually.')); }
  };
  copy.addEventListener('click',()=>void onCopy());
}

// The common text appears once on a phone, across both columns on a Mac.
// Preserve its position relative to every pair of changes, including gaps.
export function drawComparison(host:HTMLElement, a:string, b:string, labels:Sources,
  full:boolean, appended:false|'inside'|'end', t:Translator, title='', inline=false) {
  const changes=comparisonDiff(a,b);
  const grid=host.createDiv({cls:'ms-compare-columns'});
  const lines=a.split(/\r?\n/u);
  const sideHeader=(el:HTMLElement,side:'a'|'b')=>source(el,labels[side],side==='b'?t('当前正文','Current'):'');
  for (const side of ['a','b'] as const) {
    sideHeader(grid.createDiv({cls:'ms-source-header ms-side-'+side}),side);
  }
  let cursor=0;
  const common=(end:number)=>{
    if (!full || end<=cursor) return;
    // Skip a shared H1 only when it is already shown in the dialog header.
    const first=cursor===0 && title && lines[0]==='# '+title && a!==b ? 1 : cursor;
    const text=lines.slice(first,end).join('\n').replace(/^\n+|\n+$/gu,'');
    if (!text.trim()) return;
    for (const side of ['a','b'] as const) {
      const block=grid.createDiv({cls:'ms-common-text ms-side-'+side});
      if (side==='a') block.createEl('small',{text:t('相同内容','In both versions')});
      block.createDiv({text});
    }
  };
  for (const change of changes) {
    common(change.oldLine-1);
    for (const side of ['a','b'] as const) {
      const left=side==='a';
      const line=left?change.oldLine:change.newLine;
      const values=left?change.before:change.after;
      const row=grid.createDiv({cls:'ms-pair-side ms-side-'+side});
      sideHeader(row,side);
      const block=row.createDiv({cls:'ms-compare-change'});
      const bar=block.createDiv({cls:'ms-change-bar'});
      bar.createEl('small',{text:appended && changes.length===1
        ? appended==='end'?t('文末新增','Added at end'):t('新增段落','Added paragraph') :t('第 '+line+' 行','Line '+line)});
      const text=values.join('\n');
      if (text) copyFragment(bar,text,t);
      const body=block.createDiv({cls:'ms-source-text'});
      if (!text) body.textContent=values.length?'↵':t('（此处无文字）','(No text here)');
      else if (inline && !appended && change.before.length===1 && change.after.length===1) {
        const span=historyHighlight(change.before[0]!,change.after[0]!);
        body.append(span.prefix);
        const diff=left?span.removed:span.added;
        if (diff) body.createEl('mark',{text:diff});
        body.append(span.suffix);
      } else body.textContent=text;
    }
    cursor=change.oldLine-1+change.before.length;
  }
  common(lines.length);
  if (!changes.length) host.createDiv({cls:'ms-review-note',text:a===b?t('两份正文相同','Identical text'):t('仅换行格式不同','Only line endings differ')});
}

export function drawMergePreview(host:HTMLElement,parts:Segment[],labels:Sources,plain:boolean,
    plan:MergePlan,choices:Map<Dispute,string[]>,t:Translator) {
  const article=host.createDiv({cls:'ms-merge-text'});
  if (plain) {
    article.textContent=parts.map(p=>p.text).join('');
    return;
  }
  article.addClass('ms-merge-changes');
  const append=(value:string[],original:string[],side?:'a'|'b',manual=false)=>{
    const row=article.createDiv({cls:'ms-result-row'+(side?' ms-side-'+side:'')});
    const label=side?labels[side]:undefined;
    const name=label?label.device+(labels.a.device===labels.b.device?' · '+label.when:'')
      :manual?t('自己编辑','Edited'):t('两端','Both devices');
    row.createEl('strong',{text:name});
    const text=row.createDiv();
    if (original.length) text.createEl('del',{text:original.join(plan.separator)||'↵'});
    text.createDiv({text:value.length?value.join(plan.separator)||'↵':t('已删除','Deleted')});
  };
  if (plan.conflicts.length) {
    article.createEl('h3',{text:t('你的选择','Your choices')});
    for (const item of plan.conflicts) {
      const value=choices.get(item);
      if (value) append(value,item.base,value===item.a?'a':value===item.b?'b':undefined,true);
    }
  }
  const automatic=plan.pieces.filter(piece=>'value' in piece && (piece.original || piece.side));
  if (automatic.length || plan.direct?.some(p=>p.side)) {
    article.createEl('h3',{text:t('自动合并','Automatic changes')});
    for (const piece of automatic) if ('value' in piece) append(piece.value,piece.original??[],piece.side);
    for (const part of plan.direct??[]) if (part.side) append(part.text?[part.text.trim()]:[],[],part.side);
  }
}
