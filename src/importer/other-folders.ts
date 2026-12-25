import { isOtherFolderPath, otherFolderBase, pathKey, validRoot, safeRoots, type LibraryRoots } from '../library-paths';
import { joinPath, sanitizeName } from '../utils';

export interface OtherPlan {root:string; parent:string; reuse:boolean}
export function otherPlan(paths:string[],roots:LibraryRoots,existing:string[],canReuseImports:boolean):OtherPlan {
  const parents=new Set(paths.map(p=>p.split('/')[0]??''));
  const parent=parents.size===1 ? paths[0]?.split('/')[0]??'' : '';
  const preferred=parent ? sanitizeName(parent,'Imports') : 'Imports';
  const stem=validRoot(preferred) && !preferred.includes('/') ? preferred : 'Imports';
  if (!safeRoots(roots)) throw new Error('Invalid library folders');
  const base=otherFolderBase(roots);
  const seen=new Set(existing.map(pathKey));
  const imports=joinPath(base,'Imports');
  if (!parent && canReuseImports && existing.includes('Imports') && isOtherFolderPath(imports,roots)) {
    return {root:imports,parent,reuse:true};
  }
  let name=stem;
  for (let i=2;seen.has(pathKey(name)) || !isOtherFolderPath(joinPath(base,name),roots);i++) name=stem+' '+i;
  const root=joinPath(base,name);
  return {root,parent,reuse:false};
}
export function otherGroup(groupPath:string,parent:string) {
  if (!parent) return groupPath;
  if (groupPath===parent) return '';
  if (!groupPath.startsWith(parent+'/')) throw Error('Import source changed');
  return groupPath.slice(parent.length+1);
}
