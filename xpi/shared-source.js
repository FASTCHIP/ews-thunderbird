/* Local synthetic driver only. A binding is stable for one generation; the
 * driver must advance gen even on ABA. Replies carry their own readerSmtp,
 * gen, operation, status and either rows (identity/folder) or page (view). */
'use strict';
const {isPromise,isProxy}=require('node:util').types;

function own(value,key){
 const d=Object.getOwnPropertyDescriptor(value,key);
 return d&&Object.hasOwn(d,'value')?d.value:undefined;
}
function record(value,size){
 if(!value||typeof value!=='object'||isProxy(value)||Array.isArray(value))return false;
 const proto=Object.getPrototypeOf(value);
 return (proto===null||proto===Object.prototype)&&Reflect.ownKeys(value).length===size;
}
function smtp(value){
 if(typeof value!=='string'||value.length>254||!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/.test(value))return false;
 const [local,domain]=value.split('@');
 return local.length<=64&&!local.startsWith('.')&&!local.endsWith('.')&&!value.includes('..')&&
  domain.split('.').every(s=>s.length>0&&s.length<=63&&!s.startsWith('-')&&!s.endsWith('-'));
}
// Only synchronous dispatch is scoped. A promise captures its own refresh's
// witness list, not the next request for the same handle. Do not retain it on
// the binding, and do not expose extra arguments to the driver or wrappers.
const dispatches=new WeakMap();
function withEnvelopeChecks(handle,checks,invoke){
 const prior=dispatches.get(handle);
 dispatches.set(handle,checks);
 try{return invoke();}finally{
  if(prior)dispatches.set(handle,prior);else dispatches.delete(handle);
 }
}
function createSharedSource(driver,project=null,projectIdentity=false){
 return sharedSource(driver,project,projectIdentity,null);
}
function sharedSource(driver,project,projectIdentity,pending){
 // The reader compares handles by identity. Rotate the handle on changes to
 // the reader mailbox as well as the fields known to shared-reader.
 const handles=new WeakMap(),bindings=new WeakMap(),used=new WeakSet();
 // The chooser sees only our wrapper methods. Pin the underlying driver too.
 const names=['binding','identity','folder','calendarView'];
 const methods=driver&&typeof driver==='object'&&!isProxy(driver)?names.map(k=>own(driver,k)):[];
 let revoked=methods.length!==names.length||methods.some(m=>typeof m!=='function'||isProxy(m));
 function intact(){
  if(!revoked&&!names.every((k,i)=>own(driver,k)===methods[i]))revoked=true;
  return !revoked;
 }
 function binding(key){
  if(typeof key!=='string'||!key||/[\s\p{Cc}\p{Cf}]/u.test(key))return null;
  try{
   if(!intact())return null;
   const raw=driver.binding(key);
   if(!intact()||!record(raw,4))return null;
   const readerSmtp=own(raw,'readerSmtp'),gen=own(raw,'gen');
   const ownerSmtp=own(raw,'ownerSmtp'),FolderId=own(raw,'FolderId');
   if(!smtp(readerSmtp)||!smtp(ownerSmtp)||!Number.isSafeInteger(gen)||gen<0||
      typeof FolderId!=='string'||FolderId.length>1024||!/^[!-~]+$/.test(FolderId))return null;
   const old=handles.get(raw);
   if(old&&bindings.get(old).key===key&&old.readerSmtp===readerSmtp&&old.gen===gen&&
      old.ownerSmtp===ownerSmtp&&old.FolderId===FolderId)return old;
   const handle=Object.freeze({readerSmtp,gen,ownerSmtp,FolderId});
   handles.set(raw,handle);bindings.set(handle,{key,raw});
   return handle;
  }catch{return null;}
 }
 function read(handle,operation,invoke){
  const entry=bindings.get(handle);
  if(!entry)return null;
  const checks=dispatches.get(handle);
  const request=!!pending;
  const token=request&&pending.get(entry.key);
  function current(){
   if(handles.get(entry.raw)!==handle)return false;
   if(binding(entry.key)===handle)return true;
   if(handles.get(entry.raw)===handle)handles.delete(entry.raw);
   return false;
  }
  function unpack(reply){
   if(!current()||!record(reply,5)||used.has(reply))return null;
   used.add(reply);
   const view=operation==='calendarView',key=view?'page':'rows',data=own(reply,key);
   const proto=Object.getPrototypeOf(reply);
   const matches=()=>record(reply,5)&&Object.getPrototypeOf(reply)===proto&&
    own(reply,'status')==='Success'&&own(reply,'operation')===operation&&
    own(reply,'readerSmtp')===handle.readerSmtp&&own(reply,'gen')===handle.gen&&own(reply,key)===data;
   if(!matches()||!data||typeof data!=='object'||isProxy(data)||'then' in data||
      (view?!record(data,6):!Array.isArray(data)))return null;
   checks?.add(matches);
   // Downstream promise reactions (including the page adapter) run too late
   // to witness the driver's original rows and nested references.
   if(checks?.observe?.(operation,data)===null)return null;
   return data;
  }
  try{
   if(!current())return null;
   // binding may reenter reset/refresh or revoke earlier envelope evidence.
   if(request&&(!token||pending.get(entry.key)!==token||!checks?.intact()))return null;
   // Convert raw snapshots in the original reaction. A chained promise
   // could miss revocation of a prior identity before the next microtask.
   const envelope=reply=>project&&(projectIdentity||operation!=='identity')?project(operation,reply):reply;
   const result=invoke(entry.raw);
   // Never await a synchronous reply: Read may be restored in a microtask.
   // Only genuine promises may defer validation. Ignore custom then methods.
   if(!isPromise(result))return unpack(envelope(result));
   const valid=current();
   // Even intrinsic then consults constructor / Symbol.species.
   if(Object.getPrototypeOf(result)!==Promise.prototype||Object.hasOwn(result,'constructor'))return null;
   function settled(raw){
    const reply=envelope(raw);
    if(checks&&!checks.intact())return null;
    const data=valid&&reply?unpack(reply):null;
    return checks&&!checks.intact()?null:data;
   }
   return Promise.prototype.then.call(result,settled,()=>settled(null));
  }catch{return null;}
 }
 return {
  binding,
  identityRows:handle=>read(handle,'identity',raw=>driver.identity(raw)),
  folderRows:handle=>read(handle,'folder',raw=>driver.folder(raw)),
  calendarView:(handle,id,from,to,xml=undefined)=>bindings.has(handle)&&id===handle.FolderId?
   read(handle,'calendarView',raw=>pending?driver.calendarView(raw,id,from,to,xml):
    driver.calendarView(raw,id,from,to)):null
 };
}
// Only the closed reader can reach the XML-bearing source. Load its adapters
// lazily because the reader itself imports withEnvelopeChecks from this module.
function createRequestPageReader(driver){
 return requestReader(driver,null);
}
function requestReader(driver,project){
 const {createRequestReader}=require('./shared-reader.js');
 const {createPageSource}=require('./shared-page.js');
 const pending=new Map(),source=sharedSource(driver,project,!!project,pending);
 const reader=createRequestReader({
  binding:source.binding,identityRows:source.identityRows,folderRows:source.folderRows,
  items(handle,id,from,to,xml){
   const page=createPageSource({calendarView:()=>source.calendarView(handle,id,from,to,xml)},true);
   return page.items(handle,id,from,to);
  }
 });
 async function refresh(key,from,to){
  const token={};
  pending.set(key,token);
  try{return await reader.refresh(key,from,to);}
  finally{if(pending.get(key)===token)pending.delete(key);}
 }
 function reset(key){pending.delete(key);reader.reset(key);}
 return {refresh,peek:reader.peek,reset};
}
// Consume the original tree before conversion allocates a new envelope.
// Both identity paths share history across reconnects, including reset.
function snapshotProjector(driver,projectIdentity){
 const {createSnapshotConsumer,driverConsumer}=require('./shared-consume.js');
 const {identityReply}=require('./shared-identity.js');
 const {getFolderReply}=require('./shared-get-folder.js');
 const {calendarViewReply}=require('./shared-calendar-view.js');
 const consume=projectIdentity?driverConsumer(driver):createSnapshotConsumer();
 return (operation,raw)=>{
  if(!consume(raw))return null;
  if(operation==='identity')return identityReply(raw);
  if(operation==='folder')return getFolderReply(raw);
  return operation==='calendarView'?calendarViewReply(raw):null;
 };
}
function createSharedSnapshotSource(driver){
 return createSharedSource(driver,snapshotProjector(driver,false),false);
}
function createSharedIdentitySource(driver){
 return createSharedSource(driver,snapshotProjector(driver,true),true);
}
function createRequestSnapshotReader(driver){
 return requestReader(driver,snapshotProjector(driver,true));
}
module.exports={createSharedSource,withEnvelopeChecks,smtp,createRequestPageReader,
 createSharedSnapshotSource,createSharedIdentitySource,createRequestSnapshotReader};
