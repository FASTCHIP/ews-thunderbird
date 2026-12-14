'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const scripts=['core','recurrence','meeting-wire','meeting-controller','planner-ui','meetings'].map(name=>{
  const filename=`xpi/${name}.js`;
  return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
const owner='owner@example.invalid',key='test-mailbox',folder='cal-1';
const subject='Встреча & план',body='Обсуждение <плана>',location='Зал I';
const required='required@example.invalid',optional='optional@example.invalid',room='room@example.invalid';
const dateRange={start:'2026-03-29',end:'2026-03-30',allDay:true};
const hourRange={start:'2026-03-29T10:00:00.000Z',end:'2026-03-29T11:00:00.000Z'};
const hash=s=>createHash('sha256').update(s).digest('hex');
const agenda=({start,end,allDay})=>({subject,start,end,location,body,required:[required],optional:[optional],resources:[room],...(allDay?{allDay}:{})});

function expectedSoap(range){
  const marker=hash(JSON.stringify(['new',key,agenda(range)]));
  const suffix=range.allDay?'T00:00:00.000Z':'';
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">',
    '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header>',
    '<s:Body><m:CreateItem SendMeetingInvitations="SendToAllAndSaveCopy"><m:SavedItemFolderId><t:FolderId Id="cal-1"/></m:SavedItemFolderId><m:Items><t:CalendarItem>',
    '<t:Subject>Встреча &amp; план</t:Subject><t:Body BodyType="Text">Обсуждение &lt;плана&gt;</t:Body>',
    '<t:ExtendedProperty><t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/>',
    `<t:Value>${marker}</t:Value></t:ExtendedProperty>`,
    `<t:Start>${range.start}${suffix}</t:Start><t:End>${range.end}${suffix}</t:End><t:IsAllDayEvent>${range.allDay===true}</t:IsAllDayEvent>`,
    '<t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Location>Зал I</t:Location>',
    '<t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>required@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees>',
    '<t:OptionalAttendees><t:Attendee><t:Mailbox><t:EmailAddress>optional@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:OptionalAttendees>',
    '<t:Resources><t:Attendee><t:Mailbox><t:EmailAddress>room@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:Resources>',
    '<t:Sensitivity>Normal</t:Sensitivity><t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/>',
    '</t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>'
  ].join('');
}

async function harness(range){
  function element(){return {value:'',checked:false,hidden:false,disabled:false,dataset:{},
    append(){},replaceChildren(){},setAttribute(){},querySelectorAll(){return [];},reset(){},
    addEventListener(name,fn){const prior=this['on'+name];this['on'+name]=prior?e=>{prior(e);return fn(e);}:fn;}};}
  const elements=new Map([...html.matchAll(/<([a-z][\w-]*)\b[^>]*?\bid="([^"]+)"[^>]*>/g)]
    .map(([,tag,id])=>[id,{...element(),tag}]));
  const $=id=>elements.get(id)??null;
  const form=html.match(/<form id="newForm"[^>]*>([\s\S]*?)<\/form>/)[1];
  $('newForm').elements=[...form.matchAll(/<input\b[^>]*?\bid="([^"]+)"[^>]*>/g)].map(([tag,id])=>{
    const el=$(id);el.reportValidity=()=>el.disabled||!/\brequired\b/.test(tag)||!!el.value;return el;
  });
  const document={getElementById:$,createElement:element,querySelectorAll(selector){
    return [...elements.values()].filter(e=>selector==='button'?e.tag==='button':['input','select','textarea'].includes(e.tag));
  }};
  let ctl,journal={},envelopes=0;
  const requests=[],apiCalls=[];
  const api={inspect:async()=>({calendars:[{key,mail:owner}]}),
    meetCreate:async(k,input)=>{apiCalls.push({method:'meetCreate',k,input:structuredClone(input)});return ctl.previewCreate(k,input);},
    meetConfirm:async token=>{apiCalls.push({method:'meetConfirm',token});return ctl.confirm(token);}};
  const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},
    RosterUI:{bind(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
  for(const [index,script] of scripts.entries()){
    script.runInContext(ctx);
    if(index===0){
      const wrap=ctx.Ews.wrap;
      ctx.Ews.wrap=body=>{envelopes++;return wrap(body);};
    }
  }
  const {soap,m,t}=ctx.Ews;
  const node=(namespaceURI,localName,value=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
  const M=(...args)=>node(m,...args),T=(...args)=>node(t,...args);
  const response=(op,payload)=>({documentElement:node(soap,'Envelope',[node(soap,'Body',[
    M(op+'Response',[M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),payload],{ResponseClass:'Success'})])])
  ])])});
  const itemId=T('ItemId',[],{Id:'item-1',ChangeKey:'ck-1'});
  const mailbox=email=>T('Mailbox',[T('EmailAddress',email)]);
  const attendee=(role,email)=>T(role,[T('Attendee',[mailbox(email)])]);
  const docs={
    GetFolder:response('GetFolder',M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])),
    CreateItem:response('CreateItem',M('Items',[T('CalendarItem',[itemId])])),
    GetItem:response('GetItem',M('Items',[T('CalendarItem',[itemId,T('ParentFolderId',[],{Id:folder}),T('Subject',subject),
      T('Start',range.start),T('End',range.end),T('IsMeeting','true'),T('IsAllDayEvent',String(range.allDay===true)),
      T('Organizer',[mailbox(owner)]),attendee('RequiredAttendees',required),attendee('OptionalAttendees',optional),attendee('Resources',room)])]))
  };
  const binding={key,email:owner,hash:'mailbox',ready:true,c:{getProperty:()=>false}};
  ctl=new ctx.MeetingController({binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>({parseFromString:(op,type)=>{
      assert.equal(type,'application/xml');assert.ok(Object.hasOwn(docs,op));return docs[op];
    }}),hash,uuid:()=>'preview-1',readJournal:async()=>journal,saveJournal:async(_,next)=>{journal=next;},refresh(){},
    async call(_,auth,op,xml){requests.push({op,xml});return op;}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('owner').value,key);
  assert.equal($('status').textContent,'');
  for(const [id,value] of Object.entries({subject,body,location,required:'REQUIRED@example.invalid',optional,resources:room,busy:'Busy',sensitivity:'Normal'}))$(id).value=value;
  return {$,ctl,W:ctx.MeetingWire,apiCalls,requests,ops:()=>requests.map(r=>r.op),envelopes:()=>envelopes,
    submit:()=>$('newForm').onsubmit({preventDefault(){}}),send:()=>$('send').onclick()};
}

for(const [name,range] of [['весь день',dateRange],['один час (SOAP до исправления)',hourRange]]){
  test(`Форма → CreateItem: ${name}, точные байты и число запросов`,async t=>{
    const prior=process.env.TZ;
    process.env.TZ='Europe/Berlin';
    t.after(()=>{if(prior===undefined)delete process.env.TZ;else process.env.TZ=prior;});
    const h=await harness(range),{$}=h;
    assert.equal($('zone').textContent,'Часовой пояс этого компьютера: Europe/Berlin');
    if(range.allDay){
      $('allDay').checked=true;$('allDay').onchange();
      $('meetingStartDate').value=range.start;$('meetingEndDate').value=range.end;
    }else{
      $('start').value='2026-03-29T12:00';$('end').value='2026-03-29T13:00';
    }
    assert.deepEqual(h.ops(),[]);
    await h.submit();
    assert.equal($('review').hidden,false,$('status').textContent);
    assert.deepEqual(h.apiCalls,[{method:'meetCreate',k:key,input:{...agenda(range),required:['REQUIRED@example.invalid'],
      busy:'Busy',sensitivity:'Normal',categories:[]}}]);
    assert.deepEqual(h.ops(),['GetFolder','GetFolder']);
    await h.send();
    assert.deepEqual(h.apiCalls.map(v=>v.method),['meetCreate','meetConfirm']);
    assert.deepEqual(h.ops(),['GetFolder','GetFolder','GetFolder','GetFolder','CreateItem','GetItem']);
    assert.equal(h.envelopes(),6);
    const xml=h.requests[4].xml;
    assert.equal(xml,expectedSoap(range));
    assert.doesNotMatch(xml,/Recurrence(?:Id)?|Europe\/Berlin|<t:MeetingTimeZone\b/);
    assert.match($('status').textContent,/Изменение в календаре проверено/);
  });
}

const daily={type:'Daily',interval:1,range:{kind:'none',start:dateRange.start}};

test('Форма: выбранный повтор блокирует даже предпросмотр встречи на весь день',async()=>{
  const h=await harness(dateRange),{$}=h;
  $('allDay').checked=true;$('allDay').onchange();
  $('meetingStartDate').value=dateRange.start;$('meetingEndDate').value=dateRange.end;
  $('recPattern').value='Daily';$('recInterval').value='1';$('recEndKind').value='none';
  await h.submit();await h.send();
  assert.match($('recMessage').textContent,/Повтор недоступен для встречи на весь день/);
  assert.equal($('review').hidden,true);
  assert.deepEqual(h.apiCalls,[]);
  assert.deepEqual(h.ops(),[]);
  assert.equal(h.envelopes(),0);
});

for(const [name,fields,code] of [
  ['допустимый шаблон повтора',{recurrence:daily},'InvalidRecurrence'],
  ['пустой шаблон повтора',{recurrence:{}},'InvalidRecurrence'],
  ['явный undefined вместо отсутствующего поля',{recurrence:undefined},'InvalidRecurrence'],
  ['метка времени даже в полночь UTC',{start:'2026-03-29T00:00:00.000Z'},'InvalidAllDay'],
  ['полночь с местным смещением',{end:'2026-03-30T00:00:00.000+02:00'},'InvalidAllDay'],
  ['не полночь UTC',{end:'2026-03-29T22:00:00.000Z'},'InvalidAllDay'],
  ['несуществующая календарная дата начала',{start:'2026-02-29'},'InvalidDate'],
  ['несуществующая календарная дата конца',{end:'2026-04-31'},'InvalidDate'],
  ['равные даты',{end:dateRange.start},'InvalidDate'],
  ['обратный диапазон',{end:'2026-03-28'},'InvalidDate']
]){
  test(`Весь день: ${name} → ${code} без запросов`,async()=>{
    const h=await harness(dateRange);
    const input={...agenda(dateRange),...fields};
    await assert.rejects(h.ctl.previewCreate(key,input),{code});
    assert.deepEqual(h.ops(),[]);
    assert.equal(h.envelopes(),0);
    assert.throws(()=>h.W.create(folder,input,'a'.repeat(64)),{code});
    assert.deepEqual(h.ops(),[]);
    assert.equal(h.envelopes(),0);
  });
}
