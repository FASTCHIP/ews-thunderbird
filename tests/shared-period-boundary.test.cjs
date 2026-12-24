'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope={URL};
for(const name of ['range','folder-query','folder-response','folder-guard','calendar-query','calendar-response',
 'calendar-union','calendar-read','period-action','period-boundary','panel-ui','period-session'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
const day='2024-02-29',start=day+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const rows=['x7','__proto__'].map((key,i)=>({key,service:'https://ews.example/EWS/Exchange.asmx',
 reader:'r@example.org',owner:`o${i}@example.org`,id:`Cal&${i}`,gen:7+i}));
const visible=rows.map(({key},i)=>({key,label:`Выбор ${i}`})).reverse();
const args=[rows[1].key,start,end];
function trace(i){
 const {service,reader,id,gen}=rows[i],get=[i,'GetFolder',service,reader,gen,scope.SharedFolderQuery.byId(id)];
 return [get,[i,'FindItem',service,reader,gen,scope.SharedCalendarQuery.byId(id,day,day)],get];
}
function reply(id,op,items=[]){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const el=space=>(localName,children=[],attrs={},textContent='')=>({namespaceURI:space,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=el(ns+'types'),m=el(ns+'messages'),s=el('http://schemas.xmlsoap.org/soap/envelope/');
 const text=(name,value)=>t(name,[],{},value);
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:id}),
  text('FolderClass','IPF.Appointment'),t('EffectiveRights',[text('Read','true')])])]):
  m('RootFolder',[t('Items',items.map(([from,to],i)=>t('CalendarItem',[
   t('ItemId',[],{Id:`private-${i}`,ChangeKey:'hidden'}),t('ParentFolderId',[],{Id:id}),
   text('Start',from),text('End',to),text('IsCancelled','false'),text('LegacyFreeBusyStatus','Busy')
  ])))],{IncludesLastItemInRange:'true',TotalItemsInView:String(items.length)});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function fixture(){
 const host=scope.SharedPeriodBoundary.create(),calls=[],catalog={generation:1,rows:structuredClone(rows)};
 const labels=structuredClone(visible),f={host,calls,catalog,labels,checks:[]};
 f.sources=rows.map(({key,...live},i)=>{
  const send=op=>async(...params)=>{
   calls.push([i,op,...params]);await f.pending?.(calls.length);return `<${op}/>`;
  };
  return {binding:()=>{f.checks.push(i);return f.changed===i?{...live,gen:0}:live;},
   evidence:()=>{f.checks.push(i);return f.denied===i?null:{...live,allowed:true};},
   getFolder:send('GetFolder'),findItem:send('FindItem'),parser:{parseFromString:xml=>reply(live.id,xml.slice(1,-2),f.items)}};
 });
 f.open=()=>host.open(catalog,labels,...f.sources);
 return f;
}
async function pause(f,load,stop){
 let release,signal;
 const waiting=new Promise(resolve=>{signal=resolve;});
 f.pending=n=>{if(n===stop)return new Promise(resolve=>{release=resolve;signal(true);});};
 const old=load(...args);
 assert.equal(await Promise.race([waiting,old.then(()=>false)]),true);
 return {old,release};
}
test('краткий отзыв в view во время ожидания необратим для старого открытия',async()=>{
 for(const field of ['denied','changed'])for(const stop of [1,2,3]){
  const f=fixture();f.open();const {load}=f.host.view();
  const {old,release}=await pause(f,load,stop);
  f[field]=1;const denied=f.host.view();f[field]=undefined;release();
  assert.equal(await old,null);assert.equal(denied,null);assert.equal(f.host.view(),null);
  assert.equal(await load(...args),null);f.open();assert.equal(await load(...args),null);
  assert.deepEqual(f.calls,trace(1).slice(0,stop));assert.ok(await f.host.view().load(...args));
  assert.deepEqual(f.calls,trace(1).slice(0,stop).concat(trace(1)));
 }
});
test('явный выбор второго источника по ключу, порядок подписей обратный',async()=>{
 const f=fixture();assert.equal(f.host.view(),null);f.open();const v=f.host.view();
 assert.deepEqual(Reflect.ownKeys(v).sort(),['load','rows']);
 for(const row of v.rows)assert.deepEqual(Reflect.ownKeys(row).sort(),['key','label']);
 v.rows[0].key='?';f.labels.reverse();f.sources[1].getFolder=null;f.sources.reverse();
 assert.deepEqual(structuredClone(f.host.view().rows),visible);assert.deepEqual(f.calls,[]);assert.deepEqual(f.checks,[]);
 assert.deepEqual(structuredClone(await v.load(...args)),{key:args[0],start,end,complete:true,intervals:[]});
 assert.deepEqual(f.calls,trace(1));assert.ok(f.checks.length&&f.checks.every(i=>i===1));
});
test('нет чтения без подтверждения, привязки или точного выбора',async()=>{
 for(const field of ['denied','changed']){
  const f=fixture();f.open();const {load}=f.host.view();
  for(const bad of [['?',start,end],[...args,true],[args[0],day,end]])assert.equal(await load(...bad),null);
  f[field]=1;assert.equal(await load(...args),null);f[field]=undefined;
  assert.equal(f.host.view(),null);assert.equal(await load(...args),null);assert.deepEqual(f.calls,[]);
 }
});
test('после выдачи view замечает отзыв только выбранного источника',async()=>{
 for(const field of ['denied','changed']){
  const f=fixture();f.open();const {load}=f.host.view();assert.ok(await load(...args));
  f[field]=0;assert.ok(f.host.view());f[field]=1;assert.equal(f.host.view(),null);f[field]=undefined;
  assert.equal(f.host.view(),null);f.open();assert.equal(await load(...args),null);
  assert.deepEqual(f.calls,trace(1));assert.ok(await f.host.view().load(...args));
 }
});
test('замена выбора отменяет продолжение и выдачу старого чтения',async()=>{
 for(const stop of [1,2,3])for(const i of [0,1]){
  const f=fixture();f.open();const {load}=f.host.view();const {old,release}=await pause(f,load,stop);
  const fresh=await load(rows[i].key,start,end);f.denied=1-i;release();
  assert.equal(await old,null);assert.equal(fresh.key,rows[i].key);assert.ok(f.host.view());
  assert.deepEqual(f.calls,trace(1).slice(0,stop).concat(trace(i)));
  f.denied=i;assert.equal(f.host.view(),null);
 }
});
test('смена поколения, строки или открытия обрывает ожидание',async()=>{
 for(const change of [f=>f.catalog.generation++,f=>f.catalog.rows.reverse(),f=>f.host.close(),f=>f.open()]){
  const f=fixture();f.open();const {load}=f.host.view();const {old,release}=await pause(f,load,1);
  change(f);release();assert.equal(await old,null);f.open();assert.equal(await load(...args),null);
  assert.deepEqual(f.calls,trace(1).slice(0,1));
 }
});
test('несогласованные строки, подписи и источники не открывают доступ',()=>{
 for(const change of [f=>f.labels[0].id='hidden',f=>f.labels[0].key=f.labels[1].key,
  f=>f.catalog.rows[0].allowed=true,f=>f.sources.pop(),f=>f.sources[0]=f.sources[1]]){
  const f=fixture();change(f);f.open();assert.equal(f.host.view(),null);assert.deepEqual(f.calls,[]);
 }
});

class Element extends EventTarget{
 constructor(tag){
  super();this.tag=tag;this.ownerDocument={createElement:t=>new Element(t)};
  this.attrs={};this.value='';this.replaceChildren();
 }
 get firstChild(){return this.children[0]||null;}
 set innerHTML(_){assert.fail('Ожидался текст');}
 set textContent(value){this.replaceChildren();this.text=value;}
 get textContent(){return this.text+this.children.map(c=>c.textContent).join('');}
 setAttribute(k,v){this.attrs[k]=v;}
 getAttribute(k){return this.attrs[k];}
 replaceChildren(...children){this.children=children;this.text='';}
 appendChild(child){this.children.push(child);}
 fire(type){this.dispatchEvent(new Event(type));}
}
const a=day+'T09:00:00.000Z',b=day+'T12:00:00.000Z';
const lines=[`${start} — ${a}`,`${b} — ${end}`];
const confirmed='Подтверждённые интервалы (UTC)';
function screen(f,connected=false){
 const root=new Element('div'),one=tag=>root.children.find(c=>c.tag===tag);
 const dates=()=>root.children.filter(c=>c.tag==='input');
 const button=()=>root.children.find(c=>c.name==='shared-load');
 let load,request;
 const session=connected?scope.SharedPeriodSession.mount(root):null;
 const panel=session?null:scope.SharedPanelUI.mountPeriod(root,(...params)=>{
  assert.deepEqual(params,args);
  return request=load(...params);
 });
 function open(){
  if(session)assert.equal(session.open(f.catalog,f.labels,...f.sources),true);
  else{
   f.open();const view=f.host.view();load=view.load;panel.setCatalog(view.rows);
  }
  const select=one('select');
  assert.deepEqual(select.children.map(c=>c.textContent),visible.map(r=>r.label));
  select.selectedIndex=0;select.fire('change');
  for(const input of dates()){input.value=day;input.fire('input');}
  return load;
 }
 function recheck(){
  if(session)return session.recheck();
  if(f.host.view())return true;
  panel.revoke();return false;
 }
 function click(){
  assert.equal(button().disabled,false);request=null;button().fire('click');
  if(session){check('Проверка…');return new Promise(resolve=>setImmediate(resolve));}
  assert.ok(request);check('Проверка…');return request;
 }
 function check(status,expected=[]){
  assert.equal(root.children.find(c=>c.attrs.role==='status').textContent,status);
  assert.deepEqual(one('ul').children.map(c=>c.textContent),expected);
  function publicOnly(node){
   assert.doesNotMatch(JSON.stringify([node.text,node.value,node.attrs,node.title]),
    /x7|__proto__|ews\.example|@example|Cal&|private|hidden|Busy/i);
   node.children.forEach(publicOnly);
  }
  publicOnly(root);
 }
 function revoked(){
  check('Доступ отозван');assert.doesNotMatch(root.textContent,/Выбор|2024-/);
  assert.equal(one('select').children.length,0);
  for(const c of [one('select'),...dates(),button()])assert.equal(c.disabled,true);
  assert.deepEqual(dates().map(c=>c.value),['','']);
 }
 f.items=[[b,end],[start,a]];
 const move=label=>root.children.find(c=>c.tag==='button'&&c.textContent===label).fire('click');
 return {open,recheck,click,check,revoked,dates,one,session,move};
}
test('контроль: ручной мост скрывает ответ, но не останавливает чтение',async()=>{
 const f=fixture(),ui=screen(f);ui.open();
 const pending=await pause(f,ui.click,1);
 ui.dates()[1].value='2024-03-01';
 pending.release();await pending.old;
 ui.check('Нажмите «Загрузить»');
 assert.deepEqual(f.calls,trace(1));
});
for(const stop of [1,2,3]){
 for(const change of ['конец без события','конец туда и обратно','начало без события','выбор без события','выбор туда и обратно']){
  test(`сессия: ${change}, шаг ${stop}`,async()=>{
   const f=fixture(),ui=screen(f,true);ui.open();
   const pending=await pause(f,ui.click,stop),prefix=trace(1).slice(0,stop);
   const select=ui.one('select'),[first,last]=ui.dates();
   if(change.startsWith('выбор')){
    select.selectedIndex=1;
    if(change.endsWith('обратно')){select.fire('change');select.selectedIndex=0;select.fire('change');}
   }else if(change.startsWith('начало'))first.value='2024-02-28';
   else{
    last.value='2024-03-01';
    if(change.endsWith('обратно')){last.fire('input');last.value=day;last.fire('change');}
   }
   pending.release();await pending.old;
   assert.deepEqual(f.calls,prefix);ui.check('Нажмите «Загрузить»');
   assert.equal(ui.recheck(),true);assert.deepEqual(f.calls,prefix);
   select.selectedIndex=0;first.value=last.value=day;
   await ui.click();ui.check(confirmed,lines);assert.deepEqual(f.calls,prefix.concat(trace(1)));
  });
 }
 test(`сессия: навигация вперёд и обратно, повторный клик до ответа, шаг ${stop}`,async()=>{
  const f=fixture(),ui=screen(f,true);ui.open();
  const pending=await pause(f,ui.click,stop),prefix=trace(1).slice(0,stop);
  ui.move('Следующий период');assert.deepEqual(ui.dates().map(c=>c.value),['2024-03-01','2024-03-01']);
  ui.move('Предыдущий период');assert.deepEqual(ui.dates().map(c=>c.value),[day,day]);
  ui.check('Нажмите «Загрузить»');assert.deepEqual(f.calls,prefix);
  const fresh=await pause(f,ui.click,stop+1);
  pending.release();await new Promise(resolve=>setImmediate(resolve));
  ui.check('Проверка…');assert.deepEqual(f.calls,prefix.concat(trace(1).slice(0,1)));
  fresh.release();await new Promise(resolve=>setImmediate(resolve));
  ui.check(confirmed,lines);assert.deepEqual(f.calls,prefix.concat(trace(1)));
 });
 for(const field of ['denied','changed','close','open']){
  test(`сессия: ${field} и новое открытие того же поколения, шаг ${stop}`,async()=>{
   const f=fixture(),ui=screen(f,true);ui.open();
   const pending=await pause(f,ui.click,stop),prefix=trace(1).slice(0,stop);
   if(field!=='open'){
    if(field==='close')ui.session.close();else f[field]=1;
    assert.equal(ui.recheck(),false);ui.revoked();
    f[field]=undefined;assert.equal(ui.recheck(),false);
   }
   ui.open();assert.deepEqual(f.calls,prefix);
   await ui.click();ui.check(confirmed,lines);
   pending.release();await new Promise(resolve=>setImmediate(resolve));
   ui.check(confirmed,lines);assert.deepEqual(f.calls,prefix.concat(trace(1)));
  });
 }
}
for(const name of ['evidence','binding']){
 for(const action of ['open','смена выбора','close','destroy','отзыв']){
  test(`сессия: ${action} внутри ${name} при сверке выдачи и ожидания`,async()=>{
   for(const stop of [null,1,2,3]){
    const f=fixture(),ui=screen(f,true),source=f.sources[1],read=source[name];
    let nested,entered=false;
    source[name]=()=>{
     if(!nested)return read();
     const run=nested;nested=null;entered=true;run();
     return action==='отзыв'?null:read();
    };
    ui.open();
    const pending=stop?await pause(f,ui.click,stop):null;
    if(!pending){await ui.click();ui.check(confirmed,lines);}
    const prefix=trace(1).slice(0,stop??3),reopen=action==='open'||action==='смена выбора';
    assert.deepEqual(f.calls,prefix);
    nested=()=>{
     if(reopen)ui.open();
     else if(action!=='отзыв')ui.session[action]();
    };
    assert.equal(ui.recheck(),false);assert.equal(entered,true);
    assert.deepEqual(f.calls,prefix);
    const i=action==='смена выбора'?0:1;
    if(reopen){
     assert.equal(ui.recheck(),true);ui.check('Нажмите «Загрузить»');
     if(i===0){const select=ui.one('select');select.selectedIndex=1;select.fire('change');}
     f.items=[[a,b]];await ui.click();
    }
    function verify(){
     assert.equal(ui.recheck(),reopen);
     if(reopen)ui.check(confirmed,[`${a} — ${b}`]);
     else if(action==='destroy'){
      assert.equal(ui.session.open(f.catalog,f.labels,...f.sources),false);
      assert.equal(ui.one('select'),undefined);assert.equal(ui.one('ul'),undefined);
     }else ui.revoked();
     assert.deepEqual(f.calls,reopen?prefix.concat(trace(i)):prefix);
    }
    verify();
    if(pending){pending.release();await new Promise(resolve=>setImmediate(resolve));verify();}
   }
  });
 }
}
test('сессия: локальная сверка выдачи, отзыв и уничтожение',async()=>{
 const f=fixture(),ui=screen(f,true);ui.open();
 assert.deepEqual(Reflect.ownKeys(ui.session).sort(),['close','destroy','open','recheck']);
 await ui.click();ui.check(confirmed,lines);
 f.denied=0;assert.equal(ui.recheck(),true);ui.check(confirmed,lines);
 ui.dates()[1].value='2024-03-01';assert.equal(ui.recheck(),true);ui.check('Нажмите «Загрузить»');
 f.denied=1;assert.equal(ui.recheck(),false);ui.revoked();
 ui.session.destroy();assert.equal(ui.session.open(f.catalog,f.labels,...f.sources),false);
 assert.deepEqual(f.calls,trace(1));
});
test('панель: первая подпись выбирает второй источник, пустой ответ заменяет интервалы',async()=>{
 const f=fixture(),ui=screen(f);ui.open();assert.deepEqual(f.calls,[]);
 assert.deepEqual(structuredClone(await ui.click()),{key:args[0],start,end,complete:true,intervals:[[start,a],[b,end]]});
 assert.equal(ui.recheck(),true);ui.check(confirmed,lines);assert.deepEqual(f.calls,trace(1));
 f.items=[];
 assert.deepEqual(structuredClone(await ui.click()),{key:args[0],start,end,complete:true,intervals:[]});
 ui.check('Подтверждено: в выбранном периоде нет интервалов');
 assert.deepEqual(f.calls,trace(1).concat(trace(1)));assert.ok(f.checks.every(i=>i===1));
});
for(const [field,name] of [['denied','evidence'],['changed','binding']]){
 for(const stop of [1,2,3,null]){
  test(`панель: recheck при потере ${name} ${stop?`на шаге ${stop}`:'после выдачи'}`,async()=>{
   const f=fixture(),ui=screen(f),load=ui.open();
   const pending=stop?await pause(f,ui.click,stop):null;
   if(!pending){await ui.click();ui.check(confirmed,lines);}
   const before=trace(1).slice(0,stop??3);
   assert.deepEqual(f.calls,before);
   f[field]=1;assert.equal(ui.recheck(),false);ui.revoked();
   f[field]=undefined;
   if(pending){pending.release();assert.equal(await pending.old,null);}
   ui.revoked();assert.equal(f.host.view(),null);assert.equal(await load(...args),null);
   assert.deepEqual(f.calls,before);
   ui.open();assert.equal(await load(...args),null);assert.deepEqual(f.calls,before);
   await ui.click();ui.check(confirmed,lines);assert.deepEqual(f.calls,before.concat(trace(1)));
  });
 }
}
