/* Local synthetic GetFolder projection only. ResponseMessages and Folders
 * are lists of tagged elements, not maps that could hide duplicates.
 * Identity and the freshness of each snapshot are independent driver inputs. */
'use strict';
const {isProxy}=require('node:util').types;
const rights=['Read','CreateAssociated','CreateContents','CreateHierarchy','Delete','Modify','ViewPrivateItems'];
const freeze=Object.freeze;

function own(value,key){
 const d=Object.getOwnPropertyDescriptor(value,key);
 return d&&d.enumerable&&Object.hasOwn(d,'value')?d.value:undefined;
}
function record(value,...keys){
 if(!value||typeof value!=='object'||isProxy(value)||Array.isArray(value))return false;
 const proto=Object.getPrototypeOf(value);
 return (proto===null||proto===Object.prototype)&&!('then' in value)&&Object.isFrozen(value)&&
  Reflect.ownKeys(value).length===keys.length&&keys.every(key=>own(value,key)!==undefined);
}
function list(value,min,max){
 if(isProxy(value)||!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)return false;
 const n=value.length;
 if(n<min||n>max||'then' in value||!Object.isFrozen(value)||Reflect.ownKeys(value).length!==n+1)return false;
 for(let i=0;i<n;i++)if(own(value,i)===undefined)return false;
 return true;
}
function single(elements,tag){
 return list(elements,1,1)&&record(elements[0],tag)?elements[0][tag]:null;
}
function smtp(value){
 if(typeof value!=='string'||value.length>254||!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/.test(value))return false;
 const [local,domain]=value.split('@');
 return local.length<=64&&!local.startsWith('.')&&!local.endsWith('.')&&!value.includes('..')&&
  domain.split('.').every(s=>s.length>0&&s.length<=63&&!s.startsWith('-')&&!s.endsWith('-'));
}
function effectiveRights(pairs){
 if(!list(pairs,1,rights.length))return null;
 const seen=new Set(),result=[];
 for(const pair of pairs){
  if(!list(pair,2,2))return null;
  const [name,text]=pair;
  if(!rights.includes(name)||seen.has(name)||!['true','false','1','0'].includes(text))return null;
  seen.add(name);
  result.push(freeze([name,text==='true'||text==='1']));
 }
 return seen.has('Read')?freeze(result):null;
}
function getFolderReply(response){
 try{
  if(!record(response,'readerSmtp','gen','ResponseMessages'))return null;
  const {readerSmtp,gen,ResponseMessages}=response;
  if(!smtp(readerSmtp)||!Number.isSafeInteger(gen)||gen<0)return null;
  const message=single(ResponseMessages,'GetFolderResponseMessage');
  if(!record(message,'ResponseClass','ResponseCode','Folders')||
     message.ResponseClass!=='Success'||message.ResponseCode!=='NoError')return null;
  const folder=single(message.Folders,'CalendarFolder');
  if(!record(folder,'FolderId','FolderClass','EffectiveRights')||
     folder.FolderClass!=='IPF.Appointment'||!record(folder.FolderId,'Id'))return null;
  const FolderId=folder.FolderId.Id;
  if(typeof FolderId!=='string'||FolderId.length>1024||!/^[!-~]+$/.test(FolderId))return null;
  const EffectiveRights=effectiveRights(folder.EffectiveRights);
  if(!EffectiveRights)return null;
  const row=freeze({FolderId,FolderClass:folder.FolderClass,EffectiveRights});
  return freeze({readerSmtp,gen,operation:'folder',status:'Success',rows:freeze([row])});
 }catch{return null;}
}
module.exports={getFolderReply};
