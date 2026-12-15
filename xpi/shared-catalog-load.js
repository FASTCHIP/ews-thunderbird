'use strict';
const {isPromise,isProxy}=require('node:util').types;
const {bindSharedCatalog,bindRequestSnapshotCatalog}=require('./shared-catalog.js');
const {requestCatalogList}=require('./shared-catalog-pages.js');

function own(object,key){
 const d=Object.getOwnPropertyDescriptor(object,key);
 return d&&Object.hasOwn(d,'value')?d.value:undefined;
}
function record(value,size){
 if(!value||typeof value!=='object'||isProxy(value)||Array.isArray(value)||isPromise(value))return false;
 const proto=Object.getPrototypeOf(value);
 return (proto===null||proto===Object.prototype)&&Reflect.ownKeys(value).length===size;
}
// A complete list may not be repaired or substituted between receipt and selection.
// Leave semantic validation of labels, keys and bindings to the catalog.
function pinRows(rows){
 if(isProxy(rows)||!Array.isArray(rows)||Object.getPrototypeOf(rows)!==Array.prototype)return null;
 const n=own(rows,'length'),fields=['key','label','ownerSmtp','FolderId'];
 if(!n||n>100||Reflect.ownKeys(rows).length!==n+1)return null;
 const checks=[];
 for(let i=0;i<n;i++){
  const row=own(rows,i);
  if(!record(row,4))return null;
  const values=fields.map(k=>own(row,k));
  if(values.some(value=>typeof value!=='string'))return null;
  checks.push(()=>own(rows,i)===row&&record(row,4)&&fields.every((k,j)=>own(row,k)===values[j]));
 }
 return ()=>Object.getPrototypeOf(rows)===Array.prototype&&own(rows,'length')===n&&
  Reflect.ownKeys(rows).length===n+1&&checks.every(valid=>valid());
}
function pinDriver(driver){
 if(!driver||typeof driver!=='object'||isProxy(driver)||Array.isArray(driver)||isPromise(driver))return null;
 const names=['binding','identity','folder','calendarView'];
 const methods=names.map(name=>own(driver,name));
 if(methods.some(fn=>typeof fn!=='function'||isProxy(fn)))return null;
 return ()=>names.every((name,i)=>own(driver,name)===methods[i]);
}
function bindSharedCatalogLoad(controls){
 return bindLoader(bindSharedCatalog(controls),false);
}
function bindRequestSnapshotCatalogLoad(controls){
 return bindLoader(bindRequestSnapshotCatalog(controls),true);
}
function bindLoader(catalog,request){
 let current=null,starting=null;
 function clear(token){
  starting=token;
  current=null;
  // catalog.reset clears selection only; replacement also removes all options.
  catalog.replace(null);
  // Очистка может запустить другую загрузку или сбросить текущую.
  if(starting!==token)return false;
  starting=null;
  return true;
 }
 function reset(){clear(null);}
 async function load(source,readerSmtp,gen,provider){
  const validDriver=request?pinDriver(source):()=>true;
  if(!clear(check)||!validDriver||!validDriver())return;
  if(!provider||typeof provider!=='object'||isProxy(provider)||Array.isArray(provider)||
     typeof readerSmtp!=='string'||!Number.isSafeInteger(gen)||gen<0)return;
  const binding=own(provider,'binding'),list=own(provider,'list');
  if(typeof binding!=='function'||typeof list!=='function'||isProxy(binding)||isProxy(list))return;
  let handle,reply,rows,validRows,activeBatch=()=>true;
  const scoped=value=>own(value,'readerSmtp')===readerSmtp&&own(value,'gen')===gen;
  function intact(){
   return current===check&&validDriver()&&activeBatch()&&own(provider,'binding')===binding&&own(provider,'list')===list&&
    record(handle,2)&&scoped(handle)&&(!reply||record(reply,4)&&scoped(reply)&&
    own(reply,'complete')===true&&own(reply,'rows')===rows&&validRows());
  }
  function check(){
   try{
    return intact()&&Reflect.apply(binding,provider,[])===handle&&intact();
   }catch{return false;}
  }
  function revoke(){if(current===check)reset();}
  // Never pass a provider value through await or return it from a reaction.
  function receive(value){
   if(current!==check||!record(value,4))return revoke();
   reply=value;rows=own(reply,'rows');
   validRows=pinRows(rows);
   if(!validRows||!check())revoke();
  }
  current=check;
  try{
   handle=Reflect.apply(binding,provider,[]);
   if(!check())return revoke();
   const result=requestCatalogList(provider,list,handle,intact,active=>{activeBatch=active;});
   if(isPromise(result)){
    if(Object.getPrototypeOf(result)!==Promise.prototype||Object.hasOwn(result,'constructor'))return revoke();
    const pending=Promise.prototype.then.call(result,receive,revoke);
    if(!check())return revoke();
    await pending;
   }else{
    receive(result);
    // Keep the publication boundary separate from synchronous receipt.
    await new Promise(resolve=>queueMicrotask(resolve));
   }
   if(!check())return revoke();
   catalog.replace(source,readerSmtp,gen,rows,()=>{
    if(check())return true;
    // The catalog closes itself on failure. Retire only its own load too.
    if(current===check)current=null;
    return false;
   });
   if(!check())revoke();
  }catch{revoke();}
 }
 function render(){
  const check=current;
  if(!check)return;
  if(!check()){
   if(current===check)reset();
   return;
  }
  catalog.render();
  if(!check()&&current===check)reset();
 }
 return {load,reset,render};
}
module.exports={bindSharedCatalogLoad,bindRequestSnapshotCatalogLoad};
