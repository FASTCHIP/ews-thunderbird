// Статус ручного обновления на странице настроек, без Thunderbird.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('xpi/options.js','utf8');
const synced='Синхронизировано';
const unchanged='Нет изменений с прошлого обновления';
const neutral='Нет изменений: прочитанный снимок совпадает с текущим';
const noPublication=()=>Object.assign(new Error('Новый снимок календаря не опубликован.'),{code:'NoPublication'});
const now=Date.parse('2026-12-13T12:00:00Z');
class Clock extends Date{static now(){return now;}}
const result=outcome=>({outcome,at:now});

class Element{
  constructor(tag){this.tag=tag;this.children=[];this.parentNode=null;this.text='';this.attrs=new Map();}
  append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
  remove(){if(this.parentNode){const nodes=this.parentNode.children;nodes.splice(nodes.indexOf(this),1);this.parentNode=null;}}
  setAttribute(name,value){this.attrs.set(name,value);}
  get textContent(){return this.text+this.children.map(child=>child.textContent).join('');}
  set textContent(value){for(const child of [...this.children])child.remove();this.text=value;}
}

async function boot(refresh,fields={}){
  const ids=new Map(['endpoint','domains','auth','settings','mode','boxes','message','save'].map(id=>[id,new Element('div')]));
  const document={activeElement:null,getElementById:id=>ids.get(id)??null,createElement:tag=>new Element(tag)};
  const calendar={key:'a',mail:'a@dept.invalid',auth:'system',status:synced,...fields};
  const state={cfg:{endpoint:'https://mail.dept.invalid/EWS/Exchange.asmx',domains:['dept.invalid'],auth:'system'},calendars:[calendar]};
  let inspections=0,tick,hold;
  const api={inspect:async()=>{inspections++;const snapshot={...state,calendars:[{...calendar}]};if(hold)await hold;return snapshot;},refresh};
  vm.runInNewContext(source,{document,Date:Clock,browser:{ewsReader:api},setInterval:fn=>{tick=fn;}});
  await new Promise(resolve=>setImmediate(resolve));
  const [row]=ids.get('boxes').children;
  const status=row.children.find(el=>el.tag==='p'&&el.textContent.startsWith(synced));
  const notice=row.children.find(el=>el.attrs.get('role')==='status');
  const button=row.children.flatMap(el=>el.children).find(el=>el.tag==='button'&&el.textContent==='Обновить');
  assert.ok(status&&notice&&button);
  return {ids,state,calendar,row,status,notice,click:()=>button.onclick(),tick,set hold(value){hold=value;},get inspections(){return inspections;}};
}

test('unchanged: отдельный статус вместо «Синхронизировано», нейтральное сообщение остаётся',async()=>{
  const h=await boot(async()=>result('unchanged'));
  await h.click();await h.tick();
  assert.equal(h.status.textContent.split(' · ')[0],unchanged);
  assert.ok(!h.row.textContent.includes(synced));
  assert.equal(h.notice.textContent,neutral);
  assert.equal(h.ids.get('message').textContent,'');
  assert.equal(h.calendar.status,synced);
  h.calendar.status='Нет сети — показана последняя копия';
  await h.tick();
  assert.equal(h.status.textContent.split(' · ')[0],h.calendar.status);
  assert.equal(h.notice.textContent,'');
});

test('публикация отмечена в строке статуса и очищает сообщение о совпадении',async()=>{
  let published=false;
  const h=await boot(async()=>result(published?'published':'unchanged'));
  await h.click();
  published=true;await h.click();
  assert.deepEqual(h.status.textContent.split(' · ').slice(0,2),[synced,'Снимок опубликован.']);
  assert.equal(h.notice.textContent,'');
  assert.equal(h.ids.get('message').textContent,'');
});

test('другая ошибка оставляет прежний статус и показывается общим обработчиком',async()=>{
  let error;
  const h=await boot(async()=>{if(error)throw error;return result('unchanged');});
  await h.click();
  const before=h.inspections;
  error=Object.assign(new Error('Сеть недоступна'),{code:'NetworkError'});
  await h.click();
  assert.equal(h.status.textContent.split(' · ')[0],synced);
  assert.equal(h.notice.textContent,'');
  assert.equal(h.ids.get('message').textContent,'Операция не выполнена: Сеть недоступна');
  assert.equal(h.inspections,before);
});

test('unchanged не приводит к ошибке без элемента статуса',async()=>{
  const h=await boot(async()=>result('unchanged'));
  h.status.remove();
  h.ids.delete('message');
  const before=h.inspections;
  await h.click();
  assert.equal(h.status.parentNode,null);
  assert.equal(h.notice.textContent,neutral);
  assert.equal(h.inspections,before+1);
});

test('ошибка после начала чтения не становится «Нет изменений» даже при опросе в полёте',async()=>{
  const last=now-2*3600000,cause='Не удалось сохранить снимок в профиль';
  const h=await boot(async()=>{h.calendar.status=cause;throw noPublication();},{last,count:3});
  let release;
  h.hold=new Promise(resolve=>{release=resolve;});const poll=h.tick();
  const checks=h.inspections,click=h.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.inspections,checks);
  assert.equal(h.notice.textContent,'');
  h.hold=null;release();await poll;await click;
  assert.equal(h.inspections,checks+1);
  assert.equal(h.notice.textContent,'Ошибка обновления — показана последняя копия.');
  assert.equal(h.status.textContent.split(' · ')[0],cause);
  assert.equal(h.status.textContent.split(' · ')[2],'Последняя публикация: 2 ч назад');
  assert.equal(h.calendar.last,last);
  assert.equal(h.ids.get('message').textContent,'');
});

test('NoPublication: нет копии после ошибки; при следующем чтении результат неизвестен',async()=>{
  let status='Сервер не ответил вовремя';
  const h=await boot(async()=>{h.calendar.status=status;throw noPublication();},{last:0,count:0});
  await h.click();
  assert.equal(h.notice.textContent,'Ошибка обновления — локальной копии нет.');
  status='Обновляется…';await h.click();
  assert.equal(h.status.textContent.split(' · ')[0],status);
  assert.equal(h.notice.textContent,'Новый снимок календаря не опубликован. Результат проверки неизвестен.');
});

test('error ручного запроса после чужой публикации не превращается в «Нет изменений»',async()=>{
  let finish;
  const h=await boot(()=>new Promise(resolve=>{finish=resolve;}),{last:0,count:0,lastCheckedAt:0});
  const click=h.click();
  Object.assign(h.calendar,{status:synced,last:now-60000,count:0,lastCheckedAt:now});
  await h.tick();
  assert.ok(h.status.textContent.split(' · ').includes('Последняя публикация: 1 мин назад'));
  finish({...result('error'),reason:'синтетический токен'});await click;
  assert.equal(h.notice.textContent,'Ошибка обновления — показана последняя копия.');
  assert.equal(h.status.textContent.split(' · ')[0],synced);
  assert.doesNotMatch(h.row.textContent,/Нет изменений|Снимок опубликован|синтетический токен/);
  assert.equal(h.ids.get('message').textContent,'');
});

test('error без публикации: количество отличает копию от неизвестного результата',async()=>{
  const h=await boot(async()=>result('error'),{last:0,count:2});
  await h.click();
  assert.equal(h.notice.textContent,'Ошибка обновления — показана последняя копия.');
  h.calendar.count=0;await h.click();
  assert.equal(h.notice.textContent,'Результат проверки неизвестен.');
  assert.equal(h.status.textContent.split(' · ')[0],synced);
});

test('выброшенный NoPublication не подтверждает совпадение снимков по статусу',async()=>{
  const h=await boot(async()=>{h.calendar.last=now;throw noPublication();},{last:0,count:0});
  await h.click();
  assert.equal(h.notice.textContent,'Новый снимок календаря не опубликован. Результат проверки неизвестен.');
  assert.doesNotMatch(h.row.textContent,/Нет изменений/);
});

test('Последняя проверка и Последняя публикация меняются независимо по данным inspect',async()=>{
  const h=await boot(async()=>result('unchanged'),{last:now-7200000,lastCheckedAt:0});
  const times=()=>h.status.textContent.split(' · ').filter(s=>s.startsWith('Последняя '));
  assert.deepEqual(times(),['Последняя проверка: ещё не проверялось','Последняя публикация: 2 ч назад']);
  h.calendar.lastCheckedAt=now-120000;await h.click();
  assert.deepEqual(times(),['Последняя проверка: 2 мин назад','Последняя публикация: 2 ч назад']);
  h.calendar.last=now;await h.tick();
  assert.deepEqual(times(),['Последняя проверка: 2 мин назад','Последняя публикация: только что']);
});

test('ноль строк означает «Нет событий» только при полном покрытии',async()=>{
  const day=n=>new Date(2026,11,n,12).getTime();
  const from=day(10),to=day(20),last=now-2*3600000;
  const h=await boot(async()=>result('unchanged'),{last,lastCheckedAt:0,count:0,refreshInterval:15,coverage:{from,to,covered:[{from,to}],complete:true,calls:1}});
  const check=' · Последняя проверка: ещё не проверялось';
  const tail=check+' · Последняя публикация: 2 ч назад · покрытие по датам: 10.12.2026 — 20.12.2026, загружено полностью · окно синхронизации: 15 мин · Нет событий';
  assert.equal(h.status.textContent,synced+tail);
  await h.click();
  assert.equal(h.status.textContent,unchanged+tail);
  assert.equal(h.notice.textContent,neutral);
  h.calendar.last=now;
  h.calendar.coverage={from,to,covered:[{from,to:day(12)},{from:day(17),to}],complete:false,calls:5};
  await h.tick();
  assert.equal(h.status.textContent,synced+check+' · Последняя публикация: только что · покрытие по датам: 10.12.2026 — 20.12.2026, загружено частично (2 из 5 запросов) · Период не загружен полностью; загруженные интервалы: 10.12.2026 — 12.12.2026; 17.12.2026 — 20.12.2026 · окно синхронизации: 15 мин');
  assert.equal(h.notice.textContent,'');
  h.calendar.coverage=null;await h.tick();
  assert.equal(h.status.textContent,synced+check+' · Последняя публикация: только что · покрытие по датам: неизвестно (период не загружался) · окно синхронизации: 15 мин');
});

test('TB163: restricted или writeWarning включает фиксированное описание режима',async()=>{
  const h=await boot(async()=>result('published')),mode=h.ids.get('mode');
  const profile='Параметры сохраняются только в этом профиле.';
  const restricted=' Режим Thunderbird 163: только чтение, полное обновление.';
  assert.equal(mode.textContent,profile);
  h.state.writeWarning='не выводить значение признака';await h.tick();
  assert.equal(mode.textContent,profile+restricted);
  await h.click();
  assert.equal(mode.textContent,profile+restricted);
  assert.doesNotMatch(h.row.textContent,/не выводить значение признака|restricted|writeWarning/);
  h.state.writeWarning='';h.state.restricted=true;h.state.managed=true;await h.tick();
  assert.equal(mode.textContent,'Параметры заданы администратором.'+restricted);
  h.state.restricted=false;await h.tick();
  assert.equal(mode.textContent,'Параметры заданы администратором.');
});
