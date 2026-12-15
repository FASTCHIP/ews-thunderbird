'use strict';
const {isPromise,isProxy}=require('node:util').types;

function own(object,key){
 const d=Object.getOwnPropertyDescriptor(object,key);
 return d&&Object.hasOwn(d,'value')?d.value:undefined;
}
function record(value){
 if(!value||typeof value!=='object'||isProxy(value)||isPromise(value)||Array.isArray(value))return false;
 const proto=Object.getPrototypeOf(value);
 return proto===null||proto===Object.prototype;
}
// Keep the original containers as well as their contents. An equal replacement
// of an array or row is still a different witness.
function pin(object,fields,checks){
 const proto=Object.getPrototypeOf(object),values=fields.map(k=>own(object,k));
 if(Reflect.ownKeys(object).length!==fields.length||values.includes(undefined))return null;
 checks.push(()=>Object.getPrototypeOf(object)===proto&&Reflect.ownKeys(object).length===fields.length&&
  fields.every((k,i)=>own(object,k)===values[i]));
 return values;
}
function capture(reply,handle,batch){
 const {rows,keys,checks}=batch;
 if(!record(reply))return false;
 const fields=pin(reply,['readerSmtp','gen','offset','complete','rows'],checks);
 if(!fields)return false;
 const [readerSmtp,gen,offset,complete,page]=fields;
 if(readerSmtp!==handle.readerSmtp||gen!==handle.gen||offset!==rows.length||typeof complete!=='boolean'||
    isProxy(page)||!Array.isArray(page)||Object.getPrototypeOf(page)!==Array.prototype)return false;
 const n=own(page,'length');
 if(!n||offset+n>100||offset+n===100&&!complete)return false;
 const items=pin(page,['length',...Array.from({length:n},(_,i)=>i)],checks);
 if(!items)return false;
 for(let i=1;i<=n;i++){
  const row=items[i];
  if(!record(row))return false;
  const values=pin(row,['key','label','ownerSmtp','FolderId'],checks);
  if(!values||!values.every(v=>typeof v==='string'&&v.length>0)||keys.has(values[0]))return false;
  keys.add(values[0]);rows.push(row);
 }
 batch.complete=complete;
 return true;
}
// The loader and paged source share cancellation, not access rights. Keep
// ordinary providers on list(handle); only this module registers a paged walk.
const walkers=new WeakMap();
function requestCatalogList(provider,list,handle,active,watch){
 const walk=walkers.get(list);
 return walk?walk(handle,active,watch):Reflect.apply(list,provider,[handle]);
}
function createSharedCatalogPages(driver,sessionCurrent=()=>true){
 const valid=driver&&typeof driver==='object'&&!isProxy(driver)&&!Array.isArray(driver)&&!isPromise(driver);
 const bind=valid&&own(driver,'binding'),page=valid&&own(driver,'page');
 let revoked=[bind,page].some(fn=>typeof fn!=='function'||isProxy(fn));
 let current=null;
 function intact(){
  if(!revoked&&(sessionCurrent()!==true||own(driver,'binding')!==bind||own(driver,'page')!==page||Object.hasOwn(driver,'then')))revoked=true;
  return !revoked;
 }
 function binding(){
  const prior=current;
  try{
   if(!intact())return null;
   const unchanged=()=>!prior||prior.scope.every(check=>check())&&prior.batch.checks.every(check=>check());
   const stable=unchanged();
   const raw=Reflect.apply(bind,driver,[]);
   if(!intact()||current!==prior)return null;
   if(prior&&stable&&raw===prior.raw&&unchanged())return prior.handle;
   // Rotate the public token on revocation, even for an unchanged raw handle.
   current=null;
   if(!record(raw))return null;
   const scope=[],fields=pin(raw,['readerSmtp','gen'],scope);
   if(!fields)return null;
   const [readerSmtp,gen]=fields;
   if(typeof readerSmtp!=='string'||!readerSmtp||!Number.isSafeInteger(gen)||gen<0)return null;
   const handle=Object.freeze({readerSmtp,gen});
   current={raw,handle,scope,batch:{checks:[]}};
   return handle;
  }catch{if(current===prior)current=null;return null;}
 }
 async function walk(handle,live,watch){
  // binding() may start a newer load before this walk claims the batch.
  if(!current||current.handle!==handle||binding()!==handle||!live())return null;
  const entry=current,batch={checks:[],rows:[],keys:new Set(),complete:false};
  entry.batch=batch;
  const active=()=>current===entry&&entry.batch===batch;
  watch(active);
  const check=()=>active()&&live()&&binding()===handle&&active()&&live();
  // Observe in the first reaction, before any await, and never resolve a
  // promise with a driver-supplied object. Only the boolean crosses await.
  const receive=value=>active()&&capture(value,handle,batch)&&check();
  try{
   while(!batch.complete){
    if(!check())return null;
    const result=Reflect.apply(page,driver,[entry.raw,batch.rows.length]);
    if(isPromise(result)){
     if(Object.getPrototypeOf(result)!==Promise.prototype||Object.hasOwn(result,'constructor')||
        Object.hasOwn(result,'then'))return null;
     const pending=Promise.prototype.then.call(result,receive,()=>false);
     if(!check()||!await pending)return null;
    }else if(!receive(result))return null;
   }
   if(!check())return null;
   return {...handle,complete:true,rows:batch.rows};
  }catch{return null;}
 }
 function list(handle){return walk(handle,()=>true,()=>{});}
 walkers.set(list,walk);
 return {binding,list};
}
module.exports={createSharedCatalogPages,requestCatalogList};
