'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {createRequestSnapshotWorkspace}=require(require('node:path').resolve('xpi/shared-workspace.js'));
const scope={readerSmtp:'r@local.invalid',gen:3},ok={ResponseClass:'Success',ResponseCode:'NoError'};
const day='2026-03-01',next='2026-03-02',midnight=d=>d+'T00:00:00.000Z';
const xml=(id,from,to)=>'<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
 '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
 '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
 `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
 `<m:ParentFolderIds><t:FolderId Id="${id}"/></m:ParentFolderIds></m:FindItem>`;
function freeze(value){
 if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
 return value;
}
function fixture(){
 const w=createRequestSnapshotWorkspace(),calls=[],views=[],offsets=[],state={};
 const rows=['a','b'].map(key=>({key,label:'Группа '+key,ownerSmtp:key+'@local.invalid',FolderId:key+'&1'}));
 const boxes=new Map(rows.map(({key,ownerSmtp,FolderId})=>[key,{...scope,ownerSmtp,FolderId}]));
 const catalog={binding:()=>scope,page(h,offset){
  offsets.push(offset);return {...scope,offset,complete:offset===1,rows:[rows[offset]]};
 }};
 const driver={binding(key){state.onBind?.();return boxes.get(key);},
  identity({ownerSmtp,FolderId}){
   calls.push(['identity',FolderId]);return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
  },
  folder({FolderId}){
   calls.push(['folder',FolderId]);
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read','true']]};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...ok,Folders:[{CalendarFolder}]}}]});
  },
  calendarView(...args){
   const [,folderId,from,to]=args;calls.push(['calendarView',folderId]);views.push(args);
   const Items=[{CalendarItem:{ItemId:{Id:'event'},ParentFolderId:{Id:folderId},Start:from,End:to,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
   const RootFolder={Items,TotalItemsInView:'1',IncludesLastItemInRange:'true'};
   const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...ok,RootFolder}}]});
   return state.pause?state.pause(reply):reply;
  }};
 w.setPeriod(day,day);
 const open=current=>w.open(driver,scope.readerSmtp,scope.gen,catalog,current);
 return {w,open,calls,views,boxes,state,offsets};
}
function empty(w){const s=w.snapshot();a.equal(s.status,'Нет данных');a.equal(s.list,'');}
const proof=id=>[['identity',id],['folder',id]];
test('две папки: период переносится новым билетом, точный XML передаётся пятым аргументом',async()=>{
 const {w,open,offsets,calls,views,boxes}=fixture();await open();a.deepEqual(offsets,[0,1]);
 const old=w.snapshot().choices;
 a.deepEqual(old,[{key:'a',label:'Группа a'},{key:'b',label:'Группа b'}]);
 const ticket=w.setPeriod(next,next,old[1]);
 a.notEqual(ticket,old[1]);a.equal(ticket,w.snapshot().choices[1]);a.ok(Object.isFrozen(ticket));
 for(const stale of [...old,{...ticket}])await w.select(stale);
 empty(w);a.deepEqual(calls,[]);
 await w.select(ticket);
 const from=midnight(next),to=midnight('2026-03-03');
 a.deepEqual(views,[[boxes.get('b'),'b&1',from,to,xml('b&amp;1',from,to)]]);
 a.equal(views[0][0],boxes.get('b'));a.equal(w.snapshot().list,from+' — '+to);
 w.deselect();empty(w);
});
test('отмена во время CalendarView: поздний ответ не возвращает данные и не затирает новый период',async()=>{
 for(const action of ['deselect','reset','period','session']){
  const {w,open,state,calls}=fixture();let live=true;await open(()=>live);
  const ticket=w.snapshot().choices[0],started=Promise.withResolvers(),gate=Promise.withResolvers();
  state.pause=reply=>{delete state.pause;started.resolve(true);return gate.promise.then(()=>reply);};
  const pending=w.select(ticket);a.equal(await Promise.race([started.promise,pending]),true);
  if(action==='session')live=false;
  else if(action==='period')w.setPeriod(next,next);
  else w[action]();
  empty(w);
  if(action==='reset'||action==='session')a.deepEqual(w.snapshot().choices,[]);
  if(action==='period')await w.select(w.snapshot().choices[1]);
  const before=w.snapshot();if(action==='period')a.equal(before.list,midnight(next)+' — '+midnight('2026-03-03'));
  gate.resolve();await pending;a.deepEqual(w.snapshot(),before);
  a.deepEqual(calls.filter(([,id])=>id==='a&1'),[...proof('a&1'),['calendarView','a&1']]);
 }
});
test('вложенный выбор из binding побеждает до чтения внешней папки',async()=>{
 const {w,open,state,calls}=fixture();await open();const [first,last]=w.snapshot().choices;let nested;
 state.onBind=()=>{delete state.onBind;nested=w.select(last);};
 await w.select(first);await nested;
 a.deepEqual(calls,[...proof('b&1'),['calendarView','b&1'],...proof('b&1')]);
 a.equal(w.snapshot().list,midnight(day)+' — '+midnight(next));
});
test('перепривязка равной копией очищает результат; повторное открытие требует нового билета',async()=>{
 const {w,open,boxes,views}=fixture();await open();const old=w.snapshot().choices[0];
 await w.select(old);a.ok(w.snapshot().list);
 boxes.set('a',{...boxes.get('a')});empty(w);a.deepEqual(w.snapshot().choices,[]);
 await open();await w.select(old);empty(w);a.equal(views.length,1);
 await w.select(w.snapshot().choices[0]);a.ok(w.snapshot().list);a.equal(views[1][0],boxes.get('a'));
});
