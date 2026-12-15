/* Local synthetic CalendarView only. The snapshot supplies its own scope,
 * folder and UTC window, even for zero items. Counts and flags are text.
 * ItemId is evidence against duplicates, never part of the driver page. */
'use strict';
const {isProxy}=require('node:util').types;
const freeze=Object.freeze;

function data(value,key){
 const d=Object.getOwnPropertyDescriptor(value,key);
 return d&&d.enumerable&&Object.hasOwn(d,'value')&&d.value!==undefined;
}
function record(value,...keys){
 if(!value||typeof value!=='object'||isProxy(value)||Array.isArray(value))return false;
 const proto=Object.getPrototypeOf(value);
 return (proto===null||proto===Object.prototype)&&!('then' in value)&&Object.isFrozen(value)&&
  Reflect.ownKeys(value).length===keys.length&&keys.every(key=>data(value,key));
}
function list(value,count){
 if(isProxy(value)||!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||
    value.length!==count||'then' in value||!Object.isFrozen(value)||Reflect.ownKeys(value).length!==count+1)return false;
 for(let i=0;i<count;i++)if(!data(value,i))return false;
 return true;
}
function smtp(value){
 if(typeof value!=='string'||value.length>254||!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/.test(value))return false;
 const [local,domain]=value.split('@');
 return local.length<=64&&!local.startsWith('.')&&!local.endsWith('.')&&!value.includes('..')&&
  domain.split('.').every(s=>s.length>0&&s.length<=63&&!s.startsWith('-')&&!s.endsWith('-'));
}
function id(value){
 return typeof value==='string'&&value.length<=1024&&/^[!-~]+$/.test(value);
}
function utc(value){
 if(typeof value!=='string'||!/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))return false;
 const time=Date.parse(value);
 return Number.isFinite(time)&&new Date(time).toISOString()===value;
}
function interval(element,folderId,from,to,seen){
 if(!record(element,'CalendarItem'))return null;
 const row=element.CalendarItem;
 if(!record(row,'ItemId','ParentFolderId','Start','End','IsCancelled','LegacyFreeBusyStatus'))return null;
 const {ItemId,ParentFolderId,Start:start,End:end,IsCancelled,LegacyFreeBusyStatus:busy}=row;
 if(!record(ItemId,'Id')||!id(ItemId.Id)||seen.has(ItemId.Id)||
    !record(ParentFolderId,'Id')||ParentFolderId.Id!==folderId||
    !['false','0'].includes(IsCancelled)||!['Busy','Tentative','OOF'].includes(busy)||
    !utc(start)||!utc(end)||start>=end||end<=from||start>=to)return null;
 seen.add(ItemId.Id);
 return freeze({folderId,start,end,cancelled:false,busy});
}
function calendarViewReply(response){
 try{
  if(!record(response,'readerSmtp','gen','folderId','from','to','ResponseMessages'))return null;
  const {readerSmtp,gen,folderId,from,to,ResponseMessages}=response;
  if(!smtp(readerSmtp)||!Number.isSafeInteger(gen)||gen<0||!id(folderId)||
     !utc(from)||!utc(to)||from>=to||Date.parse(to)-Date.parse(from)>31*86400000)return null;
  if(!list(ResponseMessages,1)||!record(ResponseMessages[0],'FindItemResponseMessage'))return null;
  const message=ResponseMessages[0].FindItemResponseMessage;
  if(!record(message,'ResponseClass','ResponseCode','RootFolder')||
     message.ResponseClass!=='Success'||message.ResponseCode!=='NoError')return null;
  const root=message.RootFolder;
  if(!record(root,'TotalItemsInView','IncludesLastItemInRange','Items')||
     !['true','1'].includes(root.IncludesLastItemInRange))return null;
  const text=root.TotalItemsInView;
  if(typeof text!=='string'||!/^(0|[1-9]\d{0,2}|1000)$/.test(text))return null;
  const totalItemsInView=Number(text);
  if(!list(root.Items,totalItemsInView))return null;
  const items=[],seen=new Set();
  for(const element of root.Items){
   const item=interval(element,folderId,from,to,seen);
   if(!item)return null;
   items.push(item);
  }
  const page=freeze({folderId,from,to,includesLastItemInRange:true,totalItemsInView,items:freeze(items)});
  return freeze({readerSmtp,gen,operation:'calendarView',status:'Success',page});
 }catch{return null;}
}
module.exports={calendarViewReply};
