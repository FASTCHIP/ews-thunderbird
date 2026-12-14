'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const owner='owner@example.invalid',guest='guest@example.invalid',key='mailbox',folder='cal',id='item';
const fields={subject:'План & этапы',location:'Комната',body:'<повестка>',required:[guest],optional:[]};
const timed={...fields,start:'2032-02-29T09:00:00.000Z',end:'2032-02-29T10:00:00.000Z'};
const allDay={...fields,start:'2032-02-29',end:'2032-03-01',allDay:true};
const hash=s=>createHash('sha256').update(s).digest('hex');
// Порядок полей старого отпечатка задаётся независимо от реализации draft().
const signature=({subject,start,end,location,body,required,optional,allDay})=>hash(JSON.stringify(
  ['new',key,{subject,start,end,location,body,required,optional,...(allDay?{allDay:true}:{})}]));
const expectedXml=(start,end,flag,sig)=>'<?xml version="1.0" encoding="utf-8"?>'+
  '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">'+
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>'+
  '<m:CreateItem SendMeetingInvitations="SendToAllAndSaveCopy"><m:SavedItemFolderId><t:FolderId Id="cal"/></m:SavedItemFolderId><m:Items><t:CalendarItem>'+
  '<t:Subject>План &amp; этапы</t:Subject><t:Body BodyType="Text">&lt;повестка&gt;</t:Body>'+
  '<t:ExtendedProperty><t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/>'+
  `<t:Value>${sig}</t:Value></t:ExtendedProperty><t:Start>${start}</t:Start><t:End>${end}</t:End><t:IsAllDayEvent>${flag}</t:IsAllDayEvent>`+
  '<t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Location>Комната</t:Location>'+
  '<t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>guest@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees>'+
  '<t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>';
const allDayXml=expectedXml('2032-02-29T00:00:00.000Z','2032-03-01T00:00:00.000Z','true',signature(allDay));
const timedXml=expectedXml('2032-02-29T09:00:00.000Z','2032-02-29T10:00:00.000Z','false',signature(timed));
const scripts=['core','meeting-wire','meeting-controller'].map(name=>new vm.Script(readFileSync(`xpi/${name}.js`,'utf8'),{filename:`xpi/${name}.js`}));

function setup({lost=false,reported={},journal={}}={}){
  const ctx=vm.createContext({});
  for(const script of scripts)script.runInContext(ctx);
  const {soap,m,t}=ctx.Ews;
  const node=(namespaceURI,localName,v=[],attrs={})=>({namespaceURI,localName,
    textContent:typeof v==='string'?v:'',children:Array.isArray(v)?v:[],getAttribute:k=>attrs[k]??null});
  const M=(...args)=>node(m,...args),T=(...args)=>node(t,...args);
  const response=(op,payload)=>({documentElement:node(soap,'Envelope',[node(soap,'Body',[
    M(op+'Response',[M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),payload],{ResponseClass:'Success'})])])
  ])])});
  const itemId=()=>T('ItemId',[],{Id:id,ChangeKey:'ck'});
  const calendar=()=>T('CalendarItem',[itemId()]);
  const mailbox=email=>T('Mailbox',[T('EmailAddress',email)]);
  const calls=[],posts=[],pendingAtPost=[];
  let tokens=0,marker;
  const b={key,email:owner,hash:'synthetic',ready:true,c:{getProperty:()=>false}};
  const ctl=new ctx.MeetingController({binding:k=>k===key?b:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>({parseFromString:token=>documents.get(token)}),hash,
    uuid:()=>String(++tokens),refresh:()=>{},readJournal:async()=>structuredClone(journal),
    saveJournal:async(_b,entries)=>{journal=structuredClone(entries);},
    async call(_b,_auth,op,xml){
      calls.push({op,xml});
      let payload;
      if(op==='GetFolder')payload=M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]);
      else if(op==='CreateItem'){
        posts.push(xml);
        marker=/<t:Value>([a-f0-9]{64})<\/t:Value>/.exec(xml)?.[1];
        pendingAtPost.push(journal[marker]?.state);
        if(lost)throw new Error('Ответ потерян после записи');
        payload=M('Items',[calendar()]);
      }else if(op==='FindItem'){
        const found=reported.found!==false&&marker&&xml.includes(`<t:Constant Value="${marker}"/>`);
        payload=M('RootFolder',[T('Items',found?[calendar()]:[])],{IncludesLastItemInRange:'true'});
      }else if(op==='GetItem'){
        const wantsFlag=xml.includes('<t:FieldURI FieldURI="calendar:IsAllDayEvent"/>');
        const source=wantsFlag?allDay:timed;
        const asReturned=day=>wantsFlag?`${day}T00:00:00Z`:day;
        const {start=asReturned(source.start),end=asReturned(source.end),flag='true'}=reported;
        payload=M('Items',[T('CalendarItem',[
          itemId(),T('ParentFolderId',[],{Id:folder}),T('Subject',fields.subject),T('Start',start),T('End',end),
          T('IsMeeting','true'),T('Organizer',[mailbox(owner)]),T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),
          ...(wantsFlag&&flag!==null?[T('IsAllDayEvent',flag)]:[])
        ])]);
      }else assert.fail(`Неожиданный запрос ${op}`);
      const token=String(calls.length);
      documents.set(token,response(op,payload));
      return token;
    }});
  const documents=new Map();
  return {W:ctx.MeetingWire,ctl,calls,posts,pendingAtPost,entries:()=>journal,
    preview:input=>ctl.previewCreate(key,input??allDay),confirm:async input=>ctl.confirm((await ctl.previewCreate(key,input??allDay)).token)};
}

test('CreateItem: точный SOAP для дат UTC и неизменный SOAP для встречи со временем',()=>{
  const {W}=setup();
  assert.equal(W.create(folder,allDay,signature(allDay)),allDayXml);
  for(const input of [timed,{...timed,allDay:false}]){
    assert.equal(W.create(folder,W.draft(input,owner),signature(timed)),timedXml);
  }
});

test('Неверные границы и флаг отклоняются до запросов и записи в журнал',async()=>{
  const h=setup();
  for(const [delta,code] of [
    [{start:'2032-02-29T00:00:00.000Z'},'InvalidAllDay'],
    [{end:'2032-03-01T10:00:00+02:00'},'InvalidAllDay'],
    [{start:'2032-02-30'},'InvalidDate'],
    [{end:'2032-02-29'},'InvalidDate'],
    [{end:'2032-02-28'},'InvalidDate'],
    [{allDay:'true'},'InvalidAllDay']
  ]){
    const input={...allDay,...delta};
    assert.throws(()=>h.W.create(folder,input,signature(allDay)),{code});
    await assert.rejects(h.preview(input),{code});
  }
  assert.deepEqual(h.calls,[]);
  assert.deepEqual(h.entries(),{});
});

test('Явное false сохраняет старый отпечаток и не переотправляет старую встречу',async()=>{
  const sig=signature(timed),h=setup();
  assert.equal((await h.confirm({...timed,allDay:false})).verified,true);
  assert.deepEqual(h.posts,[timedXml]);
  assert.deepEqual(Object.keys(h.entries()),[sig]);
  assert.equal(h.entries()[sig].state,'sent');
  const previous=setup({journal:{[sig]:{state:'sent',at:Date.now(),verified:true}}});
  assert.deepEqual({...await previous.confirm({...timed,allDay:false})},{accepted:true,duplicate:true,verified:true});
  assert.deepEqual(previous.posts,[]);
});

test('Предпросмотр помечен как «весь день»; повторный клик и новый токен не дают второго POST',async()=>{
  const h=setup(),input={...allDay},review=await h.preview(input);
  assert.equal(review.allDay,true);
  assert.equal(review.start,'2032-02-29');
  assert.equal(review.end,'2032-03-01');
  input.allDay=false;
  const first=h.ctl.confirm(review.token);
  await assert.rejects(h.ctl.confirm(review.token),{code:'PreviewExpired'});
  assert.deepEqual({...await first},{accepted:true,duplicate:false,verified:true});
  assert.deepEqual({...await h.confirm()},{accepted:true,duplicate:true,verified:true});
  assert.deepEqual(h.posts,[allDayXml]);
  assert.deepEqual(h.pendingAtPost,['pending']);
});

test('Потерянный ответ: pending подтверждается по маркеру и чтению, без второго POST',async()=>{
  const h=setup({lost:true,reported:{start:allDay.start,end:allDay.end,flag:'1'}}),sig=signature(allDay);
  await assert.rejects(h.confirm(),{code:'Uncertain'});
  assert.equal(h.entries()[sig].state,'pending');
  assert.deepEqual({...await h.confirm()},{accepted:true,duplicate:true,verified:true});
  assert.equal(h.entries()[sig].state,'sent');
  assert.ok(h.calls.some(({op,xml})=>op==='FindItem'&&xml.includes(`<t:Constant Value="${sig}"/>`)));
  assert.ok(h.calls.some(({op,xml})=>op==='GetItem'&&xml.includes('<t:FieldURI FieldURI="calendar:IsAllDayEvent"/>')));
  assert.deepEqual(h.posts,[allDayXml]);
});

for(const [label,reported] of [['нет маркера',{found:false}],['нет флага',{flag:null}],
  ['флаг false',{flag:'false'}],['не совпадает конец',{end:'2032-03-02T00:00:00Z'}]]){
  test(`Потерянный ответ: ${label}, состояние остаётся неопределённым`,async()=>{
    const h=setup({lost:true,reported});
    await assert.rejects(h.confirm(),{code:'Uncertain'});
    await assert.rejects(h.confirm(),{code:'Uncertain'});
    assert.equal(h.entries()[signature(allDay)].state,'pending');
    assert.deepEqual(h.posts,[allDayXml]);
  });
}
