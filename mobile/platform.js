import {Buffer} from 'buffer';
import packageInfo from '../package.json';
import {disk,primeFiles,releaseFiles} from './shims/fs.js';
import revisionIndex from './revision-index.cjs';
import storeModule from '../core/store.cjs';
import davModule from '../core/dav.cjs';
const {Store}=storeModule,{Sync,normalizeConfig}=davModule;
const pending=new Map(),listeners=[],closeListeners=[];
function nativeCall(op,args={},signal){return new Promise((resolve,reject)=>{const id=crypto.randomUUID();if(signal?.aborted){reject(Error('连接已取消'));return;}const abort=()=>{pending.delete(id);window.RiyeNative.cancel(id);reject(Error('连接已取消'));};if(signal)signal.addEventListener('abort',abort,{once:true});pending.set(id,{resolve,reject,cleanup:()=>signal?.removeEventListener('abort',abort)});window.RiyeNative.request(JSON.stringify({id,op,args}));});}
window.__riyeReply=r=>{const callback=pending.get(r.id);if(!callback)return;pending.delete(r.id);callback.cleanup();if(r.ok)callback.resolve(r.value);else callback.reject(Error(r.error));};
window.__riyePause=()=>window.dispatchEvent(new Event('riye-pause'));
window.__riyeBack=()=>window.dispatchEvent(new Event('riye-back'));
window.__riyeClose=()=>closeListeners.forEach(fn=>fn());
window.__riyeKeyboard=open=>document.body?.classList.toggle('keyboard-open',open);

// Network uses Android's HTTP client, so private HTTP WebDAV is independent of
// the local page origin, CORS and browser proxy settings.
globalThis.fetch=async(url,options={})=>{
 const result=await nativeCall('http',{url:String(url),method:options.method||'GET',headers:options.headers||{},body:options.body==null?null:Buffer.from(options.body).toString('base64')},options.signal);
 const bytes=Buffer.from(result.body||'','base64');
 const body={async *[Symbol.asyncIterator](){if(bytes.length)yield bytes;},cancel:async()=>{}};
 return {status:result.status,body,headers:new Headers(result.headers||{})};
};
let config=null,store,sync,initializing;
const opening={started:0,files:0,reread:0,elapsed:0};
const readMany=ids=>nativeCall('read-revisions',{ids});
async function loadStore(){
 opening.started=performance.now();
 const snapshot=await nativeCall('startup');
 opening.files=snapshot.revisions.length;
 const indexedRevisions=await revisionIndex.openIndex(snapshot,{
  readMany:async ids=>{const texts=await readMany(ids);opening.reread+=texts.length;return texts;},
  readOne:id=>disk('read-revision',{id}),saveIndex:text=>nativeCall('save-index',{text}),
  invalidate:()=>{try{disk('remove',{path:'/data/startup-v1.idx'});}catch{}},
  progress:(done,total)=>{const line=document.querySelector('#view [role=status] p');if(line)line.textContent='正在整理本地索引… '+done+' / '+total;}
 });
 primeFiles(snapshot);
 try{store=new Store('/data',{deviceName:'手机',indexedRevisions});}finally{releaseFiles();}
 configureBackups();sync=new Sync(store,notify);
 store.prepareRetention=()=>revisionIndex.loadBodies(store.revisions.values(),readMany);
}
async function history(){
 const current=[];
 for(const id of store.entities.keys())if(id.startsWith('note:'))current.push(store.get(id).revision);
 await revisionIndex.loadBodies(current,readMany);
 return store.history();
}
async function memos(includeDeleted){
 const current=[];
 for(const [id,ids]of store.entities)if(id.startsWith('memo:')){
  const r=store.get(id).revision;
  if(includeDeleted&&r?.deleted){for(const key of ids)current.push(store.revisions.get(key));}
  else if(r&&!r.deleted)current.push(r);
 }
 await revisionIndex.loadBodies(current,readMany);
 return store.memos(includeDeleted);
}
async function versions(id){
 await revisionIndex.loadBodies(store.all(id),readMany);
 return store.versions(id);
}
function snapshot(){return{manifest:store.backupManifest(),revisionIds:[...store.revisions.keys()],assetIds:store.assetIds()};}
function configureBackups(){let backedUpDay=null;
 store.exportBackup=file=>{const missing=store.status().missingPhotos;if(missing)throw Error('还有 '+missing+' 张图片尚未下载，请先同步');disk('backup',{path:file,...snapshot()});return file;};
 store.autoBackup=()=>{const day=new Date().toLocaleDateString();if(!store.revisions.size||backedUpDay===day)return;try{disk('auto-backup',snapshot());backedUpDay=day;}catch(e){store.warnings=['自动备份暂未完成：'+e.message];}};
}
const notify=data=>listeners.forEach(fn=>fn(data));
function changed(){notify({...store.status(),running:!!sync.running});}
function publicConfig(){return {...config,password:'',hasPassword:!!config.password,auto:false};}
let imageToken=null,recovery=null;
async function recoverMedia(){if(!store||imageToken||recovery)return recovery||false;recovery=(async()=>{
 const media=await nativeCall('pending-media');if(imageToken||!media||!media.images?.length||!/^note:\d{4}-\d{2}-\d{2}:(intent|diary)$/.test(media.entityId))return false;
 const record=store.get(media.entityId),blocks=structuredClone(record.revision?.payload?.blocks||[{id:crypto.randomUUID(),kind:'text',text:''}]);let count=0;
 for(const img of media.images)if(!blocks.some(b=>b.kind==='image'&&b.assetId===img.assetId)){blocks.push({id:crypto.randomUUID(),kind:'image',assetId:img.assetId,caption:''});count++;}
 if(count)store.save({entityId:media.entityId,parents:record.revision?[record.revision.id]:[],payload:{blocks},historyMode:'draft'});
 await nativeCall('ack-media',{token:media.token});changed();return !!count;
})();try{return await recovery;}finally{recovery=null;}}
window.__riyeRecoverMedia=()=>recoverMedia().then(changed=>{if(changed)window.dispatchEvent(new Event('riye-reload'));}).catch(()=>{});
async function init(){
 if(!initializing)initializing=(async()=>{
  const [,raw]=await Promise.all([loadStore(),nativeCall('load-config')]);
  config=normalizeConfig({...raw,auto:false});
  await recoverMedia();
 })();
 await initializing;
 const status=store.status();
 if(!opening.elapsed)opening.elapsed=performance.now()-opening.started;
 return{config:publicConfig(),status,version:packageInfo.version+' Android'};
}
async function restore(source){
 if(sync.running)throw Error('请等同步结束后再恢复备份');
 const result=await nativeCall('open-restore',{name:source||null});if(!result)return null;
 const entries={get:name=>Buffer.from(disk('zip-read',{name}),'base64'),*[Symbol.iterator](){for(const name of result.names)yield[name,this.get(name)];}};
 try{await revisionIndex.loadBodies(store.revisions.values(),readMany);const restored=store.restoreEntries(entries);changed();return restored;}finally{disk('zip-close');}
}
window.daybook={
 platform:'android',assetUrl:id=>'https://appassets.androidplatform.net/data-assets/'+id,
 init,day:async day=>store.getDay(day),history,plans:async()=>store.plans(),versions,memos,
 save:async data=>{const r=store.save(data);changed();return r;},checkpoint:async data=>{const r=store.checkpoint(data);changed();return r;},addImage:async bytes=>{const r=store.addAsset(bytes);changed();return r;},pickImages:async context=>{const r=await nativeCall('pick-images',context);imageToken=r?.token||null;changed();return r?.images||[];},ackImages:async()=>{if(imageToken)await nativeCall('ack-media',{token:imageToken});imageToken=null;},
 deleteDay:async data=>{const r=store.deleteDay(data);changed();return r;},setDeviceName:async name=>{const r=store.setDeviceName(name);changed();return r;},
 sync:()=>sync.run({...config}),saveConfig:async raw=>{if(sync.running)throw Error('请等待同步结束后再修改连接');const next=normalizeConfig({...raw,password:raw.password===''&&raw.keepPassword!==false?config.password:raw.password,auto:false});await nativeCall('save-config',next);config=next;store.updateRemote({lastError:null});changed();return publicConfig();},
 testConnection:raw=>new davModule.Dav({...raw,password:raw.password||config.password,auto:false}).test(),
 cloudUsage:()=>new davModule.Dav(config).usage(),
 previewRetention:policy=>sync.run({...config},{preview:policy}),applyRetention:proposal=>sync.run({...config},{apply:proposal}),
 exportBackup:()=>{if(store.status().missingPhotos)throw Error('还有图片尚未下载，请先同步');return nativeCall('export-backup',snapshot());},restoreBackup:()=>restore(),backups:()=>Promise.resolve(disk('list-backups')),restoreNamedBackup:name=>restore(name),
 openData:async()=>await nativeCall('storage-info')+'。本次本地加载 '+(opening.elapsed/1000).toFixed(2)+' 秒，复用 '+(opening.files-opening.reread)+' 份索引，补读 '+opening.reread+' 份记录。',
 openBackups:()=>Promise.resolve(disk('list-backups')),closeReady:()=>nativeCall('finish'),
 onSync:fn=>listeners.push(fn),onBeforeClose:fn=>closeListeners.push(fn)
};
