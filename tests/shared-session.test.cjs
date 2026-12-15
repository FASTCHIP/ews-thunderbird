'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSession}=require(resolve('xpi/shared-session.js'));

const day='2026-03-01',utc=h=>`${day}T${h}:00:00.000Z`;
const from=utc('00'),to='2026-03-02T00:00:00.000Z';
function freeze(value){
 if(value&&typeof value==='object'){
  for(const child of Object.values(value))freeze(child);
  Object.freeze(value);
 }
 return value;
}
function fixture(){
 const history=[],calls=[],forbidden=[];
 function element(tag){
  const events=new Map();let text='';
  return {tag,ownerDocument:{createElement:element},children:[],value:'',
   attrs:{},replaceChildren(...nodes){this.children=nodes;},setAttribute(k,v){this.attrs[k]=v;history.push([k,v]);},
   addEventListener(k,f){events.set(k,f);},fire(k='click'){return events.get(k)();},
   set textContent(v){text=v;history.push(v);},get textContent(){return text;},
   set innerHTML(v){forbidden.push(v);}};
 }
 const traps=Object.fromEntries(['create','update','delete','write','send','sendOnBehalf','delegate','evidence'].map(
  name=>[name,()=>forbidden.push(name)]));
 function box(label,readerSmtp,Start,End){
  const binding={readerSmtp,gen:3},scope={...binding},state={read:'true',checks:0};
  const rows=['Первый','Второй'].map((name,i)=>({key:`private-key${i}`,label:name,
   ownerSmtp:`owner${i}@local.invalid`,FolderId:`private-folder${i}`}));
  const handles=new Map(rows.map(({key,ownerSmtp,FolderId})=>[key,{...scope,ownerSmtp,FolderId}]));
  const first=handles.get(rows[0].key),selected=handles.get(rows[1].key),{FolderId}=selected;
  const success={ResponseClass:'Success',ResponseCode:'NoError'};
  const catalogDriver={...traps,binding(){state.checks++;state.onCheck?.();return scope;},page(...args){
   calls.push([label,'page',...args]);const offset=args[1];
   const reply={...scope,offset,complete:offset===1,rows:[rows[offset]]};
   return state.pageGate?state.pageGate.promise.then(()=>reply):reply;
  }};
  const readDriver={...traps,binding(key){state.checks++;return handles.get(key);},
   identity(...args){
    calls.push([label,'identity',...args]);
    const {ownerSmtp,FolderId}=args[0];
    return state.badIdentity||freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
   },
   folder(...args){
    calls.push([label,'folder',...args]);
    const {FolderId}=args[0];
    const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',state.read]]};
    return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
   },
   calendarView(...args){
    calls.push([label,'calendarView',...args]);
    const {FolderId}=args[0];
    const window=state.window||{Start,End,from,to};
    const Items=state.empty?[]:(state.intervals||[[window.Start,window.End]]).map(([Start,End],i)=>({CalendarItem:{
     ItemId:{Id:i?`private-item${i}`:'private-item'},ParentFolderId:{Id:FolderId},Start,End,
     IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}));
    const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
    const reply=freeze({...scope,folderId:FolderId,from:window.from,to:window.to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
    if(!state.gate)return reply;
    state.entered.resolve(true);return state.gate.promise.then(()=>reply);
   }};
  const proof=[[label,'identity',selected],[label,'folder',selected]];
  const pages=[0,1].map(offset=>[label,'page',scope,offset]);
  const read=[...proof,[label,'calendarView',selected,FolderId,from,to],...proof];
  return {entry:{label,binding,catalogDriver,readDriver},state,first,selected,pages,read,interval:`${Start} — ${End}`};
 }
 const root=element(),A=box('А','a@local.invalid',utc('09'),utc('10')),B=box('Б','b@local.invalid',utc('15'),utc('16'));
 const session=createSharedSession(root,[A.entry,B.entry]);
 function choose(index){
  const [mail,first,last,load,buttons,status,list]=root.children;
  mail.value=String(index);mail.fire('change');first.value=last.value=day;first.fire('input');
  return {load,buttons,status,list};
 }
 function trace(expected){
  a.deepEqual(calls.splice(0),expected);a.deepEqual(forbidden,[]);
  a.doesNotMatch(JSON.stringify([history,root]),/private-|@local|делегир|свободно|review-required/i);
 }
 async function open(box,index){
  const ui=choose(index);await ui.load.fire();trace(box.pages);
  a.deepEqual(ui.buttons.children.map(n=>n.textContent),['Первый','Второй']);
  return {...ui,second:ui.buttons.children[1]};
 }
 return {root,session,A,B,choose,open,trace,history};
}

function search(root){
 const field=root.children[10];
 a.equal(field?.tag,'input');a.equal(field.type,'search');
 a.equal(field.attrs['aria-label'],'Фильтр календарей');
 return value=>{field.value=value;field.fire('input');};
}
function unselected(root){
 const [,,,,,status,list,actions,line,daily]=root.children;
 a.deepEqual([status.textContent,list.textContent,actions.children,line.textContent,daily.textContent],['Нет данных','',[],'','']);
}

test('Фильтр по меткам каталога сохраняет порядок, выбор и обе выдачи, но не скрытые кнопки',async()=>{
 const {root,A,B,open,trace,session}=fixture(),ui=await open(A,0),filter=search(root);
 const labels=()=>ui.buttons.children.map(n=>n.textContent),first=ui.buttons.children[0];
 first.textContent='Подмена';filter('  тОр  ');a.deepEqual(labels(),['Второй']);trace([]);
 await ui.buttons.children[0].fire();trace(A.read);
 const actions=navigation(root),shown=()=>[ui.status,ui.list,root.children[8],root.children[9]].map(n=>n.textContent);
 const before=shown();a.ok(before.every(Boolean));
 filter(' Й ');a.deepEqual(labels(),['Первый','Второй']);a.deepEqual(shown(),before);
 await first.fire();trace([]);a.deepEqual(shown(),before);
 filter('private-key');a.deepEqual(labels(),[]);unselected(root);
 filter('  ');session.render();a.deepEqual(labels(),['Первый','Второй']);unselected(root);
 for(const stale of [ui.second,...actions])await stale.fire();trace([]);unselected(root);
 filter('вт');await ui.buttons.children[0].fire();trace(A.read);
 const next=windowRead(A,'2026-03-02','2026-03-03');
 await navigation(root)[2].fire();trace(next);a.deepEqual(labels(),['Второй']);
 await open(B,1);a.equal(root.children[10].value,'');
 filter('пер');const old=root.children[10];session.revoke();trace([]);
 a.equal(old.value,'');a.equal(root.children[10].value,'');
});

test('Скрытие во вложенном render прекращает чтение до повторной проверки даже после очистки',async()=>{
 const {root,A,open,trace,session,history}=fixture(),ui=await open(A,0),filter=search(root);
 A.state.entered=Promise.withResolvers();A.state.gate=Promise.withResolvers();
 const pending=ui.second.fire();a.equal(await Promise.race([pending,A.state.entered.promise]),true);
 trace(A.read.slice(0,3));history.length=0;
 let nested;
 A.state.onCheck=()=>{delete A.state.onCheck;filter('пер');nested=ui.buttons.children.map(n=>n.textContent);};
 session.render();a.deepEqual(nested,['Первый']);unselected(root);
 filter('');await ui.second.fire();A.state.gate.resolve();await pending;session.render();trace([]);
 unselected(root);a.doesNotMatch(JSON.stringify(history),/09:00:00|Показана занятость/);
});

test('Вложенная очистка фильтра не возвращает права старой кнопке',async()=>{
 const {root,A,open,trace}=fixture(),ui=await open(A,0),filter=search(root);
 await ui.second.fire();trace(A.read);
 A.state.onCheck=()=>{delete A.state.onCheck;filter('');};
 filter('пер');unselected(root);
 await ui.second.fire();trace([]);unselected(root);
 await ui.buttons.children[1].fire();trace(A.read);
});

function refresh(root){
 const node=root.children[7]?.children[0];
 a.equal(node?.textContent,'Обновить период');a.equal(node.type,'button');return node;
}
function navigation(root){
 const actions=root.children[7].children;
 a.equal(actions[0],refresh(root));
 a.deepEqual(actions.slice(1).map(n=>[n.textContent,n.type]),[
  ['Предыдущий период','button'],['Следующий период','button']]);
 return actions;
}
function windowRead(box,start,exclusive){
 const from=start+'T00:00:00.000Z',to=exclusive+'T00:00:00.000Z';
 box.state.window={from,to,Start:start+'T09:00:00.000Z',End:start+'T10:00:00.000Z'};
 const proof=box.read.slice(0,2);
 return [...proof,[box.entry.label,'calendarView',box.selected,box.selected.FolderId,from,to],...proof];
}

test('Занятость по дням UTC: границы окна, 29 февраля, полночь и миллисекунды',async()=>{
 const {root,A,open,trace,session}=fixture(),ui=await open(A,0);
 const [,first,last,,,,,,,daily]=root.children;
 first.value='2024-02-28';last.value='2024-03-03';last.fire('input');
 const expected=windowRead(A,first.value,'2024-03-04');
 A.state.intervals=[
  ['2024-03-03T23:59:59.999Z','2024-03-05T12:00:00.000Z'],
  ['2024-02-28T23:59:59.987Z','2024-03-01T00:00:00.001Z'],
  ['2024-02-27T18:00:00.000Z','2024-02-28T01:02:03.004Z'],
  ['2024-03-01T08:00:00.000Z','2024-03-02T00:00:00.000Z']
 ];
 await ui.buttons.children[1].fire();trace(expected);
 a.equal(ui.list.textContent,[
  '2024-02-28T00:00:00.000Z — 2024-02-28T01:02:03.004Z',
  '2024-02-28T23:59:59.987Z — 2024-03-01T00:00:00.001Z',
  '2024-03-01T08:00:00.000Z — 2024-03-02T00:00:00.000Z',
  '2024-03-03T23:59:59.999Z — 2024-03-04T00:00:00.000Z'
 ].join('\n'));
 a.equal(daily?.tag,'pre');a.equal(daily.attrs['aria-label'],'Интервалы по дням (UTC)');
 a.equal(daily.textContent,[
  '2024-02-28 00:00:00.000 — 01:02:03.004',
  '2024-02-28 23:59:59.987 — 24:00:00.000',
  '2024-02-29 00:00:00.000 — 24:00:00.000',
  '2024-03-01 00:00:00.000 — 00:00:00.001',
  '2024-03-01 08:00:00.000 — 24:00:00.000',
  '2024-03-03 23:59:59.999 — 24:00:00.000'
 ].join('\n'));
 A.state.empty=true;await refresh(root).fire();session.render();trace(expected);
 a.equal(daily.textContent,'');a.equal(ui.list.textContent,'');
});

test('Оба списка очищаются до проверки, при смене периода и отзыве во вложенном render',async()=>{
 const {root,A,open,trace,session,history}=fixture(),ui=await open(A,0),daily=root.children[9];
 const lists=()=>[ui.list.textContent,daily?.textContent];
 await ui.second.fire();trace(A.read);
 a.deepEqual(lists(),[A.interval,'2026-03-01 09:00:00.000 — 10:00:00.000']);
 let seen;history.length=0;
 A.state.onCheck=()=>{delete A.state.onCheck;session.render();seen=lists();};
 A.state.read='false';const pending=refresh(root).fire();a.deepEqual(lists(),['','']);
 await pending;trace(A.read.slice(0,2));a.deepEqual(seen,['','']);a.deepEqual(lists(),['','']);
 a.doesNotMatch(JSON.stringify(history),/09:00:00/);
 A.state.read='true';await refresh(root).fire();trace(A.read);a.ok(daily.textContent);
 const later=changePeriod(root,A);a.deepEqual(lists(),['','']);
 await refresh(root).fire();trace(later);a.ok(daily.textContent);history.length=0;
 A.state.onCheck=()=>{delete A.state.onCheck;session.revoke();};
 session.render();trace([]);a.deepEqual(lists(),['','']);a.equal(root.children[9].textContent,'');
 a.doesNotMatch(JSON.stringify(history),/11:00:00/);
});

test('Переход через 29 февраля и обратно сохраняет календарь и проверяет каждое чтение',async()=>{
 const {root,A,open,trace,session}=fixture(),ui=await open(A,0);
 const [,first,last,,,,,actions,line]=root.children;
 a.deepEqual(actions.children,[]);
 await ui.second.fire();trace(A.read);
 first.value='2024-02-26';last.value='2024-02-28';last.fire('input');
 const initial=windowRead(A,'2024-02-26','2024-02-29');
 A.state.empty=true;await refresh(root).fire();trace(initial);
 a.equal(ui.status.textContent,'За период событий не получено. Доступность неизвестна.');
 const old=navigation(root),next=windowRead(A,'2024-02-29','2024-03-03');
 A.state.empty=false;
 A.state.onCheck=()=>{delete A.state.onCheck;a.equal(ui.status.textContent,'Нет данных');};
 const forward=old[2].fire();
 a.deepEqual([first.value,last.value],['2024-02-29','2024-03-02']);
 a.equal(line.textContent,'Выбран календарь «Второй». Период (UTC): 2024-02-29 — 2024-03-02 включительно. Нет данных.');
 await forward;trace(next);a.match(ui.list.textContent,/2024-02-29T09:/);
 for(const button of old)await button.fire();trace([]);
 windowRead(A,'2024-02-26','2024-02-29');
 const back=navigation(root)[1].fire();a.equal(ui.list.textContent,'');
 a.deepEqual([first.value,last.value],['2024-02-26','2024-02-28']);
 await back;trace(initial);a.match(ui.list.textContent,/2024-02-26T09:/);
 const stale=navigation(root)[2];last.value='2024-02-27';await stale.fire();trace([]);
 a.deepEqual([first.value,last.value],['2024-02-26','2024-02-27']);a.equal(ui.list.textContent,'');
 const revoked=navigation(root)[1];session.revoke();await revoked.fire();trace([]);
});

test('Границы годов и 31 день: недопустимый переход не меняет даты и не читает',async()=>{
 const {root,A,open,trace}=fixture(),ui=await open(A,0);
 await ui.second.fire();trace(A.read);
 const [,first,last]=root.children;
 for(const [start,end,index] of [['0001-01-01','0001-01-01',1],['9999-12-30','9999-12-30',2],['9999-12-01','9999-12-30',2]]){
  first.value=start;last.value=end;last.fire('change');
  await navigation(root)[index].fire();trace([]);a.deepEqual([first.value,last.value],[start,end]);
 }
 first.value='2024-01-01';last.value='2024-01-31';first.fire('input');
 const expected=windowRead(A,'2024-02-01','2024-03-03');
 await navigation(root)[2].fire();trace(expected);a.deepEqual([first.value,last.value],['2024-02-01','2024-03-02']);
});

test('Ответ с соседнего периода не публикуется после возврата и смены выбора',async()=>{
 const {root,A,B,open,trace,history,session}=fixture(),ui=await open(A,0);
 await ui.second.fire();trace(A.read);
 const expected=windowRead(A,'2026-03-02','2026-03-03');
 const gate=A.state.gate=Promise.withResolvers();A.state.entered=Promise.withResolvers();history.length=0;
 const pending=navigation(root)[2].fire();a.equal(await Promise.race([pending,A.state.entered.promise]),true);
 trace(expected.slice(0,3));delete A.state.gate;delete A.state.window;
 await navigation(root)[1].fire();trace(A.read);
 gate.resolve();await pending;session.render();trace([]);a.equal(ui.list.textContent,A.interval);
 a.doesNotMatch(JSON.stringify(history),/2026-03-02T09:/);
 const old=navigation(root)[2];const other=await open(B,1);await other.second.fire();trace(B.read);
 await old.fire();trace([]);a.equal(other.list.textContent,B.interval);
});

function changePeriod(root,box){
 const [,first,last]=root.children;
 box.state.window={from:to,to:'2026-03-05T00:00:00.000Z',Start:'2026-03-03T11:00:00.000Z',End:'2026-03-03T12:00:00.000Z'};
 last.value='2026-03-04';last.fire('change');first.value='2026-03-02';first.fire('input');
 const proof=box.read.slice(0,2);
 return [...proof,[box.entry.label,'calendarView',box.selected,box.selected.FolderId,to,'2026-03-05T00:00:00.000Z'],...proof];
}

test('Строка выбора отличает период от показанной занятости двух календарей',async()=>{
 const {root,A,open,trace,session,history}=fixture(),ui=await open(A,0);
 const line=root.children[8],first=ui.buttons.children[0];
 a.equal(line?.attrs.role,'status');a.equal(line.textContent,'');
 const proof=[['А','identity',A.first],['А','folder',A.first]];
 first.textContent='Подмена';await first.fire();
 trace([...proof,['А','calendarView',A.first,A.first.FolderId,from,to],...proof]);
 a.equal(line.textContent,`Выбран календарь «Первый». Период (UTC): ${day} — ${day} включительно. Показана занятость.`);
 a.ok(!line.hidden);a.equal(ui.list.textContent,A.interval);
 history.length=0;A.state.onCheck=()=>{delete A.state.onCheck;session.render();};
 const job=ui.second.fire();a.equal(ui.list.textContent,'');
 a.doesNotMatch(JSON.stringify(history),/T09:|Показана занятость/);
 await job;trace(A.read);a.match(line.textContent,/«Второй».*Показана занятость/);
 const later=changePeriod(root,A);session.render();trace([]);
 const period='Выбран календарь «Второй». Период (UTC): 2026-03-02 — 2026-03-04 включительно. ';
 a.equal(line.textContent,period+'Нет данных.');a.equal(ui.list.textContent,'');
 await refresh(root).fire();trace(later);a.equal(line.textContent,period+'Показана занятость.');
 A.state.empty=true;await refresh(root).fire();trace(later);
 const empty='За период событий не получено. Доступность неизвестна.';
 a.equal(ui.status.textContent,empty);a.equal(ui.list.textContent,'');
 a.equal(line.textContent,period.trimEnd());
 A.state.read='false';const retry=refresh(root).fire();
 a.equal(ui.status.textContent,'Нет данных');await retry;trace(later.slice(0,2));
 a.equal(ui.status.textContent,'Нет данных');
 a.equal(line.textContent,period+'Нет данных.');
});

test('Пустой CalendarView не переживает отказ повторной проверки, смену периода или отзыв',async()=>{
 const {root,A,open,trace,session}=fixture(),ui=await open(A,0);
 A.state.empty=true;
 for(const identity of [true,false]){
  A.state.entered=Promise.withResolvers();A.state.gate=Promise.withResolvers();
  const pending=ui.second.fire();a.equal(await Promise.race([pending,A.state.entered.promise]),true);
  trace(A.read.slice(0,3));
  if(identity)A.state.badIdentity=freeze({...A.entry.binding,status:'Success',identity:{ownerSmtp:A.selected.ownerSmtp,FolderId:A.first.FolderId}});
  else A.state.read='false';
  A.state.gate.resolve();await pending;trace(A.read.slice(3,identity?4:5));
  a.equal(ui.status.textContent,'Нет данных');a.equal(ui.list.textContent,'');
  delete A.state.badIdentity;A.state.read='true';
 }
 const empty='За период событий не получено. Доступность неизвестна.';
 await ui.second.fire();trace(A.read);session.render();a.equal(ui.status.textContent,empty);
 const later=changePeriod(root,A);a.equal(ui.status.textContent,'Нет данных');
 await refresh(root).fire();trace(later);a.equal(ui.status.textContent,empty);
 session.revoke();trace([]);a.equal(ui.status.textContent,'Нет данных');a.equal(root.children[8].textContent,'');
});

test('Неверные даты, потеря билета и отзыв во вложенной проверке очищают строку',async()=>{
 const {root,A,open,trace,session}=fixture(),ui=await open(A,0),line=root.children[8];
 await ui.second.fire();trace(A.read);
 for(const value of ['','2026-02-28','2026-03-32','2026-04-01','2026-04-31']){
  root.children[2].value=value;root.children[2].fire('input');
  a.equal(line.textContent,'');a.equal(ui.list.textContent,'');trace([]);
 }
 root.children[2].value=day;session.render();await refresh(root).fire();trace(A.read);
 a.match(line.textContent,/Второй/);
 let nested;
 A.state.onCheck=()=>{
  delete A.state.onCheck;session.render();nested=[line.textContent,ui.list.textContent];
  A.entry.binding={...A.entry.binding};
 };
 session.render();trace([]);a.deepEqual(nested,['','']);a.equal(line.textContent,'');a.equal(ui.list.textContent,'');
 session.rebind([A.entry]);const fresh=await open(A,0),current=root.children[8];
 await fresh.second.fire();trace(A.read);a.match(current.textContent,/Второй/);
 A.state.onCheck=()=>{delete A.state.onCheck;session.revoke();};
 session.render();trace([]);a.equal(current.textContent,'');a.equal(root.children[8].textContent,'');
});

test('Обновить период: А → Б → А без перестановки, прежние ключи не дают выбора',async()=>{
 const {root,session,A,B,open,trace,history}=fixture(),old=await open(A,0);
 await old.second.fire();trace(A.read);a.equal(old.list.textContent,A.interval);
 const previous=refresh(root),later=changePeriod(root,A);
 a.equal(old.list.textContent,'');trace([]);
 await previous.fire();await old.second.fire();trace([]);
 const update=refresh(root);await update.fire();trace(later);
 const {Start,End}=A.state.window;a.equal(old.list.textContent,`${Start} — ${End}`);
 history.length=0;A.state.gate=Promise.withResolvers();A.state.entered=Promise.withResolvers();
 const pending=refresh(root).fire();a.equal(await Promise.race([pending,A.state.entered.promise]),true);
 trace(later.slice(0,3));a.equal(old.list.textContent,'');
 const b=await open(B,1);a.deepEqual(root.children[7].children,[]);
 a.equal(root.children[8].textContent,'');
 await b.second.fire();trace(B.read);a.equal(b.list.textContent,B.interval);
 const other=refresh(root);await other.fire();trace(B.read);
 const gate=A.state.gate;delete A.state.window;delete A.state.gate;
 const fresh=await open(A,0);a.deepEqual(root.children[7].children,[]);
 await fresh.second.fire();trace(A.read);a.equal(fresh.list.textContent,A.interval);
 const checks=[A.state.checks,B.state.checks];await other.fire();await update.fire();trace([]);
 a.deepEqual([A.state.checks,B.state.checks],checks);
 gate.resolve();await pending;session.render();trace([]);a.equal(fresh.list.textContent,A.interval);
 a.match(root.children[8].textContent,/Второй.*2026-03-01 — 2026-03-01.*Показана занятость/);
 const stale=refresh(root);await fresh.load.fire();trace(A.pages);
 a.deepEqual(root.children[7].children,[]);await stale.fire();trace([]);
 await fresh.buttons.children[1].fire();trace(A.read);
 const revoked=refresh(root);session.revoke();await revoked.fire();trace([]);
 a.equal(fresh.list.textContent,'');a.doesNotMatch(JSON.stringify(history),/T11:|T12:/);
});

test('обновление очищает экран до проверки и не публикует при отзыве Read',async()=>{
 const {root,A,open,trace,history}=fixture(),ui=await open(A,0);
 await ui.second.fire();trace(A.read);a.equal(ui.list.textContent,A.interval);
 let seen;A.state.onCheck=()=>{seen=ui.list.textContent;delete A.state.onCheck;};
 history.length=0;A.state.read='false';await refresh(root).fire();trace(A.read.slice(0,2));
 a.equal(seen,'');a.equal(ui.list.textContent,'');a.equal(ui.status.textContent,'Нет данных');
 A.state.read='true';A.state.gate=Promise.withResolvers();A.state.entered=Promise.withResolvers();
 const pending=refresh(root).fire();a.equal(await Promise.race([pending,A.state.entered.promise]),true);
 trace(A.read.slice(0,3));A.state.read='false';A.state.gate.resolve();await pending;trace(A.read.slice(3));
 a.equal(ui.list.textContent,'');a.doesNotMatch(JSON.stringify(history),/T09:|T10:/);
});

test('смена дат во время обновления отменяет ответ; новая identity обязательна и после чтения',async()=>{
 const {root,session,A,open,trace,history}=fixture(),ui=await open(A,0);
 await ui.second.fire();trace(A.read);history.length=0;
 async function start(){
  A.state.gate=Promise.withResolvers();A.state.entered=Promise.withResolvers();
  const pending=refresh(root).fire();a.equal(await Promise.race([pending,A.state.entered.promise]),true);
  return {pending,release:A.state.gate.resolve};
 }
 const old=await start();trace(A.read.slice(0,3));
 const later=changePeriod(root,A);old.release();await old.pending;session.render();trace([]);
 a.equal(ui.list.textContent,'');
 const current=await start();trace(later.slice(0,3));
 A.state.badIdentity=freeze({...A.entry.binding,status:'Success',identity:{ownerSmtp:A.selected.ownerSmtp,FolderId:'private-folder0'}});
 current.release();await current.pending;session.render();trace(later.slice(3,4));
 a.equal(ui.list.textContent,'');a.doesNotMatch(JSON.stringify(history),/T09:|T11:|Занято/);
});

test('обмен ящиков при чтении второй страницы: одинаковые ключи не оживляют кнопки и ответы',async()=>{
 const {session,A,B,open,trace,history,root}=fixture();
 a.deepEqual(Object.keys(session).sort(),['rebind','render','revoke']);
 const old=await open(A,0);
 await old.second.fire();trace(A.read);a.equal(old.list.textContent,A.interval);
 history.length=0;A.state.gate=Promise.withResolvers();A.state.entered=Promise.withResolvers();
 const pending=old.second.fire();a.equal(await Promise.race([pending,A.state.entered.promise]),true);
 trace(A.read.slice(0,3));a.equal(old.list.textContent,'');
 session.rebind([B.entry,A.entry]);
 a.deepEqual(root.children[0].children.map(n=>n.textContent),['Выберите ящик','Б','А']);
 const fresh=await open(B,0),checks=[A.state.checks,B.state.checks];
 await old.load.fire();await old.second.fire();trace([]);
 a.deepEqual([A.state.checks,B.state.checks],checks);
 await fresh.second.fire();trace(B.read);a.equal(fresh.list.textContent,B.interval);
 A.state.gate.resolve();await pending;session.render();trace([]);
 a.equal(old.list.textContent,'');a.equal(fresh.list.textContent,B.interval);
 a.doesNotMatch(JSON.stringify(history),/T09:|T10:/);
 session.revoke();await fresh.second.fire();trace([]);
 a.equal(fresh.list.textContent,'');a.equal(root.children[0].children.length,1);
});

test('отзыв во время загрузки первой страницы останавливает обход',async()=>{
 const {session,A,choose,trace,root}=fixture();A.state.pageGate=Promise.withResolvers();
 const old=choose(0),pending=old.load.fire();trace(A.pages.slice(0,1));
 session.revoke();A.state.pageGate.resolve();await pending;await old.load.fire();trace([]);
 a.deepEqual(root.children[4].children,[]);a.equal(root.children[6].textContent,'');
});

test('каталог не заменяет строгую identity и Read',async()=>{
 const {A,open,trace,history}=fixture(),ui=await open(A,0);
 const {readerSmtp,gen,ownerSmtp,FolderId}=A.selected;
 A.state.badIdentity=freeze({readerSmtp,gen,status:'Success',operation:'identity',rows:[{ownerSmtp,FolderId}]});
 await ui.second.fire();trace(A.read.slice(0,1));
 A.state.badIdentity=null;A.state.read='false';await ui.second.fire();trace(A.read.slice(0,2));
 a.equal(ui.status.textContent,'Нет данных');a.doesNotMatch(JSON.stringify(history),/Занято|T09:| \d\d:\d\d:/);
});

test('явная привязка обязательна и сверяется с обоими драйверами',async()=>{
 const {session,A,B,choose,trace,root}=fixture();
 for(const binding of [undefined,{readerSmtp:A.entry.binding.readerSmtp},{gen:3}]){
  session.rebind([{...A.entry,binding}]);a.equal(root.children[0].children.length,1);trace([]);
 }
 for(const patch of [{catalogDriver:B.entry.catalogDriver},{binding:{...A.entry.binding,gen:4}},{readDriver:B.entry.readDriver}]){
  session.rebind([{...A.entry,...patch}]);const ui=choose(0);await ui.load.fire();
  trace(patch.readDriver?A.pages:[]);a.deepEqual(ui.buttons.children,[]);a.equal(ui.list.textContent,'');
 }
});

test('неоднозначные ящики не оставляют доступа к опубликованному календарю',async()=>{
 for(const patch of [{label:'А'},{label:' Б'},{label:'Б\u202e'},{label:'X'.repeat(256)},{binding:{readerSmtp:'a@local.invalid',gen:4}}]){
  const {session,A,B,root,trace,open}=fixture(),ui=await open(A,0);
  await ui.second.fire();trace(A.read);a.equal(ui.list.textContent,A.interval);
  session.rebind([A.entry,{...B.entry,...patch}]);
  a.equal(root.children[0].children.length,1);a.equal(ui.list.textContent,'');
  await ui.second.fire();await ui.load.fire();trace([]);
 }
});

for(const when of ['до каталога','между страницами','перед обновлением','в ожидании ответа'])test(`Утрата явной привязки: ${when}`,async()=>{
 const {root,A,choose,open,trace,history,session}=fixture();
 const revoke=()=>{A.entry.binding={...A.entry.binding};};
 if(when==='до каталога'){
  const ui=choose(0);revoke();await ui.load.fire();trace([]);a.deepEqual(ui.buttons.children,[]);return;
 }
 if(when==='между страницами'){
  const ui=choose(0),gate=A.state.pageGate=Promise.withResolvers();
  const walk=ui.load.fire();trace(A.pages.slice(0,1));revoke();gate.resolve();await walk;trace([]);a.deepEqual(ui.buttons.children,[]);return;
 }
 const ui=await open(A,0);await ui.second.fire();trace(A.read);a.equal(ui.list.textContent,A.interval);
 const button=refresh(root);history.length=0;
 if(when==='перед обновлением'){revoke();await button.fire();}
 else{
  A.state.gate=Promise.withResolvers();A.state.entered=Promise.withResolvers();
  const job=button.fire();a.equal(await Promise.race([job,A.state.entered.promise]),true);trace(A.read.slice(0,3));
  revoke();A.state.gate.resolve();await job;
 }
 session.render();await button.fire();trace([]);a.equal(ui.list.textContent,'');a.deepEqual(root.children[7].children,[]);
 a.doesNotMatch(JSON.stringify(history),/T09:|T10:/);
});
