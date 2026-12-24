'use strict';

var SharedPeriodAction=(()=>{
 const fields=['key','service','reader','owner','id','gen'];
 const own=(row,k)=>Object.getOwnPropertyDescriptor(row,k)?.value;
 function matches(row,expected){
  const keys=Object.keys(expected);
  return row!==null&&typeof row==='object'&&!Array.isArray(row)&&Reflect.ownKeys(row).length===keys.length&&
   keys.every(k=>own(row,k)===expected[k]);
 }
 // Trusted synchronous catalog(): {generation,rows} or null. Its issuer advances
 // generation on every change, including removal and restore, independently of gen.
 const denied=async()=>null;
 function create(catalog,sources){
  try{
   const {generation,rows}=catalog(),index=new Map();
   const {binding,evidence,getFolder,findItem,parser}=sources;
   if(!Number.isSafeInteger(generation)||generation<0||!Array.isArray(rows)||
      Reflect.ownKeys(rows).length!==rows.length+1||
      ![binding,evidence,getFolder,findItem].every(fn=>typeof fn==='function'))return denied;
   for(let i=0;i<rows.length;i++){
    const row=own(rows,i),copy=Object.fromEntries(fields.map(k=>[k,own(row,k)]));
    if(!matches(row,copy)||!fields.slice(0,5).every(k=>typeof copy[k]==='string'&&copy[k])||
       /[\s\p{Cc}\p{Cf}]/u.test(copy.key)||index.has(copy.key)||!Number.isSafeInteger(copy.gen)||copy.gen<0)return denied;
    index.set(copy.key,copy);
   }
   let active=true;
   function current(){
    if(!active)return false;
    try{
     const live=catalog();
     if(live?.generation===generation&&Array.isArray(live.rows)&&live.rows.length===index.size&&
        Reflect.ownKeys(live.rows).length===index.size+1&&
        [...index.values()].every((row,i)=>matches(own(live.rows,i),row)))return true;
    }catch{ /* Unavailable catalog revokes this action. */ }
    active=false;
    return false;
   }
   const guard=send=>async(...args)=>{
    if(!current())return null;
    const xml=await send(...args);
    return current()?xml:null;
   };
   const guarded={parser,evidence,binding:()=>current()?binding():null,
    getFolder:guard(getFolder),findItem:guard(findItem)};
   return async function onChoose(key,start,end){
    try{
     if(arguments.length!==3||!index.has(key)||typeof start!=='string'||typeof end!=='string'||!current())return null;
     const first=start.slice(0,10),last=new Date(Date.parse(end)-1).toISOString().slice(0,10);
     const bounds=SharedRange.periodBounds(first,last);
     if(!bounds||bounds[0]!==start||bounds[1]!==end)return null;
     const {service,reader,owner,id,gen}=index.get(key);
     const intervals=await SharedCalendarRead.read(service,reader,owner,id,gen,first,last,guarded);
     const selection={service,reader,owner,id,gen};
     if(!Array.isArray(intervals)||!matches(evidence(),{...selection,allowed:true})||
        !matches(binding(),selection)||!current())return null;
     return {key,start,end,complete:true,intervals};
    }catch{return null;}
   };
  }catch{return denied;}
 }
 return Object.freeze({create});
})();
