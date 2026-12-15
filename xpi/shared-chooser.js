'use strict';
const {bindSharedPanel,bindRequestSnapshotPanel}=require('./shared-panel.js');
const {isProxy}=require('node:util').types;

function own(object,key){
 const d=Object.getOwnPropertyDescriptor(object,key);
 return d&&Object.hasOwn(d,'value')?d.value:undefined;
}
function snapshot(choices){
 if(!Array.isArray(choices)||Object.getPrototypeOf(choices)!==Array.prototype)return null;
 const n=own(choices,'length');
 if(!n||Reflect.ownKeys(choices).length!==n+1)return null;
 const rows=new Map(),labels=new Set();
 for(let i=0;i<n;i++){
  const row=own(choices,i);
  if(!row||typeof row!=='object'||Array.isArray(row)||Reflect.ownKeys(row).length!==2)return null;
  const proto=Object.getPrototypeOf(row);
  if(proto!==null&&proto!==Object.prototype)return null;
  const key=own(row,'key'),label=own(row,'label');
  if(typeof key!=='string'||!key||/[\s\p{Cc}\p{Cf}]/u.test(key)||rows.has(key)||
     typeof label!=='string'||!label||label.trim()!==label||/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(label)||labels.has(label))return null;
  rows.set(key,label);labels.add(label);
 }
 for(const key of rows.keys())if(labels.has(key))return null;
 return rows;
}
function bindSharedChooser(controls){
 return bindChooser(controls,bindSharedPanel,'identityRows','folderRows');
}
function bindRequestSnapshotChooser(controls){
 return bindChooser(controls,bindRequestSnapshotPanel,'identity','folder');
}
function bindChooser(controls,bindPanel,identity,folder){
 const {key}=controls;
 if(key.tagName&&key.tagName.toLowerCase()!=='select'||key.multiple)throw TypeError('Expected single select');
 const names=['binding',identity,folder,'calendarView'];
 const request=bindPanel===bindRequestSnapshotPanel;
 let current=null;
 // A stable binding and generation do not identify the provider of the proof.
 function intact(active){
  if(!active||active!==current)return false;
  try{
   if(names.every(name=>own(active.source,name)===active.methods[name]))return active===current;
  }catch{ /* Inaccessible descriptors also revoke this source. */ }
  if(active===current)current=null;
  return false;
 }
 function dispatch(name,...args){
  const active=current;
  if(!intact(active))return null;
  let result,valid;
  try{result=Reflect.apply(active.methods[name],active.source,args);}
  finally{valid=intact(active);}
  // Keep outstanding replies observable by the reader, even after revocation.
  return name==='binding'&&!valid?null:result;
 }
 // One panel owns all listeners and invalidates its reader slot on reset.
 const panel=bindPanel({
  binding(value){
   const active=current;
   if(!active||!active.rows.has(value)||key.value!==value||active!==current)return null;
   return dispatch('binding',value);
  },
  [identity]:binding=>dispatch(identity,binding),
  [folder]:binding=>dispatch(folder,binding),
  calendarView:(...args)=>dispatch('calendarView',...args)
 },controls);
 function reset(){
  intact(current);
  panel.reset();
  key.value='';key.selectedIndex=-1;
 }
 // Сеттеры при очистке могут вызвать replace. Завершаем только последнюю замену.
 let replacing=false,pending=null;
 function replace(source,choices){
  current=null;
  pending={source,choices};
  if(replacing)return;
  replacing=true;
  try{
   reset();
   while(pending){
    key.replaceChildren();
    const next=pending;
    pending=null;
    install(next.source,next.choices);
   }
  }finally{replacing=false;}
 }
 function install(source,choices){
  try{
   if(!source||typeof source!=='object'||Array.isArray(source)||(request&&isProxy(source)))return;
   const methods=Object.fromEntries(names.map(name=>[name,own(source,name)]));
   if(!names.every(name=>typeof methods[name]==='function'&&(!request||!isProxy(methods[name]))))return;
   const rows=snapshot(choices);
   if(!rows)return;
   for(const [value,label] of rows){
    const option=key.ownerDocument.createElement('option');
    option.value=value;option.textContent=label;
    key.appendChild(option);
   }
   key.value='';key.selectedIndex=-1;
   if(!pending)current={source,methods,rows};
  }catch{key.replaceChildren();}
 }
 replace(null,[]);
 return {replace,reset,render(){intact(current);panel.render();}};
}
module.exports={bindSharedChooser,bindRequestSnapshotChooser};
