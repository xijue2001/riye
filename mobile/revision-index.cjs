'use strict';
const {validateRevision,validateRevisionHeader,revisionSummary,hasNoteContent,assetsOf}=require('../core/model.cjs');

// The cache is a list of headers for immutable files, never a second copy
// of a diary. Changes written after startup are picked up by the next scan.
function rowFor(r,stamp){
  return [r.id,stamp,r.entityId,r.deviceId,r.parents,r.timestamp,r.effectiveDate,r.deleted,hasNoteContent(r),assetsOf(r)];
}
function fromRow(row,readOne,invalidate){
  const [id,stamp,entityId,deviceId,parents,timestamp,effectiveDate,deleted,content,assets]=row;
  if(row.length!==10||typeof deleted!=='boolean'||typeof content!=='boolean'||!Array.isArray(assets)||
      assets.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))||
      (deleted&&(content||assets.length)))throw Error('本地索引格式不正确');
  const r=validateRevisionHeader({schema:1,id,entityId,deviceId,parents,timestamp,effectiveDate,deleted});
  let payload;
  const summary={content,assets,get loaded(){return payload!==undefined;},accept(text){
    try{
      const full=validateRevision(JSON.parse(text));
      if(JSON.stringify(rowFor(full,stamp))!==JSON.stringify(row))throw Error();
      payload=full.payload;
    }catch{
      invalidate?.();
      throw Error('本地记录与索引不符，请重新打开日页');
    }
  }};
  Object.defineProperty(r,revisionSummary,{value:summary});
  // Keep payload enumerable, in its original key position. Backups and sync
  // must serialize exactly the same bytes as the non-indexed store.
  Object.defineProperty(r,'payload',{enumerable:true,get(){
    if(!summary.loaded)summary.accept(readOne(id));
    return payload;
  }});
  return r;
}

async function batches(ids,readMany,consume){
  for(let start=0;start<ids.length;){
    const page=ids.slice(start,start+256),texts=await readMany(page);
    if(!Array.isArray(texts)||!texts.length||texts.length>page.length)throw Error('读取本地记录未完成');
    for(const text of texts)consume(ids[start++],text);
  }
}

async function openIndex(snapshot,{readMany,readOne,saveIndex,invalidate,progress}){
  const stamps=new Map(snapshot.revisions),records=new Map(),rows=new Map();
  const names=[];
  for(const id of stamps.keys())names.push(id+'.json');
  snapshot.directories['/data/revisions']=names;
  let cached;
  try{cached=JSON.parse(snapshot.index);}catch{}
  if(Array.isArray(cached))for(const row of cached){
    if(!Array.isArray(row)||!row[1]||stamps.get(row[0])!==row[1])continue;
    try{records.set(row[0],fromRow(row,readOne,invalidate));rows.set(row[0],row);}catch{} // Re-read this file below.
  }
  const missing=[...stamps.keys()].filter(id=>!records.has(id));
  if(missing.length>256)progress?.(0,missing.length);
  let done=0;
  await batches(missing,readMany,(id,text)=>{
    if(++done%256===0&&missing.length>256)progress?.(done,missing.length);
    try{
      const r=validateRevision(JSON.parse(text));
      if(r.id!==id)return;
      records.set(id,r);
      if(stamps.get(id))rows.set(id,rowFor(r,stamps.get(id)));
    }catch{} // A missing entry produces the Store's normal per-file warning.
  });
  if(missing.length||(Array.isArray(cached)&&cached.length!==rows.size)){
    // A full disk or a terminated process can only cost us a future rebuild.
    // Serialize before handing the work to the native worker.
    try{saveIndex(JSON.stringify([...rows.values()])).catch(()=>{});}catch{}
  }
  return records;
}

// Large views should use asynchronous batches, not thousands of synchronous
// WebView calls. Individual reads remain available to the shared sync core.
async function loadBodies(revisions,readMany){
  const pending=new Map();
  for(const r of revisions){
    const summary=r?.[revisionSummary];
    if(summary&&!summary.loaded)pending.set(r.id,summary);
  }
  await batches([...pending.keys()],readMany,(id,text)=>pending.get(id).accept(text));
}
module.exports={openIndex,loadBodies};
