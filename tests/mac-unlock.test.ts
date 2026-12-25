import {afterEach, expect, it, vi} from 'vitest';
import {Platform, type App} from 'obsidian';
import {MacUnlock} from '../src/mac-unlock';

vi.mock('obsidian', () => ({Platform:{isMacOS:true,isDesktopApp:true,isMobile:false}}));
afterEach(() => { Object.assign(Platform,{isMacOS:true,isMobile:false}); });

function device() {
  const prefs = new Map<string,unknown>();
  const provider = {apiVersion:1,available:vi.fn(()=>true),authenticate:vi.fn(async()=>true)};
  const registry = {'ulixes-touch-id':provider};
  const client = new MacUnlock({
    plugins:{plugins:registry},
    loadLocalStorage:(key:string)=>prefs.get(key),
    saveLocalStorage:(key:string,value:unknown)=>prefs.set(key,value),
  } as unknown as App);
  return {client,provider,registry,prefs};
}

it('keeps enrollment local and sends only mode and language to the companion',async()=>{
  const {client,prefs,provider}=device();
  const record='a'.repeat(32)+':'+'b'.repeat(64);
  expect(client.enrolled(record)).toBe(false);
  expect(await client.confirm(true,true,()=>true)).toBe(true);
  expect(provider.authenticate).toHaveBeenCalledWith(true,true);
  client.set(record,true);
  expect([...prefs.values()]).toEqual(['a'.repeat(32)]);
  expect(client.enrolled(record)).toBe(true);
  expect(device().client.enrolled(record)).toBe(false);
  expect(client.enrolled('c'+record.slice(1))).toBe(false);
  client.set(record,false);
  expect(client.enrolled(record)).toBe(false);
});
it('rejects a late reply after a lock change or extension replacement', async()=>{
  const {client,registry,provider}=device();
  let active=true;
  const pending=client.confirm(false,false,()=>active);
  active=false;
  expect(await pending).toBe(false);
  const old=client.confirm(false,false,()=>true);
  registry['ulixes-touch-id']={...provider};
  expect(await old).toBe(false);
});
it('requires explicit success and does not ask on mobile or non-Mac desktops', async()=>{
  const {client,provider}=device();
  provider.authenticate.mockRejectedValueOnce(Error('cancel'));
  expect(await client.confirm(false,false,()=>true)).toBe(false);
  provider.authenticate.mockResolvedValueOnce(false);
  expect(await client.confirm(false,false,()=>true)).toBe(false);
  Object.assign(Platform,{isMobile:true});
  expect(client.provider()).toBeNull();
  Object.assign(Platform,{isMobile:false,isMacOS:false});
  expect(client.provider()).toBeNull();
  expect(provider.authenticate).toHaveBeenCalledTimes(2);
});

it('distinguishes a missing, disabled, unavailable and ready Mac companion', () => {
  const plugins: Record<string,unknown> = {};
  const manifests: Record<string,unknown> = {};
  const client = new MacUnlock({plugins:{plugins, manifests}} as unknown as App);
  expect(client.status()).toBe('missing');
  manifests['ulixes-touch-id'] = {};
  expect(client.status()).toBe('disabled');
  const {provider} = device();
  plugins['ulixes-touch-id'] = provider;
  provider.available.mockReturnValue(false);
  expect(client.status()).toBe('unavailable');
  provider.available.mockReturnValue(true);
  expect(client.status()).toBe('ready');
});

it('checks status without starting the companion and only enables on an explicit request',async()=>{
  const plugins={plugins:{} as Record<string,unknown>,manifests:{'ulixes-touch-id':{}},enabledPlugins:new Set<string>(),enablePluginAndSave:vi.fn(async(id:string)=>{
    plugins.enabledPlugins.add(id);
    plugins.plugins[id]=device().provider;
  })};
  const mac=new MacUnlock({plugins} as unknown as App);
  expect(mac.status()).toBe('disabled');
  expect(plugins.enablePluginAndSave).not.toHaveBeenCalled();
  expect(await mac.enableCompanion()).toBe(true);
  expect(mac.status()).toBe('ready');
  delete plugins.plugins['ulixes-touch-id'];
  expect(mac.status()).toBe('inactive');
  expect(await mac.enableCompanion()).toBe(false);
  expect(plugins.enablePluginAndSave).toHaveBeenCalledTimes(1);
  plugins.enabledPlugins.clear();
  Object.assign(Platform,{isMobile:true});
  expect(await mac.enableCompanion()).toBe(false);
  expect(plugins.enablePluginAndSave).toHaveBeenCalledTimes(1);
});

it('suggests installation once, skips normal password fallback and respects turning Touch ID off',()=>{
  const {client,registry,provider}=device();
  const record='r'.repeat(32);
  delete (registry as Partial<typeof registry>)['ulixes-touch-id'];
  expect(client.suggestion(record,'v1')).toBe('install');
  expect(client.suggestion(record,'v2')).toBeNull();
  registry['ulixes-touch-id']=provider;
  expect(client.suggestion(record,'v2')).toBe('setup');
  expect(client.suggestion(record,'v2')).toBeNull();
  client.set(record,true);
  expect(client.suggestion(record,'v2')).toBeNull();
  client.set(record,false);
  expect(client.suggestion(record,'v3')).toBeNull();
});

it('offers restoration after an update only for a stopped plugin with previous consent',()=>{
  const prefs = new Map();
  const record='r'.repeat(32);
  const plugins={plugins:{},manifests:{'ulixes-touch-id':{}},enabledPlugins:new Set<string>()};
  const mac=new MacUnlock({plugins,loadLocalStorage:(k:string)=>prefs.get(k),
    saveLocalStorage:(k:string,v:unknown)=>prefs.set(k,v)} as unknown as App);
  mac.set(record,true);
  expect(mac.suggestion(record,'v1')).toBe('restore');
  expect(mac.suggestion(record,'v1')).toBeNull();
  plugins.enabledPlugins.add('ulixes-touch-id');
  expect(mac.suggestion(record,'v2')).toBeNull();
  plugins.enabledPlugins.clear();
  expect(mac.suggestion(record,'v2')).toBe('restore');
  expect(mac.enrolled(record)).toBe(true);
  expect(plugins.enabledPlugins.size).toBe(0);
});

it('never recommends Mac unlock on mobile, other desktops or a Mac reporting no Touch ID',()=>{
  const {client,provider,prefs}=device();
  provider.available.mockReturnValue(false);
  expect(client.suggestion('record','v1')).toBeNull();
  Object.assign(Platform,{isMobile:true});
  expect(client.suggestion('record','v1')).toBeNull();
  Object.assign(Platform,{isMacOS:false,isMobile:false});
  expect(client.suggestion('record','v1')).toBeNull();
  expect(prefs.size).toBe(0);
});

it('uses a Mac login capable provider even while biometrics are locked out',async()=>{
  const {client,provider,registry}=device();
  expect(await client.confirm(false,false,()=>true,true)).toBe(false);
  provider.available.mockReturnValue(false);
  Object.assign(provider,{supportsMacLogin:()=>true});
  expect(client.provider()).toBeNull();
  expect(await client.confirm(false,true,()=>true,true)).toBe(true);
  expect(provider.authenticate).toHaveBeenLastCalledWith(false,true,true);
  provider.authenticate.mockResolvedValueOnce(false);
  expect(await client.confirm(false,false,()=>true,true)).toBe(false);
  const pending=client.confirm(false,false,()=>true,true);
  registry['ulixes-touch-id']={...provider};
  expect(await pending).toBe(false);
  Object.assign(Platform,{isMobile:true});
  expect(client.provider(true)).toBeNull();
});

it('retries a stalled enabled extension only after startup and still requires authentication', async()=>{
  const workspace = {layoutReady:false};
  const plugins = {enabledPlugins:new Set(['ulixes-touch-id']), manifests:{'ulixes-touch-id':{}},
    enablePlugin:vi.fn(),enablePluginAndSave:vi.fn()};
  const mac = new MacUnlock({workspace,plugins} as unknown as App);
  await mac.retryInactive();
  expect(plugins.enablePlugin).not.toHaveBeenCalled();
  workspace.layoutReady=true;
  await mac.retryInactive();
  expect(plugins.enablePlugin).toHaveBeenCalledWith('ulixes-touch-id');
  expect(await mac.confirm(false,false,()=>true,true)).toBe(false);
  plugins.enabledPlugins.clear();
  await mac.retryInactive();
  expect(plugins.enablePlugin).toHaveBeenCalledTimes(1);
  expect(plugins.enablePluginAndSave).not.toHaveBeenCalled();
});
