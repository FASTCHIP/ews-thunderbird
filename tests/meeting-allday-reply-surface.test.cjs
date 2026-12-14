'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const name of ['zones.js','core.js','meeting-wire.js','meeting-controller.js']){
  const file='xpi/'+name;
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
}
const {soap,m,t}=ctx.Ews,W=ctx.MeetingWire;
const key='mailbox',owner='owner@example.invalid',organizer='organizer@example.invalid';
const calendar={kind:'calendar',id:'event-1'},letter={kind:'request',internetId:'invite@example.invalid'};
const requestId='request-1',subject='Приглашение',location='Зал';
const field='<t:FieldURI FieldURI="calendar:IsAllDayEvent"/>';
const plain=v=>JSON.parse(JSON.stringify(v));

// Только DOM и транспорт подменены; формирование GetItem и разбор ответа настоящие.
function node(namespaceURI,localName,children=[],attrs={}){
  return {namespaceURI,localName,children:Array.isArray(children)?children:[],
    textContent:typeof children==='string'?children:'',getAttribute:k=>attrs[k]??null};
}
const T=(...args)=>node(t,...args),M=(...args)=>node(m,...args),S=(...args)=>node(soap,...args);
function envelope(op,body){
  return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[
    M(op+'ResponseMessage',[M('ResponseCode','NoError'),body],{ResponseClass:'Success'})
  ])])])])};
}
const mailbox=email=>T('Mailbox',[T('EmailAddress',email)]);
const itemId=id=>T('ItemId',[],{Id:id,ChangeKey:'ck-'+id});

function boot({day,processed=false}={}){
  const start=day==='true'?'2099-04-02T00:00:00Z':'2099-04-02T09:00:00Z';
  const end=day==='true'?'2099-04-03T00:00:00Z':'2099-04-02T10:00:00Z';
  const meeting=[T('Subject',subject),T('Location',location),T('UID','uid-1'),
    T('Start',start),T('End',end),T('IsMeeting','true'),T('CalendarItemType','Single'),
    T('Organizer',[mailbox(organizer)]),T('RequiredAttendees',[T('Attendee',[mailbox(owner)])]),
    T('ResponseObjects',[T('AcceptItem')]),T('MyResponseType','NoResponseReceived')];
  const folderId=id=>T('ParentFolderId',[],{Id:id});
  const documents={
    calendar:envelope('GetFolder',M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:'calendar'})])])),
    inbox:envelope('GetFolder',M('Folders',[T('Folder',[T('FolderId',[],{Id:'inbox'})])])),
    find:envelope('FindItem',M('RootFolder',[T('Items',[T('MeetingRequest',[itemId(requestId)])])],{IncludesLastItemInRange:'true'})),
    [calendar.id]:envelope('GetItem',M('Items',[T('CalendarItem',[itemId(calendar.id),folderId('calendar'),
      ...meeting,...(day===undefined?[]:[T('IsAllDayEvent',day)])])])),
    [requestId]:envelope('GetItem',M('Items',[T('MeetingRequest',[itemId(requestId),folderId('inbox'),
      ...meeting,T('InternetMessageId',`<${letter.internetId}>`),T('AssociatedCalendarItemId',[],{Id:calendar.id}),
      T('HasBeenProcessed',String(processed))])]))
  };
  const parser={parseFromString(token,mime){assert.equal(mime,'application/xml');assert.ok(Object.hasOwn(documents,token),token);return documents[token];}};
  const b={key,email:owner,ready:true,rows:[{id:calendar.id}],c:{getProperty:()=>false}};
  const items=[];
  const ctl=new ctx.MeetingController({binding:k=>k===key?b:null,offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>parser,hash:s=>s,
    async call(_binding,_auth,op,xml){
      if(op==='GetFolder')return /<t:DistinguishedFolderId Id="(calendar|inbox)"/.exec(xml)?.[1];
      if(op==='FindItem')return 'find';
      assert.equal(op,'GetItem');
      const id=/<m:ItemIds><t:ItemId Id="([^"]+)"\/><\/m:ItemIds>/.exec(xml)?.[1];
      items.push({id,xml});
      return id;
    }});
  return {inspect:source=>ctl.inspectInvitation(key,source),items,
    parseCalendar:()=>W.details(parser,calendar.id,'calendar',true),
    timedView:{owner,subject,start,end,location,organizer,actions:['accept'],status:'NoResponseReceived',
      attachments:{count:0,listed:[],omitted:0,invalid:0,unparsed:false,bytes:0},proposable:false}};
}

function checkCalendarRequest(item){
  assert.equal(item.id,calendar.id);
  // До ответа тип события неизвестен. Остальной XML запроса не меняется.
  const original=W.detailsRequest(calendar.id,'calendar');
  assert.equal(original.includes(field),false);
  assert.ok(item.xml.includes(field));
  assert.equal(item.xml.replace(field+'<t:FieldURI FieldURI="calendar:StartTimeZone"/><t:FieldURI FieldURI="calendar:EndTimeZone"/>',''),original);
}

test('приглашение из календаря на весь день: GetItem запрашивает флаг, view возвращает true',async()=>{
  const h=boot({day:'true'});
  const view=await h.inspect(calendar);
  assert.equal(h.items.length,1);
  checkCalendarRequest(h.items[0]);
  assert.equal(view.allDay,true);
});

test('встреча со временем: в GetItem только новые поля чтения, view прежний',async()=>{
  const h=boot({day:'false'});
  const view=await h.inspect(calendar);
  assert.equal(h.items.length,1);
  checkCalendarRequest(h.items[0]);
  assert.equal(Object.hasOwn(view,'allDay'),false);
  assert.deepEqual(plain(view),h.timedView);
});

test('из письма: GetItem для MeetingRequest прежний, флаг берётся из linked',async()=>{
  for(const processed of [false,true]){
    const h=boot({day:'true',processed});
    const view=await h.inspect(letter);
    assert.deepEqual(h.items.map(({id})=>id),[requestId,calendar.id]);
    const original=W.detailsRequest(requestId,'request');
    assert.equal(original.includes(field),false);
    assert.equal(h.items[0].xml,original);
    checkCalendarRequest(h.items[1]);
    assert.equal(view.allDay,true);
  }
});

test('без IsAllDayEvent свойство отсутствует и в разобранных деталях, и в view',async()=>{
  const h=boot();
  const view=await h.inspect(calendar);
  assert.equal(Object.hasOwn(h.parseCalendar(),'allDay'),false);
  assert.equal(Object.hasOwn(view,'allDay'),false);
  assert.deepEqual(plain(view),h.timedView);
});

function details(fields,kind='calendar',check=true){
  const item=T(kind==='calendar'?'CalendarItem':'MeetingRequest',[
    itemId('event'),T('ParentFolderId',[],{Id:'folder'}),...fields]);
  return W.details({parseFromString:()=>envelope('GetItem',M('Items',[item]))},'event',kind,check);
}
const bounds=(start='2025-03-29T21:00:00Z',end='2025-03-30T21:00:00Z',a='Russian Standard Time',b=a)=>[
  T('Start',start),T('End',end),T('StartTimeZone',[T('Periods',[T('Period','описание')])],{Id:a}),T('EndTimeZone',[],{Id:b})];
const day=T('IsAllDayEvent','true');
test('details: московская полночь, переход на летнее время и независимые пояса со смещениями',()=>{
  for(const [fields,start,end] of [
    [bounds(),'2025-03-30','2025-03-31'],
    [bounds('2025-03-09T05:00:00Z','2025-03-10T04:00:00Z','America/New_York'),'2025-03-09','2025-03-10'],
    [bounds('2025-03-29T19:00:00-02:00','2025-04-01T01:00:00+05:00','Europe/Moscow','Asia/Dubai'),'2025-03-30','2025-04-01']
  ]){
    const d=details([day,...fields]);
    assert.deepEqual([d.id,d.ck,d.folder,d.allDay,d.start,d.end],['event','ck-event','folder',true,fields[0].textContent,fields[1].textContent]);
    assert.deepEqual({...d.allDayDates},{start,end});
  }
});
test('details: обе границы и оба пояса обязательны, однозначны и действительны',()=>{
  const invalid=fields=>{
    const d=details([day,...fields]);
    assert.equal(d.allDay,true);
    assert.equal(d.allDayDates,null);
  };
  const fields=bounds('2025-03-30T00:00:00+03:00','2025-03-31T00:00:00+03:00');
  for(const el of fields){
    const rest=fields.filter(x=>x!==el);
    invalid(rest);
    invalid([...fields,el]);
    invalid([...rest,{...el,getAttributeNS:()=> ' 1 '}]);
    invalid([...rest,{...el,namespaceURI:'urn:other'}]);
    if(el.localName.endsWith('Zone')){
      for(const Id of [undefined,'','Unknown/Zone','+03:00'])invalid([...rest,T(el.localName,[],{Id})]);
    }else{
      for(const textContent of ['2025-02-30T00:00:00Z','2025-03-30T00:00:00','2025-03-30T00:00:00+14:01','invalid'])invalid([...rest,{...el,textContent}]);
      invalid([...rest,{...el,children:[T('Other',el.textContent)]}]);
    }
  }
  invalid(bounds('2025-03-30T00:00:00Z','2025-03-30T01:00:00Z','UTC'));
  invalid(bounds('2025-03-30T02:00:00Z','2025-03-30T01:00:00Z','America/New_York','UTC'));
});
test('details: без флага, для timed, письма и без опции даты не добавляются',()=>{
  const fields=bounds();
  for(const d of [details(fields),details([T('IsAllDayEvent','false'),...fields]),
    details([day,...fields],'request'),details([day,...fields],'calendar',false)]){
    assert.equal(Object.hasOwn(d,'allDayDates'),false);
  }
});
