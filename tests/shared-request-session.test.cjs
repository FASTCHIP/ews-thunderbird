'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {createRequestSnapshotSession}=require(require('node:path').resolve('xpi/shared-session.js'));
const day='2026-03-01',next='2026-03-02',end='2026-03-03',utc=d=>d+'T00:00:00.000Z';
const ok={ResponseClass:'Success',ResponseCode:'NoError'};
function freeze(v){
 if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}
 return v;
}
function element(){
 const events=new Map();
 return {children:[],value:'',ownerDocument:{createElement:element},setAttribute(){},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(k,f){events.set(k,f);},
  fire(k='click'){return events.get(k)();},edit(v,k='input'){this.value=v;return this.fire(k);}};
}
function controls(root){
 const [mail,first,last,load,folders,status,list,actions,selection,daily]=root.children;
 return {mail,first,last,load,folders,status,list,actions,selection,daily,
  async open(index){mail.edit(String(index),'change');await load.fire();return folders.children[0];},
  empty(){a.deepEqual([folders.children,actions.children,list.textContent,daily.textContent,selection.textContent,status.textContent],
   [[],[],'','','','Нет данных']);}};
}
function fixture(){
 const root=element(),calls=[],views=[],state={bindings:0};
 function box(label){
  const scope={readerSmtp:label.toLowerCase()+'@local.invalid',gen:3};
  const ownerSmtp='owner@local.invalid',FolderId=label+'&1',handle={...scope,ownerSmtp,FolderId};
  const catalogDriver=Object.freeze({binding(){state.bindings++;return scope;},page(h,offset){
   calls.push(label+' каталог '+offset);
   const rows=[{key:'key',label:'Группа',ownerSmtp,FolderId}];
   state.rows=rows;state.page?.();return {...scope,offset,complete:!state.page,rows};
  }});
  const readDriver=Object.freeze({binding(key){state.bindings++;return key==='key'?handle:null;},
   identity(h){
    calls.push(label+' identity');a.equal(this,readDriver);a.equal(h,handle);
    const reply=freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
    state.saved??=reply;return state.replay||reply;
   },folder(h){
    calls.push(label+' folder');a.equal(this,readDriver);a.equal(h,handle);
    const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read','true']]};
    return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...ok,Folders:[{CalendarFolder}]}}]});
   },calendarView(...args){
    calls.push(label+' view');views.push(args);a.equal(this,readDriver);a.equal(args[0],handle);
    const [,folderId,from,to]=args;
    const Items=[{CalendarItem:{ItemId:{Id:'event'},ParentFolderId:{Id:folderId},Start:from,End:to,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
    const RootFolder={Items,TotalItemsInView:'1',IncludesLastItemInRange:'true'};
    const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...ok,RootFolder}}]});
    return state.pause?state.pause(reply):reply;
   }});
  return {label,binding:{...scope},catalogDriver,readDriver};
 }
 const A=box('A'),entries=[A,box('B')],session=createRequestSnapshotSession(root,entries),ui=controls(root);
 ui.first.edit(day);ui.last.edit(day);ui.mail.edit('0','change');
 return {root,session,ui,A,entries,state,calls,views};
}
const full=label=>['identity','folder','view','identity','folder'].map(op=>label+' '+op);
test('A → B → A: период, точный XML и история исходных снимков',async()=>{
 const {ui,calls,views,state}=fixture();
 async function check(button,label,start,stop){
  await button.fire();const from=utc(start),to=utc(stop);
  a.equal(ui.list.textContent,from+' — '+to);
  const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
   '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
   '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
   `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
   `<m:ParentFolderIds><t:FolderId Id="${label}&amp;1"/></m:ParentFolderIds></m:FindItem>`;
  a.deepEqual(views.at(-1).slice(1),[label+'&1',from,to,xml]);
 }
 const old=await ui.open(0);await check(old,'A',day,next);
 await check(ui.actions.children[2],'A',next,end);
 const b=await ui.open(1);await old.fire();await check(b,'B',next,end);
 const back=await ui.open(0);await b.fire();state.replay=state.saved;await back.fire();
 a.equal(ui.list.textContent,'');delete state.replay;await check(back,'A',next,end);
 a.deepEqual(calls,['A каталог 0',...full('A'),...full('A'),'B каталог 0',...full('B'),'A каталог 0','A identity',...full('A')]);
});
for(const target of ['binding','entry'])for(const phase of ['до каталога','между страницами','до чтения','при чтении','при отрисовке']){
 test(`Равная копия ${target} ${phase}: восстановление не возвращает доступ`,async()=>{
  const {ui,A,entries,state,calls,session}=fixture(),binding=A.binding;
  function replace(){if(target==='entry')entries[0]={...A};else A.binding={...binding};}
  const expected=[];
  if(phase==='до каталога')replace();else expected.push('A каталог 0');
  if(phase==='между страницами')state.page=replace;
  await ui.load.fire();const [choice]=ui.folders.children;
  if(phase==='до чтения'){replace();await choice.fire();}
  if(phase==='при чтении'){
   state.pause=async reply=>{replace();return reply;};await choice.fire();expected.push(...full('A').slice(0,3));
  }
  if(phase==='при отрисовке'){
   await choice.fire();a.ok(ui.list.textContent);expected.push(...full('A'));replace();session.render();
  }
  ui.empty();entries[0]=A;A.binding=binding;delete state.page;session.render();await choice?.fire();await ui.load.fire();
  ui.empty();a.deepEqual(calls,expected);
 });
}
for(const between of [false,true])test('Отзыв '+(between?'между страницами':'до загрузки')+': обход остановлен',async()=>{
 const {root,session,ui,state,calls}=fixture();
 if(between)state.page=session.revoke;else session.revoke();
 await ui.load.fire();const before=state.bindings;
 await ui.load.fire();session.render();ui.empty();controls(root).empty();
 a.equal(state.bindings,before);a.deepEqual(calls,between?['A каталог 0']:[]);
});
test('rebind того же драйвера не разрешает повтор снимка identity',async()=>{
 const {root,session,entries,ui,state,calls}=fixture();
 await (await ui.open(0)).fire();a.ok(ui.list.textContent);
 session.rebind(entries);const fresh=controls(root);state.replay=state.saved;
 await (await fresh.open(0)).fire();a.equal(fresh.list.textContent,'');
 a.deepEqual(calls,['A каталог 0',...full('A'),'A каталог 0','A identity']);
});
test('После rebind проверяется элемент нового массива, а не прежнего',async()=>{
 const {root,session,entries,A,calls}=fixture(),fresh=[A];
 session.rebind(fresh);entries[0]={...A};const ui=controls(root),choice=await ui.open(0);
 await choice.fire();a.ok(ui.list.textContent);const old=ui.actions.children;
 fresh[0]={...A};session.render();ui.empty();fresh[0]=A;
 for(const button of [choice,...old,ui.load])await button.fire();
 ui.empty();a.deepEqual(calls,['A каталог 0',...full('A')]);
});
test('rebind и отзыв: старые обработчики и поздний ответ не затрагивают новый выбор',async()=>{
 const {root,session,entries,ui,calls,state}=fixture(),old=await ui.open(0);
 const gate=Promise.withResolvers(),started=Promise.withResolvers();
 state.pause=reply=>{started.resolve(true);return gate.promise.then(()=>reply);};
 const pending=old.fire();a.equal(await Promise.race([started.promise,pending]),true);delete state.pause;
 session.rebind(entries);ui.empty();const fresh=controls(root);await (await fresh.open(1)).fire();
 const before=state.bindings;await old.fire();await ui.load.fire();a.equal(state.bindings,before);
 gate.resolve();await pending;a.equal(fresh.list.textContent,utc(day)+' — '+utc(next));
 const stale=[fresh.load,...fresh.folders.children,...fresh.actions.children];session.revoke();
 for(const button of stale)await button.fire();fresh.empty();controls(root).empty();
 a.deepEqual(calls,['A каталог 0',...full('A').slice(0,3),'B каталог 0',...full('B')]);
});

for(const legacyFirst of [true,false])test('Нельзя перенести старую identity между сеансами: '+legacyFirst,async()=>{
 const {createSharedSession}=require(require('node:path').resolve('xpi/shared-session.js'));
 const {A,entries,ui,state,calls}=fixture(),root=element();
 createSharedSession(root,entries);const legacy=controls(root);legacy.first.edit(day);legacy.last.edit(day);
 const [first,second]=legacyFirst?[legacy,ui]:[ui,legacy];
 await (await first.open(0)).fire();a.ok(first.list.textContent);a.equal(calls.length,6);
 calls.length=0;state.replay=freeze({...state.saved});
 await (await second.open(0)).fire();a.equal(second.list.textContent,'');
 a.deepEqual(calls,['A каталог 0','A identity']);
});
test('Исходная страница отозвана в момент получения CalendarView, даже если восстановлена микрозадачей',async()=>{
 const {ui,state,calls}=fixture(),choice=await ui.open(0);
 const gate=Promise.withResolvers(),ready=Promise.withResolvers();
 state.pause=reply=>{ready.resolve({reply});return gate.promise;};
 const pending=choice.fire(),start=await Promise.race([ready.promise,pending]);a.ok(start?.reply);
 const original=state.rows[0];state.rows[0]={...original};gate.resolve(start.reply);
 queueMicrotask(()=>{state.rows[0]=original;});await pending;a.equal(state.rows[0],original);
 a.deepEqual(calls,['A каталог 0',...full('A').slice(0,3)]);ui.empty();
});
