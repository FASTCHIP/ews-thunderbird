'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const files=['core','meeting-wire','planner-wire','meeting-controller','api'];
const sources=files.map(name=>[`xpi/${name}.js`,readFileSync(`xpi/${name}.js`,'utf8')]);
function runtime(Services={}){
 const ctx=vm.createContext({URL,Intl,Services,ChromeUtils:{importESModule:()=>({
  ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
  ExtensionUtils:{ExtensionError:class extends Error{}},setTimeout,clearTimeout
 })}});
 for(const [filename,source] of sources)vm.runInContext(source,ctx,{filename});
 return ctx;
}
const {Ews:E,PlannerWire:P,MeetingWire:W}=runtime();
const fault=(code,delay)=>e=>e?.code===code&&(delay===undefined||e.delay===delay);
const plain=value=>JSON.parse(JSON.stringify(value));
const foreign='urn:fixture:foreign';

// Синтетический DOM вместо Thunderbird DOMParser; входной XML проверяется отдельно.
function element(namespaceURI){return (localName,children=[],attrs={},textContent='')=>({
 namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null,
 getElementsByTagNameNS(ns,name){return children.flatMap(child=>[
  ...(child.namespaceURI===ns&&child.localName===name?[child]:[]),...child.getElementsByTagNameNS(ns,name)
 ]);},
 xml(parentNs){
  const xmlns=namespaceURI===parentNs?'':` xmlns="${namespaceURI}"`;
  const attributes=Object.entries(attrs).map(([k,v])=>` ${k}="${E.esc(v)}"`).join('');
  return `<${localName}${xmlns}${attributes}>${E.esc(textContent)}${children.map(child=>child.xml(namespaceURI)).join('')}</${localName}>`;
 }
});}
const soap=element(E.soap),m=element(E.m),t=element(E.t);
const field=(name,value)=>t(name,[],{},value);
function envelope(op,content,{kind='Success',code='NoError',envelopeNs=E.soap,responseNs=E.m}={}){
 const message=m(op+'ResponseMessage',[m('ResponseCode',[],{},code),...content],{ResponseClass:kind});
 return element(envelopeNs)('Envelope',[soap('Body',[
  element(responseNs)(op+'Response',[m('ResponseMessages',[message])])
 ])]);
}
function reply(entries=[],options={}){
 const set=m('ResolutionSet',entries,{IncludesLastItemInRange:options.last??'true'});
 return envelope('ResolveNames',options.content??[set],options);
}
function resolve(root){
 const xml=root.xml();
 return P.resolution({parseFromString(input,mime){
  assert.equal(input,xml);assert.equal(mime,'application/xml');return {documentElement:root};
 }},xml);
}
function entry(email,routing,name='',cardEntries=[]){
 const box=t('Mailbox',[field('EmailAddress',email),field('Name',name),
  ...(routing===undefined?[]:[field('RoutingType',routing)])]);
 const card=t('Contact',[t('EmailAddresses',cardEntries.map(([key,value])=>t('Entry',[],{Key:key},value)))]);
 return t('Resolution',[box,card]);
}

test('query: пустой, короткий, длинный и запрещённый ввод',()=>{
 for(const input of ['', '  ', 'Я', ' Я ', 'a'.repeat(129), 'a'.repeat(128)+' ', 'ab*cd','ab%cd',
  ...Array.from({length:32},(_,i)=>'ab'+String.fromCharCode(i)+'cd'), 'ab\x7fcd',
  'ab\uD800cd','ab\uDFFFcd']){
  assert.throws(()=>P.query(input),fault('DirectoryQuery'),JSON.stringify(input));
 }
 assert.equal(P.query('я'.repeat(128)),'я'.repeat(128));
 assert.equal(P.query('  Анна  '),'Анна');
});

test('query: пределы считаются в UTF-16; валидная пара и C1 не запрещены',()=>{
 assert.equal(P.query('\u{1D400}'),'\u{1D400}');
 assert.equal(P.query('ab\u0085cd'),'ab\u0085cd');
});

for(const [label,prefix] of [['DOCTYPE','<!DOCTYPE Envelope>'],['ENTITY','<!ENTITY fixture "text">']]){
 test(`response: ${label} отклоняется до DOMParser`,()=>{
  const xml=prefix+reply().xml();
  const parser={parseFromString(){assert.fail(`${label} передан в DOMParser`);}};
  assert.throws(()=>P.resolution(parser,xml),fault('InvalidResponse'));
 });
}

test('response: XML свыше 8 МиБ отклоняется до DOMParser',()=>{
 const limit=8*1024*1024,root=reply(),body=root.xml(),within=' '.repeat(limit-body.length)+body;
 const parser={parseFromString(xml,mime){
  assert.equal(xml.length,limit);assert.equal(mime,'application/xml');return {documentElement:root};
 }};
 assert.equal(P.resolution(parser,within).complete,true);
 assert.throws(()=>P.resolution({parseFromString(){assert.fail('Превышен предел XML');}},' '+within),fault('InvalidResponse'));
});

test('response: чужой namespace обязательного Envelope или ResolveNamesResponse',()=>{
 for(const opts of [{envelopeNs:foreign},{responseNs:foreign}]){
  assert.throws(()=>resolve(reply([],opts)),fault('InvalidResponse'));
 }
});

test('resolution: посторонний необязательный узел игнорируется',()=>{
 const extra=element(foreign)('Resolution',[t('Mailbox',[field('EmailAddress','other@example.invalid')])]);
 assert.deepEqual(plain(resolve(reply([extra]))),{items:[],complete:true,omitted:false});
});

test('resolution: ErrorNameResolutionNoResults возвращает пустой полный ответ без ResolutionSet',()=>{
 assert.deepEqual(plain(resolve(reply([],{kind:'Error',code:'ErrorNameResolutionNoResults',content:[]}))),
  {items:[],complete:true});
});

test('resolution: Warning/ErrorNameResolutionMultipleResults сохраняет результаты и признак полноты',()=>{
 const entries=[entry('alice@example.invalid','SMTP','Алиса')];
 const warning={kind:'Warning',code:'ErrorNameResolutionMultipleResults'};
 for(const [last,complete] of [['false',false],['1',true]]){
  const r=resolve(reply(entries,{...warning,last}));
  assert.deepEqual(Array.from(r.items,x=>x.email),['alice@example.invalid']);
  assert.equal(r.complete,complete);
 }
 assert.throws(()=>resolve(reply(entries,{...warning,kind:'Error'})),fault(warning.code));
});

test('resolution: остальные EWS-коды и задержка передаются без подмены',()=>{
 for(const [kind,code,delay] of [['Error','ErrorAccessDenied',0],['Warning','ErrorServerBusy',42000],
  ['Warning','ErrorNameResolutionNoResults',0]]){
  const content=delay?[m('MessageXml',[t('Value',[],{Name:'BackOffMilliseconds'},String(delay))])]:[];
  assert.throws(()=>resolve(reply([],{kind,code,content})),fault(code,delay));
 }
 assert.throws(()=>resolve(reply([],{kind:'Error',code:'not-an-ews-code',content:[]})),fault('InvalidResponse'));
});

test('resolution: 101 Resolution недопустимы даже до удаления дубликатов',()=>{
 const row=entry('alice@example.invalid','SMTP');
 const atLimit=resolve(reply(Array(100).fill(row)));
 assert.equal(atLimit.items.length,1);
 assert.equal(atLimit.complete,true);
 assert.throws(()=>resolve(reply(Array(101).fill(row))),fault('InvalidResponse'));
});

test('resolution: синтаксис SMTP, маршрутизация, запасной SMTP и дедупликация email',()=>{
 const r=resolve(reply([
  entry('Alice@Example.Invalid','SMTP','Алиса'),
  entry('alice@example.invalid','smtp','Дубликат'),
  entry('looks-valid@example.invalid','EX','Не SMTP',[['EmailAddress1','plain@example.invalid']]),
  entry('not-an-email','SMTP'),
  entry('/o=fixture','EX','Запасной',[['EmailAddress2','smtp:other@example.invalid'],
   ['EmailAddress1','SMTP:Fallback@Example.Invalid']]),
  entry('fallback@example.invalid','SMTP','Дубликат запасного'),
  entry('implicit@example.invalid',undefined,'Без RoutingType')
 ]));
 assert.deepEqual(Array.from(r.items,x=>[x.email,x.name]),[
  ['alice@example.invalid','Алиса'],['fallback@example.invalid','Запасной'],
  ['implicit@example.invalid','Без RoutingType']
 ]);
 assert.equal(r.omitted,true);
 assert.equal(r.complete,true);
});

function transport(directoryReply=reply([entry('alice@example.invalid','SMTP','Алиса')])){
 const requests=[],journal=[],prefWrites=[];
 const folder=envelope('GetFolder',[m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:'calendar'})])])]);
 const documents=new Map([[folder.xml(),folder],[directoryReply.xml(),directoryReply]]);
 const key='binding',email='owner@example.invalid';
 const w={AbortController,TextDecoder,async fetch(url,{headers,body}){
  const action=headers.SOAPAction;
  requests.push({url,action,body});
  const doc=action===`"${E.m}/GetFolder"`?folder:action===`"${E.m}/ResolveNames"`?directoryReply:null;
  assert.ok(doc,`Неожиданный SOAPAction: ${action}`);
  const bytes=new TextEncoder().encode(doc.xml());let sent=false;
  return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
   if(sent)return {done:true};sent=true;return {done:false,value:bytes};
  }})}};
 }};
 const prefs=new Proxy({getStringPref:(_key,fallback)=>fallback}, {get(target,prop){
  return target[prop]??((...args)=>{prefWrites.push([prop,...args]);});
 }});
 const env=runtime({appinfo:{version:'163.0'},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
  wm:{getMostRecentWindow:()=>w},prefs,console:{logStringMessage:msg=>assert.fail(msg)}});
 const b={key,email,ready:true,dead:false,backoff:0,url:'https://ews.example.invalid/EWS/Exchange.asmx',
  c:{getProperty:()=>false}};
 const bindings=new Map([[key,b]]);
 const api=Object.assign(Object.create(env.ewsReader.prototype),{E:env.Ews,bindings,closed:false,preset:{},ensure:async()=>{}});
 api.meet=new env.MeetingController({binding:k=>bindings.get(k),offline:()=>false,
  ownerStillMatches:box=>{api.getConfig();return box===b;},credentials:async()=>null,
  parser:()=>({parseFromString(xml,mime){
   assert.equal(mime,'application/xml');assert.ok(documents.has(xml));return {documentElement:documents.get(xml)};
  }}),
  call:(...args)=>api.call(...args),readJournal:async()=>{journal.push('read');return {};},
  saveJournal:async()=>{journal.push('write');}
 });
 return {api,b,key,requests,journal,prefWrites,search:q=>api.getAPI({}).ewsReader.directorySearch(key,q)};
}

test('TB163: поиск идёт через проверку владельца и разрешённый ResolveNames, на диск не пишет',async()=>{
 const h=transport(),before={...h.b};
 await assert.rejects(h.search('a'),/Для поиска в адресной книге/);
 assert.deepEqual(h.requests,[]);
 assert.deepEqual(h.b,before);
 const result=await h.search('  Анна & Алиса  ');
 assert.deepEqual(Array.from(result.items,x=>x.email),['alice@example.invalid']);
 assert.deepEqual(h.requests.map(r=>r.action),['GetFolder','GetFolder','ResolveNames'].map(op=>`"${E.m}/${op}"`));
 assert.doesNotMatch(h.requests[0].body,/<t:Mailbox>/);
 assert.match(h.requests[1].body,/<t:EmailAddress>owner@example\.invalid<\/t:EmailAddress>/);
 assert.match(h.requests[2].body,/<m:ResolveNames SearchScope="ActiveDirectory" ReturnFullContactData="true">/);
 assert.match(h.requests[2].body,/<m:UnresolvedEntry>Анна &amp; Алиса<\/m:UnresolvedEntry>/);
 assert.equal(Object.prototype.toString.call(h.b.controllers),'[object Set]');
 assert.equal(h.b.controllers.size,0);
 assert.deepEqual(h.b,{...before,controllers:h.b.controllers});
 assert.deepEqual(h.journal,[]);
 assert.deepEqual(h.prefWrites,[]);
});

test('TB163: при ErrorServerBusy поиск меняет backoff, но не журнал или prefs',async()=>{
 const h=transport(reply([],{kind:'Error',code:'ErrorServerBusy',content:[]})),before={...h.b};
 await assert.rejects(h.search('Анна'),{message:'Не удалось выполнить операцию EWS: ErrorServerBusy'});
 assert.equal(h.requests.length,3);
 assert.ok(h.b.backoff>Date.now());
 assert.equal(h.b.controllers.size,0);
 assert.deepEqual(h.b,{...before,backoff:h.b.backoff,controllers:h.b.controllers});
 assert.deepEqual(h.journal,[]);
 assert.deepEqual(h.prefWrites,[]);
});

for(const op of ['CreateItem','UpdateItem','DeleteItem','SyncFolderItems']){
 test(`TB163: ${op} запрещён до fetch`,async()=>{
  const h=transport(),before={...h.b};
  const body=op==='SyncFolderItems'?W.syncRequest('calendar'):'';
  await assert.rejects(h.api.call(h.b,null,op,body),fault('Unavailable'));
  assert.deepEqual(h.requests,[]);
  assert.deepEqual(h.b,before);
 });
}
