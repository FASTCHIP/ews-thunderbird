/* Join two independent response snapshots. Neither request parameters nor
 * this projection establish the authenticity of either response. */
var SharedEvidence=(()=>{
 'use strict';
 const rights=['Read','CreateAssociated','CreateContents','CreateHierarchy','Delete','Modify','ViewPrivateItems'];
 function own(value,key){
  const d=Object.getOwnPropertyDescriptor(value,key);
  return d&&Object.hasOwn(d,'value')?d.value:undefined;
 }
 // Check length before enumerating keys. Each required slot is read via own().
 function list(value,min,max){
  if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)return false;
  const n=own(value,'length');
  return n>=min&&n<=max&&Reflect.ownKeys(value).length===n+1;
 }
 function row(rows,fields){
  if(!list(rows,1,1))return null;
  const value=own(rows,0);
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const proto=Object.getPrototypeOf(value);
  if(proto!==null&&proto!==Object.prototype)return null;
  if(Reflect.ownKeys(value).length!==fields.length)return null;
  return fields.map(key=>own(value,key));
 }
 function canonical(value){
  if(typeof value!=='string'||value.length>254||!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/.test(value))return false;
  const [local,domain]=value.split('@');
  if(local.length>64||local.startsWith('.')||local.endsWith('.')||value.includes('..'))return false;
  return domain.split('.').every(s=>s.length>0&&s.length<=63&&!s.startsWith('-')&&!s.endsWith('-'));
 }
 function readable(pairs){
  if(!list(pairs,1,rights.length))return false;
  const seen=new Set();
  const count=own(pairs,'length');
  for(let i=0;i<count;i++){
   const pair=own(pairs,i);
   if(!list(pair,2,2))return false;
   const name=own(pair,0),flag=own(pair,1);
   if(!rights.includes(name)||seen.has(name)||typeof flag!=='boolean')return false;
   if(name==='Read'&&!flag)return false;
   seen.add(name);
  }
  return seen.has('Read');
 }
 function folder(identityRows,folderRows){
  try{
   const identity=row(identityRows,['ownerSmtp','FolderId']);
   const details=row(folderRows,['FolderId','FolderClass','EffectiveRights']);
   if(!identity||!details)return null;
   const [ownerSmtp,FolderId]=identity;
   const [id,FolderClass,pairs]=details;
   if(!canonical(ownerSmtp)||typeof FolderId!=='string'||FolderId.length>1024||
      !/^[!-~]+$/.test(FolderId)||id!==FolderId||FolderClass!=='IPF.Appointment'||!readable(pairs))return null;
   return {ownerSmtp,FolderId,FolderClass,EffectiveRights:{Read:true}};
  }catch{return null;}
 }
 return {folder};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=SharedEvidence;
