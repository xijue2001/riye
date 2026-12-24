'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {uuid,localDate,validateGraph}=require('../core/model.cjs');
const {Store}=require('../core/store.cjs'),{Sync}=require('../core/dav.cjs');
const retention=require('../core/retention.cjs'),{server}=require('./helpers/mock-dav.cjs');
const {openIndex,loadBodies}=require('../mobile/revision-index.cjs');
const day=localDate(),note='note:'+day+':diary';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jwYQAAAAASUVORK5CYII=','base64');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'riye-index-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const files=path.join(root,'revisions'),file=id=>path.join(files,id+'.json');
 const store=new Store(root);store.autoBackup=()=>{};
 const calls={reads:[],batches:[],writes:0,index:'',invalid:false};
 function readOne(id){calls.reads.push(id);return fs.readFileSync(file(id),'utf8');}
 async function readMany(ids){
  assert(ids.length<=256);
  // Simulate a native batch truncated at the text budget.
  const batch=ids.slice(0,2);calls.batches.push(batch);return batch.map(id=>fs.readFileSync(file(id),'utf8'));
 }
 async function reopen(options={}){
  calls.reads=[];calls.batches=[];calls.writes=0;
  const revisions=fs.readdirSync(files).map(name=>{
   const st=fs.statSync(path.join(files,name));return[name.slice(0,-5),st.size+':'+st.mtimeMs];
  });
  const indexedRevisions=await openIndex({revisions,index:calls.index,directories:{}},{
   readOne,readMany,saveIndex:async text=>{calls.index=text;calls.writes++;},
   invalidate:()=>{calls.index='';calls.invalid=true;},...options
  });
  const reopened=new Store(root,{indexedRevisions});reopened.autoBackup=()=>{};return reopened;
 }
 return{calls,store,file,reopen,readMany};
}
function write(s,text,options={}){
 return s.save({entityId:note,parents:s.get(note).heads.map(r=>r.id),payload:{blocks:[{id:uuid(),kind:'text',text}]},historyMode:'draft',...options}).revision;
}

test('indexed startup loads only the requested body, keeps first edit and real manual saves, and updates incrementally',async t=>{
 const {store:s,calls,reopen,readMany}=fixture(t);
 const first=write(s,'原文只有我自己能看',{historyMode:'manual'});
 for(let i=0;i<6;i++)write(s,'后续编辑'+i);
 const memo='memo:'+uuid();write(s,'',{entityId:memo,parents:[],payload:{title:'便签标题',text:'灵感',pinned:true}});
 const plan='plan:'+uuid();write(s,'',{entityId:plan,parents:[],payload:{kind:'once',date:day,title:'测试安排'}});
 await reopen();assert.equal(calls.batches.flat().length,9);assert(!calls.index.includes('原文只有我自己能看'));assert(!calls.index.includes('灵感'));
 const warm=await reopen();assert.equal(calls.writes,0);assert.deepEqual(warm.status(),s.status());validateGraph(warm.graph());
 assert.equal(warm.get(note).firstEditedAt,first.timestamp);assert.deepEqual(calls.reads,[]);assert.deepEqual(calls.batches,[]);
 assert.deepEqual(warm.schedule(day),s.schedule(day));assert.equal(calls.reads.length,1);
 assert.equal(warm.get(note).revision.payload.blocks[0].text,'后续编辑5');assert.equal(calls.reads.length,2);
 await loadBodies(warm.all(note),readMany);assert.equal(calls.batches.flat().length,6);
 assert.deepEqual(warm.versions(note),s.versions(note));assert.deepEqual(warm.memos(),s.memos());
 const edit=write(warm,'最近一次离线输入');
 const next=await reopen();assert.deepEqual(calls.batches,[[edit.id]]);assert.equal(next.get(note).revision.payload.blocks[0].text,'最近一次离线输入');
 assert.equal(next.get(note).firstEditedAt,first.timestamp);assert.equal(next.checkpointList().filter(c=>c.kind==='save').length,1);
});

test('missing, malformed, stale and unwritable indexes cannot override the actual file listing or contents',async t=>{
 const {store:s,calls,reopen,file}=fixture(t),r=write(s,'旧文本');
 await reopen();calls.index='[[';
 assert.equal((await reopen()).get(note).revision.id,r.id);assert.deepEqual(calls.batches,[[r.id]]);
 const rows=JSON.parse(calls.index);rows[0][2]='invalid';calls.index=JSON.stringify(rows);
 assert.equal((await reopen()).get(note).revision.id,r.id);assert.deepEqual(calls.batches,[[r.id]]);
 const later={...r,payload:{blocks:[{id:uuid(),kind:'text',text:'文件有变化'}]}};
 fs.writeFileSync(file(r.id),JSON.stringify(later));assert.equal((await reopen()).get(note).revision.payload.blocks[0].text,'文件有变化');
 assert.deepEqual(calls.batches,[[r.id]]);
 const warm=await reopen();fs.writeFileSync(file(r.id),'{}');
 assert.throws(()=>warm.get(note).revision.payload,/索引不符/);assert(calls.invalid);
 const damaged=await reopen();
 assert.equal(damaged.revisions.size,0);assert.deepEqual(damaged.warnings,['一条本地记录无法读取：'+r.id+'.json','一个历史保存点无法读取']);
 fs.writeFileSync(file(r.id),JSON.stringify(later));
 assert.equal((await reopen({saveIndex:async()=>{throw Error('no space');}})).get(note).revision.id,r.id);
 await reopen();fs.unlinkSync(file(r.id));assert.equal((await reopen()).revisions.size,0);
 assert.deepEqual(JSON.parse(calls.index),[]);
});

test('indexed data preserves photo status, blank merges, conflicting heads, checkpoints and complete backup bytes',async t=>{
 const {store:s,calls,reopen}=fixture(t);
 const first=write(s,'原文',{historyMode:'manual'}),photo=s.addAsset(png);
 write(s,'',{payload:{blocks:[{id:uuid(),kind:'image',assetId:photo.assetId,caption:'原图'}]}});
 write(s,'另一个分支',{parents:[first.id]});
 const blank='note:2025-06-01:intent';write(s,'保留内容',{entityId:blank,parents:[]});write(s,'',{entityId:blank,parents:[]});
 await reopen();const warm=await reopen();assert.equal(warm.get(blank).heads.length,1);
 assert.equal(warm.status().conflicts,1);assert.equal(warm.get(note).heads.length,2);
 assert(!calls.reads.includes(first.id));
 const ordinary=new Store(s.root);
 assert.deepEqual(warm.status(),ordinary.status());assert.equal(warm.status().missingPhotos,0);
 for(const r of warm.revisions.values())assert.equal(JSON.stringify(r),JSON.stringify(ordinary.revisions.get(r.id)));
 const restored=fixture(t).store;restored.restoreBackup(warm.backupBuffer());assert.deepEqual(restored.readAsset(photo.assetId),png);
 assert.equal(restored.get(note).heads.length,2);assert.equal(restored.checkpointList(note).filter(c=>c.kind==='save').length,1);
 fs.unlinkSync(path.join(s.root,'assets',photo.assetId+'.bin'));const missing=await reopen();
 // A true conflict requires both heads for comparison, but no prior bodies.
 assert.equal(missing.status().missingPhotos,1);assert.throws(()=>missing.backupBuffer(),/图片/);
 assert.deepEqual(new Set(calls.reads),new Set(missing.get(note).heads.map(r=>r.id)));
});

test('retired parents, indexed uploads and remote edits agree with a desktop peer after reopening',async t=>{
 const {store:s,calls,reopen}=fixture(t),dav=await server();t.after(()=>dav.close());
 const first=write(s,'最初版本',{historyMode:'manual'}),draft=write(s,'多余草稿'),last=write(s,'保留正文');
 const plan=retention.plan(s,{mode:'count',count:1});assert(plan.retired.some(r=>r.id===draft.id));
 s.updateRemote({checkpoints:s.checkpointList().map(c=>c.id)});s.importRetention(retention.eventFor(plan));s.pruneFiles();
 await reopen();const warm=await reopen();assert.equal(warm.status().warnings.length,0);
 assert.deepEqual(warm.get(note).revision.parents,[first.id]);assert.deepEqual(calls.reads,[]);
 assert.deepEqual(warm.revisions.get(last.id).parents,[draft.id]);assert.equal(warm.get(note).revision.payload.blocks[0].text,'保留正文');
 await new Sync(warm).run(dav.config);
 assert.equal(dav.files.get('/riye/revisions/'+last.id+'.json').toString(),JSON.stringify(last));
 const other=fixture(t).store;await new Sync(other).run(dav.config);
 assert.equal(other.get(note).revision.payload.blocks[0].text,'保留正文');
 assert.equal(other.get(note).firstEditedAt,first.timestamp);
 const latest=write(other,'电脑有更新');await new Sync(other).run(dav.config);
 const mobile=await reopen();await new Sync(mobile).run(dav.config);
 assert.equal(mobile.get(note).revision.id,latest.id);assert.equal(mobile.get(note).revision.payload.blocks[0].text,'电脑有更新');
 assert.equal((await reopen()).get(note).revision.id,latest.id);
});
