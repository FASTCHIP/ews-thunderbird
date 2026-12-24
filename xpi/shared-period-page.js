'use strict';

var SharedPeriodPage=(()=>{
 // Форма передаёт свой select ящика третьим аргументом. Без него
 // сохраняется отдельный адаптер уже открытого одиночного периода.
 function mount(root,page,mailbox){
  if(arguments.length===3)return screen(root,page,mailbox);
  return attach(root,page,SharedPanelUI.mountPeriod);
 }
 function screen(root,api,mailbox){
  const doc=root.ownerDocument,mode=doc.createElement('select'),body=doc.createElement('div');
  mode.setAttribute('aria-label','Режим просмотра общих календарей');
  for(const [value,text,label] of [
   ['single','Один','Один календарь'],
   ['compare','Сравнить','Сравнить два календаря']
  ]){
   const option=doc.createElement('option');
   option.value=value;option.textContent=text;
   option.setAttribute('aria-label',label);
   mode.appendChild(option);
  }
  mode.value='single';
  const available=['sharedSelect','sharedList','sharedLoad','sharedCancel','sharedClose']
   .every(name=>typeof api?.[name]==='function');
  mode.disabled=!available;
  const notice=doc.createElement('p');
  notice.textContent='Только занятость. Описания и вложения чужих встреч не загружаются. Отсутствие доступа не означает свободное время.';
  notice.setAttribute('role','note');notice.hidden=true;
  root.replaceChildren(mode,body,notice);
  let current=null,closing=null,destroyed=false,selectedBox=false;
  function replace(next){
   const old=current;
   current=next;notice.hidden=true;
   const focused=body.contains(doc.activeElement);
   old?.panel?.destroy();
   if(current!==next)return;
   body.replaceChildren();
   if(focused)(destroyed?mailbox:mode).focus();
  }
  function release(){
   if(!selectedBox)return closing;
   selectedBox=false;
   // Закрытие не адресовано открытию: следующий select ждёт его завершения.
   closing=Promise.resolve().then(()=>api.sharedClose()).catch(()=>{}).finally(()=>{closing=null;});
   return closing;
  }
  function close(){
   const done=release();
   replace(null);
   return done;
  }
  async function refresh(){
   if(destroyed)return false;
   const key=mailbox.value,kind=mode.value,state={key,kind};
   const live=()=>current===state&&key===mailbox.value&&kind===mode.value;
   replace(state);
   if(!live())return false;
   if(!available||!key||(kind!=='single'&&kind!=='compare')){
    release();
    body.textContent='Доступ не настроен';return false;
   }
   if(closing)await closing;
   if(!live())return false;
   body.textContent='Получение списка календарей…';
   selectedBox=true;
   let selected=false;
   try{selected=await api.sharedSelect(key,kind);}catch{ /* Без подтверждения список не запрашиваем. */ }
   if(!live())return false;
   if(selected!==true){body.textContent='Доступ не настроен';return false;}
   body.replaceChildren();
   const bridge={
    async list(){
     if(!live())return null;
     const view=await api.sharedList();
     return live()?view:null;
    },
    load(opening,action,left,...bounds){
     if(!live())return null;
     const right=kind==='single'?'':bounds.shift();
     return api.sharedLoad(opening,action,left,right,...bounds);
    },
    cancel:(opening,action)=>api.sharedCancel(opening,action)
   };
   state.panel=(kind==='single'?mount:mountCompare)(body,bridge);
   const ready=await state.panel.refresh();
   if(!live())return false;
   notice.hidden=!ready;return ready;
  }
  function change(){if(current)refresh();}
  function recheck(){
   if(!current)return;
   if(current.key!==mailbox.value||current.kind!==mode.value)close();
   else current.panel?.recheck();
  }
  function destroy(){
   if(destroyed)return;
   destroyed=true;
   mailbox.removeEventListener('change',change);
   mode.removeEventListener('change',change);
   const done=close();
   if(doc.activeElement===mode)mailbox.focus();
   root.replaceChildren();
   return done;
  }
  mailbox.addEventListener('change',change);
  mode.addEventListener('change',change);
  return Object.freeze({refresh,recheck,close,destroy});
 }
 function mountCompare(root,page){return attach(root,page,SharedCompareUI.mount);}
 function attach(root,page,mountPanel){
  let opening=null,serial=0,pending=null,generation=0,destroyed=false;
  async function cancel(){
   const request=pending;
   if(!request)return;
   pending=null;
   try{await page.cancel(request.opening,request.action);}catch{ /* Ответ уже отсечён локально. */ }
  }
  async function list(){
   try{return await page.list();}catch{return null;}
  }
  async function load(...args){
   if(opening===null||serial===Number.MAX_SAFE_INTEGER)return null;
   // Номер не переиспользуем даже при обновлении того же открытия.
   const request=pending={opening,action:++serial};
   let result=null;
   try{result=await page.load(request.opening,request.action,...args);}
   catch{ /* После ошибки также проверяем, осталось ли открытие. */ }
   if(pending!==request)return null;
   const view=await list();
   if(pending!==request)return null;
   pending=null;
   if(view?.opening!==request.opening){close();return null;}
   // Повторная установка тех же строк сбросила бы выбор и даты.
   return result;
  }
  const panel=mountPanel(root,load,cancel);
  async function refresh(){
   if(destroyed)return false;
   const id=++generation;
   opening=null;
   panel.reset();
   if(id!==generation)return false;
   const view=await list();
   if(id!==generation)return false;
   if(!Number.isSafeInteger(view?.opening)||view.opening<1||!Array.isArray(view.rows)){
    panel.revoke();return false;
   }
   opening=view.opening;
   panel.setCatalog(view.rows);
   return id===generation;
  }
  function close(){
   if(destroyed)return;
   generation++;
   opening=null;
   panel.revoke();
  }
  function destroy(){
   if(destroyed)return;
   destroyed=true;
   generation++;
   opening=null;
   panel.destroy();
  }
  // Явная локальная сверка после правки без input/change.
  function recheck(){
   if(opening!==null)panel.isLoadCurrent();
  }
  return Object.freeze({refresh,recheck,close,destroy});
 }
 return Object.freeze({mount,mountCompare});
})();
