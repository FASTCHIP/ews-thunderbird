'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {Script,createContext}=require('node:vm');

const scripts=['zones','core','recurrence','meeting-wire','planner-wire','roster-wire','organizer-wire',
  'meeting-controller','organizer-controller','occurrence-controller','api'].map(name=>{
  const filename=`xpi/${name}.js`;
  return new Script(readFileSync(filename,'utf8'),{filename});
});
const key='allday-calendar',account='allday-account',url='https://exchange.example.invalid/EWS/Exchange.asmx';
const owner='owner@example.invalid',organizer='organizer@example.invalid',subject='Синтетическое приглашение';
const folder='calendar-folder',inbox='inbox-folder',invite='invite-item',event='calendar-item';
const header='invite@example.invalid',messageId=`<${header}>`;
const calendar={kind:'calendar',id:event},letter={kind:'request',internetId:messageId};
const writes=new Set(['CreateItem','UpdateItem','DeleteItem','RespondToMeetingInvitation']);
const calendarReads=[['GetFolder','calendar'],['GetFolder','calendar'],['GetItem',event]];
const mailReads=[...calendarReads.slice(0,2),['GetFolder','inbox'],['GetFolder','inbox'],
  ['FindItem',inbox],['GetItem',invite],['GetItem',event]];
class ExtensionError extends Error{}

function exchange(E,allDay){
  const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
    textContent:typeof content==='string'?content:'',children:Array.isArray(content)?content:[],
    getAttribute:name=>attrs[name]??null,getAttributeNS:()=>null});
  const T=node(E.t),M=node(E.m),S=node(E.soap);
  const reply=(op,payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
    M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),payload],{ResponseClass:'Success'})])
  ])])])});
  const itemId=id=>T('ItemId',[],{Id:id,ChangeKey:'ck-'+id});
  const mailbox=email=>T('Mailbox',[T('EmailAddress',email)]);
  const times=allDay?['2030-07-01T00:00:00Z','2030-07-02T00:00:00Z']:
    ['2030-07-01T09:00:00Z','2030-07-01T10:00:00Z'];
  const meeting=[T('Subject',subject),T('UID','allday-uid'),T('Start',times[0]),T('End',times[1]),
    T('IsMeeting','true'),T('CalendarItemType','Single'),T('Organizer',[mailbox(organizer)]),
    T('RequiredAttendees',[T('Attendee',[mailbox(owner)])]),T('ResponseObjects',[T('AcceptItem')]),
    T('MyResponseType','NoResponseReceived')];
  return (op,xml,post)=>{
    assert.match(xml,new RegExp(`<m:${op}[\\s>]`));
    if(op==='GetFolder'){
      const target=/<t:DistinguishedFolderId Id="(calendar|inbox)"/.exec(xml)?.[1];
      assert.ok(target,'Ожидалась папка календаря или входящих');
      post[1]=target;
      const calendarFolder=target==='calendar';
      return reply(op,M('Folders',[T(calendarFolder?'CalendarFolder':'Folder',[
        T('FolderId',[],{Id:calendarFolder?folder:inbox})])]));
    }
    if(op==='FindItem'){
      assert.ok(xml.includes(`<t:FolderId Id="${inbox}"/>`));
      assert.ok(xml.includes(`<t:Constant Value="&lt;${header}&gt;"/>`));
      post[1]=inbox;
      return reply(op,M('RootFolder',[T('Items',[T('MeetingRequest',[itemId(invite)])])],
        {IncludesLastItemInRange:'true',TotalItemsInView:'1'}));
    }
    if(op==='GetItem'){
      const id=/<m:ItemIds><t:ItemId Id="([^"]+)"/.exec(xml)?.[1];
      assert.ok(id===event||id===invite,`Неизвестный ItemId: ${id}`);
      post[1]=id;
      const isCalendar=id===event;
      assert.equal(xml.includes('<t:FieldURI FieldURI="calendar:IsAllDayEvent"/>'),isCalendar);
      // На письме флага нет: его можно получить только из связанного элемента календаря.
      const extra=isCalendar?[T('IsAllDayEvent',String(allDay))]:[T('InternetMessageId',messageId),
        T('AssociatedCalendarItemId',[],{Id:event,ChangeKey:'ck-'+event}),T('HasBeenProcessed','false')];
      return reply(op,M('Items',[T(isCalendar?'CalendarItem':'MeetingRequest',[
        itemId(id),T('ParentFolderId',[],{Id:isCalendar?folder:inbox}),...meeting,...extra])]));
    }
    assert.fail(`Нет синтетического ответа для ${op}`);
  };
}

function boot(version,allDay){
  const requests=[],posts=[],responses=new Map(),fixtureErrors=[];
  const window={AbortController,TextDecoder,fetch:async(target,{method,headers,body})=>{
    const action=headers.SOAPAction,op=action?.slice(E.m.length+2,-1),post=[op];
    posts.push(post);
    try{
      assert.equal(target,url);
      assert.equal(method,'POST');
      assert.equal(action,`"${E.m}/${op}"`);
      const token=String(posts.length);
      responses.set(token,respond(op,body,post));
      let sent=false;
      return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
        if(sent)return {done:true};
        sent=true;return {done:false,value:new TextEncoder().encode(token)};
      }})}};
    }catch(error){fixtureErrors.push(error);throw error;}
  }};
  const env=createContext({ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},setTimeout,clearTimeout})},
    Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
      wm:{getMostRecentWindow:()=>window},console:{logStringMessage(){}}}});
  for(const script of scripts)script.runInContext(env);
  const {Ews:E,OccurrenceController,ewsReader:API}=env,respond=exchange(E,allDay);
  const binding={key,email:owner,url,ready:true,gen:1,c:{getProperty:()=>false},rows:[{id:event}]};
  // Инициализация Thunderbird заменена; публичные методы, контроллер и SOAP-транспорт настоящие.
  const api=Object.assign(new API(),{E,closed:false,initPromise:Promise.resolve(),bindings:new Map([[key,binding]])});
  const call=api.call.bind(api);
  api.call=(b,auth,op,body)=>{requests.push(op);return call(b,auth,op,body);};
  api.meet=new OccurrenceController({binding:k=>api.bindings.get(k),offline:()=>false,
    ownerStillMatches:()=>true,forAccount:k=>k===account?binding:null,credentials:async()=>null,
    hash:s=>createHash('sha256').update(s).digest('hex'),call:(...args)=>api.call(...args),
    parser:()=>({parseFromString(token,mime){
      assert.equal(mime,'application/xml');assert.ok(responses.has(token));return responses.get(token);
    }})});
  return {reader:api.getAPI({}).ewsReader,requests,posts,fixtureErrors};
}

function assertReadTrace(h,expected){
  const ops=h.posts.map(([op])=>op);
  assert.deepEqual(ops.filter(op=>writes.has(op)),[],'Локальный fetch зафиксировал запись');
  assert.deepEqual(h.posts,expected,'Трасса локального fetch');
  assert.deepEqual(h.requests,expected.map(([op])=>op),'Запросы до транспортного барьера');
}

const routes=[
  {name:'meetInspect: строка календаря',run:api=>api.meetInspect(key,calendar),reads:calendarReads},
  {name:'meetInspect: письмо со связанным элементом',run:api=>api.meetInspect(key,letter),reads:mailReads},
  {name:'meetMail: info из письма',run:async api=>{
    const result=await api.meetMail(account,header);
    assert.equal(result.key,key);
    assert.equal(result.source.kind,letter.kind);
    assert.equal(result.source.internetId,messageId);
    return result.info;
  },reads:mailReads},
];

for(const version of ['140.0','163.0']){
  for(const {name,run,reads} of routes){
    for(const allDay of [true,false]){
      test(`TB${version} ${name} — ${allDay?'весь день':'со временем'}`,async()=>{
        const h=boot(version,allDay);
        const info=await run(h.reader).catch(error=>{throw h.fixtureErrors[0]??error;});
        assertReadTrace(h,reads);
        assert.equal(info.subject,subject);
        assert.equal(Object.hasOwn(info,'allDay'),allDay);
        if(allDay)assert.equal(info.allDay,true);
        else assert.equal('allDay' in info,false);
      });
    }
  }
}

for(const version of ['163.0','164.0']){
  for(const source of [calendar,letter]){
    test(`TB${version} meetReply (${source.kind}): публичный отказ до чтения приглашения`,async()=>{
      const h=boot(version,true);
      // meetReply готовит ответ, а не читает карточку, поэтому ограничение применяется уже здесь.
      const error=await Promise.resolve().then(()=>h.reader.meetReply(key,source,'accept')).then(()=>null,e=>e);
      assertReadTrace(h,[]);
      assert.ok(error instanceof ExtensionError,'Нет публичного отказа');
      assert.equal(error.code,'BETA_READONLY');
      assert.match(error.message,/^В Thunderbird 163 запись в Exchange отключена:/);
    });
  }
}
