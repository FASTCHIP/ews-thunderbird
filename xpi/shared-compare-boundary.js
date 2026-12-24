'use strict';

var SharedCompareBoundary=(()=>{
 const own=(row,k)=>Object.getOwnPropertyDescriptor(row,k)?.value;
 const fields=['key','service','reader','owner','id','gen'];
 const list=(rows,n)=>Array.isArray(rows)&&rows.length===n&&Reflect.ownKeys(rows).length===n+1;
 function create(isLoadCurrent=()=>true){
  let current=null;
  function close(){current=null;}
  function view(){return current?.()??null;}
  function open(catalog,visible,...sources){
   close();
   try{
    const {generation,rows}=catalog,n=sources.length;
    if(!Number.isSafeInteger(generation)||generation<0||n<2||n>3||new Set(sources).size!==n||
       !list(rows,n)||!list(visible,n))return;
    const index=new Map(),snapshot=[],labels=[];
    for(let i=0;i<n;i++){
     const row=own(rows,i),copy=Object.fromEntries(fields.map(k=>[k,own(row,k)]));
     const {binding,evidence,getFolder,findItem,parser}=sources[i];
     if(!fields.slice(0,5).every(k=>typeof copy[k]==='string'&&copy[k])||/[\s\p{Cc}\p{Cf}]/u.test(copy.key)||
        !Number.isSafeInteger(copy.gen)||copy.gen<0||index.has(copy.key)||
        ![binding,evidence,getFolder,findItem,parser?.parseFromString].every(fn=>typeof fn==='function'))return;
     snapshot.push(copy);
     const {key,...selection}=copy;
     const bound={parseFromString:parser.parseFromString.bind(parser)};
     index.set(key,active=>({binding:checked(binding,selection,active),
      evidence:checked(evidence,{...selection,allowed:true},active),getFolder,findItem,parser:bound}));
    }
    const keys=new Set(index.keys());
    for(let i=0;i<n;i++){
     const row=own(visible,i),key=own(row,'key'),label=own(row,'label');
     if(Array.isArray(row)||Reflect.ownKeys(row).length!==2||!keys.delete(key)||typeof label!=='string'||
        !label||label.trim()!==label||/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(label))return;
     labels.push({key,label});
    }
    const pinned={generation,rows:snapshot};
    // У каждого открытия свой пропуск, даже при совпадении поколения и ключей.
    function checked(read,expected,active){
     const keys=Object.keys(expected);
     return ()=>{
      if(!active())return null;
      try{
       const row=read();
       if(row!==null&&typeof row==='object'&&!Array.isArray(row)&&Reflect.ownKeys(row).length===keys.length&&
          keys.every(k=>own(row,k)===expected[k])&&active())return expected;
      }catch{ /* Потеря подтверждения или привязки. */ }
      if(active())close();
      return null;
     };
    }
    function gate(){
     if(current!==expose)return null;
     try{
      const live=catalog.rows;
      if(catalog.generation===generation&&list(live,n)&&snapshot.every((copy,i)=>{
       const row=own(live,i);
       return typeof row==='object'&&!Array.isArray(row)&&Reflect.ownKeys(row).length===fields.length&&
        fields.every(k=>own(row,k)===copy[k]);
      })&&current===expose)return pinned;
     }catch{ /* Потеря каталога закрывает доступ. */ }
     if(current===expose)close();
     return null;
    }
    let selected=null;
    async function load(...args){
     const left=index.get(args[0]),right=index.get(args[1]);
     if(args.length!==4||!left||!right||left===right)return null;
     // view проверяет пару сразу. Даже повторный выбор создаёт новую ревизию.
     const revision=selected=[left(active),right(active)];
     function active(){return current===expose&&selected===revision;}
     // Отмена останавливает чтение, но view продолжает проверять доступ к паре.
     function live(){
      if(!active()||!gate()||!active())return null;
      try{return isLoadCurrent()===true&&active()?pinned:null;}
      catch{return null;}
     }
     const pair=await SharedCompareAction.create(live,...revision)(...args);
     return pair&&live()?pair:null;
    }
    function expose(){
     if(!gate())return null;
     const revision=selected;
     if(revision&&(!revision.every(side=>side.evidence()&&side.binding())||!gate()||selected!==revision))return null;
     return {rows:labels.map(row=>({...row})),load};
    }
    current=expose;
   }catch{ /* Неполные данные не открывают доступ. */ }
  }
  return Object.freeze({open,view,close});
 }
 return Object.freeze({create});
})();
