// Объявление о неполной копии на странице настроек, без Thunderbird.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('xpi/options.js','utf8');
const partial='Копия неполная: пропущено 2 событий';
const reason='Причина: в событиях календаря неизвестный часовой пояс.';
const notPublished='Новый снимок календаря не опубликован.';
const partialNotice=notPublished+' '+partial+'.';
const unknownResult=notPublished+' Результат проверки неизвестен.';
const known={reason:'UnknownTimeZone'};
const synced='Синхронизировано';

class Element{
  constructor(){this.children=[];this.parentNode=null;this.textContent='';this.attrs=new Map();}
  append(...nodes){for(const node of nodes){node.parentNode=this;this.children.push(node);}}
  setAttribute(name,value){this.attrs.set(name,value);}
}

async function boot(afterFailure){
  const boxes=new Element(),message=new Element();
  const document={getElementById:id=>({boxes,message})[id]??null,createElement:()=>new Element()};
  const initial={key:'a',mail:'a@dept.invalid',auth:'system',status:synced,count:3,last:0};
  let calendar=initial,published=false;
  const api={
    inspect:async()=>({cfg:{},calendars:[{...calendar}]}),
    refresh:async(key,mode)=>{
      assert.deepEqual([key,mode],['a','outcome']);
      if(published){
        calendar={...initial,last:Date.now()};
        return {outcome:'published'};
      }
      calendar={...initial,...afterFailure};
      throw Object.assign(new Error(notPublished),{code:'NoPublication'});
    }
  };
  const ctx=vm.createContext({document,browser:{ewsReader:api},setInterval:()=>{}});
  vm.runInContext(source,ctx);
  await vm.runInContext('update()',ctx);
  const [row]=boxes.children;
  const [,detail,actions]=row.children;
  const notice=row.children.find(el=>el.attrs.get('role')==='status');
  const button=actions.children.find(el=>el.textContent==='Обновить');
  assert.ok(notice&&button);
  return {detail,notice,async refresh(success=false){
    published=success;
    await button.onclick();
    assert.equal(message.textContent,'');
  }};
}

test('NoPublication: известная причина после статуса; публикация убирает объявление и причину из карточки',async()=>{
  const h=await boot({status:partial,...known});
  await h.refresh();
  assert.equal(h.notice.textContent,partialNotice+' '+reason);
  assert.deepEqual(h.detail.textContent.split(' · ').slice(0,2),[partial,reason]);
  assert.ok(h.detail.textContent.split(' · ').includes('событий: 3'));
  assert.ok(!h.detail.textContent.includes('Нет событий'));

  await h.refresh(true);
  assert.equal(h.notice.textContent,'');
  assert.deepEqual(h.detail.textContent.split(' · ').slice(0,2),[synced,'Снимок опубликован.']);
  assert.ok(!h.detail.textContent.includes('Причина:'));
});

for(const [label,fields,expected] of [
  ['неполная копия без причины',{status:partial},partialNotice],
  ['неполная копия с чужой причиной',{status:partial,reason:'future-reason'},partialNotice],
  ['неизвестное число пропущенных событий',{status:'Копия неполная: число пропущенных событий неизвестно',...known},
    notPublished+' Копия неполная: число пропущенных событий неизвестно. '+reason],
  ['полный снимок',{status:synced,...known},unknownResult],
  ['Обновляется…',{status:'Обновляется…',...known},unknownResult],
  ['Копия устарела…',{status:'Копия устарела…',...known},unknownResult],
  ['Локальная копия…',{status:'Локальная копия…',...known},unknownResult],
  ['пустой статус',{status:'',...known},unknownResult],
  ['ошибка при наличии копии',{status:'Сервер не ответил вовремя',...known},'Ошибка обновления — показана последняя копия.'],
  ['ошибка без локальной копии',{status:'Сервер не ответил вовремя',count:0,...known},'Ошибка обновления — локальной копии нет.']
])test('NoPublication: '+label,async()=>{
  const h=await boot(fields);
  await h.refresh();
  assert.equal(h.notice.textContent,expected);
});
