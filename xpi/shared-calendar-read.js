'use strict';

// Same trusted, pure binding/evidence and never reused generation as SharedFolderGuard.
// findItem(service,reader,gen,body) dispatches once on that binding or fails.
var SharedCalendarRead=Object.freeze({
 async read(service,reader,owner,id,gen,first,last,sources){
  try{
   if(arguments.length!==8)return null;
   const {binding,evidence,getFolder,findItem,parser}=sources;
   if(typeof findItem!=='function'||typeof SharedCalendarUnion.parse!=='function')return null;
   const body=SharedCalendarQuery.byId(id,first,last);
   if(!body)return null;
   const selection={service,reader,owner,id,gen},proof={...selection,allowed:true};
   function matches(row,expected){
    const keys=Object.keys(expected);
    return row!==null&&typeof row==='object'&&!Array.isArray(row)&&Reflect.ownKeys(row).length===keys.length&&
     keys.every(key=>Object.getOwnPropertyDescriptor(row,key)?.value===expected[key]);
   }
   function current(){
    const verified=evidence(),live=binding();
    return matches(verified,proof)&&matches(live,selection);
   }
   // Guard checks both sides of GetFolder, not the continuation of its caller.
   const check=()=>SharedFolderGuard.check(service,reader,owner,id,gen,{binding,evidence,getFolder,parser});
   if(!await check()||!current())return null;
   const xml=await findItem(service,reader,gen,body);
   if(!current())return null;
   const pairs=SharedCalendarUnion.parse(parser,xml,id,first,last);
   if(!Array.isArray(pairs)||!await check()||!current())return null;
   return pairs;
  }catch{return null;}
 }
});
