'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {_electron}=require(process.env.PLAYWRIGHT_MODULE||'playwright'),{Store}=require('../core/store.cjs'),{uuid}=require('../core/model.cjs'),{server}=require('./helpers/mock-dav.cjs');
const project=path.resolve(__dirname,'..'),executablePath=process.env.ELECTRON_BINARY||path.join(project,'.runtime/linux/electron');
async function check(mobile){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'riye-retention-ui-')),s=new Store(root),id='note:2026-09-01:diary';s.autoBackup=()=>{};
 for(let i=0;i<3;i++){const r=s.importRevision({schema:1,id:uuid(),deviceId:s.profile.deviceId,entityId:id,parents:s.get(id).heads.map(r=>r.id),timestamp:`2026-01-0${i+1}T00:00:00.000Z`,effectiveDate:'2026-09-01',deleted:false,payload:{blocks:[{id:uuid(),kind:'text',text:('虚构版本'+i).repeat(100)}]}});s.importCheckpoint({format:'riye-checkpoint',schema:1,id:uuid(),entityId:id,revisionId:r.id,deviceId:r.deviceId,kind:'save',timestamp:r.timestamp});}
 const dav=await server();let app;try{
 app=await _electron.launch({executablePath,args:['--no-sandbox','--disable-gpu',mobile?path.join(__dirname,'mobile-host.cjs'):project],env:{...process.env,RIYE_TEST_MODE:'1',RIYE_DATA_DIR:root,RIYE_TEST_DIR:root},timeout:30000});const p=await app.firstWindow();await p.setViewportSize({width:mobile?393:1440,height:950});await p.waitForSelector('[data-document]');
 const errors=[];p.on('pageerror',e=>errors.push(e.message));if(mobile){const metrics=await app.evaluate(()=>global.__riyeBridgeMetrics);assert.equal(metrics.startup,1);assert.equal(metrics.fsReads,0);}
 await p.locator('[data-page=settings]').click();await p.waitForSelector('#connection-form');await p.locator('#connection-form [name=primary]').fill(dav.config.primary);await p.locator('#connection-form [name=directory]').fill(dav.config.directory);await p.locator('#connection-form [name=username]').fill('u');await p.locator('#connection-form [name=password]').fill('p');await p.locator('#connection-form button[type=submit]').click();await p.waitForFunction(()=>document.querySelector('#connection-message').textContent==='设置已保存。');
 assert.equal(await p.locator('#retention-form [name=mode]').inputValue(),'days');assert.equal(await p.locator('#retention-form [name=days]').inputValue(),'30');assert(await p.locator('#retention-form [name=count]').isDisabled());
 await p.locator('#retention-form button[type=submit]').click();await p.waitForSelector('[data-action=retention-apply]');assert.equal(JSON.parse(dav.files.get('/riye/info.json')).schema,1);await p.locator('[data-action=modal-close]').first().click();assert.equal(new Store(root).revisions.size,3);
 await p.locator('[data-action=cloud-usage]').click();await p.waitForFunction(()=>document.querySelector('#cloud-usage').textContent.includes('文字记录'));const before=await p.locator('#cloud-usage').innerText();assert(before.includes('3 份'));
 await p.locator('#retention-form button[type=submit]').click();await p.waitForSelector('[data-action=retention-apply]');await p.locator('#retention-upgraded').check();await p.locator('[data-action=retention-apply]').click();await p.waitForFunction(()=>!document.querySelector('#modal').open&&document.querySelector('#retention-active').textContent.includes('已启用'));
 assert.equal(new Store(root).revisions.size,1);assert((await p.locator('#cloud-usage').innerText()).includes('1 份'));assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.equal(errors.length,0,errors.join('\n'));
 await p.screenshot({path:path.join(project,mobile?'.qa-retention-mobile.png':'.qa-retention-desktop.png'),fullPage:true});console.log('PASS: '+(mobile?'Android bridge':'desktop')+' retention preview, explicit enablement, real deletion, updated usage, narrow layout and current-content protection.');
 }finally{if(app)await app.close();await dav.close();fs.rmSync(root,{recursive:true,force:true});}
}
async function startup(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'riye-startup-ui-')),s=new Store(root),deviceId=s.profile.deviceId;let app;
 for(let day=0;day<1000;day++){const date=new Date(Date.parse('2023-01-01')+day*86400000).toISOString().slice(0,10),entityId='note:'+date+':diary';let parent=null;for(let i=0;i<6;i++){const r={schema:1,id:uuid(),deviceId,entityId,parents:parent?[parent]:[],timestamp:date+'T10:00:0'+i+'.000Z',effectiveDate:date,deleted:false,payload:{blocks:[{id:uuid(),kind:'text',text:'仅用于性能验证的虚构文本。'.repeat(40)}]}};fs.writeFileSync(path.join(root,'revisions',r.id+'.json'),JSON.stringify(r));parent=r.id;}}
 try{
  for(const pass of ['build','reopen','reopen','reopen']){
   const started=Date.now();
   app=await _electron.launch({executablePath,args:['--no-sandbox','--disable-gpu',path.join(__dirname,'mobile-host.cjs')],env:{...process.env,RIYE_TEST_DIR:root},timeout:30000});
   const p=await app.firstWindow();await p.waitForSelector('[data-document]',{timeout:30000});
   const metrics=await app.evaluate(()=>global.__riyeBridgeMetrics);
   assert.equal(metrics.startup,1);assert.equal(metrics.fsReads,0);assert(metrics.fsCalls<30);
   assert.equal(metrics.bodies,pass==='build'?6000:0);
   assert.equal(metrics.indexWrites,pass==='build'?1:0);
   assert.equal(await p.evaluate(async()=>(await window.daybook.init()).status.pendingRecords),6000);
   console.log(JSON.stringify({pass,startupFixture:6000,elapsedMs:Date.now()-started,...metrics}));
   await app.close();app=null;
  }
 }finally{if(app)await app.close();fs.rmSync(root,{recursive:true,force:true});}
}
(async()=>{await check(false);await check(true);await startup();})().catch(e=>{console.error(e);process.exitCode=1;});
