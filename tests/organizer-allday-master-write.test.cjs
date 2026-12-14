'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const controllerFile='xpi/organizer-controller.js';
const controllerSource=readFileSync(controllerFile,'utf8');
const scripts=['core','meeting-wire','roster-wire','organizer-wire','meeting-controller'].map(name=>{
 const filename=`xpi/${name}.js`;
 return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
const owner='owner@example.invalid',guest='guest@example.invalid',extra='new@example.invalid';
const id='item-1',folder='calendar-1';
const allDayFault={code:'OrganizerAllDay'},uncertain={code:'OrganizerUncertain'};
const hash=value=>createHash('sha256').update(value).digest('hex');
const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
 children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:k=>attrs[k]??null});

function fixture(kind,{allDay=true,pending=false,wireReads=false,source=controllerSource}={}){
 const env=vm.createContext({});
 for(const script of scripts)script.runInContext(env);
 vm.runInContext(source,env,{filename:controllerFile});
 const {Ews:E,OrganizerWire:O,RosterWire:R,OrganizerController}=env;
 const t=node(E.t),m=node(E.m),s=node(E.soap);
 const master=kind==='masterChange'||kind==='masterRosterChange',roster=kind==='masterRosterChange';
 const type=master?'RecurringMaster':'Single';
 const start=allDay?'2030-07-01T00:00:00.000Z':'2030-07-01T09:00:00.000Z';
 const end=allDay?'2030-07-02T00:00:00.000Z':'2030-07-01T10:00:00.000Z';
 let subject='Старая тема',ck='ck1',members=[guest];
 const reply=(op,...fields)=>({documentElement:s('Envelope',[s('Body',[m(op+'Response',[
  m('ResponseMessages',[m(op+'ResponseMessage',[m('ResponseCode','NoError'),...fields],{ResponseClass:'Success'})])
 ])])])});
 const itemId=()=>t('ItemId',[],{Id:id,ChangeKey:ck});
 const mailbox=email=>t('Mailbox',[t('EmailAddress',email)]);
 const item=()=>{
  const fields={UID:'uid-1',Subject:subject,Location:'Зал',Start:start,End:end,CalendarItemType:type,
   IsAllDayEvent:String(allDay),IsRecurring:String(master),IsMeeting:'true',IsCancelled:'false',
   MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
  return t('CalendarItem',[itemId(),t('ParentFolderId',[],{Id:folder}),
   ...Object.entries(fields).map(([name,value])=>t(name,value)),t('Organizer',[mailbox(owner)]),
   t('RequiredAttendees',members.map(email=>t('Attendee',[mailbox(email)]))),
   t('EffectiveRights',[t('Modify','true'),t('Delete','true')]),t('ResponseObjects',[t('CancelCalendarItem')])]);
 };
 const details=()=>reply('GetItem',m('Items',[item()]));
 const b={key:owner,email:owner,hash:'synthetic-mailbox',ready:true,gen:1,c:{getProperty:()=>false},
  // CalendarView не содержит мастеров. Для одиночной встречи флаг кэша называется dateOnly.
  rows:master?[]:[{id,itemType:type,dateOnly:allDay,title:subject,a:start,organizer:{address:owner},guests:[{address:guest}]}]};
 const trace=[],soap=[],saves=[];
 const parser={parseFromString:doc=>doc};
 const sibling={state:'pending',orgOp:'change',item:'other-item',sig:hash('other-signature'),at:Date.now(),ack:false};
 let entries={};
 const ctl=new OrganizerController({binding:key=>key===b.key?b:null,offline:()=>false,ownerStillMatches:box=>box===b,
  credentials:async()=>null,parser:()=>parser,hash,refresh:()=>trace.push('refresh'),
  readJournal:async()=>{trace.push('readJournal');return structuredClone(entries);},
  saveJournal:async(_,next)=>{trace.push('saveJournal');entries=structuredClone(next);saves.push(structuredClone(entries));},
  call:async(_b,_auth,op)=>{
   soap.push(op);trace.push(op);
   if(wireReads&&op==='GetFolder')return reply(op,m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:folder})])]));
   if(wireReads&&op==='GetItem')return details();
   assert.equal(op,'UpdateItem');
   ck='ck2';
   if(roster)members=[guest,extra];else subject='Новая тема';
   return reply(op,m('Items',[t('CalendarItem',[itemId()])]),m('ConflictResults',[t('Count','0')]));
  }});
 if(!wireReads){
  // Подставляем только исходные чтения: транспорт, журнал и обработка ACK остаются наблюдаемыми.
  ctl.owned=async()=>{trace.push('owned');return folder;};
  ctl.orgDetail=async(ctx,itemId)=>{trace.push('detail');return O.detail(ctx.parser,details(),itemId);};
 }
 const d=O.detail(parser,details(),id);
 const stamp=ctl.versionStamp(b,d),alias=ctl.guardKey(b,id),otherAlias=ctl.guardKey(b,sibling.item);
 const values={subject:roster?subject:'Новая тема',location:d.location};
 const p={key:b.key,binding:b,bindingGen:b.gen,kind,id,stamp,ck:d.ck,values};
 if(roster)p.plan=R.plan(owner,d.att,{required:[guest,extra],optional:[],resources:[]},false,false);
 else if(master)Object.assign(p,{change:{subject:values.subject},audience:'SendToNone'});
 entries[otherAlias]=sibling;
 if(pending)entries[alias]={state:'pending',orgOp:kind,item:id,sig:hash('earlier-signature'),at:sibling.at,ack:false};
 const before=structuredClone(entries);
 const remember=ctl.remember.bind(ctl);
 ctl.remember=(...args)=>{trace.push('remember');return remember(...args);};
 return {ctl,p,trace,soap,saves,alias,otherAlias,before,entries:()=>entries};
}

function unchanged(h,trace,soap=[]){
 assert.deepEqual(h.trace,trace);
 assert.deepEqual(h.soap,soap);
 assert.equal(h.saves.length,0);
 assert.deepEqual(h.entries(),h.before);
 assert.equal(h.ctl.previews.size,0);
}

for(const kind of ['masterChange','masterRosterChange']){
 // Правка координатора после полного прогона: pending у мастера обязан отклоняться до чтения сервера
 // (контракт organizer-master-roster-restart), поэтому причина там OrganizerUncertain, а вседневный
 // барьер проверяется на пути без pending, где деталь всё равно читается.
 test(`${kind}: мастер на весь день с pending отклоняется до чтения сервера`,async()=>{
  const h=fixture(kind,{pending:true});
  await assert.rejects(h.ctl.orgSubmit(h.p),uncertain);
  unchanged(h,['readJournal']);
 });
 test(`${kind}: мастер на весь день без pending отклоняется до журнала и транспорта записи`,async()=>{
  const h=fixture(kind,{pending:false});
  await assert.rejects(h.ctl.orgSubmit(h.p),allDayFault);
  unchanged(h,['readJournal','owned','detail']);
 });
 test(`${kind}: свежий IsAllDayEvent блокирует запись после чтений SOAP`,async()=>{
  const h=fixture(kind,{wireReads:true}),soap=['GetFolder','GetFolder','GetItem'];
  await assert.rejects(h.ctl.orgSubmit(h.p),allDayFault);
  unchanged(h,['readJournal',...soap],soap);
 });
 test(`${kind}: часовой мастер с pending сохраняет OrganizerUncertain`,async()=>{
  const h=fixture(kind,{allDay:false,pending:true});
  await assert.rejects(h.ctl.orgSubmit(h.p),uncertain);
  unchanged(h,['readJournal']);
 });
 test(`${kind}: часовой мастер без pending отправляется и проверяется`,async()=>{
  const h=fixture(kind,{allDay:false});
  assert.deepEqual(structuredClone(await h.ctl.orgSubmit(h.p)),{accepted:true,verified:true,duplicate:false});
  assert.deepEqual(h.trace,['readJournal','owned','detail','readJournal','readJournal','readJournal','saveJournal','UpdateItem',
   'readJournal','saveJournal','detail','readJournal','saveJournal','refresh']);
  assert.deepEqual(h.soap,['UpdateItem']);
  assert.equal(h.saves.length,3);
  const record=h.saves[0][h.alias];
  assert.equal(record.orgOp,kind);
  assert.equal(record.ack,false);
  assert.deepEqual(h.saves[1][h.alias],{...record,ack:true});
  assert.deepEqual(h.entries(),{...h.before,[record.sig]:{state:'sent',at:h.entries()[record.sig].at,verified:true}});
  for(const snapshot of h.saves)assert.deepEqual(snapshot[h.otherAlias],h.before[h.otherAlias]);
 });
}

for(const kind of ['change','cancel'])for(const allDay of [true,false]){
 test(`${kind}: одиночная встреча с pending, весь день=${allDay}, без SOAP`,async()=>{
  const h=fixture(kind,{pending:true,allDay});
  await assert.rejects(h.ctl.orgSubmit(h.p),allDay?allDayFault:uncertain);
  unchanged(h,['readJournal']);
 });
}

test('Негативный контроль в VM: без барьера мастер на весь день доходит до UpdateItem и сохранений',async()=>{
 const gate="    if(d.allDay!==false)this.fail('OrganizerAllDay');\n    const pending=await this.get(b,alias,check);";
 assert.equal(controllerSource.split(gate).length,2);
 const source=controllerSource.replace(gate,'    const pending=await this.get(b,alias,check);');
 for(const kind of ['masterChange','masterRosterChange']){
  const h=fixture(kind,{source});
  await assert.rejects(h.ctl.orgSubmit(h.p),uncertain);
  assert.deepEqual(h.soap,['UpdateItem']);
  assert.equal(h.saves.length,2);
  assert.equal(h.entries()[h.alias].ack,true);
  assert.deepEqual(h.entries()[h.otherAlias],h.before[h.otherAlias]);
 }
});
