/* Local synthetic evidence, not an Exchange response schema. The driver
 * supplies the owner and folder independently of binding and GetFolder. */
'use strict';
const {isProxy}=require('node:util').types;
const {smtp}=require('./shared-source.js');
const freeze=Object.freeze;

function record(value,...keys){
 if(!value||typeof value!=='object'||isProxy(value)||Array.isArray(value))return false;
 const proto=Object.getPrototypeOf(value);
 return (proto===null||proto===Object.prototype)&&!('then' in value)&&Object.isFrozen(value)&&
  Reflect.ownKeys(value).length===keys.length&&keys.every(key=>{
   const d=Object.getOwnPropertyDescriptor(value,key);
   return d&&d.enumerable&&Object.hasOwn(d,'value');
  });
}
function identityReply(raw){
 try{
  if(!record(raw,'readerSmtp','gen','status','identity'))return null;
  const {readerSmtp,gen,status,identity}=raw;
  if(status!=='Success'||!smtp(readerSmtp)||!Number.isSafeInteger(gen)||gen<0||
     !record(identity,'ownerSmtp','FolderId'))return null;
  const {ownerSmtp,FolderId}=identity;
  if(!smtp(ownerSmtp)||typeof FolderId!=='string'||FolderId.length>1024||!/^[!-~]+$/.test(FolderId))return null;
  const row=freeze({ownerSmtp,FolderId});
  return freeze({readerSmtp,gen,status,operation:'identity',rows:freeze([row])});
 }catch{return null;}
}
module.exports={identityReply};