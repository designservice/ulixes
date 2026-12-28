import { drawComparison, drawMergePreview } from './edit-comparison';
import { insertion, insertionBase, joinInsertions, finishMerge, threeWay, reviewMatch, sharedBase, type Dispute, type MergePlan } from '../history-merge';
import { PrivateModal as Modal } from '../private-modal';
import { userMessage } from '../user-message';
import { Platform, setIcon, Notice, type App, type TFile } from 'obsidian';
import { type SheetHistory, type Snapshot, type Version } from '../sheet-history';
import { deriveSheetDisplay } from '../repository';
import { historyDiff, historyHighlight } from '../history-diff';
import { onPromptEnter, promptForConfirmation, type Translator } from './prompts';

export function firstChange(a: string, b: string): number | null {
  if (a === b) return null;
  let line = 1;
  for (let i = 0; i < a.length && a[i] === b[i]; i++) if (a[i] === '\n') line++;
  return line;
}

export class SheetHistoryModal extends Modal {
  private busy = false;
  private closed = false;
  private stopWatching?: () => void;

  constructor(app: App, private readonly history: SheetHistory, private readonly file: TFile,
    private readonly t: Translator, private readonly refreshed: () => void,
    private readonly createCopy: (content: string, origin:Pick<Version,'name'|'kind'|'time'>) => Promise<void>,
    private readonly exportBackup: (snapshot: Snapshot) => Promise<void>,
    private reviewOnOpen=false) { super(app); }

  private stopVersions?:()=>void;
  private resize?:ResizeObserver;
  private current?:Snapshot;
  private selected?:Version;
  private mode:'old'|'diff'|'current'='old';
  private showDetail=false;
  private versions:Version[]=[];
  private deciding=false;
  private backToComparison?:()=>void;
  private decisionHeading='';
  private reviewing: Version[]=[];
  private dirty=false;
  private sidebar!:HTMLElement;
  private exportButton!:HTMLButtonElement;
  private list!:HTMLElement;
  private detail!:HTMLElement;
  private status!:HTMLElement;
  private back!:HTMLButtonElement;
  private title!:HTMLElement;
  private heading!:HTMLElement;

  onOpen(): void {
    const {t,contentEl:el}=this;
    this.titleEl.addClass('ms-version-title');
    this.titleEl.parentElement?.addClass('ms-version-header');
    this.heading=this.titleEl.createSpan({text:t('历史版本','Version History')});
    this.setSheetClasses('ms-writer-dialog','ms-history-dialog','ms-version-browser');
    el.addClass('ms-version-panel');
    this.title=this.titleEl.createSpan({cls:'ms-history-sheet'});
    this.back=this.icon('chevron-left',t('返回历史版本','Back to versions'),'ms-history-back',()=>{
      if (this.backToComparison) {this.backToComparison();return;}
      const wasComparing=this.deciding;
      this.deciding=false;this.showDetail=false;this.layout();
      if (wasComparing) this.renderPreview();
      this.refreshIfNeeded();this.list.querySelector<HTMLButtonElement>('[aria-current=true]')?.focus();
    });
    this.status=el.createDiv({cls:'ms-history-state',attr:{role:'status'}});
    this.sidebar=el.createDiv({cls:'ms-history-sidebar'});
    this.list=this.sidebar.createDiv({cls:'ms-history-list'});
    const tools=this.sidebar.createDiv({cls:'ms-history-tools'});
    const save=this.tool(tools,'plus',t('保存版本','Save Version'),t('保存当前版本','Save Current Version'));
    save.addEventListener('click',()=>void this.run(async()=>{
      const current=this.current;
      if (!current) return;
      const name=await new Promise<string|null>(done=>new KeepVersion(this.app,t,done).open());
      if (name===null || this.closed) return;
      const rows=await this.history.save(this.file,'manual',name,current);
      if (!this.closed) await this.load(rows[0]?.id);
    }));
    this.exportButton=this.tool(tools,'download',t('导出历史','Export History'),t('导出历史版本','Export Version History'));
    this.exportButton.disabled=true;
    this.exportButton.addEventListener('click',()=>void this.run(async()=>{
      if (this.current && this.selected) await this.exportBackup(this.current);
    }));
    this.detail=el.createDiv({cls:'ms-history-reader'});
    this.layout();
    // Obsidian initially focuses the first button before the version list loads.
    // Start at the heading and keep normal Tab focus indicators for keyboard users.
    if (!Platform.isMobile) {
      this.titleEl.tabIndex=-1;
      this.titleEl.ownerDocument.defaultView?.requestAnimationFrame(()=>{
        if (!this.closed && this.titleEl.ownerDocument.activeElement===save) this.titleEl.focus({preventScroll:true});
      });
    }
    this.resize=new ResizeObserver(()=>this.layout());
    this.resize.observe(el);
    this.stopWatching=this.history.observe(()=>this.updateStatus());
    this.stopVersions=this.history.observeVersions(key=>{
      if (!key || !this.current || key===this.current.key) {
        this.dirty=true;
        this.refreshIfNeeded();
      }
    });
    void this.run(async()=>{
      await this.history.checkpoint?.(this.file);
      if (this.closed) return;
      await this.load();
      void this.history.sync?.sync();
    });
  }

  private tool(parent:HTMLElement,icon:string,label:string,title:string) {
    const button=parent.createEl('button',{attr:{type:'button',title,'aria-label':title}});
    setIcon(button.createSpan({attr:{'aria-hidden':'true'}}),icon);
    button.createSpan({text:label});
    return button;
  }

  private icon(name:string,label:string,cls:string,click:()=>void) {
    const button=this.modalEl.createEl('button',{cls:'clickable-icon '+cls,attr:{type:'button','aria-label':label}});
    setIcon(button,name);
    button.addEventListener('click',click);
    return button;
  }

  private layout() {
    const compact=Platform.isPhone || (this.contentEl.clientWidth>0 && this.contentEl.clientWidth<620);
    const reading=compact && this.showDetail && !!this.selected;
    this.modalEl.toggleClass('ms-history-compact',compact);
    if (!this.deciding) {
      this.backToComparison=undefined;
      this.modalEl.removeClass('ms-decision-preview');
    }
    this.heading.textContent=this.deciding?this.decisionHeading:this.t('历史版本','Version History');
    this.back.hidden=!reading && !this.deciding;
    this.sidebar.hidden=reading || this.deciding;
    this.modalEl.toggleClass('ms-deciding',this.deciding);
    this.detail.hidden=compact && !reading;
    if (this.current) this.title.textContent=reading && !this.deciding && this.selected
      ? this.date(this.selected)+' · '+this.time(this.selected)+' · '+this.source(this.selected)
      : deriveSheetDisplay(this.current.raw,this.t('空白文稿','Empty Sheet')).title;
  }

  private source(v:Version) {
    return v.origin || (Platform.isIosApp?'iPhone':Platform.isMacOS?'Mac':this.t('本机','This device'));
  }
  private time(v:Version) {
    const d=new Date(v.time);
    return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
  }
  private date(v:Version) {
    const d=new Date(v.time),today=new Date();
    if (d.toDateString()===today.toDateString()) return this.t('今天','Today');
    today.setDate(today.getDate()-1);
    if (d.toDateString()===today.toDateString()) return this.t('昨天','Yesterday');
    return d.toLocaleDateString(this.t('zh-CN','en-US'),{year:'numeric',month:'short',day:'numeric'});
  }

  private earlier=false;
  private updateStatus() {
    if (this.closed || !this.history.readable) return;
    const {history:h,status:el,t}=this;
    // The automatic history queue is independent of saving the sheet itself.
    const failed=h.failed(this.file);
    const text=failed ? h.status(this.file) : (h.sync?.active && !this.current?.key.startsWith('id:') && this.current
      ? t('这篇文稿的历史版本只能保存在本机。','This sheet’s versions are saved only on this device.')
      : h.sync?.active && h.sync.issue ? t('部分版本暂未同步，已保留本机历史。','Some versions could not sync. Local versions are kept.') : '');
    el.empty();
    el.hidden=!text;
    if (text) el.createSpan({text});
    if (this.earlier) {
      el.hidden=false;
      el.createDiv({text:t('找不到早期版本？在历史版本设置中导出本机全部版本，再按正文查找。',
        'Missing older versions? Export all local versions in history settings and search the exported file by text.')});
    }
    if (failed) el.createEl('button',{text:t('重试','Retry')}).addEventListener('click',()=>h.retry(this.file));
    this.refreshIfNeeded();
  }

  private refreshIfNeeded() {
    if (!this.dirty || this.busy || this.closed || !this.history.readable) return;
    if (this.deciding) {
      if (this.current && !this.history.needsReview(this.current.key)) {
        // Never discard a user's in-progress choices or free text.
        if (!this.backToComparison || (this.detail.querySelector('.ms-resolutions') &&
            !this.detail.querySelector('.ms-resolution-choice[aria-pressed=true]'))) this.close();
        else {
          this.detail.querySelectorAll<HTMLButtonElement>('.ms-pair-footer button').forEach(btn=>btn.disabled=true);
          const message=this.detail.querySelector('.ms-pair-footer > span');
          if (message) message.textContent=this.t('冲突已在其他设备处理，请先复制需要保留的文字。','Resolved elsewhere. Copy any text you want to keep.');
        }
        return;
      }
      if (this.backToComparison) return;
      this.reviewOnOpen=true;
    }
    void this.run(()=>this.load());
  }

  onClose(): void {
    this.closed=true;this.backToComparison=undefined;
    this.stopWatching?.();this.stopVersions?.();this.resize?.disconnect();
    this.contentEl.empty();this.selected=undefined;this.current=undefined;this.reviewing=[];this.versions=[];
  }

  private async run(action:()=>Promise<void>):Promise<void> {
    if (this.closed || this.busy || !this.history.readable) return;
    this.busy=true;
    try { await action(); }
    catch (error) {
      if (!this.closed) new Notice(userMessage(error,this.t));
      if (!this.closed && !this.current) this.close();
    } finally { this.busy=false;this.refreshIfNeeded(); }
  }

  private async load(prefer?:string):Promise<void> {
    this.dirty=false;
    const current=await this.history.snapshot(this.file);
    if (this.current && this.current.key!==current.key) {this.close();return;}
    this.earlier=await this.history.hasEarlierHistory?.(this.file,current) ?? false;
    const versions=(await this.history.list(current)).slice().sort((a,b)=>b.time-a.time);
    if (this.closed) return;
    if (!this.history.readable) {this.dirty=true;return;}
    this.versions=versions;
    this.exportButton.disabled=!versions.length;
    const previous=this.selected;
    const unchanged=this.current?.raw===current.raw;
    this.current=current;
    this.reviewing=versions.filter(v=>v.conflict && this.history.needsReview?.(current.key,v.id));
    const review=this.reviewOnOpen && (this.reviewing.find(v=>v.body!==current.body)??this.reviewing[0]);
    if (review) this.deciding=true;
    this.reviewOnOpen=false;
    const selected=review || versions.find(v=>v.id===(prefer??previous?.id));
    if (!selected) this.showDetail=false;
    // Keep the same place in the timeline if a removed version disappears.
    const next=previous && !selected ? versions.find(v=>v.time<=previous.time) : undefined;
    this.selected=selected ?? next ?? (previous ? versions.at(-1) : versions[0]);
    const selectionChanged=this.selected?.id!==previous?.id;
    if (review) {this.showDetail=true;this.mode=review.body===current.body?'old':'diff';}
    else if (selectionChanged) this.mode='old';
    const {list,t}=this;
    const offset=list.scrollTop;
    const focused=list.contains(list.ownerDocument.activeElement);
    list.empty();
    if (!versions.length) list.createDiv({cls:'ms-history-empty',text:this.history.automatic
      ? t('还没有历史版本。编辑后会自动保留。','No versions yet. Edits will be saved automatically.')
      : t('还没有历史版本。可以先保存当前版本。','No versions yet. Save the current version to get started.')});
    let group='',section=list;
    for (const entry of versions) {
      const day=this.date(entry);
      if (day!==group) {
        list.createEl('h3',{text:day});group=day;
        section=list.createDiv({cls:'ms-history-day'});
      }
      const btn=section.createEl('button',{cls:'ms-history-row',attr:{type:'button','aria-current':String(this.selected===entry),
        title:new Date(entry.time).toLocaleString()}});
      btn.createEl('strong',{text:this.time(entry)});
      btn.createSpan({text:this.source(entry),cls:'ms-history-origin'});
      const pending=entry.conflict && this.history.needsReview?.(current.key,entry.id);
      const kind=pending?t('待处理','Needs review'):entry.resolves?t('冲突处理结果','Conflict resolved'):entry.conflict?t('单独保留的修改','Saved separately'):entry.kind==='before'?t('恢复前保存','Saved Before Restore'):
        entry.name || (entry.kind==='auto'?t('自动保存','Automatic'):t('手动保留','Manual'));
      btn.createSpan({cls:pending?'ms-history-kind ms-history-conflict':'ms-history-kind',text:kind});
      setIcon(btn.createSpan({cls:'ms-history-next',attr:{'aria-hidden':'true'}}),'chevron-right');
      btn.addEventListener('click',()=>{
        if (this.busy || !this.history.readable) return;
        list.querySelector('[aria-current=true]')?.setAttribute('aria-current','false');
        btn.setAttribute('aria-current','true');
        this.selected=entry;this.showDetail=true;this.mode='old';
        this.renderPreview();this.layout();
        if (this.sidebar.hidden) this.back.focus({preventScroll:true});
      });
    }
    if (this.deciding && (!this.selected || !this.reviewing.includes(this.selected))) this.deciding=false;
    this.layout();
    if (review) {
      const match=reviewMatch(this.reviewing,review,current.body);
      const verified=match ? await this.history.mergeBase(review,match,versions).catch(()=>undefined) : undefined;
      if (this.closed || !this.history.readable) return;
      this.reviewPair(review,current,verified);
    } else if ((!this.deciding && this.mode==='diff') || selectionChanged || !unchanged || !selected || selected.digest!==previous?.digest || selected.conflict!==previous.conflict) this.renderPreview();
    this.updateStatus();
    list.scrollTop=prefer ? 0 : offset;
    const active=list.querySelector<HTMLButtonElement>('[aria-current=true]');
    if (active && selectionChanged && (previous || review) && !this.sidebar.hidden) {
      const row=active.getBoundingClientRect(), bounds=list.getBoundingClientRect();
      if (row.top<bounds.top) list.scrollTop+=row.top-bounds.top;
      else if (row.bottom>bounds.bottom) list.scrollTop+=row.bottom-bounds.bottom;
    }
    if (focused) active?.focus({preventScroll:true});
  }

  private renderPreview() {
    const {detail:el,current,selected:v,t}=this;
    el.empty();
    if (!v || !current) {el.createDiv({cls:'ms-history-empty',text:t('选择版本以预览正文','Select a version to preview')});return;}
    if (this.deciding) {this.reviewPair(v,current);return;}
    const page=el.createDiv({cls:'ms-history-page'});
    const tools=page.createDiv({cls:'ms-preview-tools'});
    const identical=v.body===current.body;
    const modes=identical ? undefined : tools.createDiv({cls:'ms-version-modes'});
    if (identical) {
      this.mode='old';
      const status=tools.createDiv({cls:'ms-history-match',attr:{role:'status'}});
      setIcon(status.createSpan({attr:{'aria-hidden':'true'}}),'circle-check');
      status.createSpan({text:t('正文与当前文稿相同','Text matches the current sheet')});
    }
    const preview=page.createDiv({cls:'ms-history-text',attr:{tabindex:'0'}});
    const diff=page.createDiv({cls:'ms-version-diff',attr:{tabindex:'0'}});
    const footer=el.createDiv({cls:'ms-restore-bar'});
    const removeLabel=t('从本机移除此版本','Remove from This Device');
    const remove=this.tool(footer,'odyssey-trash',t('移除','Remove'),removeLabel);
    remove.addClass('ms-restore-remove');
    remove.addEventListener('click',()=>this.applyVersion('remove'));
    const copy=footer.createEl('button',{cls:'ms-restore-copy',attr:{type:'button'},text:t('另存为新文稿','Save as New Sheet')});
    copy.addEventListener('click',()=>this.applyVersion('copy'));
    {
      const label=t('恢复到此版本','Restore This Version');
      const restore=footer.createEl('button',{cls:'ms-restore-original',attr:{type:'button','aria-label':label}});
      restore.disabled=identical;
      restore.createSpan({text:label});
      restore.createSpan({text:label.length>10 ? t('恢复','Restore') : label});
      restore.addEventListener('click',()=>this.applyVersion('restore'));
    }
    const show=()=>{
      for (const button of Array.from(modes?.children ?? [])) button.setAttribute('aria-pressed',String(button.getAttribute('data-mode')===this.mode));
      footer.hidden=false;
      el.querySelector('.ms-review-note')?.toggleAttribute('hidden',this.mode==='current');
      preview.hidden=this.mode==='diff';diff.hidden=!preview.hidden;
      if (preview.hidden) {
        if (!diff.childElementCount) this.renderDiff(diff,v,current.body);
        diff.scrollTop=0;
      } else {
        preview.textContent=this.mode==='current'?current.body:v.body;
        preview.scrollTop=0;
      }
    };
    if (modes) for (const [key,text] of [['old',t('所选版本','Version')],['diff',t('对比','Compare')],['current',t('当前文稿','Current')]] as const) {
      const button=modes.createEl('button',{text,cls:'ms-version-mode',attr:{type:'button','data-mode':key}});
      button.addEventListener('click',()=>{
        if (this.busy || this.closed || !this.history.readable) return;
        if (key==='diff' && this.reviewing.includes(v)) {
          this.deciding=true;
          this.showDetail=true;
          this.reviewPair(v,current);
          return;
        }
        this.mode=key;
        show();
      });
    }
    show();
  }

  private applyVersion(action:'copy'|'restore'|'remove') {
    const {t,current,selected,history}=this;
    if (!current || !selected || this.detail.hidden) return;
    if (action==='restore' && current.body===selected.body) return;
    const when=this.date(selected)+' '+this.time(selected)+' · '+this.source(selected);
    const target=selected.name ? selected.name+' ('+when+')' : when;
    void this.run(async()=>{
      if (action==='copy') {
        if (!await promptForConfirmation(this.app,t('另存为新文稿？','Save as new sheet?'),
          t('用 '+target+' 的正文在同一组中新建文稿，沿用当前笔记和附件链接。原文稿保持不变。',
            'Create a sheet in this group with the text from '+target+' and the current notes and attachment links. The original stays unchanged.'),
          t('新建文稿','New Sheet'),t,'primary') || this.closed) return;
        const content=await history.contentForCopy(this.file,current,selected.id);
        if (!this.closed) {await this.createCopy(content,selected);this.close();}
      } else if (action==='restore') {
        if (!await promptForConfirmation(this.app,t('恢复到此版本？','Restore this version?'),
          target,
          t('恢复','Restore'),t) || this.closed) return;
        await history.restore(this.file,current,selected.id);this.refreshed();this.close();
      } else {
        if (!await promptForConfirmation(this.app,t('从本机移除此版本？','Remove from this device?'),
          t('仅从本机移除 '+target+'。文稿和其他设备上的版本都会保留。',
            'Remove '+target+' from this device only. Your sheet and versions on other devices will stay intact.'),
          t('移除版本','Remove Version'),t) || this.closed) return;
        await history.remove(current,selected.id);
      }
    });
  }

  private reviewPair(other:Version,current:Snapshot,initialBase?:string) {
    const {t,detail,history}=this;
    const match=reviewMatch(this.reviewing,other,current.body);
    const base=match && sharedBase(other,match,this.versions);
    const label=(row:Version)=>this.source(row)+' · '+this.date(row)+' '+this.time(row);
    const a=label(other),b=match?label(match):t('当前文稿','Current sheet');
    const stamp=(v:Version)=>({device:this.source(v),when:
      (new Date(v.time).toDateString()===new Date().toDateString()?'':this.date(v)+' · ')+this.time(v)});
    const labels={a:stamp(other),b:match?stamp(match):{device:b,when:''}};
    // A recovered boundary is a display hint only, never permission to write.
    const original=base?.body ?? other.original ?? insertionBase(other) ?? (match && (match.original ?? insertionBase(match)));
    const x=original ? insertion(original,other.body) : undefined;
    const y=original ? insertion(original,current.body) : undefined;
    const appended=x && y && x.at===y.at && original && joinInsertions(original,other.body,current.body)
      ? x.at===original.length ? 'end' : 'inside' : false;
    let full=true,reverse=!!match && other.digest>match.digest,plain=true;
    let verified:string|undefined,plan:MergePlan|undefined;
    const choices=new Map<Dispute,string[]>();
    const changePlan=()=>{
      plan=verified===undefined?undefined:threeWay(verified,other.body,current.body,reverse);
    };
    verified=initialBase;
    changePlan();
    const button=(root:HTMLElement,text:string,click:()=>void,primary=false)=>{
      const btn=root.createEl('button',{text,cls:primary?'mod-cta':'',attr:{type:'button'}});
      btn.addEventListener('click',()=>{if(!this.busy && !this.closed && history.readable)click();});
      return btn;
    };
    const render=(stage:'compare'|'a'|'b'|'merge'|'resolve')=>{
      this.decisionHeading=stage==='resolve'?t('处理冲突','Resolve conflicts'):stage==='compare'?t('版本对比','Compare versions'):stage==='merge'?t('合并预览','Merge preview'):t('确认版本','Confirm version');
      const backToChoices=stage==='merge' && !!plan?.conflicts.length;
      this.backToComparison=stage==='compare'?undefined:()=>render(backToChoices?'resolve':'compare');
      this.back.setAttribute('aria-label',backToChoices?t('返回冲突','Back to conflicts'):this.backToComparison?t('返回对比','Back to comparison'):t('返回历史版本','Back to versions'));
      this.modalEl.toggleClass('ms-decision-preview',!!this.backToComparison);
      this.layout();
      detail.empty();
      const page=detail.createDiv({cls:'ms-history-page'});
      const nav=page.createDiv({cls:'ms-pair-nav'});
      const scroll=page.createDiv({cls:'ms-pair-scroll',attr:{tabindex:'0'}});
      const footer=detail.createDiv({cls:'ms-pair-footer'});
      if (stage==='compare') {
        const modes=nav.createDiv({cls:'ms-pair-modes'});
        for (const [value,name] of [[true,t('全文对比','Full text')],[false,t('只看差异','Differences')]] as const) {
          button(modes,name,()=>{full=value;render('compare');}).setAttribute('aria-pressed',String(value===full));
        }
        drawComparison(scroll,other.body,current.body,labels,full,appended,t,this.title.textContent ?? '',!!base && !(x && y));
        if(other.body===current.body) {
          button(footer,t('保留当前文稿','Keep current sheet'),()=>render('b'),true);
          return;
        }
        // A sheet arriving before its history has no confirmed device name.
        // Keep the dates in the comparison header and use short action labels.
        const sameDevice=match && this.source(match)===this.source(other);
        const keep=(name:string)=>t('保留 '+name+' 版本','Keep '+name);
        button(footer,keep(sameDevice?a:this.source(other)),()=>render('a'));
        button(footer,match?keep(sameDevice?b:this.source(match)):t('保留当前文稿','Keep current sheet'),()=>render('b'));
        const merge=button(footer,plan?.conflicts.length?t('逐处选择','Resolve conflicts'):t('合并两份修改','Merge edits'),()=>void this.run(async()=>{
          if (!plan && match) {
            verified=await history.mergeBase(other,match,this.versions);
            if (this.closed || !history.readable || !page.isConnected) return;
            reverse=other.digest>match.digest;
            changePlan();
          }
          render(plan?.conflicts.length?'resolve':'merge');
        }),true);
        setIcon(merge.createSpan({attr:{'aria-hidden':'true'}}),'git-merge');
        return;
      }
      nav.hidden=true;
      if (stage==='resolve' && plan) {
        const {conflicts,separator}=plan;
        const list=scroll.createDiv({cls:'ms-resolutions'});
        const intro=list.createDiv({cls:'ms-resolution-intro'});
        intro.createEl('strong',{text:t('选择要保留的内容','Choose what to keep')});
        button(intro,t('对比全文','Compare full texts'),()=>render('compare'));
        const count=footer.createSpan({attr:{'aria-live':'polite'}});
        const preview=button(footer,t('预览合并结果','Preview merge'),()=>render('merge'),true);
        const refresh=()=>{
          const remaining=conflicts.length-choices.size;
          if (!history.needsReview(current.key)) return;
          preview.disabled=remaining>0;
          count.textContent=remaining?t('还有 '+remaining+' 处待选择',remaining+' remaining')
            :t('已处理全部冲突','All conflicts resolved');
        };
        list.createEl('p',{text:t('其他修改会自动合并。','Other edits will be merged automatically.')});
        for (const [index,item] of conflicts.entries()) {
          const card=list.createDiv({cls:'ms-resolution'});
          const original=item.base.join(separator)||t('原文为空','Empty');
          const row=card.createDiv({cls:'ms-resolution-head'});
          row.createEl('strong',{text:t('原文','Original')});
          if (original.length<90) row.createSpan({text:original});
          else {
            const originalEl=row.createEl('details');
            originalEl.createEl('summary',{text:t('第 '+item.line+' 行','Line '+item.line)});
            originalEl.createDiv({text:original});
          }
          const options=card.createDiv({cls:'ms-resolution-options'});
          const editor=card.createEl('textarea',{attr:{'aria-label':t('编辑第 '+(index+1)+' 处','Edit conflict '+(index+1))}});
          const edit=button(card,t('自己编辑','Edit manually'),()=>{select();editor.focus();});
          edit.addClass('ms-resolution-choice');
          const pairs=new Map<HTMLButtonElement,string[]>();
          const select=(value?:string[])=>{
            choices.set(item,value??(editor.value?editor.value.split(separator):[]));
            refresh();
            editor.hidden=!!value;
            if(value) editor.value=value.join(separator);
            edit.setAttribute('aria-pressed',String(!value));
            for (const [btn,choice] of pairs) btn.setAttribute('aria-pressed',String(choice===value));
          };
          for (const side of ['a','b'] as const) {
            const value=item[side],src=labels[side];
            const option=button(options,'',()=>select(value));
            option.addClass('ms-resolution-choice');
            pairs.set(option,value);
            option.createEl('strong',{text:src.device===labels[side==='a'?'b':'a'].device?src.device+' · '+src.when:src.device});
            option.createSpan({text:value.length?value.join(separator)||t('空行','Blank line'):t('删除这段','Delete this passage')});
            setIcon(option.createSpan({cls:'ms-choice-mark'}),'check');
          }
          const chosen=choices.get(item);
          const custom=chosen && chosen!==item.a && chosen!==item.b;
          editor.value=(custom?chosen:item.b).join(separator);
          editor.hidden=true;
          editor.addEventListener('input',()=>select());
          if (chosen) select(custom?undefined:chosen);
        }
        refresh();
        return;
      }
      const merging=stage==='merge';
      const parts=merging && plan ? finishMerge(plan,choices) : undefined;
      if (merging && plan && !parts) {render('resolve');return;}
      let body=stage==='a'?other.body:current.body;
      if (parts && plan) {
        body=parts.map(p=>p.text).join('');
        nav.hidden=false;
        if (appended && !plan?.conflicts.length) {
          const swap=button(nav,t('调换顺序','Swap order'),()=>{reverse=!reverse;changePlan();render(stage);});
          setIcon(swap.createSpan({attr:{'aria-hidden':'true'}}),'arrow-up-down');
        }
        const modes=nav.createDiv({cls:'ms-pair-modes'});
        for (const [value,name] of [[true,t('合并后全文','Merged text')],[false,t('修改明细','Changes')]] as const) {
          button(modes,name,()=>{plain=value;render('merge');}).setAttribute('aria-pressed',String(plain===value));
        }
        drawMergePreview(scroll,parts,labels,plain,plan,choices,t);
      } else if (merging) {
        scroll.addClass('ms-manual-merge');
        drawComparison(scroll,other.body,current.body,labels,false,false,t);
        const hint=t('请根据上面的差异编辑合并结果。','Edit the combined text using the differences above.');
        scroll.createEl('p',{text:hint});
        const editor=scroll.createEl('textarea',{attr:{'aria-label':hint}});
        editor.value=body;
        editor.addEventListener('input',()=>{body=editor.value;});
      } else {
        scroll.createEl('strong',{text:stage==='a'?a:b});
        scroll.createDiv({cls:'ms-merge-text',text:body});
      }
      footer.createSpan({text:t('两份原文都会保留在历史版本中。','Both originals will remain in Version History.')});
      const confirm=button(footer,merging?t('确认合并','Confirm merge'):t('确认保留','Confirm choice'),()=>void this.run(async()=>{
        if (merging && !parts && body===current.body) {
          new Notice(t('请编辑合并结果，或返回选择保留当前文稿。','Edit the result or go back to keep the current sheet.'));
          return;
        }
        if (parts && match && await history.mergeBase(other,match,await history.list(current))!==verified) {
          throw new Error(t('原稿已变化，请重新对比。','The original changed. Compare again.'));
        }
        await history.resolveEdits(this.file,current,other,match,body,parts?base:undefined);
        this.refreshed();this.close();
        new Notice(merging?t('已合并两份修改','Edits merged'):t('已保留所选版本','Selected version kept'),3000);
      }),true);
      setIcon(confirm.createSpan({attr:{'aria-hidden':'true'}}),'check');
    };
    render(plan?.conflicts.length?'resolve':'compare');
  }

  private renderDiff(root: HTMLElement, version: Version, currentBody: string): void {
    // Preview the exact replacement the Restore button will make. Adjacent
    // history rows can be independent edits from two different devices.
    const changes = historyDiff(currentBody, version.body);
    const t = this.t;
    const count = changes.length;
    root.createDiv({ cls: 'ms-change-title', text: count
      ? t('恢复到此版本将改动 ' + count + ' 处', 'Restoring this version would make ' + count + (count === 1 ? ' change.' : ' changes.'))
      : t('仅换行格式不同', 'Only line endings differ') });
    let cursor = 0;
    const more = () => {
      const end = Math.min(cursor + 40, count);
      for (; cursor < end; cursor++) {
        const {before: oldLines, after: newLines, oldLine, newLine} = changes[cursor]!;
        const group = root.createDiv({ cls: 'ms-change-group' });
        const heading = (text: string) => group.createDiv({ cls: 'ms-change-label', text });
        const lines = (rows: string[]) => rows.map(s => s || '↵').join('\n');
        // Clearing a line leaves a placeholder, not a newly inserted newline.
        // Preserve standalone blank-line edits and the underlying Markdown.
        const single = oldLines.length === 1 && newLines.length === 1;
        const cleared = single && newLines[0] === '';
        const filled = single && oldLines[0] === '';
        if (!oldLines.length || !newLines.length || cleared || filled) {
          const added = !oldLines.length || filled;
          const rows = added ? newLines : oldLines;
          heading(added ? t('将添加 · 第 ' + newLine + ' 行', 'Will add · Line ' + newLine)
            : t('将移除 · 第 ' + oldLine + ' 行', 'Will remove · Line ' + oldLine));
          group.createDiv({cls:'ms-change-text'}).createEl(added?'ins':'del',{text:lines(rows)});
          continue;
        }
        const title = single && oldLine === 1 && newLine === 1 && oldLines[0]!.startsWith('# ') && newLines[0]!.startsWith('# ');
        heading(title ? t('标题', 'Title') : t('正文 · 第 ' + oldLine + ' 行', 'Text · Line ' + oldLine));
        const oldText = lines(oldLines).slice(title ? 2 : 0), newText = lines(newLines).slice(title ? 2 : 0);
        const span = single ? historyHighlight(oldText, newText)
          : { prefix: '', removed: oldText, added: newText, suffix: '' };
        const pair = group.createDiv({cls: title ? 'ms-change-pair ms-title-edit' : 'ms-change-pair'});
        const row = (label: string, mark: 'ins'|'del', changed: string) => {
          pair.createSpan({cls:'ms-change-side', text:label});
          const value = pair.createDiv({cls:'ms-change-text'});
          value.append(span.prefix);
          if (changed) value.createEl(mark,{text:changed});
          value.append(span.suffix);
        };
        row(t('当前','Current'), 'del', span.removed);
        row(t('恢复后','Restored'), 'ins', span.added);
      }
      if (cursor < changes.length) {
        const next = root.createEl('button', { text: t('显示更多变化', 'Show more changes'), attr: { type: 'button' } });
        next.addEventListener('click', () => { next.remove(); more(); });
      }
    };
    more();
  }
}

class KeepVersion extends Modal {
  constructor(app:App,private t:Translator,private done:(value:string|null)=>void) {super(app);}
  onOpen():void {
    const {t,contentEl:el}=this;
    this.setSheetClasses('ms-writer-dialog','ms-version-name');
    this.titleEl.setText(t('保存当前版本','Save Current Version'));
    el.createEl('p',{text:t('保留当前文稿的正文，不受自动版本数量限制。','Keep the current sheet text beyond the automatic version limit.')});
    const label=t('版本名（可选）','Version name (optional)');
    const field=el.createEl('input',{attr:{type:'text',maxlength:'100',placeholder:label,'aria-label':label}});
    const actions=el.createDiv({cls:'ms-confirm-actions'});
    actions.createEl('button',{text:t('取消','Cancel')}).addEventListener('click',()=>this.close());
    const save=actions.createEl('button',{cls:'mod-cta',text:t('保留','Save')});
    save.addEventListener('click',()=>{this.done(field.value);this.close();});
    onPromptEnter(field,()=>save.click());field.focus();
  }
  onClose():void { this.contentEl.empty();this.done(null); }
}
