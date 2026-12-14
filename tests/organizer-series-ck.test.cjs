'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const key='binding-key',owner='owner@dept.invalid',guest='guest@dept.invalid',folder='calendar-1';
const master='series-master',selected='series-instance',single='single-meeting';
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
function item(id,type,ck){
 const fields={CalendarItemType:type,UID:id===single?'single-uid':'series-uid',Subject:'Встреча',Location:'Переговорная',
  Start:start,End:end,IsAllDayEvent:false,IsMeeting:true,MeetingRequestWasSent:true,IsCancelled:false,IsRecurring:id!==single,MyResponseType:'Organizer'};
 const children=[t('ItemId',[],{Id:id,ChangeKey:ck}),t('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([name,value])=>field(name,value)),t('Organizer',[mailbox(owner)]),
  t('RequiredAttendees',[t('Attendee',[mailbox(guest)])]),t('EffectiveRights',[field('Modify',true),field('Delete',true)]),
  t('ResponseObjects',[t('CancelCalendarItem')])];
 if(id===master)children.push(t('Recurrence',[t('DailyRecurrence',[field('Interval',1)]),t('NoEndRecurrence',[field('StartDate','2030-07-01')])]));
 if(id===selected)children.push(t('SeriesId',[],{Id:master}),field('RecurrenceId',start));
 return t('CalendarItem',children);
}
function fixture({type='Exception',masterDetailCk='ck-1',masterSeriesCk='ck-1',instanceCk='ck-1'}={}){
 const env=vm.createContext({Intl,URL}),items=[],details=[],writes=[],journal=[];
 for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller','occurrence-controller']){
  const source=fs.readFileSync(`xpi/${name}.js`,'utf8');
  vm.runInContext(source,env,{filename:`${name}.js`});
 }
 const b={key,email:owner,hash:'test-box',ready:true,c:{getProperty:()=>false},rows:[master,selected,single].map(id=>({id,a:start,title:id,organizer:{address:owner},guests:[guest]}))};
 const ctl=new env.OccurrenceController({binding:k=>k===key?b:null,offline:()=>false,ownerStillMatches:()=>true,
  credentials:async()=>null,parser:()=>({parseFromString:doc=>doc}),hash:v=>createHash('sha256').update(v).digest('hex'),
  readJournal:async()=>{journal.push('read');return {};},saveJournal:async()=>{journal.push('save');},async call(box,_auth,op,body){
   assert.equal(box,b);
   if(op==='GetFolder')return response(op,m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:folder})])]));
   if(op!=='GetItem'){writes.push(op);assert.fail(`Неожиданный SOAP: ${op}`);}
   const id=/<t:ItemId Id="([^"]+)"/.exec(body)?.[1],series=body.includes('calendar:RecurrenceId');
   assert.ok([master,selected,single].includes(id),`Неожиданный ItemId: ${id}`);
   items.push([id,series?'series':'detail']);
   const ck=id===master?(series?masterSeriesCk:masterDetailCk):id===selected?instanceCk:'ck-single';
   return response(op,m('Items',[item(id,id===master?'RecurringMaster':id===selected?type:'Single',ck)]));
  }});
 const orgDetail=ctl.orgDetail.bind(ctl);
 ctl.orgDetail=(ctx,id)=>{details.push(id);return orgDetail(ctx,id);};
 return {inspect:id=>ctl.orgInspect(key,id),items,details,journal,noWrites(){
  assert.deepEqual(writes,[],'SOAP-записи');assert.ok(!journal.includes('save'),'записи журнала');assert.equal(ctl.previews.size,0,'токены предпросмотра');
 }};
}
function assertSeriesCard(card,h){
 assert.equal(card.kind,'seriesReadOnly');assert.equal(card.id,master);
 assert.match(card.stamp,/^[a-f0-9]{64}$/);
 assert.deepEqual([card.pending,card.canChange,card.canCancel],[false,true,true]);
 assert.equal(Object.hasOwn(card,'token'),false);
 assert.deepEqual(h.journal,['read']);h.noWrites();
}

test('совпадающий ChangeKey мастера: карточка открывается с мастера и с Exception',async()=>{
 for(const id of [master,selected]){
  const h=fixture();assertSeriesCard(await h.inspect(id),h);
 }
});

test('разные ChangeKey мастера: InvalidResponse с мастера, Exception и Occurrence',async()=>{
 const cases=[[master,'RecurringMaster'],[selected,'Exception'],[selected,'Occurrence']];
 const attempts=cases.map(([id,type])=>({id,type,h:fixture({type,masterDetailCk:'ck-2'})}));
 const results=await Promise.allSettled(attempts.map(({id,h})=>h.inspect(id)));
 for(const {id,h} of attempts){
  assert.deepEqual(h.details,id===master?[master]:[selected,master]);
  assert.deepEqual(h.items,id===master?[[master,'detail'],[master,'series']]:
   [[selected,'detail'],[selected,'series'],[master,'series'],[master,'detail']]);
  assert.deepEqual(h.journal,[]);h.noWrites();
 }
 assert.deepEqual(results.map((result,i)=>[attempts[i].type,result.status,result.reason?.code]),
  cases.map(([,type])=>[type,'rejected','InvalidResponse']));
});

test('собственный ChangeKey исключения не сравнивается с ChangeKey мастера',async()=>{
 const h=fixture({instanceCk:'ck-exception'});assertSeriesCard(await h.inspect(selected),h);
 assert.deepEqual(h.details,[selected,master]);
});

test('разовая встреча читается один раз и сохраняет stamp и права',async()=>{
 const h=fixture(),d=await h.inspect(single);
 assert.equal(Object.hasOwn(d,'kind'),false);assert.equal(d.canChange,true);assert.equal(d.canCancel,true);
 assert.match(d.stamp,/^[a-f0-9]{64}$/);assert.deepEqual(h.items,[[single,'detail']]);assert.deepEqual(h.details,[single]);h.noWrites();
});
