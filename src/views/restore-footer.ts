import { Platform, setIcon, type App } from 'obsidian';
import type { Version } from '../sheet-history';

// Display-only metadata for Save as New Sheet. Never add it to Markdown,
// excerpts, history, the source file or ordinary duplicates.
type Origin = Pick<Version, 'name'|'time'|'kind'>;
const key = (id:string) => 'ulixes:restored-copy:' + id;
export function rememberOrigin(app:App,id:string,origin:Origin):void {
  const {name,time,kind}=origin;
  app.saveLocalStorage(key(id),{name,time,kind});
}

export function removeRestoreFooter(footer: HTMLElement | null): void {
  footer?.parentElement?.removeClass('ms-has-origin');
  footer?.remove();
}

export function syncRestoreFooter(app:App,host:HTMLElement,id:string|null,
  t:(zh:string,en:string)=>string,refresh:()=>void) {
  const old=host.querySelector<HTMLElement>('.ms-restore-origin');
  if (!id) {removeRestoreFooter(old);return;}
  let origin: Origin | undefined;
  try { origin=app.loadLocalStorage(key(id)) as Origin|undefined; }
  catch { removeRestoreFooter(old);return; }
  if (!origin || typeof origin.name!=='string' || !Number.isFinite(origin.time)) {removeRestoreFooter(old);return;}
  const parent=host.querySelector<HTMLElement>('.view-content .cm-sizer, .view-content .markdown-preview-sizer');
  if (!parent) {removeRestoreFooter(old);return;}
  if (old && old.parentElement===parent && old.dataset.sheet===id) return;
  removeRestoreFooter(old);
  const date=new Date(origin.time).toLocaleString(t('zh-CN','en-US'),{
    year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',
  });
  const label=origin.name ? t('「'+origin.name+'」','“'+origin.name+'”')
    : origin.kind==='auto' ? t('自动保存版本','autosave')
    : origin.kind==='before' ? t('恢复前保存','pre-restore version') : t('手动保存版本','saved version');
  const footer=parent.createDiv({cls:'ms-restore-origin',attr:{contenteditable:'false'}});
  if (Platform.isPhone) parent.addClass('ms-has-origin');
  footer.dataset.sheet=id;
  const full=t('恢复自','Restored from ')+label+' · '+date;
  if (Platform.isPhone) {
    const timestamp=new Date(origin.time);
    const short=timestamp.toLocaleString(t('zh-CN','en-US'),{
      ...(timestamp.getFullYear()!==new Date().getFullYear()?{year:'numeric'}:{}),
      month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
    });
    const info=footer.createSpan({cls:'ms-origin-info',attr:{title:full}});
    info.createSpan({text:t('恢复自','Restored from ')+label,cls:'ms-origin-label'});
    info.createSpan({text:'· '+short.replace(' at ',' '),cls:'ms-origin-time'});
  } else footer.createSpan({text:full});
  const close=footer.createEl('button',{attr:{type:'button','aria-label':t('移除来源注记','Remove source note')}});
  setIcon(close,'x');
  close.addEventListener('mousedown',e=>e.preventDefault());
  close.addEventListener('click',event=>{
    event.stopPropagation();
    app.saveLocalStorage(key(id),null);
    removeRestoreFooter(footer);
    refresh();
  });
}
