'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const sources=['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller','organizer-ui']
 .map(name=>{const filename=`xpi/${name}.js`;return [readFileSync(filename,'utf8'),{filename}];});
const key='binding',id='series-master',folder='calendar';
const owner='owner@example.invalid',guest='guest@example.invalid';
const start='2030-07-01T09:00:00Z',end='2030-07-01T10:00:00Z';
const warning163='В Thunderbird 163 запись в Exchange отключена.';
const readOnlyCaption='Мастер серии — только чтение';
const denied='Предпросмотр недоступен: карточка не разрешает изменение серии.';

const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>({
 namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null
});
const t=node('http://schemas.microsoft.com/exchange/services/2006/types');
const m=node('http://schemas.microsoft.com/exchange/services/2006/messages');
const s=node('http://schemas.xmlsoap.org/soap/envelope/');
const field=(name,value)=>t(name,[],{},String(value));
const mailbox=email=>t('Mailbox',[field('RoutingType','SMTP'),field('EmailAddress',email)]);
function response(op,content){
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),content],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function master(modify){
 const fields={CalendarItemType:'RecurringMaster',UID:'series-uid',Subject:'Тема серии',Location:'Зал',
  Start:start,End:end,IsAllDayEvent:false,IsMeeting:true,MeetingRequestWasSent:true,IsCancelled:false,
  IsRecurring:true,MyResponseType:'Organizer'};
 return response('GetItem',m('Items',[t('CalendarItem',[
  t('ItemId',[],{Id:id,ChangeKey:'ck-master'}),t('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([name,value])=>field(name,value)),t('StartTimeZone',[],{Id:'UTC'}),
  t('Organizer',[mailbox(owner)]),t('RequiredAttendees',[t('Attendee',[mailbox(guest)])]),
  t('EffectiveRights',[field('Modify',modify)]),
  t('Recurrence',[t('DailyRecurrence',[field('Interval',1)]),t('NoEndRecurrence',[field('StartDate','2030-07-01')])])
 ])]));
}

function element(){return {value:'',textContent:'',hidden:false,disabled:false,dataset:{},addEventListener(){}};}
function fixture({modify=true,writeWarning='',pending=false}={}){
 const ids=['owner','status','orgLoad','orgEvent','orgDetail','orgAbout','orgWarning','writeWarning',
  'orgMasterEdit','orgMasterSubject','orgMasterLocation','orgMasterAudience','orgMasterMessage',
  'orgMasterPreviewBtn','orgMasterConfirmBtn'];
 const nodes=Object.fromEntries(ids.map(name=>[name,element()])), $=name=>nodes[name]??null;
 const buttons=['orgLoad','orgMasterPreviewBtn','orgMasterConfirmBtn'].map($);
 const calls=[],network=[],writes=[];
 const forbid=(log,label)=>(...args)=>{log.push(args);assert.fail(label);};
 const transport=forbid(network,'Неожиданный сетевой вызов');
 const env=vm.createContext({$,busy:false,fetch:transport,RosterUI:{clear(){}},PlannerUI:{setEdit(){}},
  async work(fn){
   env.busy=true;
   for(const button of buttons)button.disabled=true;
   try{return await fn();}finally{
    env.busy=false;
    // Как lock(false) в meetings.js: признак unavailable переживает разблокировку.
    for(const button of buttons)button.disabled=button.dataset.unavailable==='yes';
   }
  }});
 for(const [source,options] of sources)vm.runInContext(source,env,options);
 const hash=value=>createHash('sha256').update(value).digest('hex');
 const binding={key,email:owner,hash:hash(key),rows:[{id,a:start,title:'Тема серии',
  itemType:'RecurringMaster',organizer:{address:owner},guests:[guest]}]};
 const journal={};
 const ctl=new env.OrganizerController({hash,readJournal:async()=>journal,
  saveJournal:forbid(writes,'Неожиданная запись в журнал'),call:transport});
 if(pending)journal[ctl.guardKey(binding,id)]={state:'pending',orgOp:'masterChange',item:id,at:Date.now()};
 const detail=master(modify);
 const calendar=response('GetFolder',m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:folder})])]));
 // orgInspect разбирает локальные ответы; транспорт и запись в журнал запрещены.
 ctl.io=async box=>{
  assert.equal(box,key);
  return {b:binding,parser:{parseFromString:doc=>doc},call:transport,read(op){
   if(op==='GetFolder')return calendar;
   assert.equal(op,'GetItem');
   return detail;
  }};
 };
 let card;
 env.api=new Proxy({},{get(_target,name){return async(...args)=>{
  calls.push([name,...args]);
  if(name==='orgInspect')return card=await ctl.orgInspect(...args);
  assert.fail(`Неожиданный вызов API: ${name}`);
 };}});
 $('owner').value=key;
 $('orgEvent').value=id;
 $('writeWarning').textContent=writeWarning;
 env.OrganizerUI.bind();
 return {$,async open(){
  await $('orgLoad').onclick();
  assert.equal($('orgDetail').hidden,false);
  assert.equal($('orgMasterEdit').hidden,false);
  assert.equal(card.id,id);
  assert.ok(card.stamp);
  return card;
 },assertState(caption,disabled,message){
  assert.equal($('orgAbout').textContent.split('\n')[0],caption);
  assert.equal($('orgMasterPreviewBtn').disabled,disabled);
  assert.equal($('orgMasterPreviewBtn').dataset.unavailable,disabled?'yes':undefined);
  assert.equal($('orgMasterMessage').textContent,message);
 },async tryEdit(){
  $('orgMasterSubject').value='Новая тема';
  $('orgMasterAudience').value='SendToNone';
  // Обходим disabled: корректный черновик всё равно не должен дойти до API.
  await $('orgMasterPreviewBtn').onclick();
  await $('orgMasterConfirmBtn').onclick();
 },assertReadOnlyCalls(){
  assert.deepEqual(calls,[['orgInspect',key,id]]);
  assert.deepEqual(network,[]);
  assert.deepEqual(writes,[]);
 }};
}

test('права есть, writeWarning пуст: мастер доступен для правки темы и места',async()=>{
 const h=fixture();
 const card=await h.open();
 assert.equal(card.canChange,true);
 assert.equal(card.pending,false);
 h.assertState('Мастер серии — изменение темы и места',false,'');
 h.assertReadOnlyCalls();
});

test('Modify=false: мастер только для чтения, причина видна, сетевых вызовов нет',async()=>{
 const h=fixture({modify:false});
 const card=await h.open();
 assert.equal(card.canChange,false);
 assert.equal(card.pending,false);
 h.assertState(readOnlyCaption,true,denied);
 await h.tryEdit();
 h.assertReadOnlyCalls();
});

test('writeWarning Thunderbird 163: мастер только для чтения, без предпросмотра и записи',async()=>{
 const h=fixture({writeWarning:warning163});
 const card=await h.open();
 assert.equal(card.canChange,true);
 h.assertState(readOnlyCaption,true,'');
 assert.ok(h.$('orgWarning').textContent.includes(warning163));
 await h.tryEdit();
 h.assertReadOnlyCalls();
});

test('pending-запись мастера: мастер только для чтения, причина видна',async()=>{
 const h=fixture({pending:true});
 const card=await h.open();
 assert.equal(card.pending,true);
 assert.equal(card.canChange,false);
 h.assertState(readOnlyCaption,true,denied);
 await h.tryEdit();
 h.assertReadOnlyCalls();
});
