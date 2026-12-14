// Проверка результата ручного обновления без Thunderbird.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('xpi/options.js','utf8');
const unchanged='Нет изменений: прочитанный снимок совпадает с текущим';
const result=outcome=>({outcome,at:1});

async function boot(refresh){
  const ids=new Map(),cleared=[];
  const document={activeElement:null,getElementById:id=>ids.get(id)??null,createElement:tag=>new Element(tag)};
  class Element{
    constructor(tag){this.tagName=tag;this.children=[];this.parentNode=null;this.text='';this.attrs=new Map();}
    setAttribute(name,value){this.attrs.set(name,value);}
    append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
    remove(){
      if(!this.parentNode)return;
      if(this.contains(document.activeElement))document.activeElement=null;
      this.parentNode.children.splice(this.parentNode.children.indexOf(this),1);this.parentNode=null;
    }
    contains(node){return this===node||this.children.some(child=>child.contains(node));}
    get textContent(){return this.text+this.children.map(child=>child.textContent).join('');}
    set textContent(value){for(const child of [...this.children])child.remove();this.text=value;}
    focus(){document.activeElement=this;}
    click(){return this.onclick();}
  }
  for(const id of ['endpoint','domains','auth','settings','mode','boxes','message','save'])ids.set(id,new Element('div'));
  const calendars=['a','b'].map(key=>({key,mail:key+'@dept.invalid',auth:'system',status:'Синхронизировано'}));
  const state={cfg:{endpoint:'https://mail.dept.invalid/EWS/Exchange.asmx',domains:['dept.invalid'],auth:'system'},calendars};
  let inspections=0,tick;
  const api={inspect:async()=>{inspections++;return state;},refresh:(key,mode)=>{assert.equal(mode,'outcome');return refresh(key);},clearCache:async key=>{cleared.push(key);}};
  vm.runInNewContext(source,{document,browser:{ewsReader:api},setInterval:fn=>{tick=fn;}});
  await new Promise(resolve=>setImmediate(resolve));
  return {document,boxes:ids.get('boxes'),message:ids.get('message'),calendars,cleared,tick,get inspections(){return inspections;}};
}
const button=(row,label='Обновить')=>row.children.flatMap(el=>el.children).find(el=>el.tagName==='button'&&el.textContent===label);
const notice=row=>row.children.find(el=>el.attrs.get('role')==='status');

test('unchanged: отдельное сообщение в строке, честная строка статуса и фокус',async()=>{
  const h=await boot(async key=>{assert.equal(key,'a');return result('unchanged');});
  const [a,b]=h.boxes.children,refresh=button(a),status=a.children.find(el=>el.textContent.includes('Синхронизировано'));
  const original=status.textContent,tail=original.slice('Синхронизировано'.length);
  refresh.focus();
  for(let i=0;i<3;i++){
    h.calendars.reverse();await refresh.click();await h.tick();
    assert.equal(notice(a)?.textContent,unchanged);
    assert.equal(h.document.activeElement,refresh);
  }
  assert.ok(!b.textContent.includes(unchanged));
  assert.equal(h.message.textContent,'');
  // При unchanged меняется только начало строки статуса.
  assert.equal(status.textContent,'Нет изменений с прошлого обновления'+tail);
  assert.equal(h.calendars[0].status,'Синхронизировано');
  assert.equal(h.boxes.children[1],a);
  assert.equal(button(a),refresh);
  assert.equal(h.document.activeElement,refresh);
});

test('публикация отмечена в статусе и очищает сообщение о совпадении',async()=>{
  let published=false;
  const h=await boot(async()=>result(published?'published':'unchanged'));
  const [row]=h.boxes.children,refresh=button(row);
  await refresh.click();assert.equal(notice(row)?.textContent,unchanged);
  published=true;await refresh.click();
  assert.deepEqual(row.children[1].textContent.split(' · ').slice(0,2),['Синхронизировано','Снимок опубликован.']);
  assert.equal(notice(row)?.textContent,'');
  assert.equal(h.message.textContent,'');
});

test('другая ошибка попадает в общий обработчик и убирает нейтральное сообщение',async()=>{
  let error;
  const h=await boot(async()=>{if(error)throw error;return result('unchanged');});
  const [row]=h.boxes.children,refresh=button(row);
  await refresh.click();assert.equal(notice(row)?.textContent,unchanged);
  const before=h.inspections;
  error=Object.assign(new Error('Сеть недоступна'),{code:'NetworkError'});
  await refresh.click();
  assert.equal(h.message.textContent,'Операция не выполнена: Сеть недоступна');
  assert.equal(notice(row)?.textContent,'');
  assert.equal(h.inspections,before);
});

test('NoPublication не приводит к ошибке без элемента сообщения',async()=>{
  const h=await boot(async()=>{throw Object.assign(new Error('Новый снимок календаря не опубликован.'),{code:'NoPublication'});});
  const [row]=h.boxes.children,el=notice(row);
  assert.ok(el);el.remove();
  const before=h.inspections;
  await button(row).click();
  assert.equal(h.message.textContent,'');
  assert.equal(h.inspections,before+1);
  assert.equal(notice(row),undefined);
});

test('другое действие очищает сообщение только в своей строке',async()=>{
  const h=await boot(async()=>result('unchanged'));
  const [a,b]=h.boxes.children;
  await button(a).click();await button(b).click();
  assert.equal(notice(a)?.textContent,unchanged);
  assert.equal(notice(b)?.textContent,unchanged);
  await button(a,'Очистить локальную копию').click();
  assert.deepEqual(h.cleared,['a']);
  assert.equal(notice(a)?.textContent,'');
  assert.equal(notice(b)?.textContent,unchanged);
});

test('запоздалый результат не возвращает сообщение после другого действия',async()=>{
  let finish;
  const h=await boot(()=>new Promise(resolve=>{finish=resolve;}));
  const [row]=h.boxes.children;
  const pending=button(row).click();
  await button(row,'Очистить локальную копию').click();
  finish(result('unchanged'));await pending;
  assert.equal(notice(row)?.textContent,'');
  assert.equal(h.message.textContent,'');
});

test('запоздалый результат не возвращает сообщение после удаления и возврата календаря',async()=>{
  let finish;
  const h=await boot(()=>new Promise(resolve=>{finish=resolve;}));
  const [a,b]=h.boxes.children,[calendar]=h.calendars;
  const pending=button(a).click();
  h.calendars.shift();await h.tick();
  assert.deepEqual(h.boxes.children,[b]);
  h.calendars.unshift(calendar);await h.tick();
  const [replacement]=h.boxes.children;
  assert.notEqual(replacement,a);
  button(replacement).focus();
  finish({outcome:'deferred',at:1,reason:'closed'});await pending;
  for(const row of [a,replacement,b])assert.equal(notice(row).textContent,'');
  assert.equal(h.document.activeElement,button(replacement));
  assert.equal(h.message.textContent,'');
});

for(const [reason,expected] of [
  ['paused','Календарь отключён или ещё не готов. Данные не прочитаны.'],
  ['backoff','Exchange ограничил частоту запросов. Повторите попытку позже.'],
  ['offline','Нет сети. Показана последняя локальная копия календаря.'],
  ['auth','Сначала войдите в EWS.'],
  ['closed','Подключение к календарю закрыто или заменено. Откройте страницу заново.'],
  ['not-started','Из-за ошибки чтение календаря не началось. Повторите попытку.'],
  ['future-reason','Обновление не выполнено. Показано текущее состояние календаря.'],
  ['constructor','Обновление не выполнено. Показано текущее состояние календаря.'],
  [undefined,'Обновление не выполнено. Показано текущее состояние календаря.']
])test(`deferred: ${reason} — точное сообщение без подмены статуса`,async()=>{
  const h=await boot(async()=>({...result('deferred'),reason}));
  const [row]=h.boxes.children;
  const status=row.children[1].textContent;
  await button(row).click();
  assert.equal(notice(row).textContent,expected);
  assert.equal(row.children[1].textContent,status);
  assert.equal(h.message.textContent,'');
});
