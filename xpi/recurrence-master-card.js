// Автономная текстовая карточка. Выбор не запускает чтение.
var RecurrenceMasterCard = (() => {
  'use strict';
  function time(value){
    const p=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d{1,7})?(?:Z|\+00:00)$/.exec(value);
    if(!p||p[1].startsWith('0000-')||new Date(p[1]+'Z').toISOString().slice(0,19)!==p[1])return null;
    return p[1].replace('T',' ')+(p[2]||'')+' UTC';
  }
  function create(parser,io){
    let active;
    function select(card){
      // Каждый выбор, даже повторный выбор A, создаёт новую область чтения.
      const token=active={};
      const fields=['id','ck','type','uid','folder','org','mine','meeting','sent','cancelled','allDay'];
      const source=card?.detail;
      const detail=Object.fromEntries(fields.map(k=>[k,source?.[k]]));
      const selected={owner:card?.owner,folder:card?.folder,detail};
      function revoke(){if(active===token)active=null;}
      function unchanged(){
        if(active!==token||card?.owner!==selected.owner||card?.folder!==selected.folder)return false;
        const live=card?.detail;
        return fields.every(k=>live?.[k]===detail[k])&&active===token;
      }
      function recheck(){
        try{
          if(unchanged()&&io.checkCurrent()!==false&&unchanged())return true;
        }catch{/* Контекст не подтверждён. */}
        revoke();
        return false;
      }
      async function load(){
        try{
          const result=await RecurrenceMasterView.load(parser,selected,{
            checkCurrent:recheck,read:(...args)=>io.read(...args),orgDetail:id=>io.orgDetail(id)
          });
          if(!result||!recheck())return null;
          const {row,text}=result,original=time(row.recurrenceId),actual=time(row.start),end=time(row.end);
          if(!original||!actual||!end)return null;
          const kind=row.itemType==='Exception'?'исключение':'экземпляр';
          return `Выбрано: ${kind}\nИсходное начало: ${original}\nФактическое начало: ${actual}\nФактическое окончание: ${end}\n\nСводка мастера:\n${text}`;
        }catch{return null;}
      }
      return Object.freeze({load,recheck,revoke});
    }
    return Object.freeze({select});
  }
  return Object.freeze({create});
})();
