'use strict';

var SharedFolderGuard=(()=>{
 function smtp(value){
  if(typeof value!=='string'||value.length>254||!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/.test(value))return false;
  const [local,domain]=value.split('@');
  if(local.length>64||local.startsWith('.')||local.endsWith('.')||value.includes('..'))return false;
  return domain.split('.').every(s=>s.length>0&&s.length<=63&&!s.startsWith('-')&&!s.endsWith('-'));
 }
 function endpoint(value){
  if(typeof value!=='string'||value.length>2048||!/^https:\/\/[^/]/.test(value)||/[\s\x00-\x1f\\?#@]/.test(value))return false;
  const url=new URL(value);
  return url.protocol==='https:'&&url.hostname!==''&&url.href===value;
 }

 // Trusted internal dependencies only. Synchronous, side-effect-free evidence()
 // returns an independently verified allow-list row, never a request/response
 // projection. binding() returns the live selection. Both return plain data
 // records as below, or null on revocation. A shared, never reused generation
 // increases on every change to either source, including removal and restore.
 // getFolder(service,reader,gen,body) must dispatch once on that exact binding
 // or fail, returning raw XML for the trusted parser. No redirects or fallback.
 // The boolean describes this check only; it cannot authorize a subsequent read.
 async function check(service,reader,owner,id,gen,sources){
  try{
   if(arguments.length!==6||!endpoint(service)||!smtp(reader)||!smtp(owner)||reader===owner||
      typeof id!=='string'||!Number.isSafeInteger(gen)||gen<0)return false;
   const {evidence,binding,getFolder,parser}=sources;
   if(typeof evidence!=='function'||typeof binding!=='function'||typeof getFolder!=='function'||
      typeof parser?.parseFromString!=='function'||typeof SharedFolderResponse.parse!=='function')return false;

   const selection={service,reader,owner,id,gen};
   function matches(row,expected){
    const keys=Object.keys(expected);
    return row!==null&&typeof row==='object'&&!Array.isArray(row)&&Reflect.ownKeys(row).length===keys.length&&
     keys.every(key=>Object.getOwnPropertyDescriptor(row,key)?.value===expected[key]);
   }
   function current(){
    const proof=evidence(),live=binding();
    return matches(proof,{...selection,allowed:true})&&matches(live,selection);
   }
   if(!current())return false;
   const body=SharedFolderQuery.byId(id);
   if(!body)return false;
   const xml=await getFolder(service,reader,gen,body);
   const result=SharedFolderResponse.parse(parser,xml,id);
   return current()&&result?.id===id&&result.read===true;
  }catch{return false;}
 }
 return Object.freeze({check});
})();
