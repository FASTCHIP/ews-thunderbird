'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindRequestSnapshotChooser}=require(resolve('xpi/shared-chooser.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const day='2026-03-31',from=day+'T00:00:00.000Z',to='2026-04-01T00:00:00.000Z';
const at=h=>`${day}T${h}:00:00.000Z`;
const busy='Занято (UTC). Остальное неизвестно.',unknown='Нет данных';
const success={ResponseClass:'Success',ResponseCode:'NoError'};
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);
  Object.freeze(value);
 }
 return value;
}
function mailbox(key,label,FolderId,escaped){
 const raw=freeze({readerSmtp:`reader-${key}@dept.invalid`,ownerSmtp:`owner-${key}@dept.invalid`,FolderId,gen:7});
 const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
  '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/>'+
  '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
  '</t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${escaped}"/></m:ParentFolderIds></m:FindItem>`;
 return {key,label,raw,xml,binding:raw};
}
function control(value=''){
 const listeners=new Map();
 return {value,addEventListener(type,fn){listeners.set(type,fn);},fire(type){return listeners.get(type)();}};
}
function setup(){
 const a=mailbox('a','Север','North&A','North&amp;A'),b=mailbox('b','Юг','South+B=','South+B=');
 const boxes=[a,b],choices=freeze(boxes.map(({key,label})=>({key,label})));
 const calls=[],writes=[];
 function output(name){
  let text='старые данные';
  return {get textContent(){return text;},set textContent(value){text=value;writes.push([name,value]);},
   set innerHTML(value){writes.push(['HTML',value]);}};
 }
 const key=Object.assign(control(),{tagName:'SELECT',ownerDocument:{createElement:()=>({})},
  replaceChildren(){this.options=[];},appendChild(option){this.options.push(option);}});
 const list=output('list'),status=output('status'),show=control();
 assert.equal(typeof bindRequestSnapshotChooser,'function','Нет экспорта bindRequestSnapshotChooser');
 const chooser=bindRequestSnapshotChooser({key,list,status,show,first:control(day),last:control(day),clear:control()});
 assert.deepEqual(Reflect.ownKeys(chooser).sort(),['render','replace','reset']);
 function source(id){
  const state={id,reads:0};
  function reply(name,args){
   calls.push([id,name,...args]);
   const box=boxes.find(x=>x.raw===args[0]);
   if(!box)return null;
   const {readerSmtp,ownerSmtp,FolderId,gen}=box.raw;
   if(name==='identity')return freeze({readerSmtp,gen,status:'Success',identity:{ownerSmtp,FolderId}});
   if(name==='folder'){
    const read=++state.reads===state.deny?'false':'true';
    const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]};
    if(state.reads===1)state.onFirst?.();
    return freeze({readerSmtp,gen,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
   }
   const rows=[[late(state,box),'23','Busy'],['12','13','OOF'],['09','11','Busy'],['10','12','Tentative']];
   const Items=rows.map(([lo,hi,status],i)=>({CalendarItem:{
    ItemId:i===0&&state.replay?state.replay:{Id:`private-${i}`},ParentFolderId:{Id:FolderId},
    Start:at(lo),End:at(hi),IsCancelled:'false',LegacyFreeBusyStatus:status}}));
   const RootFolder={Items,IncludesLastItemInRange:'true',TotalItemsInView:'4'};
   state.page=freeze({readerSmtp,gen,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
   return state.hold?state.hold(state.page):state.page;
  }
  state.driver={binding:value=>boxes.find(x=>x.key===value)?.binding,
   identity:(...args)=>reply('identity',args),folder:(...args)=>reply('folder',args),
   calendarView:(...args)=>reply('calendarView',args)};
  return state;
 }
 const old=source('старый'),fresh=source('новый');
 function late(s,box){return box===b?'17':s===old?'19':'21';}
 function screen(s,box,keep=false){
  const text=s?`${at('09')} — ${at('13')}\n${at(late(s,box))} — ${at('23')}`:'';
  assert.equal(list.textContent,text);
  assert.equal(status.textContent,s?busy:unknown);
  // Даже краткий вывод старых данных до очистки считается публикацией.
  for(const [name,value] of writes){
   assert.ok(name==='list'||name==='status');
   if(name==='list')assert.ok(value===text||(!keep&&value===''));
   else assert.ok(value===(s?busy:unknown)||(!keep&&value===unknown));
  }
  writes.length=0;
 }
 function trace(s,box,n){
  if(!s)return assert.deepEqual(calls,[]);
  const {raw,xml}=box,proof=[[s.id,'identity',raw],[s.id,'folder',raw]];
  assert.deepEqual(calls,[...proof,[s.id,'calendarView',raw,raw.FolderId,from,to,xml],...proof].slice(0,n));
  for(const call of calls)assert.equal(call[2],raw);
  calls.length=0;
 }
 function replace(s){
  chooser.replace(s.driver,choices);
  assert.equal(key.value,'');assert.equal(key.selectedIndex,-1);
  assert.deepEqual(key.options.map(({value,textContent})=>({key:value,label:textContent})),choices);
  trace();screen();
 }
 function start(s,box){
  if(key.value!==box.key){key.value=box.key;key.fire('change');trace();screen();}
  s.reads=0;
  const pending=show.fire('click');
  screen();
  return pending;
 }
 async function select(s,box,n=5,allowed=true){
  await start(s,box);trace(s,box,n);screen(allowed?s:null,box);
 }
 function render(s,box){chooser.render();trace();screen(s,box,!!s);}
 trace();screen();replace(old);
 return {a,b,old,fresh,chooser,replace,start,select,trace,screen,render};
}

for(const [deny,stage,n] of [[1,'первом',2],[2,'втором',5]]){
 test(`Повторный выбор: review-required не заменяет Read=false на ${stage} чтении папки`,async()=>{
  const {a,b,old,select,render}=setup();
  await select(old,a);await select(old,b);
  const {readerSmtp:actorSmtp,ownerSmtp,FolderId}=b.raw;
  assert.equal(await policy.recheck(actorSmtp,ownerSmtp,FolderId,{
   binding:()=>b.binding,now:()=>10,evidence:()=>({actorSmtp,ownerSmtp,FolderId,
    calendarPermission:'Editor',sendOnBehalf:true,validFromMs:1,expiresAtMs:20,revoked:false})
  }),'review-required');
  old.deny=deny;
  await select(old,b,n,false);
  delete old.deny;render();
 });
}

test('Смена драйвера при отложенном CalendarView: тот же binding не оживляет старую страницу',async()=>{
 const {a,old,fresh,start,select,replace,trace,screen,render}=setup();
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 old.hold=page=>{entered.resolve(true);return release.promise.then(()=>page);};
 const pending=start(old,a);
 assert.equal(await Promise.race([entered.promise,pending]),true);
 trace(old,a,3);screen();
 replace(fresh);await select(fresh,a);
 release.resolve();await pending;
 trace();screen(fresh,a,true);render(fresh,a);
});

test('После замены чужой ItemId в новой оболочке отклоняется, равный свежий объект проходит',async()=>{
 const {a,b,old,fresh,replace,select,render}=setup();
 const item=page=>page.ResponseMessages[0].FindItemResponseMessage.RootFolder.Items[0].CalendarItem;
 await select(old,a);
 const original=item(old.page);
 replace(fresh);fresh.replay=original.ItemId;
 await select(fresh,b,3,false);
 assert.notEqual(item(fresh.page),original);
 assert.equal(item(fresh.page).ItemId,original.ItemId);
 const rejected=fresh.page;
 delete fresh.replay;render();await select(fresh,b);
 assert.deepEqual(fresh.page,rejected);
 assert.notEqual(item(fresh.page).ItemId,original.ItemId);
});

test('Подмена calendarView при первом чтении папки отзывает драйвер до replace',async()=>{
 const {a,old,fresh,select,replace,render}=setup();
 const original=old.driver.calendarView;
 old.onFirst=()=>{old.driver.calendarView=fresh.driver.calendarView;};
 await select(old,a,2,false);
 assert.equal(old.driver.calendarView,fresh.driver.calendarView);
 delete old.onFirst;old.driver.calendarView=original;
 render();await select(old,a,0,false);
 replace(old);await select(old,a);
});

test('Отзыв binding при повторном выборе и reset не позволяют вернуть прежние интервалы',async()=>{
 const {a,b,old,chooser,select,render,trace,screen}=setup();
 await select(old,a);await select(old,b);
 a.binding=null;await select(old,a,0,false);
 a.binding=a.raw;render();await select(old,a);
 chooser.reset();trace();screen();render();
});
