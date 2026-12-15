'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedComparison}=require(resolve('xpi/shared-comparison.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const first='2026-03-31',last='2026-04-01';
const utc=(day,h)=>`${day}T${h}:00:00.000Z`;
const from=utc(first,'00'),to=utc('2026-04-02','00');
const choices=[{key:'north',label:'Север'},{key:'south',label:'Юг'}];
const success={ResponseClass:'Success',ResponseCode:'NoError'};
const text=({label,status,list})=>[label,status,list].filter(Boolean).join('\n');
function freeze(x){
 if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x);}
 return x;
}

const labelUTC='Одновременная занятость (UTC)';
const none='Совпадений не найдено. Доступность неизвестна.';
const midnight={
 items:[
  [[utc(last,'04'),utc(last,'07')],[utc(first,'22'),utc(last,'01')],[utc(first,'23'),utc(last,'02')]],
  [[utc(last,'05'),utc(last,'08')],['2026-03-31T23:45:00.123Z',utc(last,'00')],
   [utc(last,'00'),'2026-04-01T00:15:00.456Z'],[utc(last,'02'),utc(last,'03')]]
 ],
 lists:[
  '2026-03-31T22:00:00.000Z — 2026-04-01T02:00:00.000Z\n2026-04-01T04:00:00.000Z — 2026-04-01T07:00:00.000Z',
  '2026-03-31T23:45:00.123Z — 2026-04-01T00:15:00.456Z\n2026-04-01T02:00:00.000Z — 2026-04-01T03:00:00.000Z\n2026-04-01T05:00:00.000Z — 2026-04-01T08:00:00.000Z'
 ],
 joint:'Одновременная занятость (UTC). Остальное неизвестно.\n2026-03-31T23:45:00.123Z — 2026-04-01T00:15:00.456Z\n2026-04-01T05:00:00.000Z — 2026-04-01T07:00:00.000Z'
};
const touching={
 items:[[[utc(first,'23'),utc(last,'00')]],[[utc(last,'00'),utc(last,'01')]]],
 lists:['2026-03-31T23:00:00.000Z — 2026-04-01T00:00:00.000Z','2026-04-01T00:00:00.000Z — 2026-04-01T01:00:00.000Z'],
 joint:none
};

async function fixture(t,leftBox,rightBox){
 const calls=[],forbidden=[];
 const traps=Object.fromEntries(['delegate','send','sendOnBehalf','create','update','delete','write'].map(
  op=>[op,()=>forbidden.push(op)]));
 t.after(()=>a.deepEqual(forbidden,[]));
 async function box(name,hours,data){
  const readerSmtp=`${name}@local.invalid`,scope={readerSmtp,gen:7};
  const rows=choices.map(({key,label})=>({key,label,ownerSmtp:`${key}@local.invalid`,FolderId:`${name}-${key}`}));
  const handles=rows.map(({ownerSmtp,FolderId})=>Object.freeze({...scope,ownerSmtp,FolderId}));
  const intervals=hours.map((pair,i)=>pair.map(h=>utc(i?last:first,h)));
  const expected=choices.map(({label},i)=>({label,status:'Занято (UTC). Остальное неизвестно.',list:data?.lists[i]??intervals[i].join(' — ')}));
  const state={};
  const catalogDriver={...traps,binding:()=>scope,page(...args){
   calls.push([name,'page',...args]);
   return {...scope,offset:args[1],complete:true,rows:rows.map(r=>({...r}))};
  }};
  const readDriver={...traps,binding:key=>handles[choices.findIndex(c=>c.key===key)]??null,
   identity(...args){
    calls.push([name,'identity',...args]);
    const {ownerSmtp,FolderId}=args[0];
    return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
   },
   folder(...args){
    calls.push([name,'folder',...args]);
    const {FolderId}=args[0];
    const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',
     EffectiveRights:[['Read',state.denied===FolderId?'false':'true']]};
    return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
   },
   calendarView(...args){
    calls.push([name,'calendarView',...args]);
    const [handle,folderId,from,to]=args;
    const i=handles.indexOf(handle);
    const Items=(state.items?.[i]??data?.items[i]??[intervals[i]]).map(([Start,End],j)=>({CalendarItem:{
     ItemId:{Id:`item-${folderId}`+(j?`-${j}`:'')},ParentFolderId:{Id:folderId},Start,End,
     IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}));
    const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
    const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
    if(handle!==handles[1]||!state.gate)return reply;
    state.entered.resolve(true);return state.gate.promise.then(()=>reply);
   }};
  // Решение политики не попадает ни в запись ящика, ни в доказательство Read.
  for(const handle of handles){
   const {ownerSmtp,FolderId}=handle;
   a.equal(await policy.recheck(readerSmtp,ownerSmtp,FolderId,{...traps,binding:()=>handle,now:()=>15,
    evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
     validFromMs:10,expiresAtMs:20,revoked:false})}),'review-required');
  }
  function deny(i){
   // GetFolder неизменяем: при отзыве также заменяем привязку только этой папки.
   state.denied=handles[i].FolderId;
   handles[i]=Object.freeze({...handles[i]});
  }
  const pages=[[name,'page',scope,0],[name,'page',scope,0]];
  const full=[...pages,...handles.flatMap(h=>{
   const proof=[[name,'identity',h],[name,'folder',h]];
   return [...proof,[name,'calendarView',h,h.FolderId,from,to],...proof];
  })];
  return {entry:{label:'Ящик',binding:{...scope},catalogDriver,readDriver},expected,pages,full,state,deny};
 }
 const A=await box('a',[['08','09'],['10','11']],leftBox);
 const B=await box('b',[['13','14'],['15','16']],rightBox);
 return {A,B,calls};
}

test('Контроль: createSharedComparison публикует обе пары при независимом review-required',async t=>{
 const {A,B,calls}=await fixture(t);
 const trace=[];
 for(const [i,box] of [A,B].entries()){
  const comparison=createSharedComparison(box.entry);
  await comparison.open();
  const snapshot=comparison.snapshot();
  a.deepEqual(snapshot,{choices,rows:[]});
  a.deepEqual(calls,[...trace,...box.pages]);
  await comparison.compare(...snapshot.choices,first,last);
  a.deepEqual(comparison.snapshot().rows,box.expected);
  trace.push(...box.full);a.deepEqual(calls,trace);
  box.deny(i);a.deepEqual(comparison.snapshot().rows,[]);a.deepEqual(calls,trace);
 }
});

test('Контроль данных: модель объединяет интервалы и сохраняет касание разных календарей',async t=>{
 const {A,B,calls}=await fixture(t,midnight,touching);
 for(const box of [A,B]){
  const model=createSharedComparison(box.entry);
  await model.open();await model.compare(...model.snapshot().choices,first,last);
  a.deepEqual(model.snapshot().rows,box.expected);
 }
 a.deepEqual(calls,[...A.full,...B.full]);
});

function documentFixture(){
 // Общая история сохраняет даже записи в уже отсоединённые узлы.
 const history=[];
 function element(tag){
  const events=new Map();let value='';
  return {tag,ownerDocument:{createElement:element},children:[],attrs:{},value:'',
   set innerHTML(v){a.fail('Недопустимая запись HTML');},
   get textContent(){return value;},set textContent(v){value=v;history.push([tag,v,this]);},
   setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;},
   addEventListener(k,f){events.set(k,f);},fire(k='click'){return events.get(k)();},
   edit(v){this.value=v;return this.fire('change');},
   tree(){return [this,...this.children.flatMap(n=>n.tree())];}
  };
 }
 return {root:element('div'),history};
}
function mount(entry){
 const {createSharedComparisonScreen}=require(resolve('xpi/shared-comparison-screen.js'));
 const {root,history}=documentFixture();
 return {screen:createSharedComparisonScreen(root,entry),history,...panel(root)};
}
const dailyLabel='Совпадения по дням (UTC)';
const midnightDays='2026-03-31 23:45:00.123 — 24:00:00.000\n2026-04-01 00:00:00.000 — 00:15:00.456\n2026-04-01 05:00:00.000 — 07:00:00.000';
const expectedDays=new Map([
 [none,''],[midnight.joint,midnightDays],
 [`${labelUTC}. Остальное неизвестно.\n2026-04-01T13:00:00.000Z — 2026-04-01T15:00:00.000Z`,'2026-04-01 13:00:00.000 — 15:00:00.000'],
 ...['2026-03-30','2026-04-03'].map(day=>[`${labelUTC}. Остальное неизвестно.\n${utc(day,'01')} — ${utc(day,'02')}`,`${day} 01:00:00.000 — 02:00:00.000`])
]);
function panel(root){
 function controls(){
  a.deepEqual(root.children.slice(0,15).map(n=>n.tag),['button','select','select','input','input','button','div','pre','pre','pre','button','button','input','input','pre']);
  intervalControls(root);
  const filters=root.children.slice(12,14);
  a.equal(root.children[14].attrs['aria-label'],dailyLabel);
  a.deepEqual(filters.map(n=>[n.type,n.attrs['aria-label']]),[
   ['search','Фильтр левого календаря'],['search','Фильтр правого календаря']]);
  a.equal(root.children[9].attrs['aria-label'],labelUTC);
  const [load,left,right,start,end,compare,status]=root.children,results=[...root.children.slice(7,10),root.children[14]];
  const [previous,next]=root.children.slice(10);
  a.deepEqual([previous,next].map(n=>[n.type,n.textContent]),[['button','Предыдущий период'],['button','Следующий период']]);
  a.deepEqual([load.textContent,compare.textContent],['Загрузить каталог','Сравнить']);
  a.deepEqual([start.type,end.type,status.attrs.role],['date','date','status']);
  return {load,left,right,start,end,compare,status,results,previous,next,filters};
 }
 function check(rows,joint=none){
  a.deepEqual(controls().results.map(n=>n.textContent),rows?[...rows.map(text),joint,expectedDays.get(joint)]:['','','','']);
 }
 async function prepare(){
  check();const {load}=controls();await click(load);check();
  for(const select of [controls().left,controls().right]){
   a.equal(select.value,'');
   a.deepEqual(select.children.map(n=>[n.tag,n.value]),[['option',''],['option','0'],['option','1']]);
   a.deepEqual(select.children.slice(1).map(n=>n.textContent),choices.map(c=>c.label));
  }
  controls().left.edit('0');controls().right.edit('1');
  controls().start.edit(first);controls().end.edit(last);check();
  return {load,compare:controls().compare};
 }
 return {prepare,check,controls};
}
function click(button){
 const job=button.fire();a.ok(job instanceof Promise,'Клик должен вернуть Promise');return job;
}

function audit(history,nodes=[],rows=[],joint){
 const allowed=[...rows.map(text),joint,expectedDays.get(joint)];
 for(const [tag,value,node] of history){
  a.doesNotMatch(value,/@|item-|[ab]-(north|south)|Editor|review-required|sendOnBehalf|Busy/);
  if(tag==='pre'&&value!==''){
   const i=nodes.indexOf(node);
   a.ok(i>=0,'Запись без подтверждённой пары или в прежний узел');
   a.equal(value,allowed[i]);
  }
 }
}

for(const [title,data] of [['Пересечение объединений через полночь',midnight],['Только касание',touching]])
test(`${title}: точный вывод без дополнительных запросов`,async t=>{
 const {A,calls}=await fixture(t,data);
 const {screen,prepare,controls,check,history}=mount(A.entry);
 const {compare}=await prepare();audit(history);a.deepEqual(calls,A.pages);
 await click(compare);check(A.expected,data.joint);
 screen.render();check(A.expected,data.joint);
 audit(history,controls().results,A.expected,data.joint);
 a.deepEqual(calls,A.full);
});

for(const i of [0,1])test(`Замена привязки (${choices[i].label}) и вложенный render при записи второго pre`,async t=>{
 const {A,calls}=await fixture(t,midnight);
 const {screen,prepare,controls,check,history}=mount(A.entry);
 const {compare}=await prepare();await click(compare);check(A.expected,midnight.joint);
 const nodes=controls().results,node=nodes[1],d=Object.getOwnPropertyDescriptor(node,'textContent');
 let mark;
 Object.defineProperty(node,'textContent',{...d,set(value){
  d.set.call(this,value);
  if(mark===undefined&&value===text(A.expected[1])){
   mark=history.length;A.deny(i);screen.render();check();
  }
 }});
 screen.render();a.ok(mark,'Второй результат не записан');check();screen.render();check();
 audit(history.slice(0,mark),nodes,A.expected,midnight.joint);
 audit(history.slice(mark));a.deepEqual(calls,A.full);
});

test('Одинаковые метки: после rebind поздний CalendarView не публикует данные ни в один pre',async t=>{
 const {A,B,calls}=await fixture(t,midnight,{
  items:[[[utc(last,'12'),utc(last,'15')]],[[utc(last,'13'),utc(last,'16')]]],
  lists:['2026-04-01T12:00:00.000Z — 2026-04-01T15:00:00.000Z','2026-04-01T13:00:00.000Z — 2026-04-01T16:00:00.000Z']
 });
 const joint='Одновременная занятость (UTC). Остальное неизвестно.\n2026-04-01T13:00:00.000Z — 2026-04-01T15:00:00.000Z';
 const {screen,prepare,controls,check,history}=mount(A.entry);
 const old=await prepare(),pending=A.full.slice(0,-2);
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 Object.assign(A.state,{entered,gate});
 const job=click(old.compare);
 let mark,nodes;
 try{
  a.equal(await Promise.race([entered.promise,job.then(()=>false)]),true);
  check();a.deepEqual(calls,pending);screen.rebind(B.entry);check();
  const fresh=await prepare();audit(history);a.deepEqual(calls,[...pending,...B.pages]);
  mark=history.length;nodes=controls().results;
  await click(fresh.compare);check(B.expected,joint);
  a.deepEqual(calls,[...pending,...B.full]);
 }finally{gate.resolve();await job;}
 check(B.expected,joint);screen.render();check(B.expected,joint);
 audit(history.slice(mark),nodes,B.expected,joint);a.deepEqual(calls,[...pending,...B.full]);
});

for(const i of [0,1])test(`Замена привязки: ${choices[i].label} — render очищает оба результата без чтения`,async t=>{
 const {A,calls}=await fixture(t);
 const {screen,prepare,check,history}=mount(A.entry);
 const {compare}=await prepare();a.deepEqual(calls,A.pages);
 await click(compare);check(A.expected);a.deepEqual(calls,A.full);
 const mark=history.length;
 A.deny(i);screen.render();check();screen.render();check();
 a.deepEqual(history.slice(mark).filter(([tag,v])=>tag==='pre'&&v!==''),[]);
 a.deepEqual(calls,A.full);
});

test('Второй CalendarView: смена ящика, поздний ответ, старые кнопки и отзыв',async t=>{
 const {A,B,calls}=await fixture(t);
 const {screen,prepare,check,history,controls}=mount(A.entry);
 const old=await prepare();a.deepEqual(calls,A.pages);
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 Object.assign(A.state,{entered,gate});
 const pending=A.full.slice(0,-2),trace=[...pending,...B.full];
 const job=click(old.compare);
 let fresh;
 try{
  a.equal(await Promise.race([entered.promise,job.then(()=>false)]),true);
  check();a.deepEqual(calls,pending);
  screen.rebind(B.entry);check();a.deepEqual(calls,pending);
  fresh=await prepare();a.deepEqual(calls,[...pending,...B.pages]);
  await click(fresh.compare);check(B.expected);a.deepEqual(calls,trace);
  await click(old.compare);check(B.expected);await click(old.load);check(B.expected);
  a.deepEqual(calls,trace);
 }finally{gate.resolve();await job;}
 check(B.expected);screen.render();check(B.expected);a.deepEqual(calls,trace);
 const current=controls(),mark=history.length;
 screen.revoke();check();
 for(const button of [old.load,old.compare,fresh.load,fresh.compare,current.load,current.compare]){
  await click(button);check();
 }
 screen.render();check();a.deepEqual(calls,trace);
 a.deepEqual(history.slice(mark).filter(([tag,v])=>tag==='pre'&&v!==''),[]);
 const allowed=['',...B.expected.map(text),none];
 for(const [tag,v] of history){
  if(tag==='pre')a.ok(allowed.includes(v),`Чужая или неполная строка: ${v}`);
  for(const row of A.expected)a.ok(!v.includes(row.list),'Опубликован интервал прежнего ящика');
 }
});

for(const i of [0,1])test(`Отказ Read без смены привязки при повторе: ${choices[i].label}`,async t=>{
 const {A,calls}=await fixture(t);
 const {screen,prepare,check,history}=mount(A.entry);
 const {compare}=await prepare();await click(compare);check(A.expected);a.deepEqual(calls,A.full);
 const mark=history.length;A.state.denied='a-'+choices[i].key;
 await click(compare);screen.render();check();
 a.deepEqual(calls,[...A.full,...A.full.slice(2,4+5*i)]);
 a.deepEqual(history.slice(mark).filter(([tag,v])=>tag==='pre'&&v),[]);
});
for(const at of [6,7])test(`Вложенный отзыв во время вывода узла ${at} не возвращает интервалы`,async t=>{
 const {A,calls}=await fixture(t);
 const {screen,prepare,check,history,controls}=mount(A.entry);
 const {compare}=await prepare();await click(compare);check(A.expected);a.deepEqual(calls,A.full);
 const node=at===6?controls().status:controls().results[0];
 const d=Object.getOwnPropertyDescriptor(node,'textContent');let mark;
 Object.defineProperty(node,'textContent',{...d,set(value){
  d.set.call(this,value);
  if(mark===undefined&&value.startsWith(at===6?'Период':'Север')){
   mark=history.length;A.deny(1);screen.render();
  }
 }});
 screen.render();a.ok(mark);check();a.deepEqual(calls,A.full);
 a.deepEqual(history.slice(mark).filter(([tag,v])=>tag==='pre'&&v),[]);
});

async function pair(t){
 const f=await fixture(t,midnight,touching);
 f.A.entry.label='Ящик А';f.B.entry.label='Ящик Б';
 f.A.joint=midnight.joint;f.B.joint=touching.joint;
 return f;
}

test('Контроль прежнего экрана: при review-required одноимённые календари дают разные пары',async t=>{
 const {A,B,calls}=await pair(t),view=mount(A.entry);
 const trace=[];
 for(const box of [A,B]){
  if(box===B)view.screen.rebind(B.entry);
  const {compare}=await view.prepare();
  await click(compare);view.check(box.expected,box.joint);
  trace.push(...box.full);a.deepEqual(calls,trace);
 }
});

async function sessionFixture(t){
 const {A,B,calls}=await pair(t),{root,history}=documentFixture();
 const {createSharedComparisonSession}=require(resolve('xpi/shared-comparison-screen.js'));
 a.equal(typeof createSharedComparisonSession,'function','Нет экспорта createSharedComparisonSession');
 const session=createSharedComparisonSession(root,[A.entry,B.entry]);
 const trace=[];
 function layout(order,value=''){
  a.deepEqual(root.children.map(n=>n.tag),['select','div']);
  const [select,host]=root.children;
  a.equal(select.attrs['aria-label'],'Почтовый ящик');a.equal(select.value,value);
  a.deepEqual(select.children.map(n=>[n.tag,n.value,n.textContent]),[
   ['option','','Выберите ящик'],...order.map((box,i)=>['option',String(i),box.entry.label])]);
  if(!value)a.equal(host.children.length,0);
  a.deepEqual(calls,trace);
  return select;
 }
 function choose(order,index){
  const mark=history.length;
  root.children[0].edit(String(index));layout(order,String(index));
  const view=panel(root.children[1]);view.check();audit(history.slice(mark));
  return view;
 }
 async function read(order,index){
  const box=order[index],view=choose(order,index),mark=history.length;
  const buttons=await view.prepare();audit(history.slice(mark));
  a.deepEqual(calls,[...trace,...box.pages]);
  await click(buttons.compare);trace.push(...box.full);
  view.check(box.expected,box.joint);session.render();layout(order,String(index));
  panel(root.children[1]).check(box.expected,box.joint);
  audit(history.slice(mark),view.controls().results,box.expected,box.joint);
  return buttons;
 }
 layout([A,B]);session.render();layout([A,B]);audit(history);
 return {A,B,calls,trace,root,history,session,layout,choose,read};
}

test('Сеанс: А → Б → А без перестановки, затем новый явный выбор после rebind([Б,А])',async t=>{
 const {A,B,session,layout,read,root,history}=await sessionFixture(t);
 const order=[A,B],next=[B,A],old=[];
 for(const i of [0,1,0])old.push(await read(order,i));
 const previous=layout(order,'0'),mark=history.length;
 session.rebind([B.entry,A.entry]);
 const fresh=layout(next);a.notEqual(fresh,previous);
 previous.edit('1');layout(next);
 for(const {load,compare} of old){await click(load);await click(compare);layout(next);}
 audit(history.slice(mark));
 await read(next,0);previous.edit('1');layout(next,'0');
 panel(root.children[1]).check(B.expected,B.joint);
});

async function pendingRight(f,during){
 const {A,B,choose,trace,calls,history}=f;
 const view=choose([A,B],0),old=await view.prepare();
 a.deepEqual(calls,A.pages);
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 Object.assign(A.state,{entered,gate});
 const job=click(old.compare);
 try{
  a.equal(await Promise.race([entered.promise,job.then(()=>false)]),true);
  trace.push(...A.full.slice(0,-2));a.deepEqual(calls,trace);
  view.check();audit(history);await during(old,view.controls().results);
 }finally{gate.resolve();await job;}
 a.deepEqual(calls,trace);
}

test('Сеанс: равная замена binding без render обрывает правый CalendarView до повторного identity',async t=>{
 const f=await sessionFixture(t);
 let nodes;
 await pendingRight(f,(_,results)=>{
  nodes=results;
  const entry=f.A.entry;
  entry.binding={...entry.binding};
 });
 audit(f.history);
 a.deepEqual(nodes.map(n=>n.textContent),['','','','']);
});

test('Сеанс: переход на Б во время чтения А, поздний ответ не меняет ни один pre',async t=>{
 const f=await sessionFixture(t),{A,B,root,history,read,layout,session}=f;
 let mark;
 await pendingRight(f,async old=>{
  await read([A,B],1);mark=history.length;
  await click(old.load);await click(old.compare);
 });
 layout([A,B],'1');const view=panel(root.children[1]);
 view.check(B.expected,B.joint);session.render();view.check(B.expected,B.joint);
 audit(history.slice(mark),view.controls().results,B.expected,B.joint);
 a.deepEqual(f.calls,f.trace);
});

test('Сеанс: после чтения отзыв блокирует выбор ящика и обе кнопки',async t=>{
 const {A,B,read,session,history,root,calls,trace}=await sessionFixture(t);
 const {load,compare}=await read([A,B],0),select=root.children[0],mark=history.length;
 session.revoke();select.edit('1');await click(load);await click(compare);session.render();
 for(const node of root.tree()){
  if(node.tag==='pre')a.equal(node.textContent,'');
  if(node.tag==='button')await click(node);
 }
 audit(history.slice(mark));a.deepEqual(calls,trace);
});

async function viewBoxes(t){
 const f=await fixture(t);
 f.A.entry.label='Ящик А';f.B.entry.label='Ящик Б';
 for(const box of [f.A,f.B]){
  // Одна страница и только «Юг»: обе проверки вокруг CalendarView.
  box.single=[box.pages[0],...box.full.slice(-5)];
  box.daily=box===f.A?'2026-04-01 10:00:00.000 — 11:00:00.000':'2026-04-01 15:00:00.000 — 16:00:00.000';
 }
 return f;
}

function singlePanel(nodes){
 a.deepEqual(nodes.map(n=>n.tag),['input','input','button','div','div','pre','div','div','pre','input']);
 const [start,end,load,calendars,status,list,actions,selection,daily,filter]=nodes;
 a.deepEqual([start.type,end.type,filter.type],['date','date','search']);
 a.deepEqual([start,end,daily,filter].map(n=>n.attrs['aria-label']),
  ['С даты','По дату','Интервалы по дням (UTC)','Фильтр календарей']);
 a.deepEqual([load.textContent,status.attrs.role,selection.attrs.role],['Загрузить каталог','status','status']);
 function blank(){
  a.deepEqual([selection.textContent,list.textContent,daily.textContent],['','','']);
  a.equal(actions.children.length,0);a.equal(calendars.children.length,0);
 }
 async function prepare(){
  blank();start.edit(first);end.edit(last);await click(load);
  a.deepEqual(calendars.children.map(n=>[n.tag,n.textContent]),choices.map(c=>['button',c.label]));
  return calendars.children[1];
 }
 function check(box){
  a.equal(status.textContent,box.expected[1].status);
  a.equal(list.textContent,box.expected[1].list);a.equal(daily.textContent,box.daily);
  a.match(selection.textContent,/Выбран календарь «Юг»/);
 }
 return {prepare,blank,check,list,daily};
}

test('Контроль прежнего одиночного экрана: при review-required «Юг» различается по ящикам',async t=>{
 const {createSharedSession}=require(resolve('xpi/shared-session.js'));
 const {A,B,calls}=await viewBoxes(t),{root}=documentFixture(),trace=[];
 createSharedSession(root,[A.entry,B.entry]);
 for(const [i,box] of [A,B].entries()){
  root.children[0].edit(String(i));
  const single=singlePanel(root.children.slice(1));
  await click(await single.prepare());single.check(box);
  trace.push(...box.single);a.deepEqual(calls,trace);
 }
});

async function sharedView(t,boxes=viewBoxes){
 const {A,B,calls}=await boxes(t),{root,history}=documentFixture();
 const entries=[A.entry,B.entry],trace=[];
 const {createSharedView}=require(resolve('xpi/shared-comparison-screen.js'));
 a.equal(typeof createSharedView,'function','Нет экспорта createSharedView');
 const view=createSharedView(root,entries);
 function layout(value='',mode='single',order=entries){
  a.deepEqual(root.children.map(n=>n.tag),['select','select','div']);
  const [mail,switcher,host]=root.children;
  a.deepEqual([mail.attrs['aria-label'],switcher.attrs['aria-label']],['Почтовый ящик','Режим']);
  a.deepEqual(mail.children.map(n=>[n.tag,n.value,n.textContent]),[
   ['option','','Выберите ящик'],...order.map(({label},i)=>['option',String(i),label])]);
  a.deepEqual(switcher.children.map(n=>[n.tag,n.value]),[['option','single'],['option','compare']]);
  a.deepEqual([mail.value,switcher.value],[value,mode]);a.deepEqual(calls,trace);
  if(!value)a.equal(host.children.length,0);
  return host;
 }
 function fresh(value,mode){
  const host=layout(value,mode);
  if(mode==='single')singlePanel(host.children).blank();
  else{
   const p=panel(host);p.check();const {left,right,compare}=p.controls();
   a.deepEqual([left.value,right.value,compare.disabled],['','',true]);
  }
  return host;
 }
 layout();view.render();layout();audit(history);
 return {A,B,entries,root,history,view,calls,trace,layout,fresh};
}

async function delayedView(f,mode,during){
 const {A,root,calls,trace,history,fresh}=f;
 if(mode==='compare'){root.children[1].edit(mode);f.layout('',mode);}
 root.children[0].edit('0');
 const host=fresh('0',mode),single=mode==='single';
 const button=single?await singlePanel(host.children).prepare():(await panel(host).prepare()).compare;
 a.deepEqual(calls,single?A.pages.slice(0,1):A.pages);
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 Object.assign(A.state,{entered,gate});
 const job=click(button);
 try{
  a.equal(await Promise.race([entered.promise,job.then(()=>false)]),true);
  trace.push(...(single?A.single:A.full).slice(0,-2));a.deepEqual(calls,trace);
  audit(history);await during(host.tree().filter(n=>n.tag==='button'));
 }finally{gate.resolve();await job;}
 a.deepEqual(calls,trace);audit(history);
}

for(const mode of ['single','compare']){
 const next=mode==='single'?'compare':'single';
 test(`Общий экран: ${mode} → ${next} во время ${mode==='compare'?'второго ':''}CalendarView`,async t=>{
  const f=await sharedView(t),{root,view,fresh,history,calls,trace}=f;
  let old;
  await delayedView(f,mode,buttons=>{
   const nodes=root.children[2].children;
   old=buttons;root.children[1].edit(next);fresh('0',next);
   if(mode==='single')singlePanel(nodes).blank();
   else a.deepEqual([nodes[1].value,nodes[2].value],['','']);
  });
  for(const button of old)await button.fire();
  view.render();fresh('0',next);audit(history);
  root.children[1].edit(mode);fresh('0',mode);
  for(const button of old)await button.fire();
  fresh('0',mode);audit(history);a.deepEqual(calls,trace);
 });

 test(`Общий экран: ${mode}, отзыв до ответа CalendarView`,async t=>{
  const f=await sharedView(t);
  let old;
  await delayedView(f,mode,buttons=>{old=buttons;f.view.revoke();});
  for(const button of old)await button.fire();
  f.view.render();audit(f.history);a.deepEqual(f.calls,f.trace);
 });

 test(`Общий экран: ${mode}, равная копия элемента массива до ответа без render`,async t=>{
  const f=await sharedView(t);
  await delayedView(f,mode,()=>{f.entries[0]={...f.entries[0]};});
  f.view.render();audit(f.history);a.deepEqual(f.calls,f.trace);
 });
}

test('Общий экран: смена ящика сохраняет сравнение, смена режима стирает пару, затем rebind и отзыв',async t=>{
 const {A,B,root,view,history,trace,calls,layout,fresh}=await sharedView(t);
 root.children[0].edit('0');fresh('0','single');root.children[1].edit('compare');
 const old=[];
 for(const [i,box] of [A,B].entries()){
  if(i)root.children[0].edit('1');
  const p=panel(fresh(String(i),'compare')),buttons=await p.prepare();
  old.push(buttons.load,buttons.compare);a.deepEqual(calls,[...trace,...box.pages]);
  audit(history.splice(0));await click(buttons.compare);trace.push(...box.full);
  view.render();layout(String(i),'compare');p.check(box.expected);
  audit(history.splice(0),p.controls().results,box.expected,none);
  if(i===0)old.push(...p.controls().results);
 }
 const previous=panel(root.children[2]).controls();
 root.children[1].edit('single');
 for(const node of [...old,...previous.results])if(node.tag==='pre')a.equal(node.textContent,'');
 const host=fresh('1','single'),single=singlePanel(host.children);
 const south=await single.prepare();a.deepEqual(calls,[...trace,B.pages[0]]);audit(history.splice(0));
 await click(south);trace.push(...B.single);view.render();layout('1');single.check(B);
 for(const [tag,value,node] of history.splice(0))if(tag==='pre'&&value){
  a.ok(node===single.list||node===single.daily);a.equal(value,node.textContent);
 }
 const [mail,mode]=root.children,next=[B.entry,A.entry];
 old.push(...host.tree().filter(n=>n.tag==='button'));
 view.rebind(next);layout('','single',next);single.blank();
 mail.edit('0');mode.edit('compare');
 for(const node of old)if(node.tag==='button')await node.fire();
 layout('','single',next);audit(history.splice(0));
 const [current,switcher]=root.children;current.edit('0');
 const active=singlePanel(layout('0','single',next).children);
 await click(await active.prepare());trace.push(...B.single);active.check(B);a.deepEqual(calls,trace);
 const buttons=root.tree().filter(n=>n.tag==='button'),mark=history.length;
 view.revoke();active.blank();current.edit('1');switcher.edit('compare');
 for(const button of buttons)await button.fire();
 view.render();audit(history.slice(mark));a.deepEqual(calls,trace);
 a.equal(root.tree().some(n=>n.tag==='pre'&&n.textContent!==''),false);
});

// Сначала настоящая публикация всех трёх строк при независимом review-required.
async function beforeShift(t,back=false){
 const f=await sharedView(t,pair),{A,root,history,trace,calls}=f;
 root.children[1].edit('compare');root.children[0].edit('0');
 const p=panel(f.fresh('0','compare'));
 await p.prepare();a.deepEqual(calls,A.pages);
 const c=p.controls(),order=back?[1,0]:[0,1];
 if(back){c.left.edit('1');c.right.edit('0');}
 const reads=i=>A.full.slice(2+5*i,7+5*i);
 audit(history);await click(c.compare);
 trace.push(...A.pages,...order.flatMap(reads));a.deepEqual(calls,trace);
 const original=order.map(i=>A.expected[i]);
 p.check(original,A.joint);audit(history,c.results,original,A.joint);
 const [start,end,until]=back?['2026-03-29','2026-03-30',first]:['2026-04-02','2026-04-03','2026-04-04'];
 const intervals=[[utc(start,'22'),utc(end,'02')],[utc(end,'01'),utc(end,'03')]];
 A.state.items=intervals.map(interval=>[interval]);
 const rows=order.map(i=>({...A.expected[i],list:intervals[i].join(' — ')}));
 const joint=`${labelUTC}. Остальное неизвестно.\n${utc(end,'01')} — ${utc(end,'02')}`;
 const shifted=order.flatMap(reads).map(call=>call[1]==='calendarView'?
  [...call.slice(0,4),utc(start,'00'),utc(until,'00')]:call);
 function fields(){
  const {left,right,start:x,end:y}=p.controls();
  a.deepEqual([left.value,right.value,x.value,y.value],[...order.map(String),start,end]);
 }
 const buttons=[c.load,c.compare,c.previous,c.next];
 return {...f,p,fields,buttons,results:c.results,rows,joint,shifted,mark:history.length};
}

function noFree(entries){
 for(const [,value] of entries)a.doesNotMatch(value,/свобод|\bfree\b|доступность известна/iu);
}

for(const back of [false,true])test(`Общий экран: ${back?'предыдущий':'следующий'} период UTC без повторного каталога`,async t=>{
 const {p,fields,view,history,mark,rows,joint,results,trace,shifted,calls,buttons}=await beforeShift(t,back);
 const job=click(back?buttons[2]:buttons[3]);p.check();
 await job;trace.push(...shifted);fields();p.check(rows,joint);
 view.render();fields();p.check(rows,joint);a.deepEqual(calls,trace);
 audit(history.slice(mark),results,rows,joint);noFree(history);
 const revoked=history.length;view.revoke();
 for(const button of buttons)await click(button);
 view.render();audit(history.slice(revoked));a.deepEqual(calls,trace);
 a.deepEqual(results.map(n=>n.textContent),['','','','']);
});

for(const i of [0,1])test(`Общий экран: новый Read=false без замены привязки при сдвиге — ${choices[i].label}`,async t=>{
 const {A,p,fields,history,mark,view,trace,shifted,calls,buttons}=await beforeShift(t);
 A.state.denied='a-'+choices[i].key;
 const job=click(buttons[3]);p.check();await job;
 fields();p.check();view.render();p.check();
 a.deepEqual(calls,[...trace,...shifted.slice(0,5*i+2)]);
 audit(history.slice(mark));noFree(history);
});

for(const mail of [true,false])test(`Общий экран: смена ${mail?'ящика':'режима'} на втором CalendarView соседнего периода`,async t=>{
 const {A,root,view,fresh,trace,calls,p,fields,buttons,results,shifted,history,mark}=await beforeShift(t);
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 Object.assign(A.state,{entered,gate});
 const blank=()=>{
  if(mail)fresh('1','compare');else fresh('0','single');
  a.deepEqual(results.map(n=>n.textContent),['','','','']);
  audit(history.slice(mark));
 };
 const job=click(buttons[3]);
 try{
  p.check();a.equal(await Promise.race([entered.promise,job.then(()=>false)]),true);
  trace.push(...shifted.slice(0,-2));a.deepEqual(calls,trace);
  fields();p.check();view.render();p.check();audit(history.slice(mark));
  if(mail)root.children[0].edit('1');else root.children[1].edit('single');
  blank();
 }finally{gate.resolve();await job;}
 blank();view.render();blank();
 for(const button of buttons){await click(button);blank();}
 view.revoke();
 for(const button of buttons)await click(button);
 view.render();audit(history.slice(mark));noFree(history);a.deepEqual(calls,trace);
});

function search(node,value,event){
 node.value=value;return node.fire(event);
}
function visible(p,left,right,selected=['0','1']){
 const c=p.controls();
 for(const [i,node] of [c.left,c.right].entries()){
  a.deepEqual(node.children.map(n=>[n.tag,n.value,n.textContent]),[
   ['option','','Выберите календарь'],...[left,right][i].map(j=>['option',String(j),choices[j].label])]);
  a.equal(node.value,selected[i]);
 }
 a.deepEqual([c.start.value,c.end.value],[first,last]);
 for(const button of [c.compare,c.previous,c.next])a.equal(button.disabled,selected.includes(''));
}

async function publishedPair(t){
 const f=await sharedView(t,pair),{A,root,history,calls,trace}=f;
 root.children[1].edit('compare');root.children[0].edit('0');
 const p=panel(f.fresh('0','compare'));
 const {compare}=await p.prepare();a.deepEqual(calls,A.pages);audit(history);
 await click(compare);trace.push(...A.full);a.deepEqual(calls,trace);
 p.check(A.expected,A.joint);audit(history,p.controls().results,A.expected,A.joint);
 return {...f,p};
}

test('Фильтры: подстрока метки без учёта регистра и крайних пробелов сохраняет пару и все три результата',async t=>{
 const {A,p,history,calls,trace,view}=await publishedPair(t);
 const {filters:[left,right],results}=p.controls();
 function check(x,y){
  visible(p,x,y);p.check(A.expected,A.joint);a.deepEqual(calls,trace);
  audit(history,results,A.expected,A.joint);
 }
 await search(left,'  еВе  ','input');check([0],[0,1]);
 await search(right,' г ','change');check([0],[1]);
 view.render();check([0],[1]);
 await search(left,'   ','change');check([0,1],[1]);
 await search(right,'','input');check([0,1],[0,1]);
});

for(const i of [0,1]){
 test(`Фильтры: скрытие «${choices[i].label}» до ответа второго CalendarView необратимо сбрасывает только этот выбор`,async t=>{
  const f=await sharedView(t,pair),{root,view,history,calls,trace}=f;
  const selected=i?['0','']:['','1'];
  function check(indices){
   const p=panel(root.children[2]);
   visible(p,i?[0,1]:indices,i?indices:[0,1],selected);
   p.check();audit(history);a.deepEqual(calls,trace);
  }
  await delayedView(f,'compare',async()=>{
   const filter=panel(root.children[2]).controls().filters[i];
   await search(filter,choices[1-i].label,i?'input':'change');check([1-i]);
   // Ключ есть в каталоге, но не в метке.
   await search(filter,choices[i].key,i?'input':'change');check([]);
   await search(filter,'',i?'change':'input');check([0,1]);
  });
  check([0,1]);view.render();check([0,1]);
 });

 test(`Фильтры: отзыв Read у «${choices[i].label}» перед изменением противоположного фильтра`,async t=>{
  const {A,p,view,history,calls,trace}=await publishedPair(t);
  const {filters,results}=p.controls(),mark=history.length;
  A.deny(i);
  await search(filters[1-i],i?'ЕВ':'ю',i?'change':'input');
  p.check();await search(filters[1-i],'',i?'input':'change');p.check();view.render();p.check();
  a.deepEqual(results.map(n=>n.textContent),['','','','']);
  audit(history.slice(mark));a.deepEqual(calls,trace);
 });
}

for(const mail of [true,false])test(`Фильтры: после смены ${mail?'ящика':'режима'} старые обработчики не затрагивают новую пару`,async t=>{
 const {A,B,p,root,history,calls,trace,fresh,view}=await publishedPair(t);
 const old=p.controls(),box=mail?B:A;
 await search(old.filters[0],'ев','input');await search(old.filters[1],'Ю','change');
 visible(p,[0],[1]);p.check(A.expected,A.joint);audit(history,old.results,A.expected,A.joint);
 const mark=history.length;
 if(mail)root.children[0].edit('1');
 else{
  root.children[1].edit('single');fresh('0','single');
  root.children[1].edit('compare');
 }
 const current=panel(fresh(mail?'1':'0','compare'));
 a.deepEqual(current.controls().filters.map(n=>n.value),['','']);
 const {compare}=await current.prepare();audit(history.slice(mark));
 a.deepEqual(calls,[...trace,...box.pages]);
 await click(compare);trace.push(...box.full);
 const {results}=current.controls();
 function check(){
  visible(current,[0,1],[0,1]);current.check(box.expected,box.joint);
  a.deepEqual(old.results.map(n=>n.textContent),['','','','']);
  audit(history.slice(mark),results,box.expected,box.joint);a.deepEqual(calls,trace);
 }
 check();
 for(const filter of old.filters)for(const event of ['input','change']){
  const before=history.length;
  await search(filter,'нет совпадений',event);a.equal(history.length,before);check();
 }
 for(const button of [old.load,old.compare,old.previous,old.next]){await click(button);check();}
 view.render();check();
});

// Контроль не зависит от появления четвёртого pre: сначала сверяем старую пару и трассу.
async function originalPair(t){
 const f=await sharedView(t,pair),{A,root,trace,calls,history}=f;
 root.children[1].edit('compare');root.children[0].edit('0');
 const host=f.layout('0','compare');
 const [load,left,right,start,end,compare]=host.children;
 await click(load);a.deepEqual(calls,A.pages);
 left.edit('0');right.edit('1');start.edit(first);end.edit(last);audit(history);
 await click(compare);trace.push(...A.full);a.deepEqual(calls,trace);
 a.deepEqual(host.children.slice(7,10).map(n=>n.textContent),[...A.expected.map(text),A.joint]);
 return {...f,p:panel(host)};
}

test('Контроль review-required: общий экран публикует прежние три результата через полночь',async t=>{
 await originalPair(t);
});

async function dailyPair(t){
 const f=await originalPair(t),{A,p,history}=f;
 p.check(A.expected,A.joint);
 const {results,compare}=p.controls();
 audit(history,results,A.expected,A.joint);
 return {...f,results,compare,mark:history.length};
}

test('Совпадения по дням: объединённые интервалы равны фрагментам, касание не даёт строк',async t=>{
 const {A,B,p,compare,results,history,mark,trace,calls,view,root,fresh}=await dailyPair(t);
 const initial=results[3].textContent;
 A.state.items=[
  [[utc(first,'22'),utc(last,'02')],[utc(last,'04'),utc(last,'07')]],
  [['2026-03-31T23:45:00.123Z','2026-04-01T00:15:00.456Z'],[utc(last,'02'),utc(last,'03')],[utc(last,'05'),utc(last,'08')]]
 ];
 const job=click(compare);p.check();audit(history.slice(mark));await job;
 trace.push(...A.full.slice(2));a.deepEqual(calls,trace);
 p.check(A.expected,A.joint);view.render();p.check(A.expected,A.joint);
 a.equal(results[3].textContent,initial);audit(history.slice(mark),results,A.expected,A.joint);
 const switchAt=history.length;root.children[0].edit('1');
 const next=panel(fresh('1','compare')),buttons=await next.prepare();
 a.deepEqual(results.map(n=>n.textContent),['','','','']);audit(history.slice(switchAt));
 a.deepEqual(calls,[...trace,...B.pages]);await click(buttons.compare);trace.push(...B.full);
 next.check(B.expected,B.joint);view.render();next.check(B.expected,B.joint);
 audit(history.slice(switchAt),next.controls().results,B.expected,B.joint);a.deepEqual(calls,trace);
});

for(const i of [0,1]){
 test(`Совпадения по дням: отзыв «${choices[i].label}» и вложенный render в setter третьего pre`,async t=>{
  const {A,p,results,history,view,calls,trace}=await dailyPair(t);
  const node=results[2],d=Object.getOwnPropertyDescriptor(node,'textContent');
  let mark;
  Object.defineProperty(node,'textContent',{...d,set(value){
   d.set.call(this,value);
   if(mark===undefined&&value===A.joint){
    mark=history.length;A.deny(i);view.render();p.check();
   }
  }});
  view.render();a.ok(mark,'Третий результат не записан');p.check();view.render();p.check();
  audit(history.slice(0,mark),results,A.expected,A.joint);audit(history.slice(mark));
  a.deepEqual(results.map(n=>n.textContent),['','','','']);a.deepEqual(calls,trace);
 });

 test(`Совпадения по дням: повторная сверка «${choices[i].label}» возвращает Read=false`,async t=>{
  const {A,p,compare,results,history,mark,view,calls,trace}=await dailyPair(t);
  A.state.denied='a-'+choices[i].key;
  const job=click(compare);p.check();await job;p.check();view.render();p.check();
  a.deepEqual(results.map(n=>n.textContent),['','','','']);audit(history.slice(mark));
  a.deepEqual(calls,[...trace,...A.full.slice(2,4+5*i)]);
 });
}

for(const mail of [true,false])test(`Совпадения по дням: смена ${mail?'ящика':'режима'} до позднего ответа при повторе`,async t=>{
 const {A,p,root,view,compare,results,history,mark,trace,calls,fresh}=await dailyPair(t);
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 Object.assign(A.state,{entered,gate});
 function blank(){
  if(mail)fresh('1','compare');else fresh('0','single');
  a.deepEqual(results.map(n=>n.textContent),['','','','']);audit(history.slice(mark));
 }
 const job=click(compare);
 try{
  a.equal(await Promise.race([entered.promise,job.then(()=>false)]),true);
  trace.push(...A.full.slice(2,-2));a.deepEqual(calls,trace);p.check();audit(history.slice(mark));
  if(mail)root.children[0].edit('1');else root.children[1].edit('single');
  blank();
 }finally{gate.resolve();await job;}
 blank();await click(compare);view.render();blank();a.deepEqual(calls,trace);
});

function intervalControls(host){
 const tail=host.children.slice(15);
 a.deepEqual(tail.map(n=>n.tag),['input','input','div'],'После четвёртого pre нужны два поля интервала и результат');
 const [start,end,result]=tail;
 a.deepEqual([start,end].map(n=>[n.type,String(n.step??n.attrs.step),n.attrs['aria-label']]),[
  ['datetime-local','60','Начало интервала (UTC)'],['datetime-local','60','Конец интервала (UTC)']]);
 a.equal(result.attrs.role,'status');
 return {start,end,result};
}
const invalidInterval='Укажите интервал внутри периода (UTC).';
const onlyLeft='Левый: конфликт. Правый: совпадений нет. Доступность неизвестна.';
const onlyRight='Левый: совпадений нет. Правый: конфликт. Доступность неизвестна.';
const bothBusy='Левый: конфликт. Правый: конфликт. Доступность неизвестна.';
const neitherBusy='Левый: совпадений нет. Правый: совпадений нет. Доступность неизвестна.';

function intervalProbe(f){
 const {history,calls,trace,root}=f;
 const {start,end,result}=intervalControls(root.children[2]);
 function check(expected,mark){
  a.equal(result.textContent,expected);
  for(const [,value,node] of history.slice(mark))if(node===result&&value!=='')a.equal(value,expected);
  a.deepEqual(calls,trace);
 }
 async function edit(node,value,event,expected){
  const mark=history.length;
  await search(node,value,event);check(expected,mark);
 }
 a.deepEqual([start.value,end.value],['','']);check('',0);
 return {start,end,result,edit,check};
}

test('Интервал UTC: без пары нет даже предупреждения, после публикации строгие минуты и границы периода',async t=>{
 const f=await sharedView(t,pair),{A,root,history,trace,calls}=f;
 root.children[1].edit('compare');root.children[0].edit('0');
 const p=panel(f.fresh('0','compare')),{compare}=await p.prepare();
 trace.push(...A.pages);a.deepEqual(calls,trace);
 const {start,end,edit,check}=intervalProbe(f);
 await edit(start,'2026-03-31T00:00','input','');await edit(end,'2026-04-02T00:00','change','');
 await edit(start,'','change','');await edit(end,'','input','');audit(history);
 await click(compare);trace.push(...A.full.slice(2));p.check(A.expected,A.joint);check('',0);
 await edit(end,'2026-04-02T00:00','input',invalidInterval);
 await edit(start,'2026-03-31T00:00','change',bothBusy);
 await edit(end,'2026-04-02T00:01','change',invalidInterval);
 await edit(end,'2026-04-01T12:00','input',bothBusy);
 for(const value of ['2026-03-30T23:59','2026-04-01T12:00','2026-04-01T12:01','2026-03-32T01:00',
  '2026-03-31T24:00','2026-04-01T00:60','2026-04-01T1:00','2026-04-01 01:00','2026-04-01T01:00:00',
  '2026-04-01T01:00Z','2026-04-01T01:00+00:00',' 2026-04-01T01:00']){
  await edit(start,value,'input',invalidInterval);
 }
 await edit(start,'2026-04-01T09:00','change',neitherBusy);
 await edit(end,'2026-04-01T10:00:00','change',invalidInterval);
 await edit(end,'','input',invalidInterval);await edit(start,'','change','');
 p.check(A.expected,A.joint);audit(history,p.controls().results,A.expected,A.joint);noFree(history);
});

test('Интервал UTC: независимые конфликты по объединениям, касание с обеих сторон и переход через полночь',async t=>{
 const f=await dailyPair(t),{A,p,results,history}=f;
 const {start,end,edit}=intervalProbe(f);
 await edit(start,'2026-04-01T03:00','input',invalidInterval);
 await edit(end,'2026-04-01T04:00','change',neitherBusy);
 await edit(start,'2026-04-01T02:00','change',onlyRight);
 await edit(end,'2026-04-01T04:01','input',bothBusy);
 await edit(start,'2026-04-01T03:00','input',onlyLeft);
 await edit(end,'2026-04-01T05:01','change',bothBusy);
 await edit(start,'2026-04-01T07:00','change',invalidInterval);
 await edit(end,'2026-04-01T08:00','input',onlyRight);
 await edit(start,'2026-03-31T23:44','input',bothBusy);
 await edit(end,'2026-03-31T23:45','change',onlyLeft);
 await edit(end,'2026-04-01T00:01','input',bothBusy);
 p.check(A.expected,A.joint);audit(history,results,A.expected,A.joint);noFree(history);
});

test('Интервал UTC: одна миллисекунда пересечения у каждой границы, без общей занятости',async t=>{
 const items=[[[utc(first,'08'),'2026-03-31T09:00:00.001Z']],[['2026-03-31T09:59:59.999Z',utc(first,'11')]]];
 const f=await sharedView(t,async t=>{
  const boxes=await fixture(t,{items,lists:items.map(([span])=>span.join(' — '))});
  boxes.A.entry.label='Ящик А';boxes.B.entry.label='Ящик Б';
  return boxes;
 });
 const {root,A,calls,trace}=f;
 root.children[1].edit('compare');root.children[0].edit('0');
 const p=panel(f.fresh('0','compare')),{compare}=await p.prepare();a.deepEqual(calls,A.pages);
 await click(compare);trace.push(...A.full);p.check(A.expected,none);
 const {start,end,edit}=intervalProbe(f);
 await edit(start,'2026-03-31T09:00','change',invalidInterval);
 await edit(end,'2026-03-31T09:59','input',onlyLeft);
 await edit(end,'2026-03-31T10:00','change',bothBusy);
 await edit(start,'2026-03-31T09:01','input',onlyRight);
 audit(f.history,p.controls().results,A.expected,none);
});

async function activeInterval(t){
 const f=await dailyPair(t),probe=intervalProbe(f);
 await probe.edit(probe.start,'2026-04-01T04:00','input',invalidInterval);
 await probe.edit(probe.end,'2026-04-01T05:00','change',onlyLeft);
 const mark=f.history.length;
 function blank(since=mark){
  probe.check('',since);audit(f.history.slice(since));
  a.deepEqual(f.results.map(n=>n.textContent),['','','','']);
 }
 return {...f,probe,blank,mark};
}

for(const i of [0,1]){
 test(`Интервал UTC: отзыв «${choices[i].label}» во вложенном render из setter четвёртого pre`,async t=>{
  const {A,view,p,results,history,blank}=await activeInterval(t);
  const node=results[3],d=Object.getOwnPropertyDescriptor(node,'textContent');let revoked;
  Object.defineProperty(node,'textContent',{...d,set(value){
   d.set.call(this,value);
   if(revoked===undefined&&value===midnightDays){
    revoked=history.length;A.deny(i);view.render();blank(revoked);
   }
  }});
  view.render();a.ok(revoked,'Не записано совпадение по дням');p.check();blank(revoked);
  view.render();blank(revoked);audit(history.slice(0,revoked),results,A.expected,A.joint);
 });

 test(`Интервал UTC: новый Read=false у «${choices[i].label}» при повторной сверке без смены привязки`,async t=>{
  const {A,p,compare,view,probe,blank,trace}=await activeInterval(t);
  A.state.denied='a-'+choices[i].key;
  const job=click(compare);p.check();a.equal(probe.result.textContent,'');await job;
  trace.push(...A.full.slice(2,4+5*i));blank();
  await probe.edit(probe.start,'2026-04-01T02:00','change','');
  await probe.edit(probe.end,'2026-04-01T03:00','input','');view.render();p.check();blank();
 });
}

test('Интервал UTC: смена режима при повторе, поздний ответ и старый ввод не затрагивают новую пару',async t=>{
 const f=await activeInterval(t),{A,root,view,history,probe,blank,trace,calls,fresh}=f;
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 Object.assign(A.state,{entered,gate});
 const job=click(f.compare);
 try{
  a.equal(await Promise.race([entered.promise,job.then(()=>false)]),true);
  trace.push(...A.full.slice(2,-2));blank();
  await probe.edit(probe.end,'2026-04-01T06:00','input','');blank();
  root.children[1].edit('single');fresh('0','single');blank();
 }finally{gate.resolve();await job;}
 view.render();fresh('0','single');blank();
 root.children[1].edit('compare');const p=panel(fresh('0','compare'));
 const {compare}=await p.prepare();a.deepEqual(calls,[...trace,...A.pages]);
 await click(compare);trace.push(...A.full);p.check(A.expected,A.joint);
 const current=intervalProbe(f);
 await current.edit(current.start,'2026-04-01T02:00','change',invalidInterval);
 await current.edit(current.end,'2026-04-01T03:00','input',onlyRight);
 for(const node of [probe.start,probe.end])for(const event of ['input','change']){
  const mark=history.length;
  await search(node,'2026-04-01T00:01',event);a.equal(history.length,mark);
  current.check(onlyRight,mark);a.equal(probe.result.textContent,'');p.check(A.expected,A.joint);
 }
 noFree(history);a.deepEqual(calls,trace);
});
