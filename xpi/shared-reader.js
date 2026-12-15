/* Local read-only model. binding(key) returns a stable handle; the source must
 * advance gen on rebinding (including ABA). A silent rights revocation cannot
 * be observed without another refresh or an invalidation signal (reset). */
'use strict';
const {withEnvelopeChecks}=require('./shared-source.js');
const SharedEvidence=require('./shared-evidence.js');
const SharedRights=require('./shared-rights.js');
const {sharedFindItem}=require('./shared-find-item.js');
const {isProxy,isPromise}=require('node:util').types;

function own(object,key){
 const d=Object.getOwnPropertyDescriptor(object,key);
 return d&&Object.hasOwn(d,'value')?d.value:undefined;
}
// Only complete absence means a legacy binding. Never invoke an accessor.
function readerScope(binding){
 const value=own(binding,'readerSmtp');
 if(value===undefined&&!('readerSmtp' in binding))return undefined;
 return typeof value==='string'&&value.length?value:null;
}
// Do not let await invoke a then getter on untrusted response data.
function response(value,project,request){
 if(!value||typeof value!=='object')return null;
 if(request){
  if(isProxy(value))return null;
  const proto=Object.getPrototypeOf(value);
  if(isPromise(value))return proto===Promise.prototype&&!Object.hasOwn(value,'constructor')?
   Promise.prototype.then.call(value,project):null;
  if(proto!==null&&proto!==Object.prototype&&proto!==Array.prototype)return null;
 }
 return 'then' in value?Promise.prototype.then.call(value,project):project(value);
}
// Per-refresh only. Keep the original edges as well as the scalar values:
// equal replacement rows and shared inner pairs are not independent evidence.
function witnesses(request){
 const seen=new Set(),checks=[];
 function capture(value,keys){
  if(seen.has(value)||Reflect.ownKeys(value).length!==keys.length)return null;
  seen.add(value);
  const proto=Object.getPrototypeOf(value),values=keys.map(key=>own(value,key));
  checks.push(()=>Object.getPrototypeOf(value)===proto&&keys.every((key,i)=>own(value,key)===values[i])&&
   Reflect.ownKeys(value).length===keys.length);
  return values;
 }
 function list(value,min,max){
  if(request&&isProxy(value))return null;
  if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)return null;
  const n=own(value,'length');
  if(!Number.isInteger(n)||n<min||n>max)return null;
  const entries=capture(value,['length',...Array.from({length:n},(_,i)=>i)]);
  return entries&&entries[0]===n?entries.slice(1):null;
 }
 function snapshot(rows,identity){
  const records=list(rows,1,1),row=records&&records[0];
  if(!row||typeof row!=='object'||(request&&isProxy(row))||Array.isArray(row))return null;
  const proto=Object.getPrototypeOf(row);
  if(proto!==null&&proto!==Object.prototype)return null;
  if(identity){
   const fields=capture(row,['ownerSmtp','FolderId']);
   return fields&&[{ownerSmtp:fields[0],FolderId:fields[1]}];
  }
  const fields=capture(row,['FolderId','FolderClass','EffectiveRights']);
  const rights=fields&&list(fields[2],1,7);
  return rights&&[{FolderId:fields[0],FolderClass:fields[1],EffectiveRights:rights.map(pair=>list(pair,2,2))}];
 }
 const fields=['folderId','start','end','cancelled','busy'];
 function unambiguous(row){
  return Object.getOwnPropertyNames(row).every(key=>fields.includes(key)||
   !/^(folderId|start|end|cancelled|busy)$/i.test(key));
 }
 function itemCopies(items){
  if(request&&isProxy(items))return null;
  if(!Array.isArray(items))return null;
  const count=own(items,'length');
  if(!Number.isInteger(count)||count<0||count>1000)return null;
  const rows=[],copies=[];
  for(let i=0;i<count;i++){
   const row=own(items,i);
   if(!row||typeof row!=='object'||(request&&isProxy(row))||Array.isArray(row)||!unambiguous(row))return null;
   const copy={};
   for(const key of fields)copy[key]=own(row,key);
   rows.push(row);copies.push(copy);
  }
  // Check the source edges before the folder witnesses, including at publication.
  checks.unshift(()=>own(items,'length')===count&&rows.every((row,i)=>
    own(items,i)===row&&unambiguous(row)&&fields.every(key=>own(row,key)===copies[i][key])));
  return copies;
 }
 function page(value){
  if(Array.isArray(value)||Reflect.ownKeys(value).length!==2||own(value,'complete')!==true)return null;
  const items=own(value,'items'),copies=itemCopies(items);
  if(!copies)return null;
  checks.unshift(()=>Reflect.ownKeys(value).length===2&&own(value,'complete')===true&&own(value,'items')===items);
  return {complete:true,items:copies};
 }
 // The page adapter returns new objects. Keep the driver's edges live too.
 function view(value,proof,id,from,to){
  const header=capture(value,['folderId','from','to','includesLastItemInRange','totalItemsInView','items']);
  if(!header||header[0]!==id||header[1]!==from||header[2]!==to||header[3]!==true)return false;
  const count=header[4],items=header[5];
  if(!Number.isInteger(count)||count<0||count>1000||!list(items,count,count))return false;
  const copies=itemCopies(items);
  return copies&&copies.every(row=>SharedRights.sharedBusyInterval(proof.ownerSmtp,id,proof,row)&&
   row.end>from&&row.start<to);
 }
 // Observed revocation is final, even if repaired before the next microtask.
 let lost=false;
 return {snapshot,page,view,add:check=>checks.push(check),intact(){
  if(!lost)try{lost=!checks.every(check=>check());}catch{lost=true;}
  return !lost;
 }};
}
function createReader(source){return reader(source,false);}
function createRequestReader(source){return reader(source,true);}
function reader(source,request){
 // Only the explicit request path sends a fragment. Pin the four source
 // methods before the first read; a replacement cannot inherit earlier proof.
 const methods=['binding','identityRows','folderRows','items'];
 function methodOf(name){
  if(!source||typeof source!=='object'||isProxy(source))return null;
  const fn=own(source,name);
  return typeof fn==='function'&&!isProxy(fn)?fn:null;
 }
 const pinned=request&&methods.map(methodOf);
 let revoked=false;
 function intact(){
  if(!revoked&&!methods.every((name,i)=>pinned[i]&&methodOf(name)===pinned[i]))revoked=true;
  return !revoked;
 }
 function invoke(method,...args){
  if(!request)return source[method](...args);
  if(!intact())return null;
  return Reflect.apply(pinned[methods.indexOf(method)],source,args);
 }
 // Each refresh replaces the slot before calling the source. Only its owner
 // may publish or remove it, even when an older operation fails later.
 const slots=new Map();
 function reset(key){slots.delete(key);}
 function discard(key,slot){
  if(slots.get(key)===slot)slots.delete(key);
  return null;
 }
 function current(key,slot){
  if(slots.get(key)!==slot)return false;
  try{
   const b=invoke('binding',key);
   if((!request||intact())&&b===slot.binding&&own(b,'gen')===slot.gen&&own(b,'ownerSmtp')===slot.ownerSmtp&&
      own(b,'FolderId')===slot.FolderId&&readerScope(b)===slot.readerSmtp&&slots.get(key)===slot)return true;
  }catch{}
  discard(key,slot);
  return false;
 }
 function peek(key){
  const slot=slots.get(key);
  if(!slot||!current(key,slot))return null;
  if(slot.stillValid&&!slot.stillValid())return discard(key,slot);
  return slots.get(key)===slot?slot.busy:null;
 }
 async function refresh(key,from,to){
  const slot={busy:null};
  slots.set(key,slot);
  try{
   const binding=invoke('binding',key);
   if(request&&isProxy(binding))return discard(key,slot);
   if(!binding||typeof binding!=='object'||Array.isArray(binding))return discard(key,slot);
   const gen=own(binding,'gen'),ownerSmtp=own(binding,'ownerSmtp'),FolderId=own(binding,'FolderId');
   if(!Number.isSafeInteger(gen)||gen<0||typeof ownerSmtp!=='string'||typeof FolderId!=='string')return discard(key,slot);
   const readerSmtp=readerScope(binding);
   if(readerSmtp===null)return discard(key,slot);
   Object.assign(slot,{binding,gen,ownerSmtp,FolderId,readerSmtp});
   const valid=()=>current(key,slot);
   // Do not retain item witnesses with the folder checks after publication.
   const rights=witnesses(request),pageProof=request?witnesses(true):rights;
   const validProof=()=>rights.intact()&&(!request||pageProof.intact());
   let initialProof,initialRows,emptyPage;
   let allEnveloped=readerSmtp!==undefined;
   async function fetch(method,...args){
    const evidence=method==='items'?pageProof:rights;
    if(!valid()||!validProof())return discard(key,slot);
    // One observer per dispatch. Legacy sources bypass it and project below.
    let original,copy,observed=false,emptyView=false;
    const checks={add:evidence.add,intact:validProof,observe(operation,data){
     if(observed||operation!==(method==='items'?'calendarView':method==='identityRows'?'identity':'folder'))
      return discard(key,slot);
     observed=true;
     if(operation==='calendarView'){
      if(!initialProof||!evidence.view(data,initialProof,...args))return discard(key,slot);
      emptyView=own(data,'totalItemsInView')===0;
     }else{
      original=data;
      copy=evidence.snapshot(data,operation==='identity');
     }
    }};
    if(request&&method==='items'){
     const xml=sharedFindItem(ownerSmtp,FolderId,...initialRows,from,to);
     if(!xml||!valid()||!validProof())return discard(key,slot);
     args.push(xml);
    }
    const reply=withEnvelopeChecks(binding,checks,()=>invoke(method,binding,...args));

    // Check earlier witnesses before projecting the reply or yielding to a repair.
    let intact=false;
    try{intact=validProof();}catch{ /* Treat inaccessible witnesses as lost. */ }
    if(!intact)discard(key,slot);
    // Even a discarded slot must observe rejection of the outstanding reply.
    const pending=response(reply,data=>{
     // A queued restoration can hide binding loss before await resumes.
     if(!data||typeof data!=='object'||(request&&isProxy(data))||!valid()||!validProof())return discard(key,slot);
     if(original)return data===original?copy:discard(key,slot);
     return method==='items'?evidence.page(data):evidence.snapshot(data,method==='identityRows');
    },request);
    const dispatched=valid();
    const data=await pending;
    if(!dispatched||!valid())return null;
    // A null page alone would still allow readBusyWindow to re-fetch evidence.
    if(!data||!validProof())return discard(key,slot);
    allEnveloped=allEnveloped&&observed;
    if(method==='items'&&!data.items.length){
     if(!allEnveloped||!emptyView)return discard(key,slot);
     emptyPage=data;
    }
    if(method==='items'&&!data.items.every(row=>
       SharedRights.sharedBusyInterval(ownerSmtp,FolderId,initialProof,row)&&row.end>from&&row.start<to))
     return discard(key,slot);
    return data;
   }
   const adapter={
    binding:()=>valid()?binding:null,
    async folder(){
     const identityRows=await fetch('identityRows');
     const identity=identityRows&&identityRows[0];
     if(!identity||identity.ownerSmtp!==ownerSmtp||identity.FolderId!==FolderId||
        !valid()||!validProof())return discard(key,slot);
     const folderRows=await fetch('folderRows');
     if(!valid()||!validProof())return null;
     const proof=SharedEvidence.folder(identityRows,folderRows);
     if(!proof||proof.ownerSmtp!==ownerSmtp||proof.FolderId!==FolderId||!valid())return null;
     initialProof??=proof;
    if(request)initialRows??=[identityRows,folderRows];
     return proof;
    },
    items:(_,id,lo,hi)=>fetch('items',id,lo,hi)
   };
   if(!valid())return null;
   const verifiedEmpty=page=>allEnveloped&&page===emptyPage&&validProof();
   const busy=await SharedRights.readBusyWindow(ownerSmtp,FolderId,from,to,adapter,verifiedEmpty);
   if(!busy||!valid()||!validProof()||readerScope(binding)!==readerSmtp||slots.get(key)!==slot)return discard(key,slot);
   for(const interval of busy)Object.freeze(interval);
   // A complete empty page can retain all evidence. For an occupied
   // window keep only the two independent identity and permission checks.
   if(!busy.length)slot.stillValid=validProof;
   else if(request)slot.stillValid=rights.intact;
   slot.busy=Object.freeze(busy);
   return slot.busy;
  }catch{return discard(key,slot);}
 }
 return {refresh,peek,reset};
}
module.exports={createReader,createRequestReader};
