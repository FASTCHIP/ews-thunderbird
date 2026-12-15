'use strict';
const {isProxy,isPromise}=require('node:util').types;
const {driverConsumer}=require('./shared-consume.js');
const {bindSharedChooser,bindRequestSnapshotChooser}=require('./shared-chooser.js');
function own(object,key){
 const d=Object.getOwnPropertyDescriptor(object,key);
 return d&&Object.hasOwn(d,'value')?d.value:undefined;
}
function record(value){
 if(!value||typeof value!=='object'||isProxy(value)||Array.isArray(value))return false;
 const proto=Object.getPrototypeOf(value);
 return (proto===null||proto===Object.prototype)&&Reflect.ownKeys(value).length===4;
}
function smtp(value){
 if(typeof value!=='string'||value.length>254||!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/.test(value))return false;
 const [local,domain]=value.split('@');
 return local.length<=64&&!local.startsWith('.')&&!local.endsWith('.')&&!value.includes('..')&&
  domain.split('.').every(s=>s.length>0&&s.length<=63&&!s.startsWith('-')&&!s.endsWith('-'));
}
function snapshot(rows){
 if(isProxy(rows)||!Array.isArray(rows)||Object.getPrototypeOf(rows)!==Array.prototype)return null;
 const n=own(rows,'length');
 if(!n||n>100||Reflect.ownKeys(rows).length!==n+1)return null;
 const entries=new Map(),targets=new Set(),labels=new Set();
 for(let i=0;i<n;i++){
  const row=own(rows,i);
  if(!record(row))return null;
  const key=own(row,'key'),label=own(row,'label'),ownerSmtp=own(row,'ownerSmtp'),FolderId=own(row,'FolderId');
  if(typeof key!=='string'||!key||/[\s\p{Cc}\p{Cf}]/u.test(key)||entries.has(key)||
     typeof label!=='string'||!label||label.trim()!==label||/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(label)||labels.has(label)||
     !smtp(ownerSmtp)||typeof FolderId!=='string'||FolderId.length>1024||!/^[!-~]+$/.test(FolderId))return null;
  const target=ownerSmtp+'\0'+FolderId;
  if(targets.has(target))return null;
  targets.add(target);labels.add(label);
  entries.set(key,{label,ownerSmtp,FolderId});
 }
 for(const key of entries.keys())if(labels.has(key))return null;
 return entries;
}
// Keep only the two identity/folder proofs, never the events. A changed
// record invalidates the displayed result; it cannot grant a new read.
function proofGuard(rows,folder){
 const checks=[];
 function capture(node,fields){
  if(!node||typeof node!=='object'||isProxy(node))return null;
  const proto=Object.getPrototypeOf(node),values=fields.map(k=>own(node,k));
  if(Reflect.ownKeys(node).length!==fields.length||values.includes(undefined))return null;
  checks.push(()=>Object.getPrototypeOf(node)===proto&&Reflect.ownKeys(node).length===fields.length&&
   fields.every((k,i)=>own(node,k)===values[i]));
  return values;
 }
 function list(node,min,max){
  if(isProxy(node)||!Array.isArray(node))return null;
  const n=own(node,'length');
  if(n<min||n>max)return null;
  return capture(node,['length',...Array.from({length:n},(_,i)=>i)])?.slice(1);
 }
 const row=list(rows,1,1)?.[0];
 const values=capture(row,folder?['FolderId','FolderClass','EffectiveRights']:['ownerSmtp','FolderId']);
 if(!values)return null;
 if(folder){
  const rights=list(values[2],1,7);
  if(!rights||!rights.every(pair=>list(pair,2,2)))return null;
 }
 return ()=>checks.every(check=>check());
}
// Сравниваем также ссылки: равная копия строки не продолжает исходный каталог.
function pinRows(rows,entries,readerSmtp,gen){
 const pins=Array.from(entries,([key,entry],i)=>{
  const row=own(rows,i);
  return {key,entry,row,proto:Object.getPrototypeOf(row)};
 });
 return ()=>Object.getPrototypeOf(rows)===Array.prototype&&own(rows,'length')===pins.length&&
  Reflect.ownKeys(rows).length===pins.length+1&&pins.every(({key,entry,row,proto},i)=>{
   const h=entry.handle;
   return own(rows,i)===row&&record(row)&&Object.getPrototypeOf(row)===proto&&
    own(row,'key')===key&&own(row,'label')===entry.label&&
    own(row,'ownerSmtp')===entry.ownerSmtp&&own(row,'FolderId')===entry.FolderId&&
    record(h)&&own(h,'readerSmtp')===readerSmtp&&own(h,'gen')===gen&&
    own(h,'ownerSmtp')===entry.ownerSmtp&&own(h,'FolderId')===entry.FolderId;
  });
}
function bindSharedCatalog(controls){
 return bindCatalog(controls,bindSharedChooser,'identityRows','folderRows');
}
function bindRequestSnapshotCatalog(controls){
 return bindCatalog(controls,bindRequestSnapshotChooser,'identity','folder');
}
function bindCatalog(controls,bindChooser,identity,folder){
 const request=bindChooser===bindRequestSnapshotChooser;
 const names=['binding',identity,folder,'calendarView'];
 let current=null,replacement=null;
 // A click starts a new refresh even when the same handle is selected again.
 // Late promise observers can only update proofs in their original batch.
 const chooser=bindChooser({...controls,show:{addEventListener(type,select){
  controls.show.addEventListener(type,()=>{
   current?.begin();
   return select();
  });
 }}});
 function close(){
  current=null;
  chooser.replace(null,[]);
 }
 function replace(source,readerSmtp,gen,rows,active=()=>true){
  // Очистка может синхронно запустить более позднюю замену.
  const token=replacement={};
  close();
  if(request&&token!==replacement)return;
  if(!source||typeof source!=='object'||isProxy(source)||Array.isArray(source)||
     !smtp(readerSmtp)||!Number.isSafeInteger(gen)||gen<0)return;
  const entries=snapshot(rows);
  if(!entries)return;
  const privateIds=new Set([readerSmtp]);
  for(const {ownerSmtp,FolderId} of entries.values())privateIds.add(ownerSmtp).add(FolderId);
  for(const [key,{label}] of entries)if(privateIds.has(key)||privateIds.has(label))return;
  const methods=Object.fromEntries(names.map(name=>[name,own(source,name)]));
  if(!names.every(name=>typeof methods[name]==='function'&&!isProxy(methods[name])))return;
  const consume=request&&driverConsumer(source);
  const pinned=request&&pinRows(rows,entries,readerSmtp,gen);
  let guards=[],established=false;
  const intact=()=>current===check&&names.every(name=>own(source,name)===methods[name]);
  function revoke(){
   if(current===check)close();
   return false;
  }
  // Pin the original handles, not copies: the reader scopes its evidence to them.
  function check(){
   try{
    if(request&&established&&(!intact()||!pinned()))return revoke();
    if(current!==check||active()!==true)return revoke();
    for(const [key,entry] of entries){
     if(!intact())return revoke();
     const handle=Reflect.apply(methods.binding,source,[key]);
     if(!intact()||!record(handle)||own(handle,'readerSmtp')!==readerSmtp||own(handle,'gen')!==gen||
        own(handle,'ownerSmtp')!==entry.ownerSmtp||own(handle,'FolderId')!==entry.FolderId||
        (entry.handle&&entry.handle!==handle))return revoke();
     entry.handle=handle;
    }
    return intact()&&active()===true&&intact()&&(!request||pinned())||revoke();
   }catch{return revoke();}
  }
  function dispatch(name,args){
   if(!check())return null;
   // Preserve the original synchronous reply or promise for the chooser.
   try{
    const batch=guards;
    const reply=Reflect.apply(methods[name],source,args);
    if(request){
     // В первой реакции проверяем исходный каталог и расходуем ответ
     // до передачи в экран. Устаревший ответ тоже нельзя выдать за новый.
     if(!isPromise(reply))return consume(reply)?reply:null;
     if(Object.getPrototypeOf(reply)!==Promise.prototype||Object.hasOwn(reply,'constructor'))return null;
     return Promise.prototype.then.call(reply,raw=>{
      const fresh=consume(raw);
      return check()&&fresh?raw:null;
     },()=>{check();return null;});
    }
    if(name==='folderRows'||name==='identityRows'){
     const proof={};
     batch.push(proof);
     const observe=data=>{proof.valid=proofGuard(data,name==='folderRows');};
     if(isPromise(reply)){
      if(Object.getPrototypeOf(reply)!==Promise.prototype||Object.hasOwn(reply,'constructor'))return null;
      Promise.prototype.then.call(reply,observe,()=>{});
     }else observe(reply);
    }
    return reply;
   }
   catch{revoke();return null;}
   finally{if(request)check();else if(!intact())revoke();}
  }
  check.begin=()=>{guards=[];};
  check.readable=()=>guards.every(proof=>!Object.hasOwn(proof,'valid')||!!proof.valid&&proof.valid());
  current=check;
  if(!check())return;
  // Второй проход отсеивает нестабильные binding до публикации меток.
  established=true;
  if(request&&!check())return;
  chooser.replace({
   binding:key=>entries.has(key)&&check()?entries.get(key).handle:null,
   [identity]:(...args)=>dispatch(identity,args),
   [folder]:(...args)=>dispatch(folder,args),
   calendarView:(...args)=>dispatch('calendarView',args)
  },Array.from(entries,([key,{label}])=>({key,label})));
  if(request&&current===check)check();
 }
 function render(){
  if(current&&!current())return;
  if(current&&!current.readable())return chooser.reset();
  chooser.render();
 }
 return {replace,reset:chooser.reset,render};
}
module.exports={bindSharedCatalog,bindRequestSnapshotCatalog};
