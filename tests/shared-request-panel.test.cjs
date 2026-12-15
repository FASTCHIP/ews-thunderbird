'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestSnapshotPeriod}=require(resolve('xpi/shared-period.js'));
const {bindRequestSnapshotPanel}=require(resolve('xpi/shared-panel.js'));
const leap='2024-02-29',march='2024-03-01',before='2024-02-28';
const midnight=date=>date+'T00:00:00.000Z';
const unknown={state:'unknown',intervals:[]};
function snapshot(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(snapshot);
  Object.freeze(value);
 }
 return value;
}
function fixture(){
 const scope={readerSmtp:'r@local.invalid',gen:1};
 const A={...scope,ownerSmtp:'a@local.invalid',FolderId:'A&B'};
 const B={...scope,ownerSmtp:'b@local.invalid',FolderId:'B'};
 const ok={ResponseClass:'Success',ResponseCode:'NoError'};
 const f={A,B,reads:0,pages:[],allowed:true};
 f.driver={
  binding(key){f.reads++;return key==='A'?A:key==='B'?B:null;},
  identity({ownerSmtp,FolderId}){
   f.reads++;return snapshot({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
  },
  folder({FolderId}){
   f.reads++;
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',String(f.allowed)]]};
   return snapshot({...scope,ResponseMessages:[{GetFolderResponseMessage:{...ok,Folders:[{CalendarFolder}]}}]});
  },
  calendarView(...args){
   f.reads++;f.pages.push(args);
   const [,folderId,from,to]=args;
   const Items=f.empty?[]:[{CalendarItem:{ItemId:{Id:'event'},ParentFolderId:{Id:folderId},
    Start:from,End:to,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
   const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:String(!f.partial)};
   const page=snapshot({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...ok,RootFolder}}]});
   return f.pause?f.pause(page):page;
  }
 };
 return f;
}
function checkPage(f,box,first,after){
 const from=midnight(first),to=midnight(after);
 const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
  '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${box===f.A?'A&amp;B':'B'}"/></m:ParentFolderIds></m:FindItem>`;
 a.deepEqual(f.pages,[[box,box.FolderId,from,to,xml]]);f.pages.length=0;
}
test('период: високосный день включён, XML формируется внутри',async()=>{
 const f=fixture(),p=createRequestSnapshotPeriod(f.driver);
 a.deepEqual(Reflect.ownKeys(p).sort(),['clear','reset','row','select']);
 const busy={state:'busy',intervals:[{start:midnight(before),end:midnight(march)}]};
 a.deepEqual(await p.select('A',before,leap,'<foreign/>'),busy);checkPage(f,f.A,before,march);
 p.reset('B');a.deepEqual(p.row(),busy);
 p.reset('A');a.deepEqual(p.row(),unknown);
});
test('неверные границы сбрасывают период без чтений',async()=>{
 const f=fixture(),p=createRequestSnapshotPeriod(f.driver);
 for(const dates of [[march,leap],['2023-02-29','2023-03-01'],[leap,'2024-02-30'],
  ['2024-01-01','2024-02-01'],['9999-12-30','9999-12-31'],[null,leap]]){
  a.equal((await p.select('A',leap,leap)).state,'busy');f.reads=0;
  const pending=p.select('A',...dates);
  a.deepEqual(p.row(),unknown);a.deepEqual(await pending,unknown);a.equal(f.reads,0);
 }
});
function field(value=''){
 const events=new Map();
 return {value,textContent:'старое',addEventListener(type,fn){events.set(type,fn);},fire(type){return events.get(type)();}};
}
function mount(){
 const f=fixture();
 const c={key:field('A'),first:field(leap),last:field(leap),list:field(),status:field(),show:field(),clear:field()};
 const panel=bindRequestSnapshotPanel(f.driver,c);
 return {f,c,panel,show:()=>c.show.fire('click')};
}
function blank(c){a.equal(c.list.textContent,'');a.equal(c.status.textContent,'Нет данных');}
function busy(c,first=leap,after=march){
 a.equal(c.list.textContent,`${midnight(first)} — ${midnight(after)}`);
 a.equal(c.status.textContent,'Занято (UTC). Остальное неизвестно.');
}
test('панель: выбор ящика, отзыв, очистка и пустая страница',async()=>{
 const {f,c,panel,show}=mount();
 a.deepEqual(Reflect.ownKeys(panel).sort(),['render','reset']);blank(c);a.equal(f.reads,0);
 await show();busy(c);checkPage(f,f.A,leap,march);
 f.A.gen++;panel.render();blank(c);f.A.gen--;panel.render();blank(c);
 c.key.value='B';c.key.fire('change');c.first.value=before;
 await show();busy(c,before);checkPage(f,f.B,before,march);
 c.clear.fire('click');blank(c);panel.render();blank(c);
 f.allowed=false;await show();blank(c);a.deepEqual(f.pages,[]);
 f.allowed=true;f.empty=true;await show();
 a.equal(c.list.textContent,'');a.equal(c.status.textContent,'За период событий не получено. Доступность неизвестна.');
 f.partial=true;await show();blank(c);
});
for(const action of ['key','first','last','reset','clear'])test(`отложенная страница: ${action}`,async()=>{
 const {f,c,panel,show}=mount();
 await show();busy(c);
 const started=Promise.withResolvers(),gate=Promise.withResolvers();
 f.pause=page=>{started.resolve(true);return gate.promise.then(()=>page);};
 const old=show();blank(c);
 a.equal(await Promise.race([started.promise,old]),true);panel.render();blank(c);
 f.pause=null;
 if(action==='reset')panel.reset();
 else if(action==='clear')c.clear.fire('click');
 else{
  const field=c[action],original=field.value,event=action==='key'?'change':'input';
  field.value={key:'B',first:before,last:march}[action];field.fire(event);
  await show();busy(c,c.first.value,action==='last'?'2024-03-02':march);
  field.value=original;field.fire(event);
 }
 blank(c);gate.resolve();await old;blank(c);panel.render();blank(c);
});
for(const action of ['reset','render'])test(`вложенный ${action} до записи списка не возвращает старые интервалы и статус`,async()=>{
 const {f,c,panel,show}=mount();
 let text='',armed=true;
 Object.defineProperty(c.list,'textContent',{get(){return text;},set(value){
  if(armed&&value){
   armed=false;
   if(action==='render')f.A.gen++;
   panel[action]();
  }
  text=value;
 }});
 await show();a.equal(armed,false);blank(c);panel.render();blank(c);
});

for(const action of ['reset','render'])test(`вложенный ${action} до записи статуса не возвращает занятость`,async()=>{
 const {f,c,panel,show}=mount();
 let text='',armed=true;
 Object.defineProperty(c.status,'textContent',{get(){return text;},set(value){
  if(armed&&value.startsWith('Занято')){
   armed=false;
   if(action==='render')f.A.gen++;
   panel[action]();
  }
  text=value;
 }});
 await show();a.equal(armed,false);blank(c);panel.render();blank(c);
});
test('Очистка в начале показа отменяет чтение до обращения к драйверу',async()=>{
 const {f,c,panel,show}=mount();
 let text='',armed=true;
 Object.defineProperty(c.list,'textContent',{get(){return text;},set(value){
  text=value;
  if(armed){armed=false;panel.reset();}
 }});
 await show();a.equal(armed,false);a.equal(f.reads,0);blank(c);
 await show();busy(c);checkPage(f,f.A,leap,march);
});
