'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {createContext,runInContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const helpers=['zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller']
  .map(name=>readFileSync(`xpi/${name}.js`,'utf8')).join('\n;\n');
const key='binding',id='item',folder='calendar',owner='owner@example.invalid',guest='guest@example.invalid';
const endpoint='https://ews.example.invalid/EWS/Exchange.asmx';
const old={subject:'Старая тема',location:'Зал'};
const input={subject:'Новая тема',audience:'SendToNone'};
const times={start:'2030-07-01T13:00:00.000Z',end:'2030-07-01T14:00:00.000Z'};
const reads=['GetFolder','GetFolder','GetItem'];
const restrictedJournal='TB163: журнал SOAP должен содержать только чтения';
const hash=value=>createHash('sha256').update(value).digest('hex');

function setup({version='140.0',type='RecurringMaster',apiSource=source}={}){
  const soap=[],calls=[],intents=[];
  let ensures=0,credentials=0,journalWrites=0,view;
  class ExtensionError extends Error{}
  const b={key,hash:hash(owner),email:owner,url:endpoint,ready:true,gen:1,c:{getProperty:()=>null},
    rows:[{id,a:times.start,organizer:{address:owner},guests:[{address:guest}]}]};
  const w={AbortController,TextDecoder,fetch:async(url,{method,headers,body})=>{
    const op=/<s:Body><m:(\w+)\b/.exec(body)?.[1];
    soap.push([method,headers.SOAPAction,op]);
    assert.equal(url,endpoint);
    if(op==='GetItem')assert.match(body,/<m:ItemIds><t:ItemId Id="item"\/>/);
    // Ответ для UpdateItem не имитирует запись; важен сам факт попадания в fetch.
    const bytes=new TextEncoder().encode(op);
    let done=false;
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
      if(done)return {done:true};
      done=true;return {done:false,value:bytes};
    }})}};
  }};
  const env=createContext({setTimeout,clearTimeout,ChromeUtils:{importESModule:()=>({
    ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},setTimeout,clearTimeout
  })},Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    wm:{getMostRecentWindow:()=>w}}});
  runInContext(apiSource.replace('/* @ews:static-helpers */',()=>helpers),env,{filename:'xpi/api.js'});
  const {Ews:E,OccurrenceController}=runInContext('makeEwsRuntime()',env);
  const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
    getAttribute:name=>attrs[name]??null});
  const M=node(E.m),T=node(E.t),S=node(E.soap);
  const reply=(op,payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
    M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),payload],{ResponseClass:'Success'})])
  ])])])});
  const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
  const detail=reply('GetItem',M('Items',[T('CalendarItem',[
    T('ItemId',[],{Id:id,ChangeKey:'ck'}),T('ParentFolderId',[],{Id:folder}),T('UID','event-uid'),
    T('Subject',old.subject),T('Location',old.location),T('Start',times.start),T('End',times.end),
    T('CalendarItemType',type),T('IsRecurring',String(type==='RecurringMaster')),
    T('IsAllDayEvent','false'),T('IsMeeting','true'),T('IsCancelled','false'),T('MeetingRequestWasSent','true'),
    T('MyResponseType','Organizer'),T('Organizer',[mailbox(owner)]),
    T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),T('EffectiveRights',[T('Modify','true')])
  ])]));
  const documents={GetItem:detail,GetFolder:reply('GetFolder',M('Folders',[
    T('CalendarFolder',[T('FolderId',[],{Id:folder})])
  ]))};
  const parser=()=>({parseFromString:op=>documents[op]});
  const api=Object.assign(new env.ewsReader(),{ensure:async()=>{ensures++;api.E??=E;},closed:false});
  const ctl=api.meet=new OccurrenceController({binding:k=>k===key?b:null,offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>{credentials++;return null;},hash,uuid:()=>`token-${ctl.previews.size+1}`,
    parser,
    call:(binding,auth,op,body)=>{calls.push(op);return api.call(binding,auth,op,body);},
    readJournal:async()=>({}),saveJournal:async()=>{journalWrites++;}});
  const master=ctl.orgMasterPreview.bind(ctl);
  ctl.orgMasterPreview=async(k,i,s,draft)=>{
    intents.push([k,i,s,{...draft}]);
    return view=await master(k,i,s,draft);
  };
  return {api,ctl,b,reader:api.getAPI({}).ewsReader,soap,calls,intents,ExtensionError,
    stamp:async()=>ctl.versionStamp(b,await ctl.orgDetail({parser:parser(),read:async()=>'GetItem'},id)),
    fault:code=>error=>error instanceof api.E.Fault&&error.code===code,
    journal:ops=>ops.map(op=>['POST',`"${E.m}/${op}"`,op]),
    effects:()=>({ensures,credentials,journalWrites}),view:()=>view};
}

async function preview(h,draft=input){
  assert.equal(typeof h.reader.orgMasterPreview,'function');
  assert.equal(h.reader.orgMasterPropose,undefined);
  const stamp=await h.stamp();
  const view=await h.reader.orgMasterPreview(key,id,stamp,draft);
  assert.deepEqual(h.intents,[[key,id,stamp,draft]]);
  assert.equal(view,h.view());
  assert.equal(view.kind,'masterChange');
  assert.deepEqual({...view.old},old);
  assert.deepEqual({...view.values},{...old,subject:input.subject});
  assert.equal(view.audience,draft.audience);
  assert.equal(h.ctl.previews.get(view.token)?.kind,'masterChange');
  assert.deepEqual(h.calls,reads);
  assert.deepEqual(h.soap,h.journal(reads));
  assert.deepEqual(h.effects(),{ensures:1,credentials:1,journalWrites:0});
  return view;
}

test('API: предпросмотр серии возвращает вид контроллера и выполняет только чтения',async()=>{
  for(const audience of ['SendToNone','SendToAllAndSaveCopy']){
    await preview(setup(),{...input,audience});
  }
});

test('API: изменение деталей серии не принимает рассылку только изменённым адресатам',async()=>{
  const h=setup(),stamp=await h.stamp();
  await assert.rejects(h.reader.orgMasterPreview(key,id,stamp,{...input,audience:'SendToChangedAndSaveCopy'}),
    {message:/MasterNotifyAllRequired/});
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(h.calls,reads);
  assert.deepEqual(h.effects().journalWrites,0);
});

test('API: пустое место означает явную очистку и доходит до контроллера без записи',async()=>{
  const h=setup(),stamp=await h.stamp(),draft={audience:'SendToNone',location:''};
  const view=await h.reader.orgMasterPreview(key,id,stamp,draft);
  assert.deepEqual(h.intents,[[key,id,stamp,draft]]);
  assert.equal(view.kind,'masterChange');
  assert.equal(view.old.location,old.location);
  assert.equal(view.values.location,'');
  assert.equal(view.values.subject,old.subject);
  assert.equal(h.ctl.previews.get(view.token)?.change.location,'');
  assert.deepEqual(h.calls,reads);
  assert.deepEqual(h.soap,h.journal(reads));
  assert.deepEqual(h.effects(),{ensures:1,credentials:1,journalWrites:0});
});

test('API: неверные параметры отклоняются до ensure, контроллера и SOAP',async()=>{
  const h=setup({version:'163.0'}),stamp=await h.stamp();
  const args=[key,id,stamp,input];
  const badAt=async(index,values,code)=>{
    for(const value of values){
      const bad=[...args];bad[index]=value;
      await assert.rejects(h.reader.orgMasterPreview(...bad),h.fault(code));
    }
  };
  const badRef=[undefined,1,'',' ','a\0','\ud800','a'.repeat(4097)];
  await badAt(0,badRef,'InvalidItem');
  await badAt(1,badRef,'InvalidId');
  await badAt(2,[...badRef,'a'.repeat(65)],'Stale');
  const accessor={...input,get location(){assert.fail('API не должен вызывать геттер формы');}};
  await badAt(3,[undefined,null,[],1,{...input,start:times.start},{...input,[Symbol()]:true},accessor,
    {audience:input.audience},{...input,subject:null},{...input,subject:'  '},{...input,subject:'я'.repeat(256)},
    {...input,location:3},{...input,location:'\0'},{...input,location:'я'.repeat(256)}],'InvalidDraft');
  await badAt(3,[{subject:input.subject},Object.assign(Object.create({audience:input.audience}),{subject:input.subject}),
    ...[null,1,'SendOnly','x'.repeat(256)].map(audience=>({...input,audience}))],'InvalidAudience');
  await assert.rejects(h.reader.orgMasterPreview(...args,undefined),h.fault('InvalidDraft'));
  assert.deepEqual(h.intents,[]);
  assert.deepEqual(h.calls,[]);
  assert.deepEqual(h.soap,[]);
  assert.deepEqual(h.effects(),{ensures:0,credentials:0,journalWrites:0});
});

test('API: действующий stamp и изменение проверяются контроллером',async()=>{
  const h=setup(),stamp=await h.stamp();
  await assert.rejects(h.reader.orgMasterPreview(key,id,'0'.repeat(64),input),
    {message:'Организатор или Exchange изменил встречу. Откройте её заново.'});
  await assert.rejects(h.reader.orgMasterPreview(key,id,stamp,{...input,subject:old.subject}),
    {message:'Нет изменений для отправки.'});
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(h.soap,h.journal([...reads,...reads]));
});

async function restricted(apiSource){
  const h=setup({version:'163.0',apiSource});
  const stamp=await h.stamp();
  // На ветке только чтения предпросмотр мастера закрыт тем же барьером, что и прочие предпросмотры:
  // до контроллера не доходит, токен не создаётся, SOAP-журнал пуст.
  await assert.rejects(h.reader.orgMasterPreview(key,id,stamp,input),
    error=>error instanceof h.ExtensionError&&/^В Thunderbird 163 запись в Exchange отключена:/.test(error.message));
  assert.deepEqual(h.intents,[]);
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(h.soap,[]);
  // Транспортный барьер проверяется отдельно от барьера предпросмотров.
  const failure=await h.api.call(h.b,null,'UpdateItem','<s:Body><m:UpdateItem/></s:Body>').then(()=>null,e=>e);
  assert.deepEqual(h.soap.map(r=>r[2]),[],restrictedJournal);
  assert.ok(h.fault('Unavailable')(failure));
  assert.equal(h.effects().journalWrites,0);
}

test('TB163: мастер доступен только на чтение; подтверждение и UpdateItem заблокированы',()=>restricted());

test('TB163: мутация allowlist падает ровно на журнале SOAP',async()=>{
  // Отдельная копия исходника в VM; файловые ограничения запрещают копию в TMPDIR.
  const gate=/(if\(writeRestricted\(\)&&!\[)([^\]]+)(\]\.includes\(op\))/;
  assert.match(source,gate);
  const mutant=source.replace(gate,(_all,prefix,ops,suffix)=>
    prefix+(ops.includes("'UpdateItem'")?ops:`'UpdateItem',${ops}`)+suffix);
  await assert.rejects(restricted(mutant),error=>{
    assert.equal(error.code,'ERR_ASSERTION');
    assert.ok(error.message.includes(restrictedJournal));
    assert.deepEqual(error.actual,['UpdateItem']);
    assert.deepEqual(error.expected,[]);
    return true;
  });
});

test('TB140: обычный предпросмотр одиночной встречи не изменился',async()=>{
  const h=setup({type:'Single'});
  const values={...old,...times,subject:input.subject};
  const view=await h.reader.orgPreview(key,id,await h.stamp(),'change',values,{});
  assert.equal(view.kind,'change');
  assert.deepEqual({...view.old},{...old,...times});
  assert.equal(view.subject,values.subject);
  assert.equal(view.audience,null);
  assert.equal(h.ctl.previews.get(view.token)?.kind,'change');
  assert.deepEqual(h.intents,[]);
  assert.deepEqual(h.calls,reads);
  assert.deepEqual(h.soap,h.journal(reads));
  assert.deepEqual(h.effects(),{ensures:1,credentials:1,journalWrites:0});
});
