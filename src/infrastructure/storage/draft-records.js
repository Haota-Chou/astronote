"use strict";

const { randomBytes } = require("crypto");
const { canRemember, underneath } = require("../../core/study/state.js");
const { documentLimit } = require("../../core/document.js");

const nameOf=(ws,chat)=>"draft/"+JSON.stringify([ws,chat]);
const take=(record,keys)=>Object.fromEntries(keys.filter(k=>record[k]!==undefined).map(k=>[k,record[k]]));
const filesOf=r=>r?[r.edit,...r.held].filter(Boolean).flatMap(x=>x.files):[];
const refsOf=r=>filesOf(r).map(a=>a.blob).filter(Boolean);

function allowed(state,edit) {
  if(!canRemember(state,edit.text))return false;
  for(const a of edit.files) {
    const f=a.file;
    if(!f || !canRemember(state,JSON.stringify(f)) || state.excluded.some(x=>[f.sourcePath,f.source?.path,f.name].some(p=>p && underneath(p,x))))return false;
  }
  return true;
}
function header(a) {
  const file=take(a,["kind","name","id","sourcePath","lineInfo","vaultNote","sectionTitle","text","textContent","truncated","documentExcerpt","documentPage","mediaType"]);
  if(a.source)file.source=take(a.source,["type","kind","path","line","page","column","heading","section","subpath","label","ch","box","excerpt","external","endLine","start","end","block","quote","lineEnd"]);
  if(a.web)file.web=take(a.web,["title","host","selection"]);
  return {file};
}
function validate(record) {
  const valid=x=>!!x && typeof x.text==="string" && Array.isArray(x.files) &&
    x.files.every(a=>["quote","file","image"].includes(a?.file?.kind));
  if(record!==null && (!record || record.schema!==1 || typeof record.version!=="string" ||
    record.edit!==null && !valid(record.edit) || !Array.isArray(record.held) || !record.held.every(valid)))throw Error("incompatible_record");
  return record;
}
function removeOrphan(store,name,ref) {
  try{store.removeBlob(name,ref);return true;}
  catch(_){return false;} // No remaining plaintext key, even if a disk write failed.
}
function clearRecord(store,name,onlyExcluded) {
  const record=validate(store.read(name));
  if(!record)return;
  const next=onlyExcluded && {...record,version:randomBytes(16).toString("hex"),held:record.held.filter(x=>allowed(onlyExcluded,x)),
    edit:record.edit && allowed(onlyExcluded,record.edit)?record.edit:null};
  if(next && next.edit===record.edit && next.held.length===record.held.length)return;
  if(next?.edit || next?.held?.length)store.save(name,next);
  else store.remove(name);
  const keep=new Set(refsOf(next).map(r=>r.name));
  for(const ref of refsOf(record))if(!keep.has(ref.name))removeOrphan(store,name,ref);
}

// Keep the previous complete manifest until all new bytes are durable.
// Reuse the existing binary after a keystroke or a queue reorder.
function openDraft(store,name,codec,policy) {
  const cache=new WeakMap(), previous=new Set();
  let current=validate(store.read(name)),broken=false;
  for(const ref of refsOf(current))previous.add(ref.name);
  const unpack=a=>{
    const file={...a.file};
    if(file.kind==="quote"){
      if(typeof file.text!=="string")throw Error("bad_quote");
    }else{
      const bytes=store.readBlob(name,a.blob);
      if(!bytes.length || bytes.length>documentLimit)throw Error("bad_document");
      if(file.kind==="image"){
        if(!/^image\/(?:png|jpeg|gif|webp)$/.test(file.mediaType) || bytes.length>10*1024*1024)throw Error("bad_image");
        file.base64=bytes.toString("base64");
        file.dataUrl="data:"+file.mediaType+";base64,"+file.base64;
      }else codec.rebind(file,a.meta,bytes);
    }
    cache.set(file,a);
    return file;
  };
  function restore(edit) {
    if(!edit || !allowed(policy,edit))return null;
    const copy={...edit,attachments:[]};
    delete copy.files;
    for(const a of edit.files){
      try{copy.attachments.push(unpack(a));}
      catch(_){broken=true;}
    }
    return copy;
  }
  function write(edit,held) {
    const created=[],fresh=[];
    let filtered=false;
    const save=item=>{
      if(!item || !item.text && !item.attachments?.length)return null;
      const result={...take(item,["start","end","direction","scroll"]),text:item.text || "",files:(item.attachments || []).map(header)};
      if(!allowed(policy,result)){filtered=true;return null;}
      for(const [i,a] of item.attachments.entries()) {
        if(a.kind==="quote")continue;
        const cached=cache.get(a);
        if(cached?.blob && previous.has(cached.blob.name)) {
          result.files[i]=cached;continue;
        }
        const data=a.kind==="image"?{bytes:Buffer.from(a.base64 || "","base64")}:codec.selection(a);
        if(!data?.bytes?.byteLength)throw Error("unbound_attachment");
        const blob=store.saveBlob(name,data.bytes);
        created.push(blob);
        const file={...result.files[i],blob,meta:data.meta};
        result.files[i]=file;
        fresh.push([a,file]);
      }
      return result;
    };
    if(broken)throw Error("incomplete_draft");
    try {
      const editData=save(edit),heldData=held.map(save).filter(Boolean);
      const next=editData || heldData.length ? {schema:1,version:randomBytes(16).toString("hex"),edit:editData,held:heldData}:null;
      if(!current && !next)return {filtered};
      if((store.read(name)?.version || "")!==(current?.version || ""))throw Error("changed_record");
      if(next)store.save(name,next);else store.remove(name);
      const stale=refsOf(current);
      current=next;
      previous.clear();
      for(const ref of refsOf(current))previous.add(ref.name);
      for(const [a,meta] of fresh)cache.set(a,meta);
      for(const ref of stale)if(!previous.has(ref.name))removeOrphan(store,name,ref);
      return {filtered};
    }catch(e){
      for(const ref of created)removeOrphan(store,name,ref);
      throw e;
    }
  }
  return {
    restore:()=>({edit:restore(current?.edit),held:(current?.held || []).map(restore).filter(Boolean),broken}),
    write,
    get exists(){return !!current;}
  };
}

module.exports = { nameOf, clearRecord, openDraft };
