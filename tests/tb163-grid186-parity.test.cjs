'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {Script,createContext}=require('node:vm');

const controllerFile='xpi/meeting-controller.js';
const controllerSource=readFileSync(controllerFile,'utf8');
const compile=name=>new Script(readFileSync(`xpi/${name}.js`,'utf8'),{filename:`xpi/${name}.js`});
const wire=['zones','core','recurrence','meeting-wire','planner-wire','roster-wire','organizer-wire'].map(compile);
const controller=new Script(controllerSource,{filename:controllerFile});
const wrappers=['organizer-controller','occurrence-controller','api'].map(compile);
const stable=['140.0','141.0'],beta=['163.0','164.0'];
const key='grid186-mailbox',owner='owner@example.invalid',organizer='organizer@example.invalid';
const url='https://exchange.example.invalid/EWS/Exchange.asmx';
const calendar='calendar-item',request='request-item',calendarFolder='calendar-folder',inbox='inbox-folder';
const internetId='invitation@example.invalid',uid='grid186-uid';
const start='2030-02-01T09:00:00.000Z',end='2030-02-01T10:00:00.000Z';
const proposal={start:'2030-02-01T11:00:00.000Z',end:'2030-02-01T12:00:00.000Z',comment:''};
const token='00112233-4455-4677-8899-aabbccddee01';
const hash=value=>createHash('sha256').update(value).digest('hex');
const calendarReads=[['GetFolder','calendar',''],['GetFolder','calendar',owner]];
const linkedRead=['GetItem',calendar,true];
const sources=[
  {label:'allDay на linked: необработанное письмо',input:{kind:'request',internetId},id:request,ck:'mail-ck',
    reads:[...calendarReads,['GetFolder','inbox',''],['GetFolder','inbox',owner],
      ['FindItem',inbox,'message:InternetMessageId',`&lt;${internetId}&gt;`],['GetItem',request,false],linkedRead]},
  {label:'allDay на reference: календарная строка',input:{kind:'calendar',id:calendar},id:calendar,ck:'cal-ck',
    reads:[...calendarReads,linkedRead]},
];
class ExtensionError extends Error{}

function describeCall(op,xml){
  const attr=(pattern)=>pattern.exec(xml)?.[1];
  switch(op){
    case 'GetFolder':return [op,attr(/<t:DistinguishedFolderId Id="([^"]+)"/),attr(/<t:EmailAddress>([^<]+)<\/t:EmailAddress>/)||''];
    case 'FindItem':return [op,attr(/<m:ParentFolderIds><t:FolderId Id="([^"]+)"/),
      attr(/<t:FieldURI FieldURI="([^"]+)"/),attr(/<t:Constant Value="([^"]+)"/)];
    case 'GetItem':return [op,attr(/<m:ItemIds><t:ItemId Id="([^"]+)"/),xml.includes('FieldURI="calendar:IsAllDayEvent"')];
    default:return [op];
  }
}

// Синтетический DOM ответа вместо DOMParser Thunderbird; разбор полей и XML запросов — из xpi/.
function exchange(E,state){
  const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
    getAttribute:name=>attrs[name]??null});
  const T=node(E.t),M=node(E.m),S=node(E.soap);
  const reply=(op,...payload)=>({documentElement:S('Envelope',[S('Body',[M(`${op}Response`,[
    M('ResponseMessages',[M(`${op}ResponseMessage`,[M('ResponseCode','NoError'),...payload],{ResponseClass:'Success'})])])])])});
  const mailbox=email=>T('Mailbox',[T('EmailAddress',email)]);
  const itemId=(id,ck)=>T('ItemId',[],{Id:id,ChangeKey:ck});
  function item(id,checkAllDay){
    const mail=id===request;
    return T(mail?'MeetingRequest':'CalendarItem',[
      itemId(id,mail?'mail-ck':'cal-ck'),T('ParentFolderId',[],{Id:mail?inbox:calendarFolder}),
      T('Subject','Синтетическое совещание'),T('UID',uid),T('Start',start),T('End',end),
      T('CalendarItemType','Single'),T('IsMeeting','true'),T('Organizer',[mailbox(organizer)]),
      T('RequiredAttendees',[T('Attendee',[mailbox(owner)])]),
      T('ResponseObjects',[T('AcceptItem'),T('ProposeNewTime')]),
      T('MyResponseType',state.accepted?'Accept':'NoResponseReceived'),
      ...(mail?[T('AssociatedCalendarItemId',[],{Id:calendar}),T('HasBeenProcessed','false'),
        T('InternetMessageId',`<${internetId}>`)]:checkAllDay?[T('IsAllDayEvent',String(state.allDay))]:[]),
    ]);
  }
  return (op,xml)=>{
    const [,id,checkAllDay]=describeCall(op,xml);
    switch(op){
      case 'GetFolder':{
        assert.ok(id==='calendar'||id==='inbox');
        return reply(op,M('Folders',[T(id==='calendar'?'CalendarFolder':'Folder',[
          T('FolderId',[],{Id:id==='calendar'?calendarFolder:inbox})])]));
      }
      case 'FindItem':return reply(op,M('RootFolder',[T('Items',[
        T('MeetingRequest',[itemId(request,'mail-ck')])])],{IncludesLastItemInRange:'true',TotalItemsInView:'1'}));
      case 'GetItem':
        assert.ok(id===calendar||id===request);
        return reply(op,M('Items',[item(id,checkAllDay)]));
      case 'CreateItem':state.accepted=true;return reply(op);
      default:assert.fail(`Неожиданный запрос EWS: ${op}`);
    }
  };
}

function boot(version,{allDay=false,controllerScript=controller}={}){
  const appinfo={version},state={allDay,accepted:false},events=new Map();
  const trace=[],requests=[],posts=[],fixtureErrors=[],responses=new Map();
  let journal={},issued=0;
  const window={AbortController,TextDecoder,fetch:async(target,{headers,body})=>{
    try{
      const op=headers.SOAPAction?.match(/^"(.*)\/(\w+)"$/)?.[2];
      posts.push({op,body});
      assert.equal(target,url);
      assert.equal(headers.SOAPAction,`"${env.Ews.m}/${op}"`);
      const response=String(posts.length);
      responses.set(response,respond(op,body));
      let sent=false;
      return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
        if(sent)return {done:true};
        sent=true;return {done:false,value:new TextEncoder().encode(response)};
      }})}};
    }catch(error){fixtureErrors.push(error);throw error;}
  }};
  const env=createContext({ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{
      constructor({name}){this.name=name;}
      api(){const event={addListener(){},removeListener(){},hasListener(){}};
        assert.ok(!events.has(this.name));events.set(this.name,event);return event;}
    }},setTimeout,clearTimeout})},Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    wm:{getMostRecentWindow:()=>window},console:{logStringMessage(){}}}});
  for(const script of [...wire,controllerScript,...wrappers])script.runInContext(env);
  const respond=exchange(env.Ews,state);
  const binding={key,email:owner,url,ready:true,gen:1,hash:'grid186-binding',rows:[{id:calendar}],c:{getProperty:()=>false}};
  // Имитируем уже запущенное расширение, не открывая профиль, календарь и почту.
  const api=Object.assign(new env.ewsReader(),{E:env.Ews,closed:false,initPromise:Promise.resolve(),bindings:new Map([[key,binding]])});
  const call=api.call.bind(api);
  api.call=(b,auth,op,body)=>{requests.push({op,body});trace.push(describeCall(op,body));return call(b,auth,op,body);};
  const ctl=api.meet=new env.OccurrenceController({binding:k=>api.bindings.get(k),offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>null,hash,
    uuid:()=>{issued++;trace.push(['uuid']);return token;},refresh:k=>trace.push(['refresh',k]),
    readJournal:async()=>{trace.push(['readJournal']);return structuredClone(journal);},
    saveJournal:async(_b,entries)=>{trace.push(['saveJournal']);journal=structuredClone(entries);},
    parser:()=>({parseFromString(response,mime){assert.equal(mime,'application/xml');return responses.get(response);}}),
    call:(...args)=>api.call(...args)});
  return {reader:api.getAPI({}).ewsReader,ctl,appinfo,state,events,trace,requests,posts,fixtureErrors,
    issued:()=>issued,journal:()=>structuredClone(journal),seed:entries=>{journal=structuredClone(entries);},
    resetTrace(){trace.length=requests.length=posts.length=0;responses.clear();}};
}

function expectTrace(h,expected){
  assert.deepEqual(h.fixtureErrors,[]);
  assert.deepEqual(h.trace,expected,'Точная последовательность EWS, журнала и токена');
  assert.deepEqual(h.posts,h.requests,'Ни одного скрытого или заблокированного транспортом запроса');
}
function expectNoToken(h){
  assert.equal(h.issued(),0);
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(h.journal(),{});
}
function reply(h,source){return h.reader.meetReply(key,source.input,'accept',proposal);}
function readOnly(invoke){
  return assert.rejects(invoke,error=>{
    assert.ok(error instanceof ExtensionError);
    assert.equal(error.code,'BETA_READONLY');
    assert.match(error.message,/^В Thunderbird 163 запись в Exchange отключена:/);
    return true;
  });
}
async function expectBetaReply(h,source){
  await readOnly(()=>reply(h,source));
  expectTrace(h,[]);
  expectNoToken(h);
}
const allDayError={name:'Error',code:'ProposeAllDay'};
const allDayMessage='Предпросмотр all-day должен быть отклонён';
async function expectAllDay(h,source){
  await assert.rejects(()=>reply(h,source),allDayError,allDayMessage);
  expectTrace(h,source.reads);
  expectNoToken(h);
}

for(const version of beta){
  for(const source of sources){
    test(`TB${version}: ${source.label} — публичный meetReply отказывает до EWS`,async()=>{
      await expectBetaReply(boot(version,{allDay:true}),source);
    });
  }
  test(`TB${version}: публичный confirm и повторная проверка all-day в контроллере`,async()=>{
    const source=sources[0],h=boot('140.0');
    const view=await reply(h,source);
    expectTrace(h,[...source.reads,['uuid']]);
    const alias=hash(JSON.stringify(['uncertain-rsvp',key,uid,start,organizer,'accept']));
    const sig=hash(JSON.stringify(['rsvp',key,uid,start,organizer,'accept','cal-ck',proposal.start,proposal.end,proposal.comment]));
    const pending={at:Date.now(),state:'pending',ck:source.ck,uid,org:organizer,start,sig,action:'accept'};
    const before={[alias]:pending,[sig]:pending};
    h.seed(before);
    h.resetTrace();
    h.state.allDay=true;
    h.appinfo.version=version;
    await readOnly(()=>h.reader.meetConfirm(view.token));
    expectTrace(h,[]);
    assert.ok(h.ctl.previews.has(view.token),'Публичный отказ не расходует токен');
    assert.deepEqual(h.journal(),before);

    // Отдельно проверяем второй рубеж: версия и реальный транспортный фильтр остаются TB163+.
    await assert.rejects(()=>h.ctl.confirm(view.token),allDayError);
    expectTrace(h,[...source.reads,['readJournal']]);
    assert.deepEqual(h.journal(),before);
    assert.equal(h.issued(),1);
    assert.equal(h.ctl.previews.size,0);
  });
}

for(const version of stable){
  for(const source of sources){
    test(`TB${version}: ${source.label} — ProposeAllDay без записи и токена`,async()=>{
      await expectAllDay(boot(version,{allDay:true}),source);
    });
    test(`TB${version}: ${source.input.kind} со временем сохраняет прежний путь предложения`,async()=>{
      const h=boot(version),view=await reply(h,source);
      expectTrace(h,[...source.reads,['uuid']]);
      assert.equal(view.kind,'reply');
      assert.equal(Object.hasOwn(view,'allDay'),false);
      assert.deepEqual({...view.proposal},proposal);
      assert.equal(view.token,token);
      assert.equal(h.issued(),1);
      assert.ok(h.ctl.previews.has(token));
      assert.deepEqual(h.journal(),{});
      h.resetTrace();
      const result=await h.reader.meetConfirm(view.token);
      assert.deepEqual({...result},{accepted:true,verified:true,duplicate:false});
      expectTrace(h,[...source.reads,['readJournal'],['readJournal'],['readJournal'],['readJournal'],['saveJournal'],
        ['CreateItem'],['readJournal'],['saveJournal'],['GetItem',calendar,false],['readJournal'],['saveJournal'],['refresh',key]]);
      const {body}=h.posts.find(({op})=>op==='CreateItem');
      assert.ok(body.includes('<m:CreateItem MessageDisposition="SendAndSaveCopy"><m:Items><t:AcceptItem>'));
      assert.ok(body.includes(`<t:ReferenceItemId Id="${source.id}" ChangeKey="${source.ck}"/>`));
      assert.ok(body.includes(`<t:ProposedStart>${proposal.start}</t:ProposedStart><t:ProposedEnd>${proposal.end}</t:ProposedEnd>`));
      assert.equal(h.ctl.previews.size,0);
    });
  }
}

test('Публичные методы и события всех четырёх версий точно совпадают со схемой',()=>{
  const schema=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(ns=>ns.namespace==='ewsReader');
  const methods=schema.functions.map(({name})=>name).sort();
  const events=schema.events.map(({name})=>name).sort();
  assert.equal(methods.length,119);
  assert.deepEqual(events,['onBindingsChanged']);
  for(const version of [...stable,...beta]){
    const h=boot(version),keys=Reflect.ownKeys(h.reader);
    assert.deepEqual(keys.filter(name=>typeof h.reader[name]==='function').sort(),methods);
    assert.deepEqual(keys.filter(name=>typeof h.reader[name]!=='function').sort(),events);
    assert.deepEqual([...h.events.keys()].sort(),events.map(name=>`ewsReader.${name}`));
    for(const name of events)assert.equal(h.reader[name],h.events.get(`ewsReader.${name}`));
    expectTrace(h,[]);
  }
});

test('Негативный контроль: подмена версии на 140 краснит проверку BETA_READONLY',async()=>{
  for(const version of beta)for(const source of sources){
    const h=boot(version,{allDay:true});
    await expectBetaReply(h,source);
    h.appinfo.version='140.0';
    await assert.rejects(()=>expectBetaReply(h,source),{
      code:'ERR_ASSERTION',expected:'BETA_READONLY',actual:'ProposeAllDay',
    });
    expectTrace(h,source.reads);
    expectNoToken(h);
  }
});

test('Негативный контроль: reference-only краснит проверку linked all-day',async()=>{
  const guard="if(proposal&&(v.linked??v.reference).allDay===true)this.fail('ProposeAllDay');";
  assert.equal(controllerSource.split(guard).length,2,'Мутация должна изменить только барьер preview');
  const mutant=controllerSource.replace(guard,guard.replace('(v.linked??v.reference)','v.reference'));
  const controllerScript=new Script(mutant,{filename:controllerFile});
  for(const version of stable){
    const source=sources[0],h=boot(version,{allDay:true,controllerScript});
    await assert.rejects(()=>expectAllDay(h,source),{
      code:'ERR_ASSERTION',message:`Missing expected rejection (${allDayError.name}): ${allDayMessage}`,
    });
    expectTrace(h,[...source.reads,['uuid']]);
    assert.equal(h.issued(),1);
    assert.ok(h.ctl.previews.has(token));
    assert.deepEqual(h.journal(),{});
  }
});
