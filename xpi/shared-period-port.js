'use strict';

var SharedPeriodPort=(()=>{
 // Сохраняем дескрипторы для проверки в Boundary, не вызывая геттеры строк.
 function snapshot(rows,n){
  if(!Array.isArray(rows)||rows.length!==n)return null;
  const entries=Object.getOwnPropertyDescriptors(rows);
  for(let i=0;i<n;i++){
   const row=entries[i]?.value;
   if(!row||typeof row!=='object'||Array.isArray(row))return null;
   entries[i].value=Object.create(null,Object.getOwnPropertyDescriptors(row));
  }
  return Object.defineProperties([],entries);
 }
 function publicRows(rows,checked){
  // Сопоставляем нормализованные копии, отображаем исходную подпись.
  const fold=s=>s.normalize('NFKC').toLowerCase();
  const hidden=checked.flatMap(({service,reader,owner,id})=>[service,reader,owner,id]).map(fold);
  function safe(value){
   const text=fold(value);
   return !/@|:\/\/|[<>]/.test(text)&&!hidden.some(part=>text.includes(part));
  }
  return rows.every(({key,label})=>safe(key)&&safe(label));
 }
 function create(){return port(SharedPeriodBoundary,1);}
 function createCompare(){return port(SharedCompareBoundary,2);}
 function port(boundary,keyCount){
  let serial=0,current=null;
  function close(){
   current?.boundary.close();
   current=null;
  }
  function open(catalog,visible,...sources){
   close();
   if(serial===Number.MAX_SAFE_INTEGER)return false;
   const state={opening:++serial,last:0,pending:null};
   const isLoadCurrent=()=>current===state&&state.pending!==null;
   state.boundary=boundary.create(isLoadCurrent);
   current=state;
   // Только первый снимок фиксирован; отзыв по-прежнему проверяет Boundary по живому каталогу.
   let checked;
   state.boundary.open({
    get generation(){return catalog.generation;},
    get rows(){
     if(checked!==undefined)return catalog.rows;
     checked=snapshot(catalog.rows,sources.length);
     return checked;
    }
   },visible,...sources);
   const view=state.boundary.view();
   if(!view||current!==state||!publicRows(view.rows,checked)){
    if(current===state)close();
    return false;
   }
   checked=null;
   state.ready=true;
   return true;
  }
  function list(){
   const state=current,view=state?.ready&&state.boundary.view();
   return view&&current===state?{opening:state.opening,rows:view.rows}:null;
  }
  function cancel(opening,action){
   if(arguments.length!==2||!current||opening!==current.opening||action===null||current.pending!==action)return false;
   current.pending=null;
   return true;
  }
  async function load(opening,action,...args){
   const state=current;
   if(args.length!==keyCount+2||!state?.ready||opening!==state.opening||!Number.isSafeInteger(action)||action<=state.last||
      !args.every(value=>typeof value==='string'))return null;
   // Отмена снимает ожидание, но не освобождает номер для повторной доставки.
   state.last=action;
   state.pending=null;
   const view=state.boundary.view();
   if(!view||current!==state||state.last!==action||
      !args.slice(0,keyCount).every(key=>view.rows.some(row=>row.key===key)))return null;
   state.pending=action;
   try{
    const result=await view.load(...args);
    return result&&state.boundary.view()&&current===state&&state.pending===action?result:null;
   }catch{return null;}
   finally{if(state.pending===action)state.pending=null;}
  }
  const host=Object.freeze({open,close}),page=Object.freeze({list,load,cancel});
  return Object.freeze({host,page});
 }
 return Object.freeze({create,createCompare});
})();
