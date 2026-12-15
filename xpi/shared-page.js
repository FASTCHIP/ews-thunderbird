'use strict';
const fields=['folderId','start','end','cancelled','busy'];
function own(object,key){
 const d=Object.getOwnPropertyDescriptor(object,key);
 return d&&Object.hasOwn(d,'value')?d.value:undefined;
}
function utc(value){
 if(typeof value!=='string'||!/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))return false;
 const time=Date.parse(value);
 return Number.isFinite(time)&&new Date(time).toISOString()===value;
}
function project(row,id,from,to){
 if(!row||typeof row!=='object'||Array.isArray(row))return null;
 // Inspect names only: unrelated fields may contain private data or accessors.
 for(const key of Object.getOwnPropertyNames(row)){
  if(!fields.includes(key)&&/^(folderId|start|end|cancelled|busy)$/i.test(key))return null;
 }
 const folderId=own(row,'folderId'),start=own(row,'start'),end=own(row,'end');
 const cancelled=own(row,'cancelled'),busy=own(row,'busy');
 if(folderId!==id||cancelled!==false||!['Busy','Tentative','OOF'].includes(busy)||
    !utc(start)||!utc(end)||start>=end||end<=from||start>=to)return null;
 // Keep the original bounds; shared-reader clips after rechecking rights.
 return {folderId,start,end,cancelled,busy};
}
function snapshot(page,id,from,to,allowEmpty){
 if(!page||typeof page!=='object'||Array.isArray(page))return null;
 const proto=Object.getPrototypeOf(page);
 if((proto!==null&&proto!==Object.prototype)||Reflect.ownKeys(page).length!==6||
    own(page,'folderId')!==id||own(page,'from')!==from||own(page,'to')!==to||
    own(page,'includesLastItemInRange')!==true)return null;
 const count=own(page,'totalItemsInView');
 if(!Number.isInteger(count)||count<(allowEmpty===true?0:1)||count>1000)return null;
 const rows=own(page,'items');
 if(!Array.isArray(rows)||own(rows,'length')!==count||Object.getPrototypeOf(rows)!==Array.prototype||
    Reflect.ownKeys(rows).length!==count+1)return null;
 const items=[];
 for(let i=0;i<count;i++){
  const item=project(own(rows,i),id,from,to);
  if(!item)return null;
  items.push(item);
 }
 return {complete:true,items};
}
function createPageSource(source,allowEmpty=false){
 async function items(binding,id,from,to){
  if(typeof id!=='string'||!/^[!-~]+$/.test(id)||!utc(from)||!utc(to)||
     from>=to||Date.parse(to)-Date.parse(from)>31*86400000)return null;
  try{
   const value=source.calendarView(binding,id,from,to);
   // Snapshot synchronous data immediately. Never await an untrusted thenable.
   if(value&&typeof value==='object'&&'then' in value){
    return await Promise.prototype.then.call(value,page=>snapshot(page,id,from,to,allowEmpty));
   }
   return snapshot(value,id,from,to,allowEmpty);
  }catch{return null;}
 }
 return {
  binding:key=>source.binding(key),
  identityRows:binding=>source.identityRows(binding),
  folderRows:binding=>source.folderRows(binding),
  items
 };
}
const {createRequestPageReader}=require('./shared-source.js');
module.exports={createPageSource,createRequestPageReader};
