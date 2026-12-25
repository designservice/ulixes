import {expect, it} from 'vitest';
import {LocalPassword} from '../src/password';

function device(){
  const store = new Map<string,unknown>();
  const password = new LocalPassword({
    loadLocalStorage: key => store.get(key) ?? null,
    saveLocalStorage: (key,value) => { if (value === null) store.delete(key); else store.set(key,value); },
  });
  return {password, store};
}
const active = () => true;
const first = '模拟口令_2026🔐';
it('isolates devices, uses fresh salts, requires the current password and persists no plaintext',async()=>{
  const {password: a, store} = device();
  const b = device().password;
  expect(await a.update(null,'',first, active)).toBe(true);
  expect(b.read()).toBeNull();
  await b.update(null,'',first, active);
  const rec = a.read()!;
  expect(rec).not.toBe(b.read());
  expect(JSON.stringify([...store])).not.toContain(first);
  expect(await a.verify(rec, first)).toBe(true);
  expect(await a.update(rec, 'wrong', null, active)).toBe(false);
  expect(await a.update(rec, 'wrong', 'different password', active)).toBe(false);
  expect(await a.update(rec, first, 'different password', active)).toBe(true);
  expect(await a.verify(rec,first)).toBe(false);
  expect(await a.update(a.read(), 'different password', null, active)).toBe(true);
  expect(a.read()).toBeNull();
});
it('rejects short passwords, interrupted setup, stale updates and corrupt data',async()=>{
  const {password,store}=device();
  await expect(password.update(null,'','1234567',active)).rejects.toThrow();
  expect(await password.update(null,'',first,()=>false)).toBe(false);
  expect(password.read()).toBeNull();
  const [a,b]=await Promise.all([password.update(null,'',first,active),password.update(null,'',first,active)]);
  expect([a,b].filter(Boolean)).toHaveLength(1);
  store.set([...store.keys()][0]!, 'bad');
  expect(()=>password.read()).toThrow();
});

it('binds hints to the device and password generation, retiring previous hints',async()=>{
  const {password,store}=device();
  await password.update(null,'',first,active,'  月亮  ');
  const record=password.read()!;
  expect(password.hint(record)).toBe('月亮');
  expect(device().password.hint(record)).toBe('');
  expect(await password.update(record,'wrong','second password',active,'other')).toBe(false);
  expect(password.hint(record)).toBe('月亮');
  expect(await password.update(record,first,'second password',active,'云')).toBe(true);
  expect(password.hint(record)).toBe('');
  expect(password.hint(password.read()!)).toBe('云');
  expect([...store.values()]).not.toContain('月亮');
  await password.update(password.read(),'second password',null,active);
  expect(store.size).toBe(0);
});

it('removes the previous hint only after a successful password change with no new hint',async()=>{
  const {password,store}=device();
  await password.update(null,'',first,active,'original');
  const record=password.read()!;
  expect(await password.update(record,first,'new password',()=>false,'')).toBe(false);
  expect(password.hint(record)).toBe('original');
  expect(await password.update(record,first,'new password',active,'  ')).toBe(true);
  expect(password.hint(password.read()!)).toBe('');
  expect(store.size).toBe(1);
});

it('rejects hints containing passwords and refuses oversized hints',async()=>{
  const {password,store}=device();
  await expect(password.update(null,'','PasswordX',active,'xx ＰＡＳＳＷＯＲＤＸ')).rejects.toThrow();
  expect(store.size).toBe(0);
  await password.update(null,'',first,active,'original');
  const record=password.read()!;
  await expect(password.update(record,first,'second password',active,first)).rejects.toThrow();
  await expect(password.update(record,first,'next password',active,'a'.repeat(121))).rejects.toThrow();
  expect(password.hint(record)).toBe('original');
});

it('keeps the old hint and lock if the new verifier cannot be saved',async()=>{
  const {password,store}=device();
  await password.update(null,'',first,active,'original');
  const record=password.read()!;
  const failing = new LocalPassword({
    loadLocalStorage: k => store.get(k) ?? null,
    saveLocalStorage: (k,v) => {
      if (store.get(k)===record) throw Error('read only');
      if (v===null) store.delete(k); else store.set(k,v);
    },
  });
  await expect(failing.update(record,first,'second password',active,'staged')).rejects.toThrow();
  expect(password.hint(record)).toBe('original');
  expect([...store.values()]).not.toContain('staged');
  expect(await password.verify(record,first)).toBe(true);
});

it('changes to Mac-only in a single write only after both verifications succeed', async () => {
  const {password,store} = device();
  await password.update(null,'',first,active,'summer');
  const previous = password.read()!;
  let verified = 0;
  const mac = {keepMacOnly:true, confirm:async () => { verified++; return true; }};
  expect(await password.update(previous,'wrong',null,active,'',mac)).toBe(false);
  expect(verified).toBe(0);
  await expect(password.update(previous,first,null,active,'',{...mac,confirm:async()=>false})).rejects.toThrow();
  expect(password.read()).toBe(previous);
  expect(password.hint(previous)).toBe('summer');
  expect(await password.update(previous,first,null,active,'',mac)).toBe(true);
  const record = password.read()!;
  expect(record).toMatch(/^mac-v1:/);
  expect(store.size).toBe(1);
  expect(await password.verify(record,first)).toBe(false);
  expect(await password.update(record,'',null,active)).toBe(false);
  expect(await password.update(record,'',first,active)).toBe(false);
  expect(await password.update(record,'',first,active,'',{...mac,keepMacOnly:false})).toBe(true);
  expect(await password.verify(password.read()!,first)).toBe(true);
});

it('rejects stale Mac verification when the lock changed or the screen went away',async()=>{
  const {password} = device();
  let visible=true;
  expect(await password.update(null,'',null,()=>visible,'',{keepMacOnly:true,
    confirm:async()=>{visible=false;return true;}})).toBe(false);
  expect(password.read()).toBeNull();
  expect(await password.update(null,'',null,active,'',{keepMacOnly:true,
    confirm:async()=>{await password.update(null,'',first,active);return true;}})).toBe(false);
  expect(await password.verify(password.read()!,first)).toBe(true);
});
