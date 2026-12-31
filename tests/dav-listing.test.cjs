'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Dav,Sync}=require('../core/dav.cjs');
const {Store}=require('../core/store.cjs');
const {uuid}=require('../core/model.cjs');
const {server}=require('./helpers/mock-dav.cjs');

const endpoint='http://127.0.0.1:6086';
function scriptedDav(t,handler){
  t.mock.timers.enable({apis:['setTimeout']});
  t.mock.method(globalThis,'fetch',handler);
  const dav=new Dav({primary:endpoint,directory:'/riye'});
  dav.root=dav.rootFor(endpoint);
  return dav;
}
const start='<d:multistatus xmlns:d="DAV:">',end='</d:multistatus>';
const entry='<d:response><d:href>/riye/revisions/abc.json</d:href></d:response>';
const cancelled=signal=>new Promise((resolve,reject)=>{
  signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
});

test('steady directory transfer can exceed 20s while each chunk makes progress',async t=>{
  let controller;
  const dav=scriptedDav(t,async(url,{headers,signal,body})=>{
    controller=signal;
    assert.equal(headers.Depth,'1');
    assert(!body.includes('getcontentlength'));
    return {status:207,body:{async *[Symbol.asyncIterator](){
      for(const chunk of [start,entry,end]){
        t.mock.timers.tick(14000);
        assert(!signal.aborted);
        yield Buffer.from(chunk);
      }
    }}};
  });
  assert.deepEqual(await dav.list('revisions'),['abc.json']);
  t.mock.timers.tick(310000);
  assert(!controller.aborted);
});

test('buffered mobile directory response gets more time but still has a deadline',async t=>{
  let stalled=false;
  const dav=scriptedDav(t,async(url,{signal})=>{
    const pending=cancelled(signal);
    t.mock.timers.tick(45000);
    assert(!signal.aborted);
    if(stalled){t.mock.timers.tick(260000);return pending;}
    return {status:207,body:[Buffer.from(start+entry+end)]};
  });
  assert.deepEqual(await dav.list('revisions'),['abc.json']);
  stalled=true;
  await assert.rejects(dav.list('revisions'),/读取云端目录超时/);
});

test('a stalled stream aborts after 20s idle without accepting a partial listing',async t=>{
  const dav=scriptedDav(t,async(url,{signal})=>({status:207,body:{async *[Symbol.asyncIterator](){
    yield Buffer.from(start+entry);
    const pending=cancelled(signal);
    t.mock.timers.tick(20001);
    assert(signal.aborted);
    await pending;
  }}}));
  await assert.rejects(dav.list('revisions'),/读取云端目录超时/);
});

test('a truncated directory response cannot silently turn into an empty or partial remote',async t=>{
  const dav=scriptedDav(t,async()=>({status:207,body:[Buffer.from(start+entry)]}));
  await assert.rejects(dav.list('revisions'),/未完整返回/);
  await assert.rejects(dav.files('revisions'),/未完整返回/);
  await assert.rejects(dav.request('PROPFIND',dav.root,{headers:{Depth:'1'},limit:10}),/超过允许大小/);
});

test('probe and ordinary requests still have short timeouts',async t=>{
  const dav=scriptedDav(t,async(url,{signal,method})=>{
    const pending=cancelled(signal);
    t.mock.timers.tick(method==='PROPFIND'?5000:20000);
    assert(signal.aborted);
    return pending;
  });
  await assert.rejects(dav.connect(),/超时/);
  await assert.rejects(dav.get('info.json'),/超时/);
});

test('quiet sync checks revisions twice and still downloads edits made during upload',async t=>{
  const mock=await server();
  t.after(()=>mock.close());
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'riye-list-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const local=new Store(root),sync=new Sync(local);
  const save=()=>local.save({entityId:'note:2026-01-02:intent',parents:local.get('note:2026-01-02:intent').heads.map(r=>r.id),payload:{blocks:[{id:uuid(),kind:'text',text:uuid()}]}});
  save();
  const phases=[];
  sync.notify=s=>phases.push(s.phase);
  await sync.run(mock.config);
  assert.equal(phases.filter(p=>p==='读取云端版本目录').length,2);
  const incoming={schema:1,id:uuid(),deviceId:uuid(),entityId:'note:2026-01-02:diary',parents:[],timestamp:new Date().toISOString(),effectiveDate:'2026-01-02',deleted:false,payload:{blocks:[{id:uuid(),kind:'text',text:'模拟另一端编辑'}]}};
  mock.control.afterPut=async file=>{
    if(file.includes('/revisions/'))mock.files.set('/riye/revisions/'+incoming.id+'.json',Buffer.from(JSON.stringify(incoming)));
  };
  save();
  const result=await sync.run(mock.config);
  assert(local.revisions.has(incoming.id));
  assert.equal(result.pendingRecords,0);
  assert.equal(result.pendingDownloads,0);
});
