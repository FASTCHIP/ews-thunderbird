'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {createSharedComparison}=require(require('node:path').resolve('xpi/shared-comparison.js'));
const first='2024-02-28',last='2024-02-29';
const from=first+'T00:00:00.000Z',to='2024-03-01T00:00:00.000Z';
const Start=last+'T09:00:00.000Z',End=last+'T10:00:00.000Z';
const choices=[{key:'a',label:'Первый'},{key:'b',label:'Второй'}];
const busy={label:'Первый',status:'Занято (UTC). Остальное неизвестно.',list:`${Start} — ${End}`};
const empty={label:'Второй',status:'За период событий не получено. Доступность неизвестна.',list:''};
function freeze(x){
 if(x&&typeof x==='object'){
  for(const v of Object.values(x))freeze(v);
  Object.freeze(x);
 }
 return x;
}
function fixture(){
 const scope={readerSmtp:'reader@local.invalid',gen:1},calls=[],pages=[],state={};
 const rows=choices.map(c=>({...c,ownerSmtp:`${c.key}@local.invalid`,FolderId:'private-'+c.key}));
 const handles=Object.fromEntries(rows.map(({key,ownerSmtp,FolderId})=>[key,{...scope,ownerSmtp,FolderId}]));
 const catalogDriver={binding(){state.check?.();return scope;},page(...args){
  calls.push(['page',...args]);
  const page={...scope,offset:args[1],complete:true,rows:rows.map(r=>({...r}))};
  pages.push(page);return state.change?.(pages.length,page)??page;
 }};
 const success={ResponseClass:'Success',ResponseCode:'NoError'};
 const readDriver={binding:key=>handles[key],identity(...args){
  calls.push(['identity',...args]);const {ownerSmtp,FolderId}=args[0];
  return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId:state.bad===FolderId?'other':FolderId}});
 },folder(...args){
  calls.push(['folder',...args]);const {FolderId}=args[0];
  const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',state.deny===FolderId?'false':'true']]};
  return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
 },calendarView(...args){
  calls.push(['calendarView',...args]);const folderId=args[1];
  const Items=folderId==='private-a'?[{CalendarItem:{ItemId:{Id:'secret'},ParentFolderId:{Id:folderId},Start,End,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}]:[];
  const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
  const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
  return state.view?.(folderId,reply)??reply;
 }};
 const entry={label:'Ящик',binding:{...scope},catalogDriver,readDriver};
 const c=createSharedComparison(entry);
 function trace(...expected){a.deepEqual(calls.splice(0),expected);}
 function read(h){
  const proof=[['identity',h],['folder',h]];
  return [...proof,['calendarView',h,h.FolderId,from,to],...proof];
 }
 async function open(){
  await c.open();trace(['page',scope,0],['page',scope,0]);
  const s=c.snapshot();a.deepEqual(s,{choices,rows:[]});return s.choices;
 }
 return {c,entry,state,pages,handles,trace,open,A:read(handles.a),B:read(handles.b)};
}
test('Две загрузки, обратный порядок, включительный UTC и повтор с теми же билетами',async()=>{
 const {c,open,trace,A,B}=fixture(),[x,y]=await open();
 a.ok(Object.isFrozen(x)&&Object.isFrozen(y));
 await c.compare(y,x,first,last);trace(...B,...A);
 a.deepEqual(c.snapshot(),{choices,rows:[empty,busy]});
 const pending=c.compare(x,y,first,last);a.deepEqual(c.snapshot().rows,[]);
 await pending;trace(...A,...B);a.deepEqual(c.snapshot().rows,[busy,empty]);
 a.equal(c.snapshot().choices[0],x);
});
test('Копия, повтор, старый билет и неверный период не читают',async()=>{
 const {c,open,trace}=fixture(),[old]=await open(),[x,y]=await open();
 for(const args of [[old,y,first,last],[x,x,first,last],[x,{...y},first,last],[x,y,last,first],[x,y,first,'2024-03-30']]){
  await c.compare(...args);trace();a.deepEqual(c.snapshot().rows,[]);
 }
});
test('Недопустимая запись не открывает каталог',async()=>{
 const {entry,trace}=fixture();
 for(const invalid of [[entry],{...entry,label:' Ящик'},{...entry,binding:null}]){
  const c=createSharedComparison(invalid);await c.open();trace();a.deepEqual(c.snapshot(),{choices:[],rows:[]});
 }
});
test('Поздняя загрузка не меняет билеты новой и не начинает второй обход',async()=>{
 const {c,state,open,trace,entry}=fixture(),gate=Promise.withResolvers();
 state.change=(n,page)=>gate.promise.then(()=>page);
 const old=c.open();trace(['page',entry.binding,0]);delete state.change;
 const [x]=await open();gate.resolve();await old;trace();a.equal(c.snapshot().choices[0],x);
});
test('Расхождение каталогов или замена привязки закрывает выбор',async()=>{
 for(const field of ['label','order','binding','target']){
  const {c,state,entry,handles}=fixture();
  state.change=(n,p)=>{if(n===2){
   if(field==='label')p.rows[1].label='Другой';
   if(field==='order')p.rows.reverse();
   if(field==='binding')entry.binding={...entry.binding};
   if(field==='target')p.rows[0].FolderId=handles.a.FolderId='other';
  }};
  await c.open();a.deepEqual(c.snapshot(),{choices:[],rows:[]});
 }
});
for(const side of ['a','b'])for(const after of [false,true])test(`Отказ Read: ${side}, после CalendarView: ${after}`,async()=>{
 const {c,state,open,trace,A,B}=fixture(),[x,y]=await open(),id='private-'+side;
 await c.compare(x,y,first,last);trace(...A,...B);
 if(after)state.view=folder=>{if(folder===id)state.deny=id;};else state.deny=id;
 await c.compare(x,y,first,last);trace(...(side==='a'?[]:A),...(side==='a'?A:B).slice(0,after?5:2));
 a.deepEqual(c.snapshot().rows,[]);
});
test('Подмена identity после чтения справа не оставляет левой строки',async()=>{
 const {c,state,open,trace,A,B}=fixture(),[x,y]=await open();
 state.view=id=>{if(id==='private-b')state.bad=id;};
 await c.compare(x,y,first,last);trace(...A,...B.slice(0,4));a.deepEqual(c.snapshot().rows,[]);
});
test('Отзыв из проверки привязки не публикует старый снимок',async()=>{
 const {c,state,open}=fixture(),[x,y]=await open();await c.compare(x,y,first,last);
 a.equal(c.snapshot().rows.length,2);state.check=c.revoke;
 a.deepEqual(c.snapshot(),{choices:[],rows:[]});
});
for(const i of [0,1])test(`Снимок повторно проверяет каталог ${i}`,async()=>{
 const {c,pages,open}=fixture(),[x,y]=await open();await c.compare(x,y,first,last);
 a.equal(c.snapshot().rows.length,2);pages[i].rows[0].label='Подмена';
 a.deepEqual(c.snapshot(),{choices:[],rows:[]});
});
for(const action of ['повтор','отзыв','подмена'])test(`Поздний ответ справа: ${action}`,async()=>{
 const {c,state,entry,open,trace,A,B}=fixture(),[x,y]=await open();
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 state.view=(id,reply)=>{if(id==='private-b'){entered.resolve(true);return gate.promise.then(()=>reply);}};
 const pending=c.compare(x,y,first,last);a.equal(await Promise.race([pending,entered.promise]),true);
 trace(...A,...B.slice(0,3));a.deepEqual(c.snapshot().rows,[]);delete state.view;
 if(action==='повтор'){await c.compare(y,x,first,last);trace(...B,...A);}
 if(action==='отзыв')c.revoke();
 if(action==='подмена')entry.binding={...entry.binding};
 gate.resolve();await pending;trace();
 if(action==='повтор')a.deepEqual(c.snapshot().rows,[empty,busy]);
 else {await c.open();await c.compare(x,y,first,last);trace();a.deepEqual(c.snapshot(),{choices:[],rows:[]});}
});

test('Invalid first catalog: no second walk',async()=>{
 const {c,state,entry,trace}=fixture();
 state.change=(n,page)=>{if(n===1)page.rows[0].ownerSmtp='wrong@local.invalid';};
 await c.open();a.deepEqual(c.snapshot(),{choices:[],rows:[]});trace(['page',entry.binding,0]);
});
