// Оба интерфейса остаются у родителя. Через границу передаются только
// аргументы и результаты методов page: номер выбора, текст или null.
var RecurrenceMasterPort = (() => {
  'use strict';
  function create(parser,io){
    return port(parser,io,handle=>handle.load());
  }
  function port(parser,io,loadCard){
    const slot=RecurrenceMasterCard.create(parser,io);
    let serial=0,current=null;
    function revoke(){
      current?.handle.revoke();
      current=null;
    }
    function select(card){
      revoke();
      const type=card?.detail?.type;
      if(type!=='Occurrence'&&type!=='Exception')return false;
      if(serial===Number.MAX_SAFE_INTEGER)return false;
      current={number:++serial,handle:slot.select(card),pending:false};
      return true;
    }
    function valid(state){
      if(!state||state!==current)return false;
      const ok=state.handle.recheck();
      // checkCurrent может синхронно заменить выбор.
      if(state!==current)return false;
      if(!ok)revoke();
      return ok;
    }
    function selection(){
      const state=current;
      return valid(state)?state.number:null;
    }
    async function load(number){
      const state=current;
      if(arguments.length!==1||!state||number!==state.number||state.pending)return null;
      state.pending=true;
      try{
        const text=await loadCard(state.handle);
        return valid(state)&&typeof text==='string'?text:null;
      }finally{state.pending=false;}
    }
    const host=Object.freeze({select,revoke}),page=Object.freeze({selection,load});
    return Object.freeze({host,page});
  }
  // Один порт на страницу, а не на ключ ящика. Владелец вызывает recheck
  // при изменении привязки и close при закрытии страницы. Сигнал без данных.
  function organizer(parser,{controller,onRevoke}){
    let active=null,closed=false;
    const {host,page}=port(parser,{
      checkCurrent:()=>recheck(),
      read:(op,body)=>active.items.read(op,body),
      orgDetail:id=>controller.orgDetail(active.items,id)
    },loadCard);
    function revoke(){
      const previous=active;
      active=null;
      host.revoke();
      if(previous){
        try{onRevoke();}catch{/* Страница уже недоступна. */}
      }
    }
    function close(){closed=true;revoke();}
    function recheck(state=active){
      if(!state||active!==state)return false;
      const {key,b,email,gen,io}=state;
      try{
        if(controller.io===io&&controller.mailbox(key,b)===b&&b.key===key&&b.email===email&&
          b.gen===gen&&b.ready===true&&!b.dead&&!b.clearing)return active===state;
      }catch{/* Владелец не подтвердил контекст. */}
      if(active===state)revoke();
      return false;
    }
    // Контекст чтения живёт один клик. Проверка календаря не требует прав на изменение.
    async function loadCard(handle){
      const state=active;
      if(!handle.recheck())return null;
      try{
        const ctx=await controller.io(state.key,state.b);
        if(!recheck(state)||ctx.b!==state.b||ctx.bindingGen!==state.gen)throw new Error('Недоступно');
        const only=allowed=>async(op,body)=>{
          if(op!==allowed||!recheck(state))throw new Error('Недоступно');
          try{return await ctx.read(op,body);}
          finally{if(!recheck(state))throw new Error('Недоступно');}
        };
        const folder=await controller.owned({b:ctx.b,parser:ctx.parser,read:only('GetFolder')});
        if(!recheck(state)||folder!==state.folder)throw new Error('Недоступно');
        state.items={parser:ctx.parser,read:only('GetItem')};
      }catch{
        if(active===state)revoke();
        return null;
      }
      try{return await handle.load();}
      finally{state.items=null;}
    }
    function recurrenceMasterHost(key){
      revoke();
      if(closed||active)return null;
      // Снимок до первого await orgInspect. Даже возврат к тому же ключу
      // не даёт старому запросу права выбрать карточку или отозвать новую.
      let b;
      try{b=controller.mailbox(key);}catch{return null;}
      if(closed||active)return null;
      if(!b||!b.email||!Number.isSafeInteger(b.gen))return null;
      const state=active={key,b,email:b.email,gen:b.gen,io:controller.io};
      if(!recheck(state))return null;
      return Object.freeze({
        revoke(){if(active===state)host.revoke();},
        select(card){
          if(!recheck(state)||card?.owner!==state.email||!card.folder)return false;
          state.folder=card.folder;
          state.id=card.detail?.id;
          state.confirmed=null;
          return host.select(card);
        }
      });
    }
    // Контроллер создаёт контекст синхронно, но id проверенного мастера
    // есть только в результате. Не привязываем поздний ответ к новому выбору.
    async function orgInspect(key,id){
      const request=controller.orgInspect(key,id),state=active;
      const card=await request;
      if(state&&state===active&&state.key===key&&state.id===id&&
        card?.kind==='seriesReadOnly'&&card.key===key&&typeof card.id==='string'&&card.id.trim()&&card.id!==id){
        const number=page.selection();
        if(number!==null)state.confirmed={number,master:card.id};
      }
      return card;
    }
    function selection(key,id,master){
      if(!arguments.length)return page.selection();
      const state=active,confirmed=state?.confirmed;
      if(arguments.length!==3||!confirmed||state.key!==key||state.id!==id||confirmed.master!==master)return null;
      return page.selection()===confirmed.number?confirmed.number:null;
    }
    const bridge=Object.freeze({selection,load:page.load});
    return Object.freeze({recurrenceMasterHost,orgInspect,page:bridge,recheck:()=>recheck(),revoke,close});
  }
  return Object.freeze({create,organizer});
})();
