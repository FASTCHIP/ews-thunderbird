'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const owner='owner@example.invalid',guest='guest@example.invalid',key='mailbox',folder='cal';
const oldDraft={subject:'Весь день',start:'2032-02-28',end:'2032-02-29',location:'',body:'',required:[guest],optional:[],allDay:true};
const utcStart='2032-02-28T00:00:00.000Z',utcEnd='2032-02-29T00:00:00.000Z';
const hash=s=>createHash('sha256').update(s).digest('hex');
const legacySig=hash(JSON.stringify(['new',key,oldDraft]));
const before='<?xml version="1.0" encoding="utf-8"?>'+
  '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">'+
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>'+
  '<m:CreateItem SendMeetingInvitations="SendToAllAndSaveCopy"><m:SavedItemFolderId><t:FolderId Id="cal"/></m:SavedItemFolderId><m:Items><t:CalendarItem>'+
  '<t:Subject>Весь день</t:Subject><t:Body BodyType="Text"></t:Body>'+
  '<t:ExtendedProperty><t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/>'+
  `<t:Value>${legacySig}</t:Value></t:ExtendedProperty>`+
  '<t:Start>2032-02-28</t:Start><t:End>2032-02-29</t:End><t:IsAllDayEvent>true</t:IsAllDayEvent>'+
  '<t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Location></t:Location>'+
  '<t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>guest@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees>'+
  '<t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>';
const after=before.replace('<t:Start>2032-02-28</t:Start>','<t:Start>2032-02-28T00:00:00.000Z</t:Start>')
  .replace('<t:End>2032-02-29</t:End>','<t:End>2032-02-29T00:00:00.000Z</t:End>');
const scripts=['core','meeting-wire','meeting-controller'].map(name=>{
  const filename=`xpi/${name}.js`;
  return new vm.Script(readFileSync(filename,'utf8'),{filename});
});

function setup(initial={}){
  const ctx=vm.createContext({});
  scripts[0].runInContext(ctx);
  const {wrap,soap,m,t}=ctx.Ews;
  let envelopes=0,journal=structuredClone(initial);
  ctx.Ews.wrap=body=>{envelopes++;return wrap(body);};
  for(const script of scripts.slice(1))script.runInContext(ctx);

  const node=(namespaceURI,localName,value=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
  const M=(...args)=>node(m,...args),T=(...args)=>node(t,...args);
  const response=(op,payload)=>({documentElement:node(soap,'Envelope',[node(soap,'Body',[
    M(op+'Response',[M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),payload],{ResponseClass:'Success'})])])
  ])])});
  const itemId=T('ItemId',[],{Id:'item',ChangeKey:'ck'}),calendar=T('CalendarItem',[itemId]);
  const mailbox=email=>T('Mailbox',[T('EmailAddress',email)]);
  const docs={
    GetFolder:response('GetFolder',M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])),
    CreateItem:response('CreateItem',M('Items',[calendar])),
    FindItem:response('FindItem',M('RootFolder',[T('Items',[calendar])],{IncludesLastItemInRange:'true'})),
    GetItem:response('GetItem',M('Items',[T('CalendarItem',[itemId,T('ParentFolderId',[],{Id:folder}),
      T('Subject',oldDraft.subject),T('Start',utcStart),T('End',utcEnd),T('IsAllDayEvent','true'),T('IsMeeting','true'),
      T('Organizer',[mailbox(owner)]),T('RequiredAttendees',[T('Attendee',[mailbox(guest)])])])]))
  };
  const calls=[],binding={key,email:owner,hash:'synthetic',ready:true,c:{getProperty:()=>false}};
  const ctl=new ctx.MeetingController({binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>({parseFromString:op=>docs[op]}),hash,uuid:()=>'preview',refresh(){},
    readJournal:async()=>structuredClone(journal),saveJournal:async(_,next)=>{journal=structuredClone(next);},
    async call(_,auth,op,xml){assert.ok(Object.hasOwn(docs,op),op);calls.push({op,xml});return op;}});
  return {W:ctx.MeetingWire,ctl,calls,envelopes:()=>envelopes,entries:()=>journal,
    preview:input=>ctl.previewCreate(key,input),confirm:async input=>ctl.confirm((await ctl.previewCreate(key,input)).token)};
}

test('CreateItem: от прежнего снимка XML отличаются ровно Start и End',()=>{
  const {W}=setup();
  assert.notEqual(after,before);
  assert.equal(W.create(folder,oldDraft,legacySig),after);
});

test('Дата даёт полночь UTC в SOAP, а метка времени в черновике встречи на весь день отклоняется',async()=>{
  const h=setup(),input={...oldDraft};
  assert.equal(h.W.create(folder,input,legacySig),after);
  assert.deepEqual({...await h.confirm(input)},{accepted:true,duplicate:false,verified:true});
  assert.deepEqual(h.calls.filter(({op})=>op==='CreateItem').map(({xml})=>xml),[after]);
  assert.deepEqual(Object.keys(h.entries()),[legacySig]);
  for(const start of [utcStart,'2032-02-28T00:00:00.000Z']){
    const other=setup(),full={...oldDraft,start};
    assert.throws(()=>other.W.create(folder,full,legacySig),{code:'InvalidAllDay'});
    await assert.rejects(other.preview(full),{code:'InvalidAllDay'});
    assert.equal(other.envelopes(),0);
    assert.deepEqual(Object.keys(other.entries()),[]);
  }
});

for(const [fields,code] of [
  [{start:'2032-02-28T12:00:00.000Z'},'InvalidAllDay'],
  [{start:'2032-02-28T00:00:00.000Z'},'InvalidAllDay'],
  [{start:'2032-02-30'},'InvalidDate'],
  [{start:'2032-02-30T00:00:00.000Z'},'InvalidAllDay'],
  [{start:'2032-02-28T00:00:00Z'},'InvalidAllDay'],
  [{start:'2032-03-01',end:'2032-02-28'},'InvalidDate'],
  [{end:utcStart},'InvalidAllDay'],
  [{start:20320228},'InvalidAllDay']
]){
  test(`${JSON.stringify(fields)} → ${code} без сборки запросов`,async()=>{
    const h=setup(),input={...oldDraft,...fields};
    assert.throws(()=>h.W.create(folder,input,legacySig),{code});
    await assert.rejects(h.preview(input),{code});
    assert.equal(h.envelopes(),0);
    assert.deepEqual(h.calls,[]);
    assert.deepEqual(h.entries(),{});
  });
}

test('Старый pending с датами без времени подтверждается полным UTC без повторного POST',async()=>{
  const h=setup({[legacySig]:{state:'pending',at:Date.now(),sig:legacySig}});
  const review=await h.preview({...oldDraft});
  assert.equal(review.start,oldDraft.start);
  assert.equal(review.end,oldDraft.end);
  assert.deepEqual({...await h.ctl.confirm(review.token)},{accepted:true,duplicate:true,verified:true});
  assert.deepEqual(h.calls.map(({op})=>op),['GetFolder','GetFolder','GetFolder','GetFolder','FindItem','GetItem']);
  assert.ok(h.calls[4].xml.includes(`<t:Constant Value="${legacySig}"/>`));
  assert.ok(h.calls[5].xml.includes('<t:FieldURI FieldURI="calendar:IsAllDayEvent"/>'));
  assert.deepEqual(Object.keys(h.entries()),[legacySig]);
  assert.equal(h.entries()[legacySig].state,'sent');
  assert.equal(h.entries()[legacySig].verified,true);
});
