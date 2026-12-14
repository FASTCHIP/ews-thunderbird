'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const scripts=['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller']
 .map(name=>{const filename=`xpi/${name}.js`;return new vm.Script(readFileSync(filename,'utf8'),{filename});});
const [owner,guest,optional,room]=['owner','zoe','amy','room'].map(name=>`${name}@dept.invalid`);
const recipients=[guest,optional,room],resources=[room];
const id='series-master',folder='owned-calendar',key='binding',ck='master-v1';
const date='2030-07-01',start=`${date}T09:00:00Z`,end=`${date}T10:00:00Z`;
const old={subject:'Старая тема',location:'Старый зал'},values={subject:'Новая тема',location:'Новый зал'};
const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
 children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:k=>attrs[k]??null});
const S=node('http://schemas.xmlsoap.org/soap/envelope/');
const T=node('http://schemas.microsoft.com/exchange/services/2006/types');
const M=node('http://schemas.microsoft.com/exchange/services/2006/messages');
function reply(op,body){
 const msg=M(op+'ResponseMessage',[M('ResponseCode','NoError'),body],{ResponseClass:'Success'});
 return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
}
const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
const group=(tag,email)=>T(tag,[T('Attendee',[mailbox(email)])]);
function master(){
 const fields={Subject:old.subject,Location:old.location,Start:start,End:end,UID:'series-uid',
  CalendarItemType:'RecurringMaster',IsMeeting:'true',IsCancelled:'false',IsRecurring:'true',
  IsAllDayEvent:'false',MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
 return T('CalendarItem',[T('ItemId',[],{Id:id,ChangeKey:ck}),T('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([k,v])=>T(k,v)),T('Organizer',[mailbox(owner)]),
  group('RequiredAttendees',guest),group('OptionalAttendees',optional),group('Resources',room),
  T('EffectiveRights',[T('Modify','true')]),T('StartTimeZone',[],{Id:'UTC'}),
  T('Recurrence',[T('DailyRecurrence',[T('Interval','1')]),T('NoEndRecurrence',[T('StartDate',date)])])]);
}

async function setup(){
 const env=vm.createContext({});
 for(const script of scripts)script.runInContext(env);
 const binding={key,email:owner,hash:'synthetic-mailbox',ready:true,gen:1,c:{getProperty:()=>false},
  rows:[{id,itemType:'RecurringMaster',title:old.subject,a:start,organizer:{address:owner},guests:[{address:guest}]}]};
 const trace=[],responses=new Map();
 let entries={},tokens=0;
 const ctl=new env.OrganizerController({binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
  credentials:async()=>null,hash:x=>createHash('sha256').update(x).digest('hex'),uuid:()=>`preview-${++tokens}`,
  readJournal:async()=>structuredClone(entries),saveJournal:async(_b,next)=>{
   trace.push('saveJournal');entries=structuredClone(next);
  },
  parser:()=>({parseFromString:token=>responses.get(token)}),
  async call(b,_auth,op,xml){
   assert.equal(b,binding);
   const token=String(trace.push(op));
   if(op==='GetFolder')responses.set(token,reply(op,M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])));
   else{
    assert.equal(op,'GetItem','До подтверждения разрешено только чтение');
    assert.ok(xml.includes(`<m:ItemIds><t:ItemId Id="${id}"/></m:ItemIds>`));
    responses.set(token,reply(op,M('Items',[master()])));
   }
   return token;
  }});
 const {stamp,canChange}=await ctl.orgInspect(key,id);
 assert.equal(canChange,true);
 trace.length=0;
 return {ctl,stamp,preview:audience=>ctl.orgMasterPreview(key,id,stamp,{audience,...values}),tokens:()=>tokens,
  assertNoWrites(){
   assert.deepEqual(trace.filter(op=>op!=='GetFolder'&&op!=='GetItem'),[]);
   assert.deepEqual(entries,{});
  }};
}

test('Изменение деталей серии не допускает рассылку только изменённым адресатам',async()=>{
 const h=await setup();
 await assert.rejects(h.preview('SendToChangedAndSaveCopy'),{code:'MasterNotifyAllRequired'});
 assert.equal(h.tokens(),0);
 assert.equal(h.ctl.previews.size,0);
 h.assertNoWrites();
});

for(const [audience,groups] of [
 ['SendToAllAndSaveCopy',{notified:recipients,silent:[]}],
 ['SendToNone',{notified:[],silent:recipients}],
])test(`Аудитория изменения деталей серии: ${audience}`,async()=>{
 const h=await setup(),{audienceGroups,...view}=await h.preview(audience);
 assert.deepEqual(structuredClone(audienceGroups),groups);
 assert.equal(JSON.stringify(view),JSON.stringify({kind:'masterChange',id,owner,itemType:'RecurringMaster',
  recurring:true,old,values,att:[{role:'Required',email:guest},{role:'Optional',email:optional},{role:'Resource',email:room}],
  stamp:h.stamp,audience,series:true,recipients,resources,token:'preview-1'}));
 const intent=h.ctl.previews.get(view.token);
 assert.equal(intent.ck,ck);
 assert.equal(intent.stamp,h.stamp);
 assert.equal(intent.audience,audience);
 assert.deepEqual(structuredClone(intent.values),values);
 assert.deepEqual(structuredClone(intent.change),values);
 h.assertNoWrites();
});
