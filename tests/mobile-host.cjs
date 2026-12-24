const {app,BrowserWindow,protocol,ipcMain}=require('electron');const fs=require('fs'),path=require('path'),crypto=require('crypto');const {Store}=require('../core/store.cjs');
const root=process.env.RIYE_TEST_DIR,assets=path.resolve(__dirname,'../android/build/assets');
app.setPath('userData',root+'-webview');protocol.registerSchemesAsPrivileged([{scheme:'daybook',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
global.__riyeBridgeMetrics={fsCalls:0,fsReads:0,startup:0,batches:0,bodies:0,indexWrites:0};
let win,config={primary:'',secondary:'',username:'user',password:'pass',directory:'/mobile-test',auto:false};
function resolve(p){if(p!=='/data'&&!p.startsWith('/data/'))throw Error('Invalid path');const file=path.resolve(root,p.slice(6));if(file!==root&&!file.startsWith(root+path.sep))throw Error('Path escape');return file;}
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jwYQAAAAASUVORK5CYII=','base64');
const indexFile=path.join(root,'startup-v1.idx');
function readRevision(id){
 if(!/^[a-f0-9-]{36}$/.test(id))throw Error('Invalid revision ID');
 global.__riyeBridgeMetrics.bodies++;
 return fs.readFileSync(path.join(root,'revisions',id+'.json'),'utf8');
}
ipcMain.on('mobile-fs',(event,json)=>{global.__riyeBridgeMetrics.fsCalls++;try{const q=JSON.parse(json),p=q.path?resolve(q.path):null;let value;switch(q.op){case'read-revision':global.__riyeBridgeMetrics.fsReads++;value=readRevision(q.id);break;case'mkdir':fs.mkdirSync(p,{recursive:true});value=true;break;case'exists':value=fs.existsSync(p);break;case'list':value=fs.readdirSync(p);break;case'read':global.__riyeBridgeMetrics.fsReads++;value=fs.readFileSync(p).toString('base64');break;case'create':fs.mkdirSync(path.dirname(p),{recursive:true});fs.closeSync(fs.openSync(p,q.exclusive?'wx':'w'));value=true;break;case'write':fs.writeFileSync(p,Buffer.from(q.bytes,'base64'));value=true;break;case'rename':fs.renameSync(resolve(q.from),resolve(q.to));value=true;break;case'remove':fs.unlinkSync(p);value=true;break;case'auto-backup':new Store(root).autoBackup();value=true;break;case'backup':new Store(root).exportBackup(p);value=true;break;case'list-backups':value=[];break;default:throw Error('Unknown filesystem op '+q.op);}event.returnValue=JSON.stringify({ok:true,value});}catch(e){event.returnValue=JSON.stringify({ok:false,error:e.message});}});
ipcMain.on('mobile-request',async(event,json)=>{const q=JSON.parse(json);let value;try{switch(q.op){
 case'startup':{
  global.__riyeBridgeMetrics.startup++;
  const files={},directories={},revisions=[];
  for(const dir of ['revisions','checkpoints','devices','assets','backups']){
   const folder=path.join(root,dir);fs.mkdirSync(folder,{recursive:true});const names=fs.readdirSync(folder);
   if(dir==='revisions'){
    for(const name of names)if(/^[a-f0-9-]{36}\.json$/.test(name)){
     const stat=fs.statSync(path.join(folder,name));revisions.push([name.slice(0,-5),stat.size+':'+Math.floor(stat.mtimeMs)]);
    }
   }else{
    directories['/data/'+dir]=names;
    if(!['assets','backups'].includes(dir))for(const name of names)if(/^[a-f0-9-]{36}\.json$/.test(name))files['/data/'+dir+'/'+name]=fs.readFileSync(path.join(folder,name),'utf8');
   }
  }
  for(const name of ['profile.json','sync-state.json','retention.json','retention-pending.json'])if(fs.existsSync(path.join(root,name)))files['/data/'+name]=fs.readFileSync(path.join(root,name),'utf8');
  value={files,directories,revisions,index:fs.existsSync(indexFile)?fs.readFileSync(indexFile,'utf8'):''};break;
 }
 case'read-revisions':{
  global.__riyeBridgeMetrics.batches++;value=[];let chars=0;
  if(q.args.ids.length>256)throw Error('Oversized batch');
  for(const id of q.args.ids){const text=readRevision(id);value.push(text);chars+=text.length;if(chars>=256*1024)break;}
  break;
 }
 case'save-index':global.__riyeBridgeMetrics.indexWrites++;fs.writeFileSync(indexFile,q.args.text);value=true;break;
 case'load-config':value=config;break;case'save-config':config=q.args;value=true;break;case'pending-media':value=null;break;case'ack-media':value=true;break;case'pick-images':value={token:'test-media',images:[new Store(root).addAsset(png)]};break;case'storage-info':value='Private test data';break;case'finish':win.close();return;case'http':{const args=q.args;const r=await fetch(args.url,{method:args.method,headers:args.headers,body:args.body===null?undefined:Buffer.from(args.body,'base64'),redirect:'manual'});value={status:r.status,body:Buffer.from(await r.arrayBuffer()).toString('base64'),headers:Object.fromEntries(r.headers)};break;}default:throw Error('Unknown native op '+q.op);}win.webContents.executeJavaScript('window.__riyeReply('+JSON.stringify({id:q.id,ok:true,value})+')');}catch(e){win.webContents.executeJavaScript('window.__riyeReply('+JSON.stringify({id:q.id,ok:false,error:e.message})+')');}});
app.whenReady().then(async()=>{
 protocol.handle('daybook',request=>{const u=new URL(request.url);if(u.hostname==='asset'){const file=path.join(root,'assets',u.pathname.slice(1)+'.bin');try{return new Response(fs.readFileSync(file),{headers:{'Content-Type':'image/png'}});}catch{return new Response('',{status:404});}}const name=u.pathname.slice(1)||'index.html';if(!['index.html','app.js','style.css','bridge.js','icon.png'].includes(name))return new Response('',{status:404});const type=name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':name.endsWith('.png')?'image/png':'text/html';return new Response(fs.readFileSync(path.join(assets,name)),{headers:{'Content-Type':type}});});
 win=new BrowserWindow({show:false,width:410,height:880,minWidth:320,minHeight:400,webPreferences:{offscreen:true,backgroundThrottling:false,preload:path.join(__dirname,'mobile-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});await win.loadURL('daybook://app/index.html');
});app.on('window-all-closed',()=>app.quit());
