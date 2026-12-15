/* Local synthetic snapshots only, before projection. New references (including
 * copies) do not establish freshness. Not for mutable identity envelopes. */
'use strict';
const {isProxy}=require('node:util').types;
// A full CalendarView has 1000 elements, each adding four objects and ten
// properties including its array slot. Leave room for the response envelope.
const maxNodes=4096,maxKeys=11000,maxDepth=10,maxItems=1000;

function createSnapshotConsumer(){
 const used=new WeakSet();
 return function consume(raw){
  let nodes=0,keys=0,replay=false;
  function visit(value,depth){
   if(value===null||typeof value!=='object')return value===null||typeof value==='string'||
    typeof value==='boolean'||Number.isFinite(value);
   if(depth>maxDepth||++nodes>maxNodes||isProxy(value))return false;
   // Burn on observation, not on publication. Also consume fresh siblings
   // of a replay. Repeated nodes include cycles and aliases within a tree.
   if(used.has(value)){replay=true;return true;}
   used.add(value);
   const array=Array.isArray(value),proto=Object.getPrototypeOf(value);
   if(array?proto!==Array.prototype||value.length>maxItems:proto!==null&&proto!==Object.prototype)return false;
   if(!Object.isFrozen(value))return false;
   const names=Reflect.ownKeys(value);
   keys+=names.length;
   if(keys>maxKeys||(array?names.length!==value.length+1:names.length>16))return false;
   for(let i=0;i<names.length;i++){
    const key=names[i];
    if(array&&key==='length')continue;
    if(typeof key!=='string'||key==='then'||(array&&key!==String(i)))return false;
    const d=Object.getOwnPropertyDescriptor(value,key);
    if(!d.enumerable||!Object.hasOwn(d,'value')||!visit(d.value,depth+1))return false;
   }
   return true;
  }
  try{return raw!==null&&typeof raw==='object'&&visit(raw,0)&&!replay;}
  catch{return false;}
 };
}
// Путь через каталог и прямое чтение не могут повторно использовать
// даже вложенный фрагмент ответа того же исходного драйвера.
const histories=new WeakMap();
function driverConsumer(driver){
 if(!driver||typeof driver!=='object')return createSnapshotConsumer();
 if(!histories.has(driver))histories.set(driver,createSnapshotConsumer());
 return histories.get(driver);
}
module.exports={createSnapshotConsumer,driverConsumer};
