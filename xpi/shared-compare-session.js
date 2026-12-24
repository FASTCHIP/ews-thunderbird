'use strict';

var SharedCompareSession=(()=>{
 function create(root){
  let current=null,closing=null;
  function replace(next){
   // Пока destroy очищает контейнер, последнее открытие или отзыв заменяет предыдущее.
   if(closing){closing.next=next;return;}
   const old=current,request=closing={next};
   current=null;
   try{
    old?.boundary.close();
    old?.ui?.destroy();
   }finally{closing=null;}
   request.next?.();
  }
  function revoke(){replace(null);}
  // Только локальная сверка, без обновления серверных прав.
  function recheck(){
   const turn=current;
   if(!turn)return;
   try{
    turn.ui?.isLoadCurrent();
    if(turn.boundary.view())return;
   }catch{ /* Нет подтверждения. */ }
   if(current===turn)revoke();
  }
  function open(catalog,visible,...sources){
   replace(()=>mount(catalog,visible,sources));
  }
  function mount(catalog,visible,sources){
   const boundary=SharedCompareBoundary.create(()=>current===turn&&turn.ui?.isLoadCurrent());
   const turn=current={boundary};
   boundary.open(catalog,visible,...sources);
   const view=boundary.view();
   if(current!==turn)return;
   if(!view)return revoke();
   turn.ui=SharedCompareUI.mount(root,view.load);
   turn.ui.setCatalog(view.rows);
  }
  return Object.freeze({open,recheck,revoke});
 }
 return Object.freeze({create});
})();
