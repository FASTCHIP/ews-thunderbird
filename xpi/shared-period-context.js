'use strict';

var SharedPeriodContext=(()=>{
 const own=(row,key)=>Object.getOwnPropertyDescriptor(row,key)?.value;
 const fields=['service','reader','owner','id','gen'];
 function matches(value,row,size){
  return value!==null&&typeof value==='object'&&!Array.isArray(value)&&Reflect.ownKeys(value).length===size&&
   fields.every(k=>own(value,k)===own(row,k));
 }
 function allowed({binding,evidence},row){
  const proof=evidence();
  return matches(proof,row,fields.length+1)&&own(proof,'allowed')===true&&matches(binding(),row,fields.length);
 }
 // Локальный привилегированный поставщик отдаёт перечень и каналы отдельно.
 // Канал выбирается по подтверждённому FolderId, не по подписи и не по позиции.
 // Из страницы нельзя передать ни каталог, ни доказательство принадлежности.
 function directoryBox(raw){
  if(!raw||!('directory' in raw||'channels' in raw))return raw;
  const directory=own(raw,'directory'),channels=own(raw,'channels');
  const entries=own(directory,'entries'),version=own(directory,'generation');
  if(!Array.isArray(entries)||!Array.isArray(channels)||!entries.length||entries.length>256||
     entries.length!==channels.length||!Number.isSafeInteger(version)||version<0)return null;
  const byId=new Map(),rows=[],visible=[],sources=[];
  for(let i=0;i<channels.length;i++){
   const source=own(channels,i),bind=own(source,'binding'),proof=own(source,'evidence');
   if(typeof bind!=='function'||typeof proof!=='function'||bind===proof)return null;
   const id=own(bind(),'id');
   if(typeof id!=='string'||!id||byId.has(id))return null;
   byId.set(id,source);
  }
  const service=own(raw,'service'),reader=own(raw,'reader'),generation=own(raw,'generation');
  for(let i=0;i<entries.length;i++){
   const entry=own(entries,i),key=own(entry,'key'),label=own(entry,'label');
   const row={key};
   for(const name of fields)row[name]=own(entry,name);
   const source=byId.get(row.id);
   if(!source||row.service!==service||row.reader!==reader||row.reader===row.owner||
      typeof key!=='string'||typeof label!=='string'||!allowed(source,row))return null;
   byId.delete(row.id);rows.push(row);visible.push({key,label});sources.push(source);
  }
  return {service,reader,generation,catalog:{generation:version,rows},visible,sources};
 }
 // Один экземпляр на страницу. Локальный синхронный resolve(key) возвращает
 // {service,reader,generation,catalog,visible,sources} или null. Поколение ящика
 // не переиспользуется даже после восстановления доступа; источники стабильны.
 function create(resolve,onRevoke){
  const bridge=SharedPeriodHost.create(onRevoke);
  let revision=null,destroyed=false;
  function close(){
   revision=null;
   bridge.host.close();
  }
  function destroy(){
   destroyed=true;
   close();
  }
  function select(key,mode){
   if(destroyed)return false;
   const token=revision={};
   bridge.host.close();
   if(revision!==token||arguments.length!==2||typeof resolve!=='function'||
      typeof key!=='string'||!key||/[\s\p{Cc}\p{Cf}@<>]/u.test(key)||
      (key.includes('://')&&!/^ews-reader:\/\/mailbox\/[0-9a-f]{64}$/.test(key))||
      (mode!=='single'&&mode!=='compare'))return false;
   try{
    const initial=resolve(key),fromDirectory=!!initial&&'directory' in initial;
    const {service,reader,generation,catalog,visible,sources}=directoryBox(initial);
    const labels=fromDirectory?visible.map(row=>({...row})):null;
    if(typeof service!=='string'||!service||typeof reader!=='string'||!reader||
       !Number.isSafeInteger(generation)||generation<0||!Array.isArray(sources))return false;
    const pinned=[...sources],version=catalog.generation;
    // Boundary запрашивает живые строки в том числе до и после каждого чтения.
    // Поколение каталога и gen конкретной папки не заменяют поколение ящика.
    const live={
     generation:version,
     get rows(){
      if(revision!==token)return null;
      const raw=resolve(key);
      if(!raw||('directory' in raw)!==fromDirectory)return null;
      const box=directoryBox(raw);
      if(labels&&(!box||box.visible.length!==labels.length||
         labels.some(({key,label},i)=>box.visible[i].key!==key||box.visible[i].label!==label)))return null;
      if(box?.service!==service||box.reader!==reader||box.generation!==generation||
         !Array.isArray(box.sources)||box.sources.length!==pinned.length)return null;
      const current=box.catalog,rows=current.rows;
      if(current.generation!==version||!Array.isArray(rows)||rows.length!==pinned.length)return null;
      for(let i=0;i<pinned.length;i++){
       const row=own(rows,i);
       if(box.sources[i]!==pinned[i]||own(row,'service')!==service||own(row,'reader')!==reader||
          !allowed(pinned[i],row))return null;
      }
      return revision===token?rows:null;
     }
    };
    return revision===token&&bridge.host.open(mode,live,visible,...pinned);
   }catch{return false;}
  }
  function cancel(...args){return bridge.host.check()&&bridge.page.cancel(...args);}
  async function load(...args){
   const token=revision;
   if(!bridge.host.check())return null;
   const result=await bridge.page.load(...args);
   return revision===token&&bridge.host.check()?result:null;
  }
  const host=Object.freeze({check:bridge.host.check,destroy});
  const page=Object.freeze({select,list:bridge.page.list,load,cancel,close});
  return Object.freeze({host,page});
 }
 return Object.freeze({create});
})();
