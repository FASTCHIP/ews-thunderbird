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
 return {canReadSharedCalendar};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=SharedRights;
