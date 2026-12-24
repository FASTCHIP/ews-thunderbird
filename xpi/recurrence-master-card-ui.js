// Отдельный контейнер и собственный экземпляр RecurrenceMasterCard.
var RecurrenceMasterCardUI = function(root,slot){
  'use strict';
  const create=tag=>root.ownerDocument.createElement(tag);
  let active;
  function revoke(){
    active?.revoke();
    active=null;
    root.replaceChildren();
  }
  function recheck(){
    const view=active;
    if(!view)return false;
    const valid=view.recheck();
    // Внутри checkCurrent могли выбрать другую карточку.
    if(active!==view)return false;
    if(!valid)revoke();
    return valid;
  }
  function select(card){
    revoke();
    const view=active=slot.select(card);
    const button=create('button'),status=create('div'),output=create('pre');
    button.type='button';
    button.textContent='Показать сводку серии';
    status.setAttribute('role','status');
    // Не отключаем кнопку нативно, чтобы при чтении не терять фокус.
    let pending=false;
    button.onclick=async()=>{
      if(active!==view||pending)return;
      pending=true;
      button.setAttribute('aria-disabled','true');
      output.textContent='';
      status.textContent='Чтение серии…';
      const text=await view.load();
      if(active!==view||!recheck())return;
      output.textContent=text??'';
      status.textContent=text?'Серия прочитана.':'Не удалось прочитать серию.';
      button.setAttribute('aria-disabled','false');
      pending=false;
    };
    root.replaceChildren(button,status,output);
  }
  return Object.freeze({select,recheck,revoke});
};

// На странице выбор задаёт родитель. Локальный адаптер не покидает страницу.
RecurrenceMasterCardUI.page=function(root,page){
  'use strict';
  let current=null,latest;
  async function selection(...args){
    try{
      const number=await page.selection(...args);
      if(Number.isSafeInteger(number)&&number>0)return number;
    }catch{/* Выбор не подтверждён. */}
    return null;
  }
  const ui=RecurrenceMasterCardUI(root,{
    select(number){
      const view={number,
        revoke(){if(current===view)current=null;},
        recheck(){return current===view;},
        async load(){
          let text;
          try{text=await page.load(number);}catch{/* Можно повторить при том же выборе. */}
          if(current!==view)return null;
          // За время доставки даже готового текста выбор мог измениться.
          latest=null; // Ответ более раннего refresh уже не актуален.
          if(await selection()!==number)view.revoke();
          return typeof text==='string'?text:null;
        }
      };
      current=view;
      return view;
    }
  });
  function revoke(){
    latest=null;
    ui.revoke();
  }
  async function refresh(...args){
    const token=latest={};
    let number=await selection(...args);
    // Номер мог устареть в пути ещё до доставки сигнала отзыва.
    if(latest===token&&args.length&&number!==null&&await selection(...args)!==number)number=null;
    if(latest!==token)return;
    if(number===null)revoke();
    else if(current?.number!==number)ui.select(number);
  }
  return Object.freeze({refresh,revoke});
};

// Локальный хост: отдельная обёртка штатного orgInspect на каждой странице.
RecurrenceMasterCardUI.organizer=function(root,page,api){
  'use strict';
  const ui=RecurrenceMasterCardUI.page(root,page);
  let latest;
  function clear(){
    latest=null;
    ui.revoke();
  }
  function revoke(){
    // Снимаем токен до синхронного onRevoke порта. Повторный отзыв уже не нужен.
    if(!latest)return;
    clear();
    page.revoke?.();
  }
  async function orgInspect(key,id){
    clear();
    // При входе в orgInspect порт синхронно отзывает предыдущий выбор.
    const request=api.orgInspect(key,id);
    const token=latest={};
    const card=await request;
    if(latest===token&&card?.kind==='seriesReadOnly'&&card.key===key&&
      typeof card.id==='string'&&card.id.trim()&&card.id!==id)await ui.refresh(key,id,card.id);
    return card;
  }
  return Object.freeze({orgInspect,revoke});
};
