'use strict';

var SharedPeriodBoundary=(()=>{
 const own=(row,k)=>Object.getOwnPropertyDescriptor(row,k)?.value;
 const fields=['key','service','reader','owner','id','gen'];
 const list=(rows,n)=>Array.isArray(rows)&&rows.length===n&&Reflect.ownKeys(rows).length===n+1;
 function matches(row,expected){
  const keys=Object.keys(expected);
  return row!==null&&typeof row==='object'&&!Array.isArray(row)&&Reflect.ownKeys(row).length===keys.length&&
   keys.every(k=>own(row,k)===expected[k]);
 }
 function create(isLoadCurrent=()=>true){
  let current=null;
  function close(){current=null;}
  function view(){return current?.()??null;}
  function open(catalog,visible,...sources){
   close();
   try{
    const {generation,rows}=catalog,n=sources.length;
    if(!Number.isSafeInteger(generation)||generation<0||!n||new Set(sources).size!==n||
       !list(rows,n)||!list(visible,n))return;
    const index=new Map(),snapshot=[],labels=[];
    for(let i=0;i<n;i++){
     const row=own(rows,i),copy=Object.fromEntries(fields.map(k=>[k,own(row,k)]));
     const {binding,evidence,getFolder,findItem,parser}=sources[i],parse=parser?.parseFromString;
     if(!matches(row,copy)||!fields.slice(0,5).every(k=>typeof copy[k]==='string'&&copy[k])||
        /[\s\p{Cc}\p{Cf}]/u.test(copy.key)||index.has(copy.key)||!Number.isSafeInteger(copy.gen)||copy.gen<0||
        ![binding,evidence,getFolder,findItem,parse].every(fn=>typeof fn==='function'))return;
     snapshot.push(copy);
     const {key,...selection}=copy;
     index.set(key,{selection,binding,evidence,getFolder,findItem,parser:{parseFromString:parse.bind(parser)}});
    }
    const keys=new Set(index.keys());
    for(let i=0;i<n;i++){
     const row=own(visible,i),key=own(row,'key'),label=own(row,'label');
     if(!matches(row,{key,label})||!keys.delete(key)||typeof label!=='string'||!label||
        label.trim()!==label||/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(label))return;
     labels.push({key,label});
    }
    const pinned={generation,rows:snapshot};
    let selected=null;
    function gate(){
     if(current!==expose)return null;
     try{
      const live=catalog.rows;
      if(catalog.generation===generation&&list(live,n)&&snapshot.every((copy,i)=>matches(own(live,i),copy))&&
         current===expose)return pinned;
     }catch{ /* Потеря каталога закрывает доступ. */ }
     if(current===expose)close();
     return null;
    }
    async function load(...args){
     const source=index.get(args[0]);
     if(args.length!==3||!source||!gate())return null;
     const {selection,binding,evidence,getFolder,findItem,parser}=source;
     // Отдельная ревизия даже при повторном выборе того же ключа.
     const revision=selected={binding:checked(binding,selection),evidence:checked(evidence,{...selection,allowed:true})};
     function active(){return current===expose&&selected===revision;}
     // Отмена действия не отзывает доступ: view по-прежнему проверяет выбранный источник.
     function live(){
      if(!active()||!gate())return null;
      try{return isLoadCurrent()===true&&active()?pinned:null;}
      catch{return null;}
     }
     function checked(read,expected){
      return ()=>{
       if(!active())return null;
       try{
        if(matches(read(),expected)&&active())return expected;
       }catch{ /* Потеря подтверждения или привязки. */ }
       if(active())close();
       return null;
      };
     }
     const result=await SharedPeriodAction.create(live,{...revision,getFolder,findItem,parser})(...args);
     return live()?result:null;
    }
    function expose(){
     if(!gate())return null;
     const revision=selected;
     if(revision&&(!revision.evidence()||!revision.binding()||!gate()||selected!==revision))return null;
     return {rows:labels.map(row=>({...row})),load};
    }
    current=expose;
   }catch{ /* Неполные данные не открывают доступ. */ }
  }
  return Object.freeze({open,view,close});
 }
 return Object.freeze({create});
})();
