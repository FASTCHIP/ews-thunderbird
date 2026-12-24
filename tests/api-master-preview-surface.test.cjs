'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {createContext,runInContext}=require('node:vm');

const xpiDir=process.env.EWS_SERIES_XPI_DIR;
if(xpiDir!==undefined)assert.ok(xpiDir.trim(),'Не задан каталог EWS_SERIES_XPI_DIR');
const filename=xpiDir?require('node:path').join(xpiDir,'api.js'):'xpi/api.js';
const apiText=readFileSync(filename,'utf8');
// В распакованном XPI фабрика уже содержит все модули.
const source=xpiDir?apiText:apiText.replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','recurrence-exceptions','recurrence-master-view',
  'organizer-controller','occurrence-controller']
  .map(name=>readFileSync(`xpi/${name}.js`,'utf8')).join('\n;\n'));
const key='binding',id='item',folder='calendar',owner='owner@example.invalid',guest='guest@example.invalid';
const endpoint='https://ews.example.invalid/EWS/Exchange.asmx';
const old={subject:'Старая тема',location:'Зал'};
const input={subject:'Новая тема',audience:'SendToNone'};
const times={start:'2030-07-01T13:00:00.000Z',end:'2030-07-01T14:00:00.000Z'};
const reads=['GetFolder','GetFolder','GetItem'];
const restrictedJournal='TB163: журнал SOAP должен содержать только чтения';
const hash=value=>createHash('sha256').update(value).digest('hex');

const exception='Exception',master='RecurringMaster';
const day=d=>`2028-01-0${d}T10:00:00Z`;

const singleMove={from:3,to:4,earlier:[]};
const fourthMove={from:5,to:6,earlier:[1,2,3]};

function setup({version='140.0',type='RecurringMaster',modify=true,apiSource=source,masterUid='series',move=singleMove}={}){
  const soap=[],calls=[],intents=[],xml=[],itemIds=[];
  let ensures=0,credentials=0,journalWrites=0,view;
  class ExtensionError extends Error{}
  const b={key,hash:hash(owner),email:owner,url:endpoint,ready:true,gen:1,c:{getProperty:()=>null},
    rows:[{id:type===exception?exception:id,a:type===exception?day(move.to):times.start,organizer:{address:owner},guests:[{address:guest}]}]};
  const w={AbortController,TextDecoder,fetch:async(url,{method,headers,body})=>{
    const op=/<s:Body><m:(\w+)\b/.exec(body)?.[1];
    soap.push([method,headers.SOAPAction,op]);
    assert.equal(url,endpoint);
    xml.push(body);
    let response=op;
    if(op==='GetItem'){
      const requested=/<m:ItemIds><t:ItemId Id="([^"]+)"\/><\/m:ItemIds>/.exec(body)?.[1];
      itemIds.push(requested);
      if(type===exception)assert.ok([exception,master].includes(requested));
      else assert.equal(requested,id);
      response='GetItem:'+requested;
    }
    // Ответ для UpdateItem не имитирует запись; важен сам факт попадания в fetch.
    const bytes=new TextEncoder().encode(response);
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
  runInContext(apiSource,env,{filename});
  const {Ews:E,OccurrenceController}=env.makeEwsRuntime(URL);
  const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
    getAttribute:name=>attrs[name]??null});
  const M=node(E.m),T=node(E.t),S=node(E.soap);
  const reply=(op,payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
    M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),payload],{ResponseClass:'Success'})])
  ])])])});
  const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
  const itemId=Id=>T('ItemId',[],{Id,ChangeKey:Id===id?'ck':'ck-'+Id});
  const slot=d=>[T('Start',day(d)),T('End',day(d).replace('T10','T11'))];
  const detail=(ref,kind,uid,fields)=>reply('GetItem',M('Items',[T('CalendarItem',[
    itemId(ref),T('ParentFolderId',[],{Id:folder}),T('UID',uid),
    T('Subject',ref===id?old.subject:'Тема '+ref),T('Location',old.location),...fields,
    T('CalendarItemType',kind),T('IsRecurring',String(kind===master||kind===exception)),
    T('IsAllDayEvent','false'),T('IsMeeting','true'),T('IsCancelled','false'),T('MeetingRequestWasSent','true'),
    T('MyResponseType','Organizer'),T('Organizer',[mailbox(owner)]),
    T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),T('EffectiveRights',[T('Modify',String(modify))])
  ])]));
  const documents={GetFolder:reply('GetFolder',M('Folders',[
    T('CalendarFolder',[T('FolderId',[],{Id:folder})])
  ]))};
  if(type===exception){
    documents['GetItem:'+exception]=detail(exception,exception,'series',[
      ...slot(move.to),T('SeriesId',[],{Id:master}),T('RecurrenceId',day(move.from))]);
    documents['GetItem:'+master]=detail(master,master,masterUid,[...slot(1),
      T('Recurrence',[T('DailyRecurrence',[T('Interval','1')]),T('NoEndRecurrence',[T('StartDate','2028-01-01')])]),
      T('ModifiedOccurrences',[
        ...move.earlier.map(d=>T('Occurrence',[itemId('earlier-'+d),...slot(d),T('OriginalStart',day(d))])),
        T('Occurrence',[itemId(exception),...slot(move.to),T('OriginalStart',day(move.from))])]),
      T('DeletedOccurrences',[T('DeletedOccurrence',[T('Start',day(7))])])]);
  }else documents['GetItem:'+id]=detail(id,type,'event-uid',[T('Start',times.start),T('End',times.end)]);
  const parser=()=>({parseFromString:op=>documents[op]});
  const api=Object.assign(new env.ewsReader(),{ensure:async()=>{ensures++;api.E??=E;},closed:false});
  const ctl=api.meet=new OccurrenceController({binding:k=>k===key?b:null,offline:()=>false,
    ownerStillMatches:()=>true,credentials:async binding=>{assert.equal(binding,b);credentials++;return null;},hash,uuid:()=>`token-${ctl.previews.size+1}`,
    parser,
    call:(binding,auth,op,body)=>{assert.equal(binding,b);calls.push(op);return api.call(binding,auth,op,body);},
    readJournal:async()=>({}),saveJournal:async()=>{journalWrites++;}});
  const masterPreview=ctl.orgMasterPreview.bind(ctl);
  ctl.orgMasterPreview=async(k,i,s,draft)=>{
    intents.push([k,i,s,{...draft}]);
    return view=await masterPreview(k,i,s,draft);
  };
  return {api,ctl,b,reader:api.getAPI({}).ewsReader,soap,calls,intents,xml,itemIds,ExtensionError,
    stamp:async()=>ctl.versionStamp(b,await ctl.orgDetail({parser:parser(),read:async()=>'GetItem:'+id},id)),
    fault:code=>error=>error instanceof api.E.Fault&&error.code===code,
    journal:ops=>ops.map(op=>['POST',`"${E.m}/${op}"`,op]),
    effects:()=>({ensures,credentials,journalWrites}),view:()=>view};
}

function checkInspection(h,ids){
  const ops=['GetFolder','GetFolder',...ids.map(()=>'GetItem')];
  assert.deepEqual(h.calls,ops);
  assert.deepEqual(h.soap,h.journal(ops));
  assert.deepEqual(h.itemIds,ids);
  assert.deepEqual(h.xml.slice(0,2),['',owner].map(email=>h.ctl.W.folderRequest(folder,email)));
  assert.ok(h.xml[1].includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
  assert.deepEqual(h.xml.slice(3,5),[exception,master].map(ref=>h.ctl.W.seriesRequest(ref)));
  for(const field of ['ModifiedOccurrences','DeletedOccurrences'])
    assert.ok(h.xml[4].includes(`FieldURI="calendar:${field}"`),field);
  assert.deepEqual(h.effects(),{ensures:1,credentials:1,journalWrites:0});
  assert.deepEqual(h.intents,[]);
  assert.equal(h.ctl.previews.size,0);
}

for(const version of ['140.0','163.0'])
test(`TB${version}: orgInspect открывает мастер перенесённого Exception без записи`,async()=>{
  const h=setup({version,type:exception});
  const card=await h.reader.orgInspect(key,exception);
  checkInspection(h,[exception,exception,master,master]);
  assert.deepEqual([card.kind,card.key,card.owner,card.id,card.subject],
    ['seriesReadOnly',key,owner,master,'Тема '+master]);
  assert.deepEqual({...card.exceptions},{modified:1,deleted:1});
  assert.deepEqual({...card.exceptionLists},{modified:true,deleted:true});
  const date=d=>new Date(day(d)).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'});
  // Карточка показывает исходную дату исключения, а не день переноса.
  assert.deepEqual([...card.exceptionLines],['Изменённые экземпляры: '+date(3),'Отменённые экземпляры: '+date(7)]);
});

test('API: чужой UID мастера прерывает orgInspect до чтения деталей мастера и выдачи карточки',async()=>{
  const h=setup({type:exception,masterUid:'other-series'});
  await assert.rejects(h.reader.orgInspect(key,exception),error=>error instanceof h.ExtensionError&&
    error.message==='Не удалось выполнить операцию EWS: InvalidResponse');
  checkInspection(h,[exception,exception,master]);
});

const readPage=name=>readFileSync(require('node:path').join(xpiDir??'xpi',name),'utf8');
function pageDocument(){
  const ids=new Map();
  const document={getElementById:id=>ids.get(id)??null,createElement:element};
  function element(tag,attrs=new Map()){
    const el={tag,id:attrs.get('id'),ownerDocument:document,children:[],dataset:{},textContent:'',
      value:attrs.get('value')??'',hidden:attrs.has('hidden'),disabled:attrs.has('disabled'),checked:attrs.has('checked'),
      get selectedOptions(){return this.children.filter(o=>o.value===this.value);},
      appendChild(child){this.append(child);return child;},
      contains(node){return node===this||this.children.some(child=>child.contains(node));},
      addEventListener(type,fn){(this.listeners??={})[type]??=[];this.listeners[type].push(fn);},
      append(...nodes){for(const child of nodes){
        if(child.parentElement){const list=child.parentElement.children;list.splice(list.indexOf(child),1);}
        child.parentElement=this;this.children.push(child);
      }},
      replaceChildren(...nodes){for(const child of this.children)child.parentElement=null;this.children=[];this.append(...nodes);},
      querySelectorAll(selector){return this.children.flatMap(child=>[
        ...(child.tag===selector?[child]:[]),...child.querySelectorAll(selector)]);},
      getAttribute:k=>attrs.get(k)??null,setAttribute:(k,v)=>attrs.set(k,String(v)),removeAttribute:k=>attrs.delete(k)};
    if(el.id)ids.set(el.id,el);
    return el;
  }
  const root=element('document'),stack=[root];
  const html=readPage('meetings.html').replace(/<!--[\s\S]*?-->/g,'');
  for(const [,close,tag,raw] of html.matchAll(/<(\/?)([\w-]+)\b([^<>]*)>/g)){
    if(close){while(stack.length>1&&stack.pop().tag!==tag){}continue;}
    const attrs=new Map([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
    const el=element(tag,attrs);
    stack.at(-1).append(el);
    if(!['input','meta','link','br','hr','img','wbr'].includes(tag)&&!raw.endsWith('/'))stack.push(el);
  }
  document.querySelectorAll=selector=>selector==='#controls input,#controls select,#controls textarea'?
    ['input','select','textarea'].flatMap(tag=>ids.get('controls').querySelectorAll(tag)):root.querySelectorAll(selector);
  return document;
}

async function openSeries(version,ref,masterUid,move=singleMove){
  const h=setup({version,type:exception,masterUid,move});
  h.b.rows=[master,exception].map(id=>({id,itemType:id,title:'Тема '+id,a:day(id===master?1:move.to),
    organizer:{address:owner},guests:[{address:guest}]}));
  h.api.cfg={endpoint,domains:[],auth:'system'};
  h.api.bindings=new Map([[key,h.b]]);
  h.api.readJournal=async()=>({});
  const document=pageDocument(),$=document.getElementById,window=new EventTarget();
  document.defaultView=window;
  const env=createContext({window,document,browser:{ewsReader:h.reader},location:{hash:''},Intl,URL});
  for(const script of document.querySelectorAll('script')){
    const filename=script.getAttribute('src');
    assert.match(filename,/^[\w.-]+\.js$/);
    runInContext(readPage(filename),env,{filename});
  }
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('owner').value,key,$('status').textContent);
  await $('tabOrg').onclick();
  const select=$('orgEvent');
  assert.deepEqual(select.children.map(o=>o.value).sort(),[exception,master],$('status').textContent);
  select.value=ref;
  await select.onchange();
  assert.equal(select.selectedOptions[0].dataset.type,ref);
  assert.equal($('orgDetail').hidden,true);
  assert.equal($('orgLoad').disabled,false);
  assert.deepEqual(h.soap,[]);
  await $('orgLoad').onclick();
  assert.equal($('orgPanel').hidden,false);
  assert.equal($('writeWarning').hidden,version!=='163.0');
  if(version==='163.0'){
    assert.match($('writeWarning').textContent,/^В Thunderbird 163 запись в Exchange отключена:/);
    assert.equal($('send').disabled,true);
  }
  const ids=ref===master?[master,master]:masterUid==='series'?[exception,exception,master,master]:[exception,exception,master];
  const ops=['GetFolder','GetFolder',...ids.map(()=>'GetItem')];
  assert.deepEqual(h.calls,ops);
  assert.deepEqual(h.soap,h.journal(ops));
  assert.deepEqual(h.itemIds,ids);
  assert.equal(h.effects().journalWrites,0);
  assert.deepEqual(h.intents,[]);
  assert.equal(h.ctl.previews.size,0);
  return $;
}

for(const version of ['140.0','163.0']){
  for(const ref of [exception,master])test(`TB${version}: meetings.html → reader → сводка мастера через ${ref}`,async()=>{
    const $=await openSeries(version,ref,'series');
    assert.equal($('orgDetail').hidden,false,$('status').textContent);
    const about=$('orgAbout').textContent;
    assert.match(about,/^Тема: Тема RecurringMaster$/m);
    assert.match(about,/^Исключения: изменённых: 1, удалённых: 1$/m);
    if(version==='163.0')assert.match(about,/^Мастер серии — только чтение\n/);
    assert.match(about,/^Изменение: 2028-01-03 10:00:00 UTC → 2028-01-04 10:00:00 UTC$/m);
    assert.match(about,/^Пропуск: 2028-01-07 10:00:00 UTC$/m);
  });
  for(const ref of [exception,master])test(`TB${version}: первые три изменения из четырёх через ${ref}`,async()=>{
    const $=await openSeries(version,ref,'series',fourthMove);
    assert.equal($('orgDetail').hidden,false,$('status').textContent);
    assert.equal($('orgAbout').hidden,false);
    const about=$('orgAbout').textContent;
    assert.match(about,/^Исключения: изменённых: 4, удалённых: 1$/m);
    const utc=d=>`2028-01-0${d} 10:00:00 UTC`;
    const change=(from,to=from)=>`Изменение: ${utc(from)} → ${utc(to)}`;
    const lines=about.split('\n').filter(line=>/^(Изменение|Пропуск):/.test(line));
    assert.deepEqual(lines,ref===exception?
      [change(5,6),change(1),change(2)+' (ещё: 1)','Пропуск: '+utc(7)]:
      [change(1),change(2),change(3)+' (ещё: 1)','Пропуск: '+utc(7)]);
  });
  test(`TB${version}: meetings.html → reader → чужой UID мастера, карточка скрыта`,async()=>{
    const $=await openSeries(version,exception,'other-series');
    assert.equal($('orgDetail').hidden,true);
    assert.equal($('orgAbout').textContent,'');
    assert.match($('status').textContent,/InvalidResponse/);
  });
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

test('API: без права Modify предпросмотр серии не создаёт токен',async()=>{
  const h=setup({modify:false}),stamp=await h.stamp();
  await assert.rejects(h.reader.orgMasterPreview(key,id,stamp,input),
    {message:'Нет права на операцию либо Exchange не дал полный проверяемый список получателей.'});
  assert.deepEqual(h.intents,[[key,id,stamp,input]]);
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(h.calls,reads);
  assert.deepEqual(h.soap,h.journal(reads));
  assert.deepEqual(h.effects(),{ensures:1,credentials:1,journalWrites:0});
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

for(const version of ['140.0','163.0'])for(const ref of [master,exception])
test(`Штатная карточка: все подтверждённые переносы и сброс ${version} ${ref}`,async()=>{
 const $=await openSeries(version,ref,'series',fourthMove);
 const panel=$('orgDetail').querySelectorAll('details').find(el=>el.getAttribute('aria-label')==='Все даты исключений');
 assert.ok(panel,'Скрытый четвёртый перенос недоступен');
 const full=panel.querySelectorAll('pre')[0];assert.ok(full);
 assert.equal(full.textContent.match(/Изменение:/g)?.length,4);
 assert.equal(full.textContent.match(/Пропуск:/g)?.length,1);
 assert.match(full.textContent,/2028-01-05 10:00:00 UTC → 2028-01-06 10:00:00 UTC/);
 assert.match(full.textContent,/Изменение: 2028-01-03/);assert.doesNotMatch(full.textContent,/ещё:|@|<|ChangeKey/);
 assert.match($('orgAbout').textContent,/ещё: 1/);
 panel.open=true;const select=$('orgEvent');select.value=ref===master?exception:master;await select.onchange();
 assert.equal(full.textContent,'');assert.equal(panel.open,false);assert.equal($('orgDetail').hidden,true);
});
