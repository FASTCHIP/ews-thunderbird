'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {randomUUID,createHash}=require('node:crypto');
const {createContext,runInContext}=require('node:vm');

const date='2026-12-14',owner='owner@example.invalid',master='m1',id='o2',folder='calendar';
const at=(day,time)=>`${day}T${time}:00.000Z`;
const old={start:at(date,'09:00'),end:at(date,'09:30')};
const change={start:at(date,'10:00'),end:at(date,'10:30')};
const input={date,audience:'SendToAllAndSaveCopy'};
const message='Изменение экземпляра встречи на весь день недоступно. Отмена этого экземпляра по-прежнему возможна.';
const fault={code:'AllDayUnsupported'};
const source=name=>readFileSync(`xpi/${name}.js`,'utf8');

function boot({byId=false,bySlot=false,detail=byId||bySlot,canDelete=true}={}){
  const calls=[],state={byId,bySlot,detail,deleted:false,times:detail?{
    start:at(date,'00:00'),end:at('2026-12-15','00:00')}:old};
  let journal={},saves=0;
  class ExtensionError extends Error{}
  const env=createContext({Intl,URL,ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
  Services:{appinfo:{version:'140.0'},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}}});
  const helpers=['zones','core','meeting-wire','recurrence','roster-wire','organizer-wire',
    'meeting-controller','organizer-controller','occurrence-controller'].map(source).join('\n;\n');
  runInContext(source('api').replace('/* @ews:static-helpers */',()=>helpers),env,{filename:'xpi/api.js'});
  const {Ews:E,OccurrenceController}=runInContext('makeEwsRuntime(URL)',env);
  const element=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
    getAttribute:name=>attrs[name]??null,
    getElementsByTagNameNS(ns,tag){return this.children.flatMap(child=>[
      ...(child.namespaceURI===ns&&child.localName===tag?[child]:[]),...child.getElementsByTagNameNS(ns,tag)]);}});
  const T=element(E.t),M=element(E.m),S=element(E.soap);
  const reply=(op,payload=[],code='NoError')=>({documentElement:S('Envelope',[S('Body',[
    M(op+'Response',[M('ResponseMessages',[M(op+'ResponseMessage',[
      M('ResponseCode',code),...payload],{ResponseClass:code==='NoError'?'Success':'Error'})])])])])});
  const mailbox=email=>T('Mailbox',[T('EmailAddress',email)]);
  const item=(itemId,allDay)=>{
    const series=itemId===master, times=series?{start:at('2026-12-07','09:00'),end:at('2026-12-07','09:30')}:state.times;
    return reply('GetItem',[M('Items',[T('CalendarItem',[
      T('ItemId',[],{Id:itemId,ChangeKey:series?'mk1':'ok2'}),T('ParentFolderId',[],{Id:folder}),T('UID','u1'),
      T('Subject','Планёрка'),T('Start',times.start),T('End',times.end),T('IsAllDayEvent',String(allDay)),
      T('IsMeeting','true'),T('IsCancelled','false'),T('MeetingRequestWasSent','true'),T('MyResponseType','Organizer'),
      T('IsRecurring','true'),T('Organizer',[mailbox(owner)]),
      T('RequiredAttendees',[T('Attendee',[mailbox('guest@example.invalid')])]),
      T('EffectiveRights',[T('Modify','true'),T('Delete',String(canDelete))]),
      T('CalendarItemType',series?'RecurringMaster':allDay||state.detail?'Exception':'Occurrence'),
      ...(series?[T('Recurrence',[T('WeeklyRecurrence',[T('Interval','1'),T('DaysOfWeek','Monday'),T('FirstDayOfWeek','Monday')]),
        T('NoEndRecurrence',[T('StartDate','2026-12-07')])])]:[T('SeriesId',[],{Id:master}),T('RecurrenceId',old.start)])
    ])])]);
  };
  const b={key:owner,email:owner,hash:'mailbox',ready:true,c:{getProperty:()=>false}};
  const ctl=new OccurrenceController({binding:k=>k===owner?b:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>({parseFromString:doc=>doc}),uuid:randomUUID,
    hash:value=>createHash('sha256').update(value).digest('hex'),refresh:()=>{},
    readJournal:async()=>structuredClone(journal),saveJournal:async(b,entries)=>{saves++;journal=structuredClone(entries);},
    async call(b,auth,op,body){
      calls.push({op,body});
      if(op==='GetFolder')return reply(op,[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])]);
      if(op==='DeleteItem'){
        assert.match(body,/RecurringMasterId="m1" ChangeKey="mk1" InstanceIndex="2"/);
        state.deleted=true;return reply(op);
      }
      assert.equal(op,'GetItem');
      if(body.includes('<t:ItemId Id="m1"/>'))return item(master,false);
      if(state.deleted)return reply(op,[],'ErrorItemNotFound');
      if(body.includes('<t:OccurrenceItemId ')){
        assert.match(body,/RecurringMasterId="m1" ChangeKey="mk1" InstanceIndex="2"/);
        return item(id,state.bySlot);
      }
      assert.match(body,/<t:ItemId Id="o2"\/>/);
      return item(id,body.includes('item:EffectiveRights')?state.detail:state.byId);
    }});
  const api=Object.assign(new env.ewsReader(),{ensure:async()=>{},meet:ctl});
  return {ctl,state,api:api.getAPI({}).ewsReader,ExtensionError,saves:()=>saves,
    writes:()=>calls.filter(c=>['UpdateItem','DeleteItem','CreateItem'].includes(c.op)).map(c=>c.op),
    preview:(draft={})=>ctl.occPreview(owner,id,{...input,change,...draft})};
}

for(const [byId,bySlot] of [[true,true],[true,false],[false,true]]){
  test(`изменение отклоняется: IsAllDayEvent по ItemId=${byId}, по слоту=${bySlot}`,async()=>{
    const h=boot({byId,bySlot});
    await assert.rejects(h.preview(),fault);
    await assert.rejects(h.preview({change:null}),fault);
    assert.equal(h.ctl.previews.size,0);
    assert.deepEqual(h.writes(),[]);
  });
}

test('предпросмотр и подтверждение отмены исключения на весь день доступны',async()=>{
  const h=boot({byId:true,bySlot:true});
  const v=await h.ctl.occCancelPreview(owner,id,input);
  assert.equal(v.kind,'occCancel');
  assert.ok(v.token);
  assert.deepEqual(h.writes(),[]);
  assert.equal((await h.ctl.confirm(v.token)).verified,true);
  assert.deepEqual(h.writes(),['DeleteItem']);
});

test('отмена исключения на весь день всё ещё требует права Delete',async()=>{
  const h=boot({byId:true,bySlot:true,canDelete:false});
  await assert.rejects(h.ctl.occCancelPreview(owner,id,input),{code:'OrganizerRights'});
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(h.writes(),[]);
});

test('обычный экземпляр сохраняет предпросмотр и прежние коды отказов',async()=>{
  const h=boot(),allDay=boot({byId:true,bySlot:true});
  for(const sample of [h,allDay]){
    await assert.rejects(sample.preview({scope:'series',change:null}),{code:'SeriesScopeUnsupported'});
    await assert.rejects(sample.preview({scope:'future',change:null}),{code:'InvalidScope'});
  }
  await assert.rejects(h.preview({change:old}),{code:'NoChange'});
  const v=await h.preview();
  assert.deepEqual([v.kind,v.index,v.start,v.end],['occurrence',2,change.start,change.end]);
  assert.ok(v.token);
  assert.deepEqual(h.writes(),[]);
});

for(const field of ['byId','bySlot']){
  test(`сохранённое изменение не отправляется, если ${field} теперь сообщает IsAllDayEvent=true`,async()=>{
    const h=boot(),v=await h.preview();
    h.state[field]=true;
    await assert.rejects(h.ctl.confirm(v.token),fault);
    assert.equal(h.saves(),0);
    assert.deepEqual(h.writes(),[]);
  });
}

test('публичный occPreview показывает локализованный отказ',async()=>{
  const h=boot({byId:true,bySlot:true});
  await assert.rejects(h.api.occPreview(owner,id,{...input,change}),e=>e instanceof h.ExtensionError&&e.message===message);
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(h.writes(),[]);
});
