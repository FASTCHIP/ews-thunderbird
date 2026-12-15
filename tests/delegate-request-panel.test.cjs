'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindRequestSnapshotPanel}=require(resolve('xpi/shared-panel.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const busy='Занято (UTC). Остальное неизвестно.',unknown='Нет данных';
const success={ResponseClass:'Success',ResponseCode:'NoError'};
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);
  Object.freeze(value);
 }
 return value;
}
function mailbox(key,FolderId,escaped,gen){
 const raw=freeze({readerSmtp:`reader-${key}@dept.invalid`,ownerSmtp:`owner-${key}@dept.invalid`,FolderId,gen});
 return {key,raw,escaped,binding:raw};
}
function period(box,first,last,after){
 const {raw,escaped}=box;
 const from=first+'T00:00:00.000Z',to=after+'T00:00:00.000Z';
 const at=h=>`${last}T${h}:00:00.000Z`;
 // Границы и XML заданы независимо от аргументов вызова и построителя запросов.
 const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
  '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/>'+
  '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
  '</t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${escaped}"/></m:ParentFolderIds></m:FindItem>`;
 const proof=[['identity',raw],['folder',raw]];
 return {box,first,last,from,to,at,text:`${at('09')} — ${at('13')}\n${at('21')} — ${at('23')}`,
  calls:[...proof,['calendarView',raw,raw.FolderId,from,to,xml],...proof]};
}
function control(value=''){
 const listeners=new Map();
 return {value,addEventListener(type,fn){listeners.set(type,fn);},fire(type){return listeners.get(type)();}};
}
async function setup(){
 const north=mailbox('a','North&A','North&amp;A',2),south=mailbox('b','South+B=','South+B=',7);
 const a=period(north,'2026-03-30','2026-03-31','2026-04-01');
 const next=period(north,'2026-04-01','2026-04-02','2026-04-03');
 const b=period(south,'2026-04-05','2026-04-05','2026-04-06');
 const boxes=[north,south],calls=[],writes=[],traps={};
 for(const name of ['send','sendOnBehalf','create','update','delete','getItem','getDelegate','addDelegate','updateDelegate','removeDelegate'])
  traps[name]=(...args)=>calls.push([name,...args]);
 for(const box of boxes){
  const {readerSmtp:actorSmtp,ownerSmtp,FolderId}=box.raw;
  assert.equal(await policy.recheck(actorSmtp,ownerSmtp,FolderId,{
   ...traps,binding:()=>box.binding,now:()=>10,
   evidence:()=>({actorSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
    validFromMs:1,expiresAtMs:20,revoked:false})
  }),'review-required');
 }
 function reply(name,args){
  calls.push([name,...args]);
  const box=boxes.find(x=>x.raw===args[0]);
  if(!box)return null;
  const {readerSmtp,gen,ownerSmtp,FolderId}=box.raw;
  if(name==='identity')return freeze({readerSmtp,gen,status:'Success',identity:{ownerSmtp,FolderId}});
  const p=box.current;
  if(name==='folder'){
   const read=++p.checks===p.deny?'false':'true';
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]};
   return freeze({readerSmtp,gen,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
  }
  const {at,from,to}=p;
  const Items=[['21','23','Busy'],['12','13','OOF'],['09','11','Busy'],['10','12','Tentative']].map(([lo,hi,status],i)=>({
   CalendarItem:{ItemId:i===0&&p.replay?p.replay:{Id:`private-${box.key}-${i}`},ParentFolderId:{Id:FolderId},
    Start:at(lo),End:at(hi),IsCancelled:'false',LegacyFreeBusyStatus:status}
  }));
  const RootFolder={Items,IncludesLastItemInRange:'true',TotalItemsInView:String(Items.length)};
  p.page=freeze({readerSmtp,gen,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
  return p.hold?p.hold(p.page):p.page;
 }
 const driver={...traps,binding:key=>boxes.find(x=>x.key===key)?.binding,
  identity:(...args)=>reply('identity',args),folder:(...args)=>reply('folder',args),
  calendarView:(...args)=>reply('calendarView',args)};
 function output(name){
  let text='старые данные';
  return {get textContent(){return text;},set textContent(value){
   text=value;
   writes.push([name,value]);
   if(value&&this.onWrite)this.onWrite();
  },set innerHTML(value){writes.push(['HTML',value]);}};
 }
 const c={key:control(north.key),first:control(a.first),last:control(a.last),show:control(),clear:control(),
  list:output('list'),status:output('status')};
 assert.equal(typeof bindRequestSnapshotPanel,'function','Нет экспорта bindRequestSnapshotPanel');
 const panel=bindRequestSnapshotPanel(driver,c);
 assert.deepEqual(Reflect.ownKeys(panel).sort(),['render','reset']);
 function trace(p,count){
  assert.deepEqual(calls,p?p.calls.slice(0,count):[]);
  for(const call of calls)assert.equal(call[1],p.box.raw);
  calls.length=0;
 }
 function visible(p){
  assert.equal(c.list.textContent,p?p.text:'');
  assert.equal(c.status.textContent,p?busy:unknown);
 }
 // Проверяем и промежуточные записи: последующая очистка не скрывает публикацию.
 function check(p){
  trace();
  visible(p);
  for(const [name,value] of writes){
   assert.ok(name==='list'||name==='status');
   if(name==='list'&&value!=='')assert.equal(value,p?.text);
   if(name==='status'&&value!==unknown)assert.equal(value,p?busy:unknown);
  }
  writes.length=0;
 }
 function start(p){
  for(const [field,value] of [['key',p.box.key],['first',p.first],['last',p.last]]){
   if(c[field].value===value)continue;
   c[field].value=value;
   c[field].fire(field==='key'?'change':'input');
   check();
  }
  p.box.current=p;
  p.checks=0;
  const pending=c.show.fire('click');
  visible();
  return pending;
 }
 async function select(p,count=5){
  await start(p);
  trace(p,count);
  check(p.deny||p.replay?null:p);
 }
 async function pause(p){
  let signal,release;
  const started=new Promise(resolve=>{signal=resolve;});
  p.hold=page=>new Promise(resolve=>{release=()=>resolve(page);signal();});
  const pending=start(p);
  await Promise.race([started,pending.then(()=>assert.fail('Выбор завершился до возврата страницы'))]);
  delete p.hold;
  trace(p,3);check();
  return async expected=>{
   release();await pending;
   check(expected);
   panel.render();check(expected);
  };
 }
 check();
 await select(a);
 return {a,b,next,c,panel,check,select,pause,writes};
}

for(const [deny,stage,count] of [[1,'первом',2],[2,'втором',5]]){
 test(`review-required не даёт прав: Read=false на ${stage} чтении папки`,async()=>{
  const {a,panel,select,check}=await setup();
  a.deny=deny;
  await select(a,count);
  delete a.deny;
  panel.render();check();
 });
}

test('Смена периода: подмена binding равной копией останавливает чтение после страницы',async()=>{
 const {a,next,pause,panel,check}=await setup();
 const finish=await pause(next);
 a.box.binding=freeze({...a.box.raw});
 await finish();
 a.box.binding=a.box.raw;
 panel.render();check();
});

test('После clear старый ItemId в новой оболочке отклоняется, свежий снимок проходит',async()=>{
 const {a,c,check,select,panel}=await setup();
 const item=page=>page.ResponseMessages[0].FindItemResponseMessage.RootFolder.Items[0].CalendarItem;
 const old=a.page;
 c.clear.fire('click');check();
 a.replay=item(old).ItemId;
 await select(a,3);
 assert.notEqual(item(a.page),item(old));
 assert.equal(item(a.page).ItemId,item(old).ItemId);
 delete a.replay;
 panel.render();check();
 await select(a);
});

test('А → Б → А при ожидании страницы: только объединённые интервалы нового периода с последним днём',async()=>{
 const {a,b,next,pause,select,panel,check}=await setup();
 const finish=await pause(a);
 await select(b);
 await select(next);
 await finish(next);
 panel.reset();check();
 panel.render();check();
});

test('Возврат к тем же полям без нового показа не оживляет ожидающую страницу',async()=>{
 const {a,b,c,pause,check}=await setup();
 const finish=await pause(a);
 for(const p of [b,a]){
  c.key.value=p.box.key;
  c.key.fire('change');check();
 }
 await finish();
});

test('Отзыв binding и вложенный render из сеттера списка не дают внешнему render вернуть занятость',async()=>{
 const {a,c,panel,check,writes}=await setup();
 let revoked=false;
 c.list.onWrite=()=>{
  delete c.list.onWrite;
  a.box.binding=null;
  revoked=true;
  writes.length=0;
  panel.render();
 };
 panel.render();
 assert.ok(revoked);
 check();
 a.box.binding=a.box.raw;
 panel.render();check();
});
