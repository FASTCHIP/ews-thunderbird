'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const key='binding-key',owner='owner@dept.invalid',guest='guest@dept.invalid',folder='calendar-1';
const master='series-master',selected='series-instance';
const start='2030-07-01T13:00:00Z',end='2030-07-01T14:00:00Z';
const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
const t=node('http://schemas.microsoft.com/exchange/services/2006/types');
const m=node('http://schemas.microsoft.com/exchange/services/2006/messages');
const s=node('http://schemas.xmlsoap.org/soap/envelope/');
const field=(name,value)=>t(name,[],{},String(value));
const mailbox=email=>t('Mailbox',[field('RoutingType','SMTP'),field('EmailAddress',email)]);
function response(op,content){
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),content],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
function item(id,ck){
 const fields={CalendarItemType:id===master?'RecurringMaster':'Exception',UID:'series-uid',Subject:'Встреча',Location:'Переговорная',
  Start:start,End:end,IsAllDayEvent:false,IsMeeting:true,MeetingRequestWasSent:true,IsCancelled:false,IsRecurring:true,MyResponseType:'Organizer'};
 const children=[t('ItemId',[],{Id:id,ChangeKey:ck}),t('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([name,value])=>field(name,value)),t('Organizer',[mailbox(owner)]),
  t('RequiredAttendees',[t('Attendee',[mailbox(guest)])]),t('EffectiveRights',[field('Modify',true),field('Delete',true)]),
  t('ResponseObjects',[t('CancelCalendarItem')])];
 if(id===master)children.push(t('Recurrence',[t('DailyRecurrence',[field('Interval',1)]),t('NoEndRecurrence',[field('StartDate','2030-07-01')])]));
 else children.push(t('SeriesId',[],{Id:master}),field('RecurrenceId',start));
 return t('CalendarItem',children);
}
function fixture(id,[firstCk,secondCk],instanceCk='ck-1'){
 const env=vm.createContext({Intl,URL}),calls=[],journal=[],cardTimes=[];
 for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller','occurrence-controller']){
  const source=fs.readFileSync(`xpi/${name}.js`,'utf8');
  vm.runInContext(source,env,{filename:`${name}.js`});
 }
 const utcToWall=env.Recurrence.utcToWall;
 env.Recurrence.utcToWall=(instant,...args)=>{cardTimes.push(instant);return utcToWall(instant,...args);};
 const b={key,email:owner,hash:'test-box',ready:true,c:{getProperty:()=>false},rows:[master,selected].map(itemId=>({id:itemId,a:start,title:itemId,organizer:{address:owner},guests:[guest]}))};
 const rowsBefore=structuredClone(b.rows);
 // С мастера первым читается detail, с Exception — метаданные серии.
 const [masterDetailCk,masterSeriesCk]=id===master?[firstCk,secondCk]:[secondCk,firstCk];
 const ctl=new env.OccurrenceController({binding:k=>k===key?b:null,offline:()=>false,ownerStillMatches:()=>true,
  credentials:async()=>null,parser:()=>({parseFromString:doc=>doc}),hash:v=>createHash('sha256').update(v).digest('hex'),
  readJournal:async()=>{journal.push('read');return {};},saveJournal:async()=>{journal.push('save');},async call(box,_auth,op,body){
   assert.equal(box,b);
   if(op==='GetFolder'){calls.push([op]);return response(op,m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:folder})])]));}
   const itemId=/<t:ItemId Id="([^"]+)"/.exec(body)?.[1],series=body.includes('calendar:RecurrenceId');
   calls.push([op,itemId,series?'series':'detail']);
   assert.equal(op,'GetItem','только чтение SOAP');
   assert.ok([master,selected].includes(itemId),`Неожиданный ItemId: ${itemId}`);
   const ck=itemId===master?(series?masterSeriesCk:masterDetailCk):instanceCk;
   return response(op,m('Items',[item(itemId,ck)]));
  }});
 return {inspect:()=>ctl.orgInspect(key,id),assertReadOnly(cardBuilt){
  const detail=itemId=>['GetItem',itemId,'detail'],series=itemId=>['GetItem',itemId,'series'];
  assert.deepEqual(calls,[['GetFolder'],['GetFolder'],...(id===master?[detail(master),series(master)]:
   [detail(selected),series(selected),series(master),detail(master)])]);
  assert.deepEqual(journal,cardBuilt?['read']:[],'только чтение журнала для готовой карточки');
  assert.equal(ctl.previews.size,0,'нет токенов предпросмотра');
  assert.deepEqual(b.rows,rowsBefore,'дерево не изменилось');
  assert.deepEqual(cardTimes,cardBuilt?[start,end]:[],'построение карточки');
 }};
}
async function assertCard(h){
 const card=await h.inspect();
 assert.equal(card.kind,'seriesReadOnly');assert.equal(card.id,master);
 assert.match(card.stamp,/^[a-f0-9]{64}$/);
 assert.deepEqual([card.pending,card.canChange,card.canCancel],[false,true,true]);
 assert.equal(Object.hasOwn(card,'token'),false);
 h.assertReadOnly(true);
}

test('совпадающие непустые ChangeKey: карточка с мастера и с Exception',async()=>{
 for(const id of [master,selected])await assertCard(fixture(id,['ck-1','ck-1']));
});
for(const [label,keys] of [
 ['пустой ChangeKey только в первом чтении мастера',['','ck-1']],
 ['пустой ChangeKey только во втором чтении мастера',['ck-1','']],
 ['оба ChangeKey мастера пусты',['','']],
 ['два непустых ChangeKey мастера различаются',['ck-1','ck-2']],
])test(`${label}: InvalidResponse`,async()=>{
 for(const id of [master,selected]){
  const h=fixture(id,keys);
  await assert.rejects(h.inspect(),{code:'InvalidResponse'},id);
  h.assertReadOnly(false);
 }
});
test('собственный непустой ChangeKey Exception не сверяется с мастером',async()=>{
 await assertCard(fixture(selected,['ck-1','ck-1'],'ck-exception'));
});
