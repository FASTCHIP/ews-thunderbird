'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const env=vm.createContext({});
for(const name of ['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller']){
 const path=`xpi/${name}.js`, source=readFileSync(path,'utf8');
 vm.runInContext(source,env,{filename:path});
}
const W=env.MeetingWire;

const envelope='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>';
const subjectXml='<t:SetItemField><t:FieldURI FieldURI="item:Subject"/><t:CalendarItem><t:Subject>Тема &amp; &lt;&gt;&quot;&apos;</t:Subject></t:CalendarItem></t:SetItemField>';
const locationXml='<t:SetItemField><t:FieldURI FieldURI="calendar:Location"/><t:CalendarItem><t:Location>Зал &amp; 2</t:Location></t:CalendarItem></t:SetItemField>';
for(const [aud,change,fields] of [
 ['SendToNone',{subject:'Тема & <>"\''},subjectXml],
 ['SendToAllAndSaveCopy',{location:'Зал & 2'},locationXml],
 ['SendToChangedAndSaveCopy',{location:'Зал & 2',subject:'Тема & <>"\''},subjectXml+locationXml],
]){
 test(`мастер: точный SOAP для ${aud}`,()=>{
  const expected=envelope+`<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="${aud}"><m:ItemChanges><t:ItemChange><t:ItemId Id="m&amp;&quot;" ChangeKey="ck&lt;&apos;"/><t:Updates>${fields}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem></s:Body></s:Envelope>`;
  assert.equal(W.masterChange('m&"',"ck<'",change,aud),expected);
 });
}

test('мастер: запрещённые поля, пустые, нестроковые и слишком длинные значения',()=>{
 for(const draft of [null,'',[],{}, {subject:''},{subject:'   '},{subject:1},{location:undefined},
  {subject:'x'.repeat(256)},{location:'x'.repeat(256)},{subject:'\u0000'},
  ...['start','end','body','members','required','recurring','itemType'].map(k=>({subject:'Новая тема',[k]:'лишнее'})),
  {subject:'Новая тема',[Symbol('extra')]:true}, Object.defineProperty({subject:'Новая тема'},'hidden',{value:true})]){
  assert.throws(()=>W.masterChange('master','ck',draft,'SendToNone'),{code:'InvalidDraft'});
 }
 // Явная очистка места — допустимый ввод с grid138; пустая тема остаётся отказом.
 assert.match(W.masterChange('master','ck',{location:''},'SendToNone'),
  /<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"\/><\/t:DeleteItemField>/);
 assert.doesNotThrow(()=>W.masterChange('master','ck',{subject:'x'.repeat(255),location:'y'.repeat(255)},'SendToNone'));
});
test('мастер: Id, ChangeKey и явный audience обязательны',()=>{
 for(const [id,ck] of [['','ck'],['master',undefined],['master',''],['master',1]]){
  assert.throws(()=>W.masterChange(id,ck,{subject:'Новая тема'},'SendToNone'),{code:'InvalidId'});
 }
 for(const aud of [undefined,'','SendOnlyToAll','SendOnlyToChanged']){
  assert.throws(()=>W.masterChange('master','ck',{subject:'Новая тема'},aud),{code:'InvalidAudience'});
 }
});

const owner='owner@example.invalid',guest='guest@example.invalid',room='room@example.invalid';
const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
const t=node('http://schemas.microsoft.com/exchange/services/2006/types');
const m=node('http://schemas.microsoft.com/exchange/services/2006/messages');
const s=node('http://schemas.xmlsoap.org/soap/envelope/');
const field=(name,value)=>t(name,[],{},String(value));
const mailbox=email=>t('Mailbox',[field('RoutingType','SMTP'),field('EmailAddress',email)]);
function item(id,type,{ck='ck-1',mine='Organizer',org=owner,modify=true}={}){
 const fields={CalendarItemType:type,UID:'series-uid',Subject:'Старая тема',Location:'Старый зал',
  Start:'2030-07-01T13:00:00Z',End:'2030-07-01T14:00:00Z',IsAllDayEvent:false,IsMeeting:true,
  MeetingRequestWasSent:true,IsCancelled:false,IsRecurring:type!=='Single',MyResponseType:mine};
 return t('CalendarItem',[t('ItemId',[],{Id:id,ChangeKey:ck}),t('ParentFolderId',[],{Id:'calendar'}),
  ...Object.entries(fields).map(([name,value])=>field(name,value)),t('Organizer',[mailbox(org)]),
  t('RequiredAttendees',[t('Attendee',[mailbox(guest)])]),t('Resources',[t('Attendee',[mailbox(room)])]),
  t('EffectiveRights',[field('Modify',modify),field('Delete',true)])]);
}
async function fixture({type='RecurringMaster',...options}={}){
 const post=[],read=[],b={key:'binding',email:owner};
 const failWrite=(...args)=>{post.push(args);assert.fail('Предложение не должно обращаться к транспорту или писать в журнал');};
 const ctl=new env.OrganizerController({hash:v=>createHash('sha256').update(v).digest('hex'),call:failWrite,saveJournal:failWrite});
 const records=[item('master',type,options),item('instance','Occurrence'),item('exception','Exception')];
 const before=JSON.stringify(records);
 const msg=m('GetItemResponseMessage',[m('ResponseCode',[],{},'NoError'),m('Items',[records[0]])],{ResponseClass:'Success'});
 const doc={documentElement:s('Envelope',[s('Body',[m('GetItemResponse',[m('ResponseMessages',[msg])])])])};
 const ctx={b,parser:{parseFromString:xml=>xml},call:failWrite,read(op){read.push(op);assert.equal(op,'GetItem');return doc;}};
 const detail=await ctl.orgDetail(ctx,'master');
 assert.deepEqual(read,['GetItem']);
 const snapshot=JSON.stringify(detail);
 return {ctl,ctx,detail,propose:input=>ctl.orgMasterPropose(ctx,detail,input),noWrite(){
  assert.deepEqual(post,[]);assert.deepEqual(read,['GetItem']);assert.equal(ctl.previews.size,0);
  assert.equal(JSON.stringify(detail),snapshot);assert.equal(JSON.stringify(records),before);
 }};
}
const plain=x=>JSON.parse(JSON.stringify(x));
test('предложение использует прочитанный мастер: до/после и состав, без POST и изменений',async()=>{
 const h=await fixture(), input=Object.freeze({location:'Новый зал'});
 const preview=h.propose(input);
 const stamp=h.ctl.versionStamp(h.ctx.b,h.detail);
 assert.match(stamp,/^[a-f0-9]{64}$/);
 assert.deepEqual(plain(preview),{kind:'masterChange',id:'master',owner,itemType:'RecurringMaster',recurring:true,
  old:{subject:'Старая тема',location:'Старый зал'},values:{subject:'Старая тема',location:'Новый зал'},
  att:[{role:'Required',email:guest},{role:'Resource',email:room}],stamp});
 assert.equal(h.propose({subject:'Новая тема'}).stamp,stamp);
 const next=await fixture({ck:'ck-2'});
 assert.notEqual(next.propose(input).stamp,stamp);
 h.noWrite();next.noWrite();
});
for(const [name,opts,input,code] of [
 ['не мастер',{type:'Occurrence'},{subject:'Новая тема'},'NotSeries'],
 ['не Organizer',{mine:'Accept'},{subject:'Новая тема'},'NotOrganizer'],
 ['другой организатор',{org:'other@example.invalid'},{subject:'Новая тема'},'NotOrganizer'],
 ['нет ChangeKey',{ck:null},{subject:'Новая тема'},'InvalidId'],
 ['нет права Modify',{modify:false},{subject:'Новая тема'},'OrganizerRights'],
 ['нет изменений',{}, {subject:'Старая тема',location:'Старый зал'},'NoChange'],
 ['состав из формы',{}, {subject:'Новая тема',att:[]},'InvalidDraft'],
]){
 test(`предложение: ${name} — ${code}, без POST`,async()=>{
  const h=await fixture(opts);
  assert.throws(()=>h.propose(input),{code});
  h.noWrite();
 });
}
