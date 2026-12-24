'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const read=name=>readFileSync(`xpi/${name}`,'utf8');
// Тот же порядок и область видимости помощников, что в scripts/build_xpi.py:7–13.
const names=['zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'];
const helpers=new Map(names.map(name=>[name,read(`${name}.js`)]));
const template=read('api.js'), marker='/* @ews:static-helpers */';
const plannerUI=read('planner-ui.js'), html=read('meetings.html');
const schema=JSON.parse(read('schema.json'));
const url='https://ews.example.invalid/EWS/Exchange.asmx', email='owner@example.invalid';
const nextEmail='other-owner@example.invalid', nextContact='other-contact@example.invalid';
const raw='  Анна & Ольга  ', normalized='Анна &amp; Ольга';
const invalid=[null,1,'','Contacts',' contacts','ActiveDirectory','GAL','directory ',false,{}];
const ns={s:'http://schemas.xmlsoap.org/soap/envelope/',
  m:'http://schemas.microsoft.com/exchange/services/2006/messages',
  t:'http://schemas.microsoft.com/exchange/services/2006/types'};
const envelope=`<s:Envelope xmlns:s="${ns.s}" xmlns:m="${ns.m}" xmlns:t="${ns.t}">`;
// Ожидаемые байты прежнего запроса GAL, независимо от PlannerWire и Ews.wrap.
const galRequest='<?xml version="1.0" encoding="utf-8"?>'+envelope+
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header>'+
  '<s:Body><m:ResolveNames SearchScope="ActiveDirectory" ReturnFullContactData="true">'+
  '<m:UnresolvedEntry>Анна &amp; Ольга</m:UnresolvedEntry></m:ResolveNames></s:Body></s:Envelope>';
const reply=(op,kind,code,body)=>envelope+`<s:Body><m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="${kind}"><m:ResponseCode>${code}</m:ResponseCode>${body}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;
const folder=reply('GetFolder','Success','NoError','<m:Folders><t:CalendarFolder><t:FolderId Id="synthetic-calendar"/></t:CalendarFolder></m:Folders>');
const hits=reply('ResolveNames','Warning','ErrorNameResolutionMultipleResults',
  `<m:ResolutionSet IncludesLastItemInRange="false">
    <t:Resolution><t:Mailbox><t:Name>Ольга</t:Name><t:RoutingType>SMTP</t:RoutingType><t:EmailAddress>OLGA@example.invalid</t:EmailAddress></t:Mailbox></t:Resolution>
    <t:Resolution><t:Mailbox><t:RoutingType>EX</t:RoutingType><t:EmailAddress>/o=Lab/cn=anna</t:EmailAddress></t:Mailbox><t:Contact><t:DisplayName>Анна</t:DisplayName><t:EmailAddresses><t:Entry Key="EmailAddress1">SMTP:anna@example.invalid</t:Entry></t:EmailAddresses></t:Contact></t:Resolution>
    <t:Resolution><t:Mailbox><t:RoutingType>EX</t:RoutingType><t:EmailAddress>/o=Lab/cn=no-smtp</t:EmailAddress></t:Mailbox></t:Resolution>
  </m:ResolutionSet>`);
const expectedHits=[['Ольга','olga@example.invalid'],['Анна','anna@example.invalid']];
const nextHits=reply('ResolveNames','Success','NoError',
  `<m:ResolutionSet IncludesLastItemInRange="true"><t:Resolution><t:Mailbox><t:Name>Новый контакт</t:Name><t:EmailAddress>${nextContact}</t:EmailAddress></t:Mailbox></t:Resolution></m:ResolutionSet>`);

// Адаптер DOMParser для ограниченного набора синтетических XML-ответов.
class FixtureDOMParser {
  parseFromString(xml,mime){
    assert.equal(mime,'application/xml');
    assert.ok(xml===folder||xml===hits||xml===nextHits);
    const stack=[];
    let root,end=0;
    for(const match of xml.matchAll(/<\/?([\w:]+)((?:\s+[\w:]+="[^"]*")*)(\/?)>|([^<]+)/g)){
      const [token,tag,attributes,selfClosing,text]=match;
      assert.equal(match.index,end);
      end+=token.length;
      if(!tag){stack.at(-1).textContent+=text;continue;}
      if(token.startsWith('</')){assert.equal(stack.pop()?.tag,tag);continue;}
      const [prefix,localName]=tag.split(':');
      const attrs=new Map(Array.from(attributes.matchAll(/\s+([\w:]+)="([^"]*)"/g),([,k,v])=>[k,v]));
      const node={tag,localName,namespaceURI:ns[prefix],children:[],textContent:'',getAttribute:k=>attrs.get(k)??null};
      if(stack.length)stack.at(-1).children.push(node);
      else{assert.equal(root,undefined);root=node;}
      if(!selfClosing)stack.push(node);
    }
    assert.equal(end,xml.length);
    assert.equal(stack.length,0);
    return {documentElement:root};
  }
}
const plain=value=>JSON.parse(JSON.stringify(value));
const reference=vm.createContext({});
for(const name of ['core','meeting-wire','planner-wire'])vm.runInContext(helpers.get(name),reference);
const resolved=plain(reference.PlannerWire.resolution(new FixtureDOMParser(),hits));

function runtime({version='140.15.0',wire=helpers.get('planner-wire'),onResolveEnd=()=>{}}={}){
  const soap=[], parsed=[], meetCalls=[], log=[], prefsWrites=[], ioWrites=[], storageWrites=[];
  const accounts=[];
  let ensures=0, credentials=0;
  const trap=(calls,methods)=>new Proxy(methods,{get(target,key){
    return Object.hasOwn(target,key)?target[key]:(...args)=>{calls.push([key,...args]);throw Error(`Запрещено: ${key}`);};
  }});
  const prefs=trap(prefsWrites,{getStringPref:(_key,fallback)=>fallback,addObserver(){}});
  const io=trap(ioWrites,{makeDirectory:async()=>{}});
  const storage=trap(storageWrites,{getItem:()=>null});
  const win={AbortController,TextDecoder,TextEncoder,URL,btoa,
    DOMParser:class extends FixtureDOMParser {
      parseFromString(xml,mime){parsed.push(xml);return super.parseFromString(xml,mime);}
    },
    async fetch(target,{method,headers,body,cache}){
      const op=/^"http:\/\/schemas\.microsoft\.com\/exchange\/services\/2006\/messages\/(\w+)"$/.exec(headers.SOAPAction)?.[1];
      soap.push({op,body});
      assert.equal(target,url);
      assert.equal(method,'POST');
      assert.equal(cache,'no-store');
      assert.ok(op==='GetFolder'||op==='ResolveNames',`Неожиданная SOAP-операция: ${op}`);
      const xml=op==='GetFolder'?folder:headers.Authorization==='Basic '+btoa(nextEmail+':fixture-only')?nextHits:hits;
      const data=new TextEncoder().encode(xml);
      let sent=false;
      return {ok:true,headers:{get:()=>null},body:{getReader:()=>({async read(){
        if(sent){if(op==='ResolveNames')onResolveEnd();return {done:true};}
        sent=true;return {done:false,value:data};
      }})}};
    }};
  const modules={ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
    ExtensionUtils:{ExtensionError:class extends Error{}},ExtensionSupport:{registerWindowListener(){}},
    MailServices:{accounts:{accounts}},cal:{manager:{registerCalendarProvider(){},getCalendars:()=>[]}},setTimeout,clearTimeout};
  const ctx=vm.createContext({
    ChromeUtils:{importESModule:()=>modules},
    Cu:{Sandbox:()=>({URL})}, Ci:{nsICryptoHash:{}},
    Cc:{'@mozilla.org/security/hash;1':{createInstance:()=>{
      const hash=createHash('sha256');
      return {init(){},update:bytes=>hash.update(bytes),finish:()=>hash.digest('latin1')};
    }}},
    PathUtils:{join:(...parts)=>parts.join('/'),profileDir:'synthetic-profile'},IOUtils:io,
    Services:{wm:{getMostRecentWindow:()=>win},scriptSecurityManager:{createNullPrincipal(){}},
      appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},prefs,
      io:{offline:false},obs:{addObserver(){}},console:{logStringMessage:msg=>log.push(msg)},
      logins:{async searchLoginsAsync({origin,httpRealm}){
        credentials++;
        const username=accounts[0]?.defaultIdentity.email;
        assert.equal(httpRealm,`EWS Calendar ${username} /EWS/Exchange.asmx`);
        return [{origin,httpRealm,username,password:'fixture-only'}];
      }}}
  });
  assert.equal(template.split(marker).length,2);
  const bundled=template.replace(marker,()=>names.map(name=>name==='planner-wire'?wire:helpers.get(name)).join('\n;\n'));
  vm.runInContext(bundled,ctx,{filename:'xpi/api.js'});
  const api=new ctx.ewsReader();
  api.extension={id:'fixture',async readJSON(){return {endpoint:url,domains:['example.invalid'],auth:'basic'};}};
  const {ensure,meetCall}=api;
  // Наблюдатели делегируют без изменений реальным методам, включая ensure и init.
  api.ensure=function(...args){ensures++;return ensure.apply(this,args);};
  api.meetCall=function(...args){meetCalls.push(args);return meetCall.apply(this,args);};
  const reader=api.getAPI({}).ewsReader;
  return {api,reader,soap,parsed,meetCalls,storage,
    assertNoWrites(){
      assert.deepEqual({log,prefsWrites,ioWrites,storageWrites},{log:[],prefsWrites:[],ioWrites:[],storageWrites:[]});
      if(api.meet)assert.equal(api.meet.journalQueues.size,0);
    },
    counts:()=>({ensures,credentials}),
    switchMailbox(){
      accounts[0].defaultIdentity={key:'otherIdentityFixture',email:nextEmail};
      // Оставляем старую привязку до сверки аккаунтов: одной проверки ключа недостаточно.
      return installBinding(accounts[0]);
    },
    async ready(){
      await reader.start();
      const account={key:'accountFixture',defaultIdentity:{key:'identityFixture',email},incomingServer:{type:'imap'}};
      accounts.push(account);
      const b=installBinding(account);
      assert.equal(api.meet.h.binding(b.key),b);
      return b;
    }};

  function installBinding(account){
    // Реальная инициализация с пустым профилем; добавляем готовую синтетическую
    // привязку после startup, чтобы фоновая синхронизация не участвовала в поиске.
    const target=api.target(account,api.getConfig());
    const b={...target,gen:1,ready:true,dead:false,backoff:0,controllers:new Set(),c:{getProperty:()=>false}};
    api.bindings.set(b.key,b);
    return b;
  }
}

function mount(s,b){
  const elements=new Map();
  const element=()=>({value:'',textContent:'',children:[],dataset:{},selectedOptions:[],
    append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},addEventListener(){}});
  function $(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);}
  for(const id of ['directorySourceGal','directorySourceContacts']){
    const input=html.match(new RegExp(`<input\\b[^>]*\\bid="${id}"[^>]*>`))?.[0];
    assert.ok(input);
    $(id).checked=/\schecked(?=\s|>)/.test(input);
  }
  $('owner').value=b.key;
  $('directoryQuery').value=raw;
  const calls=[], results=[];
  const api={...s.reader,async directorySearch(...args){
    calls.push(args);
    const result=await s.reader.directorySearch(...args);
    results.push(result);
    return result;
  }};
  const ctx=vm.createContext({$,api,work:fn=>fn(),document:{createElement:element},localStorage:s.storage});
  vm.runInContext(plannerUI,ctx,{filename:'xpi/planner-ui.js'});
  ctx.PlannerUI.bind();
  return {calls,results,$,async click(){await $('directoryFind').onclick();},
    emails:()=>$('directoryHits').children.map(li=>li.dataset.email)};
}

function assertRequest(soap,scope,owner=email){
  assert.deepEqual(soap.map(x=>x.op),['GetFolder','GetFolder','ResolveNames']);
  assert.doesNotMatch(soap[0].body,/<t:Mailbox>/);
  assert.ok(soap[1].body.includes(`<t:Mailbox><t:EmailAddress>${owner}</t:EmailAddress></t:Mailbox>`));
  // GetFolder допустим только для проверки владения календарём, не для папки Contacts.
  for(const [i,{body}] of soap.slice(0,2).entries()){
    const mailbox=i?`<t:Mailbox><t:EmailAddress>${owner}</t:EmailAddress></t:Mailbox>`:'';
    const ids=Array.from(body.matchAll(/<m:FolderIds>(.*?)<\/m:FolderIds>/gs),m=>m[1]);
    assert.deepEqual(ids,[`<t:DistinguishedFolderId Id="calendar">${mailbox}</t:DistinguishedFolderId>`]);
  }
  const {body}=soap[2];
  const tags=Array.from(body.matchAll(/<m:ResolveNames\b[^>]*>/g),m=>m[0]);
  assert.equal(tags.length,1);
  assert.equal(tags[0].match(/\bSearchScope="([^"]*)"/)?.[1],scope,'ResolveNames: SearchScope');
  assert.ok(body.includes(`<m:UnresolvedEntry>${normalized}</m:UnresolvedEntry>`));
  assert.doesNotMatch(body,/<(?:[\w.-]+:)?ParentFolderIds\b/);
  if(scope==='ActiveDirectory')assert.deepEqual(Buffer.from(body,'utf8'),Buffer.from(galRequest,'utf8'));
}
function assertResolved(value,source){
  assert.deepEqual(plain(value),{...resolved,source});
  assert.deepEqual(plain(value.items).map(({name,email})=>[name,email]),expectedHits);
  assert.equal(value.complete,false);
  assert.equal(value.omitted,true);
}
function assertUnchanged(s,b,before){
  s.assertNoWrites();
  assert.deepEqual([...s.api.bindings.keys()],[b.key]);
  assert.equal(s.api.bindings.get(b.key),b);
  assert.deepEqual(Object.getOwnPropertyDescriptors(b),before);
  assert.equal(b.controllers.size,0);
}
const fault=(s,code)=>error=>error instanceof s.api.E.Fault&&error.code===code;
const scenarios=new Map();
for(const [source,scope] of [['directory','ActiveDirectory'],['contacts','Contacts']]){
  scenarios.set(`UI → API → контроллер → SOAP: ${source}`,async options=>{
    const s=runtime(options), b=await s.ready(), ui=mount(s,b);
    const before=Object.getOwnPropertyDescriptors(b);
    assert.equal(ui.$('directorySourceGal').checked,true);
    assert.equal(ui.$('directorySourceContacts').checked,false);
    if(source==='contacts'){
      ui.$('directorySourceGal').checked=false;
      ui.$('directorySourceContacts').checked=true;
      ui.$('directorySourceContacts').onchange();
    }
    await ui.click();
    assert.deepEqual(ui.calls,[[b.key,raw,source]]);
    assert.deepEqual(s.meetCalls,[['directory',b.key,raw,source]]);
    assertRequest(s.soap,scope);
    assert.equal(ui.results.length,1);
    assertResolved(ui.results[0],source);
    assert.deepEqual(ui.emails(),expectedHits.map(([,mail])=>mail));
    // Тот же контроллер, транспорт и XML, но без UI и API-обёртки.
    assertResolved(await s.api.meet.directory(b.key,raw,source),source);
    assertRequest(s.soap.slice(3),scope);
    assert.equal(s.counts().credentials,2);
    assertUnchanged(s,b,before);
  });
}
scenarios.set('Без третьего аргумента API и контроллер выбирают GAL',async options=>{
  const s=runtime(options), b=await s.ready();
  // На первом SOAP общий транспорт лениво создаёт только свой обычный Set.
  delete b.controllers;
  const beforeFirstSOAP=Object.getOwnPropertyDescriptors(b);
  assertResolved(await s.reader.directorySearch(b.key,raw),'directory');
  assert.deepEqual(s.meetCalls,[['directory',b.key,raw,undefined]]);
  assertRequest(s.soap,'ActiveDirectory');
  const before=Object.getOwnPropertyDescriptors(b), {controllers,...other}=before;
  assert.ok(controllers.value);
  assert.equal(controllers.value.size,0);
  assert.deepEqual(other,beforeFirstSOAP);
  assertResolved(await s.api.meet.directory(b.key,raw),'directory');
  assertRequest(s.soap.slice(3),'ActiveDirectory');
  assertUnchanged(s,b,before);
});
scenarios.set('API: недопустимый source отклоняется до ensure даже при холодном старте',async options=>{
  const s=runtime(options);
  for(const source of invalid){
    await assert.rejects(async()=>s.reader.directorySearch('missing',raw,source),fault(s,'DirectoryScope'),JSON.stringify(source));
    assert.deepEqual(s.counts(),{ensures:0,credentials:0});
    assert.deepEqual(s.meetCalls,[]);
    assert.deepEqual(s.soap,[]);
    assert.equal(s.api.initPromise,undefined);
    s.assertNoWrites();
  }
});
scenarios.set('API: недопустимый source не даёт побочных эффектов с действующей привязкой',async options=>{
  const s=runtime(options), b=await s.ready(), before=Object.getOwnPropertyDescriptors(b);
  const counts=s.counts();
  for(const source of invalid){
    await assert.rejects(async()=>s.reader.directorySearch(b.key,raw,source),fault(s,'DirectoryScope'),JSON.stringify(source));
    assert.deepEqual(s.counts(),counts);
    assert.deepEqual(s.meetCalls,[]);
    assert.deepEqual(s.soap,[]);
    assertUnchanged(s,b,before);
  }
});
scenarios.set('Контроллер: недопустимый source отклоняется до query, привязки и I/O',async options=>{
  const s=runtime(options), b=await s.ready(), before=Object.getOwnPropertyDescriptors(b);
  let lookups=0;
  const {binding}=s.api.meet.h;
  s.api.meet.h.binding=(...args)=>{lookups++;return binding(...args);};
  for(const source of invalid){
    for(const rawQuery of [raw,null]){
      await assert.rejects(s.api.meet.directory(b.key,rawQuery,source),fault(s,'DirectoryScope'),JSON.stringify(source));
      assert.equal(lookups,0);
      assert.equal(s.counts().credentials,0);
      assert.deepEqual(s.soap,[]);
      assertUnchanged(s,b,before);
    }
  }
});
const restrictedScenario='TB 163.0: оба источника читаются, операции записи блокируются';
scenarios.set(restrictedScenario,async options=>{
  const s=runtime({...options,version:'163.0'}), b=await s.ready();
  const before=Object.getOwnPropertyDescriptors(b);
  assertResolved(await s.reader.directorySearch(b.key,raw,'directory'),'directory');
  assertRequest(s.soap,'ActiveDirectory');
  assertResolved(await s.reader.directorySearch(b.key,raw,'contacts'),'contacts');
  assertRequest(s.soap.slice(3),'Contacts');
  for(const op of ['CreateItem','UpdateItem','DeleteItem','SyncFolderItems','SendItem','MoveItem','CreateAttachment']){
    await assert.rejects(s.api.call(b,null,op,''),fault(s,'Unavailable'),op);
    assert.equal(s.soap.length,6,op);
  }
  for(const method of ['meetCreate','plannedCreate','personalCreate','meetReply','orgPreview','orgProposalPreview',
    'meetProposalMail','occPreview','occCancelPreview','meetConfirm']){
    await assert.rejects(s.reader[method](b.key),{message:/В Thunderbird 163 запись в Exchange отключена/},method);
    assert.equal(s.soap.length,6,method);
    assert.equal(s.counts().credentials,2,method);
  }
  assertUnchanged(s,b,before);
});
scenarios.set('Схема: необязательный строковый source и точный набор из 119 функций',()=>{
  const functions=schema.find(ns=>ns.namespace==='ewsReader').functions;
  const expected=new Set([
    'start','inspect','clearCache','localInventory','forgetLocal','forgetOrphan','configure','refresh','signIn',
    'meetList','meetInspect','meetAttachment','meetAttachmentMail','meetMail','meetProposalMail','meetCreate',
    'personalList','personalInspect','personalSubjectPreview','personalSubjectStage','personalSubjectConfirm','personalSubjectDiscard','personalSubjectReconcile','personalLocationPreview','personalLocationStage','personalLocationConfirm','personalLocationDiscard','personalLocationReconcile','personalTimePreview','personalTimeStage','personalTimeConfirm','personalTimeDiscard','personalTimeReconcile','personalDeleteCheck','personalDeleteStage','personalDeleteConfirm','personalDeleteDiscard','personalDeletePending','personalDeleteReconcile','personalDaysCheck','personalDaysStage','personalDaysConfirm','personalDaysDiscard','personalDaysReconcile','personalEditPending','personalItemPending','personalBusyCheck','personalBusyStage','personalBusyConfirm','personalBusyDiscard','personalBusyReconcile','personalReminderCheck','personalReminderStage','personalReminderConfirm','personalReminderDiscard','personalReminderReconcile','personalSensitivityCheck','personalSensitivityStage','personalSensitivityConfirm','personalSensitivityDiscard','personalSensitivityReconcile','personalCategoriesCheck','personalCategoriesStage','personalCategoriesConfirm','personalCategoriesDiscard','personalCategoriesReconcile','personalDetailsCheck','personalDetailsStage','personalDetailsConfirm','personalDetailsDiscard','personalDetailsReconcile','personalDescriptionCheck','personalDescriptionStage','personalDescriptionDiscard','personalScheduleCheck','personalSchedulePairCheck','personalSchedulePairStage','personalSchedulePairConfirm','personalSchedulePairDiscard','personalSchedulePairReconcile','personalScheduleStage','personalScheduleConfirm','personalScheduleDiscard','personalScheduleReconcile','personalCreate','meetReply','meetConfirm','meetContext','directorySearch','nativeDirectorySearch','roomLists',
    'roomSearch','availability','plannedCreate','orgList','orgInspect','orgMasterPreview','orgMasterRosterPreview',
    'orgMasterConfirm','orgProposalPreview',
    'orgRecover','orgPreview','occPreview','occCancelPreview','occRecover','occPending',
    'contentInspect','contentRead','contentStage','contentReconcile','seriesStage','seriesReconcile','changeCommit','changeDiscard','sharedSelect','sharedList','sharedLoad','sharedCancel','sharedClose',
  ]);
  assert.equal(functions.length,119);
  assert.deepEqual(new Set(functions.map(fn=>fn.name)),expected);
  const fn=functions.find(entry=>entry.name==='directorySearch');
  assert.equal(fn.async,true);
  assert.deepEqual(fn.parameters,[{name:'key',type:'string'},{name:'query',type:'string'},
    {name:'source',type:'string',optional:true}]);
});

for(const [name,run] of scenarios)test(name,()=>run());
test('Смена ящика после ResolveNames: старый ответ не разбирается и не попадает в контакты нового ящика',async()=>{
  let next;
  const s=runtime({onResolveEnd(){if(!next)next=s.switchMailbox();}}), b=await s.ready(), ui=mount(s,b);
  const before=Object.getOwnPropertyDescriptors(b);
  ui.$('directorySourceGal').checked=false;
  ui.$('directorySourceContacts').checked=true;
  ui.$('directorySourceContacts').onchange();

  // API переводит IdentityChanged в пользовательское сообщение.
  await assert.rejects(ui.click(),{message:'Изменилась почтовая учётная запись. Откройте встречу заново.'});
  assert.notEqual(next.key,b.key);
  assert.equal(s.api.meet.h.binding(b.key),b);
  assertRequest(s.soap,'Contacts');
  assert.deepEqual(s.parsed,[folder,folder]);
  assert.deepEqual(ui.results,[]);
  assert.deepEqual(ui.emails(),[]);

  ui.$('owner').value=next.key;
  await ui.click();
  assert.deepEqual(ui.calls,[[b.key,raw,'contacts'],[next.key,raw,'contacts']]);
  assertRequest(s.soap.slice(3),'Contacts',nextEmail);
  assert.deepEqual(s.parsed,[folder,folder,folder,folder,nextHits]);
  assert.equal(ui.results.length,1);
  assert.equal(ui.results[0].source,'contacts');
  assert.deepEqual(plain(ui.results[0].items).map(x=>x.email),[nextContact]);
  assert.deepEqual(ui.emails(),[nextContact]);
  assert.deepEqual(Object.getOwnPropertyDescriptors(b),before);
  assert.equal(b.controllers.size,0);
  assert.equal(next.controllers.size,0);
  assert.equal(s.counts().credentials,2);
  s.assertNoWrites();
});
test('Смена поколения привязки после ResolveNames: PreviewExpired до разбора ответа',async()=>{
  const s=runtime({onResolveEnd(){b.gen++;}}), b=await s.ready();
  const before=Object.getOwnPropertyDescriptors(b);
  await assert.rejects(s.api.meet.directory(b.key,raw,'contacts'),fault(s,'PreviewExpired'));
  assertRequest(s.soap,'Contacts');
  assert.deepEqual(s.parsed,[folder,folder]);
  assert.equal(s.counts().credentials,1);
  assertUnchanged(s,b,{...before,gen:{...before.gen,value:before.gen.value+1}});
});
test('Замена привязки с тем же ключом после ResolveNames: IdentityChanged до разбора ответа GAL',async()=>{
  let replacement;
  const s=runtime({onResolveEnd(){
    replacement={...b,controllers:new Set()};
    s.api.bindings.set(b.key,replacement);
  }}), b=await s.ready();
  const before=Object.getOwnPropertyDescriptors(b);
  await assert.rejects(s.api.meet.directory(b.key,raw),fault(s,'IdentityChanged'));
  assertRequest(s.soap,'ActiveDirectory');
  assert.deepEqual(s.parsed,[folder,folder]);
  assert.equal(s.counts().credentials,1);
  assert.ok(replacement);
  assert.equal(s.api.meet.h.ownerStillMatches(b),true);
  assert.equal(replacement.gen,b.gen);
  assert.equal(s.api.bindings.get(b.key),replacement);
  assert.deepEqual(Object.getOwnPropertyDescriptors(b),before);
  assert.equal(b.controllers.size,0);
  s.assertNoWrites();
});
test('Негативный контроль в отдельных VM: всегда ActiveDirectory ломает только сценарии с Contacts',async()=>{
  const original=helpers.get('planner-wire'), ternary="source==='contacts'?'Contacts':'ActiveDirectory'";
  assert.equal(original.split(ternary).length,2);
  const wire=original.replace(ternary,"'ActiveDirectory'");
  const failed=[];
  for(const [name,run] of scenarios){
    try{await run({wire});}catch(error){
      assert.equal(error.code,'ERR_ASSERTION');
      assert.match(error.message,/ResolveNames: SearchScope/);
      assert.equal(error.actual,'ActiveDirectory');
      assert.equal(error.expected,'Contacts');
      failed.push(name);
    }
  }
  assert.deepEqual(failed,['UI → API → контроллер → SOAP: contacts',restrictedScenario]);
});
