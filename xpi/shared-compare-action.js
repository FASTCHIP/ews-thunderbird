'use strict';

var SharedCompareAction=(()=>{
 const own=(row,k)=>Object.getOwnPropertyDescriptor(row,k)?.value;
 function matches(row,expected){
  const keys=Object.keys(expected);
  return row!==null&&typeof row==='object'&&!Array.isArray(row)&&Reflect.ownKeys(row).length===keys.length&&
   keys.every(k=>own(row,k)===expected[k]);
 }
 function source({binding,evidence,getFolder,findItem,parser}){
  if(![binding,evidence,getFolder,findItem,parser?.parseFromString].every(fn=>typeof fn==='function'))return null;
  return {binding,evidence,getFolder,findItem,parser};
 }
 function verified({binding,evidence},{key,...selection}){
  return matches(evidence(),{...selection,allowed:true})&&matches(binding(),selection);
 }
 const denied=async()=>null;
 // As in SharedPeriodAction, the issuer never reuses a catalog generation.
 function create(catalog,leftSources,rightSources){
  try{
   const left=source(leftSources),right=source(rightSources);
   const {generation,rows}=catalog();
   if(!left||!right||!Array.isArray(rows)||Reflect.ownKeys(rows).length!==rows.length+1||
      !Number.isSafeInteger(generation)||generation<0)return denied;
   const fields=['key','service','reader','owner','id','gen'];
   const snapshot=Array.from({length:rows.length},(_,i)=>{
    const row=own(rows,i);
    return Object.fromEntries(fields.map(k=>[k,own(row,k)]));
   });
   const index=new Map(snapshot.map(row=>[row.key,row]));
   let active=true;
   function current(){
    if(!active)return false;
    try{
     const live=catalog();
     if(live.generation===generation&&Array.isArray(live.rows)&&live.rows.length===snapshot.length&&
        Reflect.ownKeys(live.rows).length===snapshot.length+1&&
        snapshot.every((row,i)=>matches(own(live.rows,i),row)))return true;
    }catch{ /* Catalog loss permanently revokes both sides. */ }
    active=false;
    return false;
   }
   if(!current())return denied;
   return async function onLoad(leftKey,rightKey,start,end){
    try{
     const a=index.get(leftKey),b=index.get(rightKey);
     if(arguments.length!==4||!a||!b||a===b||a.id===b.id||a.service!==b.service||a.reader!==b.reader)return null;
     // Both period actions consult this gate before dispatch. Keep it local to this pair.
     const pinned={generation,rows:snapshot};
     const gate=()=>current()&&verified(left,a)&&verified(right,b)?pinned:null;
     const first=SharedPeriodAction.create(gate,left),second=SharedPeriodAction.create(gate,right);
     const x=await first(leftKey,start,end);
     if(!x||!gate())return null;
     const y=await second(rightKey,start,end);
     return y&&gate()?[x,y]:null;
    }catch{return null;}
   };
  }catch{return denied;}
 }
 return Object.freeze({create});
})();
