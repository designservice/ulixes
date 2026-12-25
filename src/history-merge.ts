import { historyDiff, tokenDiff, type HistoryChange } from './history-diff';
import type { Version } from './sheet-history';

export type Segment = { text:string; side?:'a'|'b' };

export function reviewMatch(pending:Version[], other:Version, body:string):Version|undefined {
  return pending.find(v=>v.body===body && v.id!==other.id && v.source!==other.source &&
    (!!other.mergeRoot && other.mergeRoot===v.mergeRoot ||
    [other.base,...other.resumeBases??[]].some(key=>key && (v.base===key || v.resumeBases?.includes(key)))));
}

// Do not infer ancestry from a timestamp or from matching prefixes alone.
export function sharedBase(a:Version,b:Version,all:Version[]):Version|undefined {
  const bases = (row:Version) => new Set([row.base,...row.resumeBases??[]].filter(Boolean));
  const right=bases(b);
  const common=[...bases(a)].filter(id=>right.has(id) && id!==a.digest && id!==b.digest);
  return common.length===1 ? all.find(v=>v.digest===common[0]) : undefined;
}

export function proposeMerge(base:string|undefined,a:string,b:string,reverse=false):Segment[]|undefined {
  if (a===b) return [{text:a}];
  if (base===undefined) return;
  return finishMerge(threeWay(base,a,b,reverse));
}

// Keep the pre-edit body recoverable locally without storing a second copy.
// Old histories omit 'at' because they only tracked terminal insertions.
export function insertionBase(row:Version):string|undefined {
  if (!row.append) return;
  const {length,at=length}=row.append;
  if (!Number.isSafeInteger(length) || !Number.isSafeInteger(at) ||
      length<1 || at<0 || at>length || length>=row.body.length) return;
  return row.body.slice(0,at)+row.body.slice(at+row.body.length-length);
}

// The entire original must survive on either side of a single inserted range.
// Prefer complete lines when repeated newlines permit multiple equivalent cuts.
export function insertion(base:string,after:string) {
  const size=after.length-base.length;
  if (size<=0 || !base.trim()) return;
  let hi=0,lo=base.length;
  while (hi<base.length && base[hi]===after[hi]) hi++;
  while (lo && base[lo-1]===after[lo-1+size]) lo--;
  if (lo>hi) return;
  let at=hi;
  if (at!==base.length) {
    while (at>lo && !(base[at-1]==='\n' && after[at+size-1]==='\n')) at--;
    if (at===lo && lo>0 && base[at-1]!=='\n') at=hi;
  }
  if (/[\uDC00-\uDFFF]/u.test(base.charAt(at)) || (base[at-1]==='\r' && base[at]==='\n')) return;
  const text=after.slice(at,at+size);
  return text.trim() ? {at,text,lo,hi} : undefined;
}

export function joinInsertions(base:string,a:string,b:string,reverse=false):Segment[]|undefined {
  const x=insertion(base,a),y=insertion(base,b);
  if (!x || !y || x.text.includes(y.text.trim()) || y.text.includes(x.text.trim())) return;
  const lines=new Set(x.text.split(/\r?\n/u).map(line=>line.trim()).filter(Boolean));
  if (y.text.split(/\r?\n/u).some(line=>lines.has(line.trim()))) return;
  // If the same insert could fall on either side of a whole repeated
  // paragraph, its ordering relative to another edit is not trustworthy.
  if ([x,y].some(s=>{
    const overlap=base.slice(s.lo,s.hi);
    return overlap.includes('\n') && overlap.length>=s.text.length;
  })) return;
  // Character offsets can cut through a word or an emoji. Let the token
  // merge handle words; leave complex grapheme sequences for review.
  const word=/[\p{Script=Latin}\p{N}_]/u;
  if ([x,y].some(s=>!s.text.includes('\n') && (
      word.test(base.charAt(s.at-1)) && word.test(base.charAt(s.at)) ||
      /[\u200d\p{M}\p{Extended_Pictographic}]/u.test(base.slice(Math.max(0,s.at-3),s.at+3)+s.text)))) return;
  const left:Segment={side:'a',text:x.text},right:Segment={side:'b',text:y.text};
  if (x.at===y.at) {
    const at=x.at;
    const complete=(at===0 || base[at-1]==='\n') && [x,y].every(s=>s.text.endsWith('\n'))
      || (at===base.length || base[at]==='\n' || base.slice(at,at+2)==='\r\n') && [x,y].every(s=>/^\r?\n/u.test(s.text));
    if (!complete) return;
    if (at===base.length) {
      const [first,last]=reverse?[right,left]:[left,right];
      const newline=base.includes('\r\n')?'\r\n':'\n';
      const end=first.text.match(/(?:\r?\n)+$/u)?.[0]??'';
      const start=last.text.match(/^(?:\r?\n)+/u)?.[0]??'';
      const gap=newline.repeat(Math.max(0,3-(end+start).split('\n').length));
      return [{text:base},first,{text:gap},last];
    }
    return [{text:base.slice(0,at)},...(reverse?[right,left]:[left,right]),{text:base.slice(at)}];
  }
  // Overlapping candidate offsets may represent two edits to the same word.
  if (x.lo<=y.hi && y.lo<=x.hi) return;
  const [first,last]=x.at<y.at?[x.at,y.at]:[y.at,x.at];
  return [{text:base.slice(0,first)},x.at<y.at?left:right,{text:base.slice(first,last)},
    x.at<y.at?right:left,{text:base.slice(last)}];
}

// All coordinates are in the common ancestor. A zero-width edit is an
// insertion, not a replacement of the line following it.
type Side='a'|'b';
type Edit={start:number;end:number;value:string[];side:Side};
export type Dispute={base:string[];a:string[];b:string[];line:number};
type Piece={value:string[];side?:Side;original?:string[]}|Dispute;
export type MergePlan={pieces:Piece[];conflicts:Dispute[];separator:string;direct?:Segment[];prefix?:string;suffix?:string};

// A run of adjacent edits may include a deleted or newly inserted
// paragraph. Pair only mutual, unique, ordered matches. No positional
// guessing across an ambiguous gap. Bound the work for a rewritten chapter.
function anchors(before:string[],after:string[]):[number,number][] {
  if (!before.length || !after.length || before.length*after.length>4096) return [];
  const grams=(text:string)=>{
    const chars=Array.from(text.slice(0,512).trim());
    return new Set(chars.slice(1).map((c,i)=>chars[i]!+c));
  };
  const a=before.map(grams),b=after.map(grams);
  const scores=a.map(left=>b.map(right=>{
    let common=0;
    for (const token of left) if (right.has(token)) common++;
    return 2*common/Math.max(1,left.size+right.size);
  }));
  const best=(values:number[])=>{
    const max=Math.max(...values);
    return max>=0.4 && values.indexOf(max)===values.lastIndexOf(max)?values.indexOf(max):-1;
  };
  const result:[number,number][]=[];
  let last=-1;
  for (const [i,row] of scores.entries()) {
    const j=best(row);
    if (j<0 || best(scores.map(r=>r[j]!))!==i) continue;
    if (j<=last) return [];
    result.push([i,j]);last=j;
  }
  return result;
}

function edits(base:string[],next:string[],side:Side,lines:boolean):Edit[] {
  const result:Edit[]=[];
  for (const change of tokenDiff(base,next)) {
    const start=change.oldLine-1;
    const {before,after}=change;
    let x=0,y=0;
    const gap=(end:number,until:number)=>{
      if (lines && until===y && end>x) {
        // Preserve a neighboring clean deletion even if the other side
        // modified one paragraph inside a longer deleted run.
        while (x<end) {result.push({start:start+x,end:start+x+1,value:[],side});x++;}
      } else if (lines && end-x===until-y) {
        while(x<end) {
          result.push({start:start+x,end:start+x+1,value:[after[y++]!],side});x++;
        }
      } else if (end>x || until>y) result.push({start:start+x,end:start+end,value:after.slice(y,until),side});
      x=end;y=until;
    };
    if (lines && (before.length>1 || after.length>1)) {
      for (const [i,j] of anchors(before,after)) {gap(i,j);gap(i+1,j+1);}
    }
    gap(before.length,after.length);
  }
  return result;
}

function same(a:string[],b:string[]) {
  return a.length===b.length && a.every((v,i)=>v===b[i]);
}
function applyRange(base:string[],start:number,end:number,group:Edit[],side:Side) {
  const result:string[]=[];
  let pos=start;
  for (const edit of group) if (edit.side===side) {
    for (;pos<edit.start;pos++) result.push(base[pos]!);
    for (const item of edit.value) result.push(item);
    pos=edit.end;
  }
  for (;pos<end;pos++) result.push(base[pos]!);
  return result;
}

// Never splice a Latin word, number, emoji sequence or combining mark.
// For longer paragraphs fall back to a line-level decision.
function inlineMerge(base:string,a:string,b:string):string|undefined {
  if (!base || !a || !b || base.length+a.length+b.length>8192 ||
      /[\u200d\p{M}\p{Extended_Pictographic}]/u.test(base+a+b)) return;
  const x=insertion(base,a),y=insertion(base,b);
  if (x && y && x.lo<=y.hi && y.lo<=x.hi) return;
  const split=(s:string)=>s.match(/[\p{Script=Latin}\p{N}_]+|./gu)??[];
  const plan=combine(split(base),split(a),split(b),false,'');
  return finishMerge(plan)?.map(p=>p.text).join('');
}

function combine(base:string[],a:string[],b:string[],reverse:boolean,separator:string):MergePlan {
  const lines=separator!=='';
  const pending=[...edits(base,a,'a',lines),...edits(base,b,'b',lines)]
    .sort((x,y)=>x.start-y.start || x.end-y.end);
  const pieces:Piece[]=[],conflicts:Dispute[]=[];
  let pos=0;
  for (let i=0;i<pending.length;) {
    const first=pending[i++]!;
    const start=first.start;
    let end=first.end;
    const group=[first];
    while (i<pending.length) {
      const next=pending[i]!;
      // Connected overlaps form one conflict. An insertion at the edge
      // belongs outside a changed line, but inside a word it is ambiguous.
      if (next.start>end || (next.start===end && !(start===end && next.end===end)
          && lines)) break;
      group.push(next);end=Math.max(end,next.end);i++;
    }
    if (pos<start) pieces.push({value:base.slice(pos,start)});
    pos=end;
    const original=base.slice(start,end);
    const x=applyRange(base,start,end,group,'a'),y=applyRange(base,start,end,group,'b');
    if (same(x,y)) {pieces.push({value:x,...same(x,original)?{}:{original}});continue;}
    if (same(x,original)) {pieces.push({value:y,side:'b',original});continue;}
    if (same(y,original)) {pieces.push({value:x,side:'a',original});continue;}
    if (lines && start===end) {
      const left=new Set(x.map(s=>s.trim()).filter(Boolean));
      if (left.size && y.some(s=>s.trim()) && !y.some(s=>left.has(s.trim()))) {
        const pair:Piece[]=[{value:x,side:'a'},{value:y,side:'b'}];
        pieces.push(...(reverse?pair.reverse():pair));
        continue;
      }
    }
    if (lines && original.length===1 && x.length===1 && y.length===1) {
      const value=inlineMerge(original[0]!,x[0]!,y[0]!);
      if (value!==undefined) {pieces.push({value:[value],original});continue;}
    }
    const dispute={base:original,a:x,b:y,line:start*(separator.split('\n').length-1)+1};
    conflicts.push(dispute);pieces.push(dispute);
  }
  if (pos<base.length) pieces.push({value:base.slice(pos)});
  return {pieces,conflicts,separator};
}

// The LF following frontmatter and an optional final newline are
// document boundaries, not extra lines belonging to a deleted paragraph.
function paragraphs(texts:string[],newline:string) {
  const prefix=texts.every(s=>s.startsWith(newline))?newline:'';
  const suffix=texts.every(s=>s.endsWith(newline))?newline:'';
  const split=(s:string)=>s.slice(prefix.length,s.length-suffix.length).split(newline+newline);
  if (!texts.every(s=>split(s).every(line=>line.length && !/[\r\n]/u.test(line)))) return;
  return {prefix,suffix,split};
}

// Keep blank lines out of the LCS. Otherwise a deleted paragraph shifts
// the comparison by one row for every adjacent replacement before it.
export function comparisonDiff(a:string,b:string):HistoryChange[] {
  const layout=paragraphs([a,b],a.includes('\r\n')?'\r\n':'\n');
  if (!layout) return historyDiff(a,b);
  const left=layout.split(a),right=layout.split(b);
  const start=layout.prefix?2:1;
  let delta=0;
  return edits(left,right,'b',true).map(({start:i,end,value})=>{
    const before=left.slice(i,end);
    const oldLine=start+i*2,newLine=oldLine+delta*2;
    delta+=value.length-before.length;
    return {oldLine,newLine,before:before.flatMap((s,n)=>n?['',s]:[s]),after:value.flatMap((s,n)=>n?['',s]:[s])};
  });
}

export function threeWay(base:string,a:string,b:string,reverse=false):MergePlan {
  const newline=base.includes('\r\n')?'\r\n':'\n';
  // Keep blank paragraph separators with their paragraph. Otherwise deleting
  // successive paragraphs can appear to delete the same empty line twice.
  const layout=paragraphs([base,a,b],newline);
  const uniform=!!layout || [base,a,b].every(s=>!s.split(newline+newline).some(line=>/[\r\n]/u.test(line)));
  const separator=uniform && base.includes(newline+newline)?newline+newline:newline;
  const direct=(parts:Segment[]):MergePlan=>({direct:parts,pieces:[],conflicts:[],separator});
  if (a===b) return direct([{text:a}]);
  if (a===base || b===base) return direct([{side:a===base?'b':'a',text:a===base?b:a}]);
  const joined=joinInsertions(base,a,b,reverse);
  if (joined) return direct(joined);
  const split=layout && separator!==newline?layout.split:(s:string)=>s?s.split(separator):[];
  const original=split(base),left=split(a),right=split(b);
  const x=insertion(base,a),y=insertion(base,b);
  // Avoid reinterpreting ambiguous insertions or line-ending conversions
  // as independent replacements, even if one LCS alignment would allow it.
  if ((x && y && (x.text.includes('\n') || y.text.includes('\n')) && x.lo<=y.hi && y.lo<=x.hi &&
       (x.at===y.at || [x,y].some(s=>s.hi-s.lo>=s.text.length) ||
        ![x,y].every(s=>s.text.includes('\n')))) ||
      (!layout && [base,a,b].some(s=>/[\r\n]/u.test(s.split(separator).join(''))))) {
    const conflict={base:original,a:left,b:right,line:1};
    return {pieces:[conflict],conflicts:[conflict],separator};
  }
  if (layout && separator!==newline && (layout.prefix || layout.suffix)) {
    const plan=combine(original,left,right,reverse,separator);
    if (layout.prefix) for(const item of plan.conflicts) item.line++;
    return {...plan,prefix:layout.prefix,suffix:layout.suffix};
  }
  return combine(original,left,right,reverse,separator);
}

// A missing choice must never be serialized as a deletion.
export function finishMerge(plan:MergePlan,choices:Map<Dispute,string[]>=new Map()):Segment[]|undefined {
  if (plan.direct) return plan.direct;
  const result:Segment[]=[];
  if (plan.prefix) result.push({text:plan.prefix});
  let started=false;
  for (const piece of plan.pieces) {
    const value='value' in piece?piece.value:choices.get(piece);
    if (!value) return;
    if (!value.length) continue;
    const side='value' in piece?piece.side:value===piece.a?'a':value===piece.b?'b':undefined;
    const text=(started?plan.separator:'')+value.join(plan.separator);
    const prev=result[result.length-1];
    if (prev && prev.side===side) prev.text+=text;
    else result.push({text,side});
    started=true;
  }
  if (plan.suffix) result.push({text:plan.suffix});
  return result;
}
