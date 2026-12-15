/* Local policy for one normalized folder, not proof of server authorization.
 * The caller must independently bind ownerSmtp to the authenticated response,
 * reject duplicates before projection and supply FolderId as the opaque Id.
 * Never echo the requested owner as evidence. No write, delegate or private access. */
var SharedRights=(()=>{
 'use strict';
 const fields=['ownerSmtp','FolderId','FolderClass','EffectiveRights'];
 const rights=['Read','CreateAssociated','CreateContents','CreateHierarchy','Delete','Modify','ViewPrivateItems'];
 function record(value,allowed){
  return value!==null&&typeof value==='object'&&!Array.isArray(value)&&
   Reflect.ownKeys(value).every(key=>allowed.includes(key));
 }
 function own(value,key){
  const d=Object.getOwnPropertyDescriptor(value,key);
  return d&&Object.hasOwn(d,'value')?d.value:undefined;
 }
 function smtp(value){
  if(typeof value!=='string'||value.length>254||!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/i.test(value))return '';
  const [local,domain]=value.split('@');
  if(local.length>64||local.startsWith('.')||local.endsWith('.')||value.includes('..'))return '';
  if(domain.split('.').some(s=>!s||s.length>63||s.startsWith('-')||s.endsWith('-')))return '';
  return value.toLowerCase();
 }
 function canReadSharedCalendar(ownerSmtp,expectedFolderId,folder){
  const owner=smtp(ownerSmtp);
  if(!owner||typeof expectedFolderId!=='string'||!/^[!-~]+$/.test(expectedFolderId))return false;
  if(!record(folder,fields)||smtp(own(folder,'ownerSmtp'))!==owner||
     own(folder,'FolderId')!==expectedFolderId||own(folder,'FolderClass')!=='IPF.Appointment')return false;
  const effective=own(folder,'EffectiveRights');
  return record(effective,rights)&&own(effective,'Read')===true;
 }
 const itemFields=['folderId','start','end','cancelled','busy'];
 function utcMillis(value){
  if(typeof value!=='string'||!/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))return false;
  const time=Date.parse(value);
  return Number.isFinite(time)&&new Date(time).toISOString()===value;
 }
 // null means no usable interval, never evidence of availability.
 function sharedBusyInterval(ownerSmtp,expectedFolderId,folder,item){
  if(!canReadSharedCalendar(ownerSmtp,expectedFolderId,folder)||
     item===null||typeof item!=='object'||Array.isArray(item))return null;
  if(own(item,'folderId')!==expectedFolderId||own(item,'cancelled')!==false||
     !['Busy','Tentative','OOF'].includes(own(item,'busy')))return null;
  const start=own(item,'start'),end=own(item,'end');
  if(!utcMillis(start)||!utcMillis(end)||start>=end)return null;
  // Ignore unrelated content, but reject competing spellings of required fields.
  for(const key of Object.getOwnPropertyNames(item)){
   if(!itemFields.includes(key)&&/^(folderId|start|end|cancelled|busy)$/i.test(key))return null;
  }
  return {start,end};
 }
 // Await probes `then` even on synchronous records. Only promises may supply it.
 function response(value){
  if(!value||typeof value!=='object')return null;
  if(!('then' in value))return value;
  return Promise.prototype.then.call(value);
 }
 async function readBusyWindow(ownerSmtp,folderId,from,to,source,verifiedEmpty=null){
  if(!utcMillis(from)||!utcMillis(to)||from>=to||Date.parse(to)-Date.parse(from)>31*86400000)return null;
  try{
   const binding=source.binding();
   if(!binding||typeof binding!=='object'||Array.isArray(binding))return null;
   const gen=own(binding,'gen');
   if(!Number.isSafeInteger(gen)||gen<0)return null;
   const current=()=>source.binding()===binding&&own(binding,'gen')===gen;
   if(!current())return null;
   const initial=await response(source.folder(binding));
   if(!current()||!canReadSharedCalendar(ownerSmtp,folderId,initial))return null;
   if(!current())return null;
   const page=await response(source.items(binding,folderId,from,to));
   if(!current())return null;
   // Re-fetch evidence; the original snapshot cannot establish continued access.
   const latest=await response(source.folder(binding));
   if(!current()||!canReadSharedCalendar(ownerSmtp,folderId,latest))return null;
   if(!record(page,['complete','items'])||own(page,'complete')!==true)return null;
   const items=own(page,'items');
   if(!Array.isArray(items))return null;
   const count=own(items,'length');
   if(count>1000)return null;
   const result=[];
   for(let i=0;i<count;i++){
    const interval=sharedBusyInterval(ownerSmtp,folderId,latest,own(items,i));
    if(!interval)return null;
    const start=interval.start<from?from:interval.start;
    const end=interval.end>to?to:interval.end;
    if(start<end)result.push({start,end});
   }
   if(!result.length&&(count!==0||verifiedEmpty?.(page)!==true))return null;
   return current()?result:null;
  }catch{return null;}
 }
 return {canReadSharedCalendar,sharedBusyInterval,readBusyWindow};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=SharedRights;
