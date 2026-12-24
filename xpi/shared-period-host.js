'use strict';

var SharedPeriodHost=(()=>{
 function create(onRevoke){
  let current=null,serial=0,revision=null;
  function reset(token){
   revision=token;
   const state=current;
   current=null;
   if(!state)return;
   state.port.host.close();
   try{onRevoke?.();}catch{ /* Доступ уже закрыт. */ }
  }
  function close(){reset(null);}
  function open(mode,catalog,visible,...sources){
   // Повторный вход из уведомления или каталога имеет приоритет.
   const token={};
   reset(token);
   if(revision!==token||serial===Number.MAX_SAFE_INTEGER)return false;
   const port=mode==='single'?SharedPeriodPort.create():
    mode==='compare'?SharedPeriodPort.createCompare():null;
   if(!port||!port.host.open(catalog,visible,...sources))return false;
   const view=port.page.list();
   if(!view||revision!==token){port.host.close();return false;}
   // Номера портов локальны. Страница видит только сквозной номер владельца.
   current={port,local:view.opening,opening:++serial};
   return true;
  }
  function list(){
   const state=current;
   if(!state)return null;
   const view=state.port.page.list();
   if(current!==state)return null;
   if(view?.opening!==state.local){close();return null;}
   return {opening:state.opening,rows:view.rows};
  }
  function check(){return list()!==null;}
  function cancel(opening,action){
   const state=current;
   return arguments.length===2&&!!state&&opening===state.opening&&state.port.page.cancel(state.local,action);
  }
  async function load(opening,...args){
   const state=current;
   if(!state||opening!==state.opening)return null;
   const result=await state.port.page.load(state.local,...args);
   // Запоздалый ответ не проверяет и не отзывает следующее открытие.
   return current===state&&check()?result:null;
  }
  const host=Object.freeze({open,close,check}),page=Object.freeze({list,load,cancel});
  return Object.freeze({host,page});
 }
 return Object.freeze({create});
})();
