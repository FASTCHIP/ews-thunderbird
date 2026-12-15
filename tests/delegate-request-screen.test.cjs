'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createRequestSnapshotScreen}=require(resolve('xpi/shared-screen.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const day='2026-03-31',next='2026-04-01',after='2026-04-02';
const utc=(date,h='00')=>`${date}T${h}:00:00.000Z`;
const success={ResponseClass:'Success',ResponseCode:'NoError'};
const unknown='Нет данных',busy='Занято (UTC). Остальное неизвестно.';
const empty='За период событий не получено. Доступность неизвестна.';
function xml(id,from,to){
 return '<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
  '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/>'+
  '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
  '</t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${id}"/></m:ParentFolderIds></m:FindItem>`;
}
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);
  Object.freeze(value);
 }
 return value;
}
function fixture(){
 const calls=[],history=[];
 let bindings=0;
 function element(tag){
  const events=new Map();let text='';
  return {ownerDocument:{createElement:element},children:[],value:'',
   setAttribute(k,v){history.push([tag+':'+k,v]);},replaceChildren(...nodes){this.children=nodes;},
   addEventListener(k,f){events.set(k,f);},fire(k='click'){return events.get(k)();},
   edit(value,k='input'){this.value=value;this.fire(k);},
   set textContent(v){text=v;history.push([tag,v]);},get textContent(){return text;}
  };
 }
 function box(name,start,end){
  const readerSmtp=`${name}@dept.invalid`,scope=freeze({readerSmtp,gen:7});
  const ownerSmtp=`owner-${name}@dept.invalid`,FolderId=`${name}&1`,key='same';
  const handle=freeze({...scope,ownerSmtp,FolderId}),state={handle,reads:0};
  const driver={binding(){bindings++;return scope;},page(...args){
   calls.push(['page',...args]);
   return {...scope,offset:0,complete:true,rows:[{key,label:'Группа',ownerSmtp,FolderId}]};
  }};
  const source={binding(k){bindings++;return k===key?state.handle:null;},identity(...args){
   calls.push(['identity',...args]);
   return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
  },folder(...args){
   calls.push(['folder',...args]);
   const read=++state.reads===state.deny?'false':'true';
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
  },calendarView(...args){
   calls.push(['calendarView',...args]);
   const [,,from,to]=args,date=from.slice(0,10);
   const CalendarItem={ItemId:{Id:'event'},ParentFolderId:{Id:FolderId},Start:utc(date,start),End:utc(date,end),
    IsCancelled:'false',LegacyFreeBusyStatus:'Busy'};
   const Items=state.empty?[]:[{CalendarItem}];
   const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
   const reply=freeze({...scope,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
   if(!state.gate)return reply;
   const {entered,release}=state.gate;delete state.gate;
   entered.resolve(true);return release.promise.then(()=>reply);
  }};
  async function review(){
   const decision=await policy.recheck(readerSmtp,ownerSmtp,FolderId,{
    binding:()=>source.binding(key),now:()=>15,evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,
     calendarPermission:'Editor',sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})
   });
   assert.equal(decision,'review-required');
  }
  function full(date=day){
   const from=utc(date),to=utc(date===day?next:after),proof=[['identity',handle],['folder',handle]];
   return [...proof,['calendarView',handle,FolderId,from,to,xml(`${name}&amp;1`,from,to)],...proof];
  }
  const result=(date=day)=>[busy,`${utc(date,start)} — ${utc(date,end)}`,`${date} ${start}:00:00.000 — ${end}:00:00.000`];
  return {mailbox:{...scope,label:name,source,driver},state,review,full,result,page:[['page',scope,0]]};
 }
 const root=element('div'),A=box('a','09','10'),B=box('b','14','15');
 const screen=createRequestSnapshotScreen(root,[A.mailbox,B.mailbox]);
 function controls(){
  const [mail,first,last,load,choices,status,list,actions,selection,daily]=root.children;
  const action=label=>actions.children.find(n=>n.textContent===label);
  const output=()=>[status.textContent,list.textContent,daily.textContent];
  function check(expected=[],result=[unknown,'','']){
   assert.deepEqual(calls,expected);
   calls.forEach((call,i)=>assert.equal(call[1],expected[i][1]));
   calls.length=0;
   assert.deepEqual(output(),result);
   assert.doesNotMatch(JSON.stringify(history),/свободно|review-required|@dept|FindItem/i);
   for(const [tag,text] of history){
    if(tag==='pre:aria-label')assert.equal(text,'Интервалы по дням (UTC)');
    if(tag==='pre'&&text)assert.ok(result.slice(1).includes(text),text);
    if(!result[1])assert.doesNotMatch(text,/Занято|Показана занятость/i);
   }
   history.length=0;
  }
  async function open(box){
   mail.edit(mail.children.find(n=>n.textContent===box.mailbox.label).value,'change');
   assert.equal(choices.children.length,0);assert.equal(selection.textContent,'');check();
   await load.fire();check(box.page);
   assert.deepEqual(choices.children.map(n=>n.textContent),['Группа']);
   return choices.children[0];
  }
  async function pause(box,button){
   const entered=Promise.withResolvers(),release=Promise.withResolvers();
   box.state.gate={entered,release};
   const job=button.fire();
   assert.equal(await Promise.race([entered.promise,job]),true);
   check(box.full().slice(0,3));
   return async()=>{release.resolve();await job;};
  }
  return {first,last,choices,action,open,check,output,pause};
 }
 const ui=controls();ui.first.edit(day);ui.last.edit(day,'change');
 return {A,B,box,screen,controls,ui,bindings:()=>bindings};
}

test('Экран снимков запросов делегата',async t=>{
 assert.equal(typeof createRequestSnapshotScreen,'function','Нет экспорта createRequestSnapshotScreen');
 await t.test('Два ящика с общим ключом и следующий период: точный XML пятым аргументом',async()=>{
  const {A,B,ui,screen}=fixture(),old=await ui.open(A);
  await old.fire();ui.check(A.full(),A.result());
  const choice=await ui.open(B);await old.fire();ui.check();
  await choice.fire();ui.check(B.full(),B.result());
  const job=ui.action('Следующий период').fire();
  assert.deepEqual(ui.output(),[unknown,'','']);await job;
  assert.deepEqual([ui.first.value,ui.last.value],[next,next]);
  ui.check(B.full(next),B.result(next));
  await choice.fire();ui.check([],B.result(next));
  screen.revoke();ui.check();
 });
 await t.test('review-required не заменяет Read=false после CalendarView; пустой ответ не означает доступность',async()=>{
  const {A,ui,screen}=fixture(),choice=await ui.open(A);
  await choice.fire();ui.check(A.full(),A.result());await A.review();
  A.state.reads=0;A.state.deny=2;
  const job=ui.action('Обновить период').fire();
  assert.deepEqual(ui.output(),[unknown,'','']);await job;ui.check(A.full());
  delete A.state.deny;screen.render();ui.check();
  A.state.empty=true;await choice.fire();ui.check(A.full(),[empty,'','']);
 });
 await t.test('Равная копия привязки при незавершённом чтении отзывает выбор и поздний ответ',async()=>{
  const {A,ui,screen}=fixture(),choice=await ui.open(A);
  await choice.fire();ui.check(A.full(),A.result());
  const finish=await ui.pause(A,choice),original=A.state.handle;
  A.state.handle=Object.freeze({...original});await finish();ui.check();
  assert.equal(ui.choices.children.length,0);
  A.state.handle=original;screen.render();await choice.fire();ui.check();
  assert.equal(ui.choices.children.length,0);
 });
 await t.test('После rebind старый обработчик и поздний ответ не затрагивают новый экран',async()=>{
  const {A,box,ui,screen,controls,bindings}=fixture(),old=await ui.open(A);
  const finish=await ui.pause(A,old),replacement=box('a','16','17');
  screen.rebind([replacement.mailbox]);ui.check();
  const fresh=controls();assert.deepEqual([fresh.first.value,fresh.last.value],[day,day]);
  const choice=await fresh.open(replacement);await choice.fire();
  fresh.check(replacement.full(),replacement.result());
  const before=bindings();await old.fire();assert.equal(bindings(),before);
  fresh.check([],replacement.result());await finish();fresh.check([],replacement.result());
  screen.render();fresh.check([],replacement.result());ui.check();
 });
});
