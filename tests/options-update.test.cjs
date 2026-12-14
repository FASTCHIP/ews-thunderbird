// tests/options-update.test.cjs — страница настроек: обновление без потери фокуса и состояние кэша.
// Продукт — xpi/options.js; поддельный DOM и поддельный browser.ewsReader, без Thunderbird.
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
class El{
  constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this._text='';this.events={};this.disabled=false;this.value='';this.id='';this.hidden=false;this.dataset={};this._parent=null;this.__root=false;this.onclick=null;}
  // Как в DOM: свойства .parent у узла нет, есть parentNode и isConnected.
  append(...xs){for(const x of xs){if(x._parent){if(doc&&doc.activeElement&&x.contains(doc.activeElement))doc.activeElement=null;x._parent.children=x._parent.children.filter(c=>c!==x);}x._parent=this;this.children.push(x);}}
  contains(node){if(this===node)return true;return this.children.some(c=>c.contains(node));}
  get parentNode(){return this._parent;}
  get isConnected(){let n=this;while(n._parent)n=n._parent;return !!n.__root;}
  replaceChildren(...xs){for(const c of this.children)c._parent=null;this.children=[];this._text='';this.append(...xs);}
  remove(){if(this._parent){this._parent.children=this._parent.children.filter(c=>c!==this);this._parent=null;}}
  get textContent(){return this._text||this.children.map(c=>c.textContent).join(' ');}
  set textContent(v){this._text=String(v);for(const c of this.children)c._parent=null;this.children=[];}
  addEventListener(t,f){(this.events[t]||=[]).push(f);}
  removeEventListener(t,f){this.events[t]=(this.events[t]||[]).filter(x=>x!==f);}
  click(){for(const f of this.events.click||[])f({target:this});if(this.onclick)this.onclick({target:this});}
  focus(){doc.activeElement=this;}
}
const all=(el,out=[])=>{out.push(el);for(const c of el.children)all(c,out);return out;};
const texts=el=>all(el).map(x=>x._text).filter(Boolean).join(' | ');
const find=(el,pred)=>all(el).find(pred);
let doc;
function boot(inspect,api={},extra={}){
  doc={activeElement:null};
  const ids={};for(const id of ['settings','endpoint','domains','auth','save','mode','boxes','message',...(extra.ids||[])]){const e=new El(id==='settings'?'fieldset':id==='save'?'button':'div');e.id=id;e.__root=true;ids[id]=e;}
  doc.getElementById=id=>ids[id]||null;
  doc.createElement=t=>new El(t);
  const calls={refresh:[],signIn:[],clearCache:[],configure:[],forgetLocal:[],forgetOrphan:[]};
  const reader={inspect:async()=>inspect,
    refresh:async k=>{calls.refresh.push(k);},
    signIn:async k=>{calls.signIn.push(k);},
    clearCache:async k=>{calls.clearCache.push(k);},
    configure:async(...a)=>{calls.configure.push(a);},...api};
  const timers=[];
  const ctx=vm.createContext({document:doc,browser:{ewsReader:reader},setInterval:(f,ms)=>{timers.push({f,ms});return timers.length;},console,Date,confirm:extra.confirm});
  vm.runInContext(fs.readFileSync(process.env.EWS_OPTIONS_JS||path.join(__dirname,'../xpi/options.js'),'utf8'),ctx);
  return {ids,doc,calls,timers,tick:async()=>{await vm.runInContext('update()',ctx);},
    runForget:(target,orphan)=>vm.runInContext(orphan?'forgetOrphan':'forget',ctx)(target)};
}
const CAL=(over={})=>({key:'ews-reader://mailbox/a',mail:'a@dept.invalid',auth:'system',status:'Синхронизировано',last:0,count:42,...over});
const STATE=(over={})=>({cfg:{endpoint:'https://mail.dept.invalid/EWS/Exchange.asmx',domains:['dept.invalid'],auth:'system'},managed:false,error:'',writeWarning:'',calendars:[CAL()],...over});
const settle=async(p=0)=>{for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));await new Promise(r=>setTimeout(r,p));};

test('три обновления не пересоздают строку и не уводят фокус с кнопки',async()=>{
  const s=STATE();const h=boot(s);await settle();
  const btn=find(h.ids.boxes,e=>e.tagName==='BUTTON'&&e.textContent==='Обновить');
  assert.ok(btn,'кнопка «Обновить» построена');
  btn.focus();assert.equal(h.doc.activeElement,btn);
  await h.tick();await h.tick();await h.tick();
  const again=find(h.ids.boxes,e=>e.tagName==='BUTTON'&&e.textContent==='Обновить');
  assert.equal(again,btn,'тот же узел кнопки после трёх обновлений');
  assert.ok(all(h.ids.boxes).includes(again),'узел остаётся в дереве страницы');
  assert.equal(h.doc.activeElement,btn,'фокус остался на кнопке');
});
test('показан возраст локальной копии и окно синхронизации',async()=>{
  const now=Date.now();const h=boot(STATE({calendars:[CAL({last:now-2*60000,refreshInterval:15})]}));await settle();
  const t=texts(h.ids.boxes);
  assert.match(t,/2 мин/,'возраст снимка в минутах');
  assert.match(t,/15 мин/,'интервал синхронизации');
});
test('показаны ожидающие подтверждения операции и ошибка календаря',async()=>{
  const h=boot(STATE({calendars:[CAL({pending:2,unverified:1,status:'Сеть, TLS или перенаправление: проверьте адрес и сертификат'})]}));await settle();
  const t=texts(h.ids.boxes);
  assert.match(t,/ожидают подтверждения: 2/);
  assert.match(t,/проверьте адрес и сертификат/,'ошибка видна рядом с ящиком');
});
test('«Очистить локальную копию» вызывает api.clearCache и не трогает сервер',async()=>{
  const h=boot(STATE({calendars:[CAL({count:7})]}));await settle();
  const btn=find(h.ids.boxes,e=>e.tagName==='BUTTON'&&e.textContent==='Очистить локальную копию');
  assert.ok(btn,'кнопка очистки есть');
  btn.click();await settle();
  assert.deepEqual(h.calls.clearCache,['ews-reader://mailbox/a']);
  assert.deepEqual(h.calls.refresh,[],'очистка не запускает синхронизацию молча');
});
test('исчезнувший ящик убирает строку, остальные строки сохраняют узлы',async()=>{
  const s=STATE({calendars:[CAL(),CAL({key:'ews-reader://mailbox/b',mail:'b@dept.invalid'})]});
  const h=boot(s);await settle();
  const rowB=find(h.ids.boxes,e=>e.tagName==='SECTION'&&e.textContent.includes('b@dept.invalid'));
  const btnB=find(rowB,e=>e.tagName==='BUTTON');
  s.calendars=[CAL({key:'ews-reader://mailbox/b',mail:'b@dept.invalid'})];
  await h.tick();
  const t=texts(h.ids.boxes);
  assert.ok(!t.includes('a@dept.invalid'),'строка исчезнувшего ящика удалена');
  assert.ok(all(h.ids.boxes).includes(rowB),'строка оставшегося ящика не пересоздана');
  assert.ok(all(h.ids.boxes).includes(btnB),'её кнопка осталась на месте');
});
test('параметры, заданные организацией, не редактируются',async()=>{
  const h=boot(STATE({managed:true}));await settle();
  assert.equal(h.ids.settings.disabled,true);
  assert.match(h.ids.mode.textContent,/администратор/i);
});
test('повторный вызов не наслаивается: параллельные обновления дают один запрос',async()=>{
  let n=0;const h=boot(STATE(),{inspect:async()=>{n++;await new Promise(r=>setTimeout(r,5));return STATE();}});
  await settle(20);
  const before=n;await Promise.all([h.tick(),h.tick(),h.tick()]);await settle(10);
  assert.equal(n-before,1,'во время работы update() второй проход не начинается');
});
const INV=(over={})=>({mailboxes:[{key:'ews-reader://mailbox/a',email:'a@dept.invalid',cacheBytes:2048,cacheAgeMs:5*60000,journalBytes:512,pending:1,unverified:0,journalError:false}],orphans:[],cacheDir:'/profile/ews-calendar-reader',...over});
test('строка ящика показывает размер копии, журнала и ожидающие операции из инвентаря',async()=>{
  const h=boot(STATE({calendars:[CAL()]}),{localInventory:async()=>INV()},{ids:['orphans']});await settle();
  const t=texts(h.ids.boxes);
  assert.match(t,/файл копии: 2 КБ/,'размер файла копии');
  assert.match(t,/5 мин/,'возраст файла копии');
  assert.match(t,/журнал отправки: 512 Б/);
  assert.match(t,/ожидают подтверждения: 1/,'состояние журнала берётся из инвентаря, если inspect его не отдал');
});
test('«Удалить локальные данные»: отказ без подтверждения не удаляет и показывает причину',async()=>{
  const err=Object.assign(new Error('Журнал содержит незавершённые операции: 1. Повтор без подтверждения запрещён.'),{name:'ExtensionError'});
  const forget=async()=>{throw err;};
  const h=boot(STATE(),{localInventory:async()=>INV(),forgetLocal:forget},{ids:['orphans'],confirm:()=>false});
  await settle();
  const btn=find(h.ids.boxes,e=>e.tagName==='BUTTON'&&e.textContent==='Удалить локальные данные');
  assert.ok(btn,'кнопка удаления локальных данных есть');
  btn.click();await settle();
  assert.match(h.ids.message.textContent,/Операция не выполнена/);
  assert.match(h.ids.message.textContent,/незавершённые операции: 1/,'причина отказа видна пользователю');
});
test('«Удалить локальные данные»: явное подтверждение повторяет вызов с force',async()=>{
  const seen=[],questions=[];
  const forget=async(k,o)=>{seen.push([k,o]);if(!o)throw Object.assign(new Error('Журнал содержит незавершённые операции: 2. Повтор без подтверждения запрещён.'),{name:'ExtensionError'});};
  const h=boot(STATE(),{localInventory:async()=>INV(),forgetLocal:forget},{ids:['orphans'],confirm:q=>{questions.push(q);assert.match(q,/Удалить локальные данные вместе с журналом/);return true;}});
  await settle();
  find(h.ids.boxes,e=>e.tagName==='BUTTON'&&e.textContent==='Удалить локальные данные').click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(seen)),[['ews-reader://mailbox/a',null],['ews-reader://mailbox/a',{force:true}]],'второй вызов только после подтверждения и с force');
  assert.equal(questions.length,1);
  assert.equal(h.ids.message.textContent,'','успешное удаление не оставляет сообщения об ошибке');
});
for(const orphan of [false,true]){
  const method=orphan?'forgetOrphan':'forgetLocal',target=orphan?'b'.repeat(64)+'.sendlog':CAL().key;
  const damaged='Журнал отправки повреждён: удаление требует подтверждения.';
  const pending='Журнал содержит незавершённые операции: 12. Повтор без подтверждения запрещён.';
  for(const reason of [damaged,pending]){
    test(`${method}: одно подтверждение и один вызов с force — ${reason}`,async()=>{
      const seen=[];
      const h=boot(STATE(),{[method]:async(k,o)=>{seen.push([k,o?.force]);if(!o)throw new Error(reason);}},
        {confirm:q=>{seen.push(q);return true;}});
      await h.runForget(target,orphan);
      const prompt=orphan?'Удалить этот файл вместе с журналом?':'Удалить локальные данные вместе с журналом отправки? Незавершённую операцию потом не проверить.';
      assert.deepEqual(seen,[[target,undefined],reason+'\n\n'+prompt,[target,true]]);
    });
  }
  test(`${method}: сбой удаления журнала не запрашивает подтверждение и не повторяет вызов`,async()=>{
    const io=new Error('Не удалось удалить журнал: отказано в доступе.');
    const other=Object.assign(new Error(orphan?'Недопустимое имя файла локальных данных.':'Календарь недоступен или ящик отключён.'),{name:'ExtensionError'});
    for(const error of [io,other]){
      const seen=[];
      const h=boot(STATE(),{[method]:async(k,o)=>{seen.push([k,o]);throw error;}},
        {confirm:q=>{seen.push(q);return true;}});
      await assert.rejects(h.runForget(target,orphan),e=>e===error);
      assert.deepEqual(seen,[[target,undefined]]);
    }
  });
  test(`${method}: сбой удаления журнала после подтверждения передаётся вызывающему коду`,async()=>{
    const io=new Error('Не удалось удалить журнал: отказано в доступе.');
    const seen=[];
    const h=boot(STATE(),{[method]:async(k,o)=>{seen.push([k,o?.force]);throw o?io:new Error(pending);}},
      {confirm:()=>{seen.push('подтверждение');return true;}});
    await assert.rejects(h.runForget(target,orphan),e=>e===io);
    assert.deepEqual(seen,[[target,undefined],'подтверждение',[target,true]]);
  });
}
test('лишние файлы показываются отдельно с возрастом и пометкой битого журнала',async()=>{
  const inv=INV({orphans:[{file:'b'.repeat(64)+'.json',bytes:1024,ageMs:3*86400000,pending:0,unverified:0,error:false},
    {file:'d'.repeat(64)+'.sendlog',bytes:64,ageMs:60000,pending:0,unverified:0,error:true}]});
  const h=boot(STATE(),{localInventory:async()=>inv},{ids:['orphans']});await settle();
  const t=texts(h.ids.orphans);
  assert.match(t,/1 КБ/,'размер лишнего файла');
  assert.match(t,/3 дн/,'возраст лишнего файла');
  assert.match(t,/журнал повреждён/,'битый чужой журнал помечен');
  assert.match(t,/Удалить файл/,'у лишнего файла есть отдельное удаление');
  assert.ok(!texts(h.ids.boxes).includes('orphan'),'лишние файлы не попадают в список ящиков');
});
test('удаление лишнего файла вызывает forgetOrphan именно с этим именем',async()=>{
  const file='b'.repeat(64)+'.json';
  const inv=INV({orphans:[{file,bytes:10,ageMs:60000,pending:0,unverified:0,error:false}]});
  const seen=[];
  const h=boot(STATE(),{localInventory:async()=>inv,forgetOrphan:async n=>{seen.push(n);}},{ids:['orphans'],confirm:()=>false});
  await settle();
  find(h.ids.orphans,e=>e.tagName==='BUTTON'&&e.textContent==='Удалить файл').click();await settle();
  assert.deepEqual(seen,[file]);
});
test('пустой список лишних файлов даёт подсказку, а не пустой блок',async()=>{
  const h=boot(STATE(),{localInventory:async()=>INV()},{ids:['orphans']});await settle();
  assert.match(texts(h.ids.orphans),/Лишних файлов/);
});
test('строка лишнего файла не пересоздаётся при обновлениях и сохраняет фокус',async()=>{
  const file='b'.repeat(64)+'.sendlog';
  const inv=INV({orphans:[{file,bytes:10,ageMs:60000,pending:1,unverified:0,error:false}]});
  const h=boot(STATE(),{localInventory:async()=>inv},{ids:['orphans']});await settle();
  const btn=find(h.ids.orphans,e=>e.tagName==='BUTTON'&&e.textContent==='Удалить файл');
  btn.focus();await h.tick();await h.tick();
  const again=find(h.ids.orphans,e=>e.tagName==='BUTTON'&&e.textContent==='Удалить файл');
  assert.equal(again,btn,'кнопка лишнего файла остаётся тем же узлом');
  assert.equal(h.doc.activeElement,btn,'фокус не сброшен');
  assert.match(texts(h.ids.orphans),/ожидают подтверждения: 1/);
});
test('обновление без смены порядка не переставляет строки и не снимает фокус',async()=>{
  // Регрессия: обращение к r.el.parent вместо parentNode в реальном DOM всегда undefined,
  // поэтому строка переставлялась на каждом тике и фокус терялся (фейковый DOM это скрывал).
  const h=boot(STATE({calendars:[CAL(),CAL({key:'ews-reader://mailbox/b',mail:'b@dept.invalid'})]}));await settle();
  const btn=find(h.ids.boxes,e=>e.tagName==='BUTTON'&&e.textContent==='Удалить локальные данные');
  btn.focus();
  await h.tick();await h.tick();await h.tick();
  assert.equal(h.doc.activeElement,btn,'фокус остаётся на кнопке при неизменном порядке');
});
test('смена порядка ящиков переставляет строки и возвращает фокус на прежнюю кнопку',async()=>{
  const s=STATE({calendars:[CAL(),CAL({key:'ews-reader://mailbox/b',mail:'b@dept.invalid'})]});
  const h=boot(s);await settle();
  const rowA=find(h.ids.boxes,e=>e.tagName==='SECTION'&&e.textContent.includes('a@dept.invalid'));
  const btn=find(rowA,e=>e.tagName==='BUTTON'&&e.textContent==='Удалить локальные данные');
  btn.focus();
  s.calendars=[s.calendars[1],s.calendars[0]];
  await h.tick();
  const first=h.ids.boxes.children[0];
  assert.ok(first.textContent.includes('b@dept.invalid'),'первым идёт ящик b');
  assert.equal(h.doc.activeElement,btn,'фокус возвращён на ту же кнопку после перестановки');
});
test('повреждённое покрытие не мешает соседнему ящику; лимит проверяется до обхода',async()=>{
  const last=Date.now()-60000,from=last-86400000,to=last+86400000;
  const coverage={from,to,covered:[{from,to}],complete:true,calls:1};
  const oversized=Array(4097);let reads=0;
  Object.defineProperty(oversized,0,{get(){reads++;return {from,to};}});
  const bad=CAL({last,count:0,coverage});
  const good=CAL({key:'b',mail:'b@dept.invalid',last,count:0,coverage});
  const h=boot(STATE({calendars:[bad,good]}));await settle();
  const [first,second]=h.ids.boxes.children;
  for(const fields of [{from:from+0.5},{to:1e20},{from:to},{covered:oversized},{covered:{}},
    {covered:[{from,to},null]},{covered:[{from,to},{from,to:1e20}]},{covered:[{from,to},{from:to,to:from}]},
    {complete:false,covered:[null]}]){
    bad.coverage={...coverage,...fields};good.count++;await h.tick();
    assert.doesNotMatch(first.textContent,/загружено полностью|Нет событий|Invalid Date|NaN/);
    assert.match(second.textContent,/загружено полностью/);
    assert.ok(second.textContent.includes('событий: '+good.count));
  }
  assert.equal(reads,0);
});

test('каждая граница учитывает своё смещение при повторе часа и в UTC',async()=>{
  const previous=process.env.TZ,originalZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  try{
    const from=Date.parse('2026-11-01T05:23:45Z'),to=Date.parse('2026-11-01T06:23:45Z');
    const coverage={from,to,covered:[{from,to}],complete:false,calls:1};
    for(const [tz,start,end] of [
      ['America/New_York','01:23:45 UTC-04:00','01:23:45 UTC-05:00'],
      ['UTC','05:23:45 UTC+00:00','06:23:45 UTC+00:00'],
      ['Asia/Kathmandu','11:08:45 UTC+05:45','12:08:45 UTC+05:45']
    ]){
      process.env.TZ=tz;
      assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,new Intl.DateTimeFormat('en',{timeZone:tz}).resolvedOptions().timeZone);
      const h=boot(STATE({calendars:[CAL({coverage})]}));await settle();
      const range=`с 01.11.2026 ${start} до 01.11.2026 ${end} (не включая)`;
      assert.ok(texts(h.ids.boxes).includes(`покрытие по датам: ${range}, загружено частично (запросов: 1) · Период не загружен полностью; загруженные интервалы: ${range} · событий: 42`),tz);
    }
  }finally{
    process.env.TZ=previous??originalZone;
    if(previous===undefined)delete process.env.TZ;
    assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,originalZone);
  }
});

test('покрытие по датам: полное, частичное и неизвестное различаются',async()=>{
  const from=new Date(2026,10,12,12).getTime(),to=new Date(2027,11,12,12).getTime();
  let h=boot(STATE({calendars:[CAL({last:Date.now()-60000,coverage:{from,to,covered:[{from,to}],complete:true,calls:12}})]}));await settle();
  let t=texts(h.ids.boxes);
  const local=ms=>new Date(ms).toTimeString().replace(/ GMT([+-]\d{2})(\d{2}).*$/,' UTC$1:$2');
  const start=`12.11.2026 ${local(from)}`,end=`12.12.2027 ${local(to)}`;
  const windowText=`покрытие по датам: с ${start} до ${end} (не включая)`;
  assert.ok(t.includes(`${windowText}, загружено полностью`));
  assert.match(t,/загружено полностью/);
  h=boot(STATE({calendars:[CAL({coverage:{from,to,covered:[{from,to:from+86400000},{from:to-86400000,to}],complete:false,calls:9}})]}));await settle();
  t=texts(h.ids.boxes);
  assert.ok(t.includes(`${windowText}, загружено частично (запросов: 9) · Период не загружен полностью; загруженные интервалы: с ${start} до 13.11.2026 ${local(from+86400000)} (не включая); с 11.12.2027 ${local(to-86400000)} до ${end} (не включая) · событий: 42`));
  h=boot(STATE({calendars:[CAL()]}));await settle();
  t=texts(h.ids.boxes);
  assert.match(t,/покрытие по датам: неизвестно \(период не загружался\)/);
});
