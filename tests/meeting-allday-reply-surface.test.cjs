'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const name of ['core.js','meeting-wire.js','meeting-controller.js']){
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
  assert.equal(item.xml.replace(field,''),original);
}

test('приглашение из календаря на весь день: GetItem запрашивает флаг, view возвращает true',async()=>{
  const h=boot({day:'true'});
  const view=await h.inspect(calendar);
  assert.equal(h.items.length,1);
  checkCalendarRequest(h.items[0]);
  assert.equal(view.allDay,true);
});

test('встреча со временем: в GetItem только новое поле чтения, view прежний',async()=>{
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
