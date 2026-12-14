'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const name of ['core','meeting-wire','planner-wire','meeting-controller']){
  const file=`xpi/${name}.js`;
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
}
const {Ews,PlannerWire,MeetingController}=ctx;
const fault=code=>error=>error instanceof Ews.Fault&&error.code===code;
const raw='  Ольга & Анна  ';
const key='selected',email='owner@example.invalid';
const namespaces={s:'http://schemas.xmlsoap.org/soap/envelope/',
  m:'http://schemas.microsoft.com/exchange/services/2006/messages',
  t:'http://schemas.microsoft.com/exchange/services/2006/types'};
const envelope=`<s:Envelope xmlns:s="${namespaces.s}" xmlns:m="${namespaces.m}" xmlns:t="${namespaces.t}">`;
const galRequest='<?xml version="1.0" encoding="utf-8"?>'+envelope+
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>'+
  '<m:ResolveNames SearchScope="ActiveDirectory" ReturnFullContactData="true"><m:UnresolvedEntry>Ольга &amp; Анна</m:UnresolvedEntry></m:ResolveNames></s:Body></s:Envelope>';
const contactsRequest=galRequest.replace('SearchScope="ActiveDirectory"','SearchScope="Contacts"');

function reply(op,kind,code,body=''){
  return envelope+`<s:Body><m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="${kind}"><m:ResponseCode>${code}</m:ResponseCode>${body}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;
}
const folderReply=id=>reply('GetFolder','Success','NoError',
  `<m:Folders><t:CalendarFolder><t:FolderId Id="${id}"/></t:CalendarFolder></m:Folders>`);
const noResults=reply('ResolveNames','Error','ErrorNameResolutionNoResults');
const multi=complete=>reply('ResolveNames','Warning','ErrorNameResolutionMultipleResults',
  `<m:ResolutionSet IncludesLastItemInRange="${complete}">
    <t:Resolution><t:Mailbox><t:Name>Ольга</t:Name><t:EmailAddress>OLGA@example.invalid</t:EmailAddress><t:RoutingType>SMTP</t:RoutingType></t:Mailbox></t:Resolution>
    <t:Resolution><t:Mailbox><t:EmailAddress>/o=Lab/cn=anna</t:EmailAddress><t:RoutingType>EX</t:RoutingType></t:Mailbox><t:Contact><t:DisplayName>Анна</t:DisplayName><t:EmailAddresses><t:Entry Key="EmailAddress1">SMTP:anna@example.invalid</t:Entry></t:EmailAddresses></t:Contact></t:Resolution>
    <t:Resolution><t:Mailbox><t:Name>Без SMTP</t:Name><t:EmailAddress>/o=Lab/cn=other</t:EmailAddress><t:RoutingType>EX</t:RoutingType></t:Mailbox></t:Resolution>
  </m:ResolutionSet>`);

// DOM-адаптер только для синтетических SOAP-ответов в этом файле.
function parseFixture(xml,mime){
  assert.equal(mime,'application/xml');
  const stack=[];
  let root,end=0;
  for(const match of xml.matchAll(/<\/?([\w:]+)((?:\s+[\w:]+="[^"]*")*)(\/?)>|([^<]+)/g)){
    const [token,tag,attributes,selfClosing,text]=match;
    assert.equal(match.index,end);
    end+=token.length;
    if(!tag){stack.at(-1).textContent+=text;continue;}
    if(token.startsWith('</')){assert.equal(stack.pop()?.tag,tag);continue;}
    const [prefix,localName]=tag.split(':');
    const attrs=new Map([...attributes.matchAll(/\s+([\w:]+)="([^"]*)"/g)].map(([,k,v])=>[k,v]));
    const el={tag,localName,namespaceURI:namespaces[prefix],children:[],textContent:'',getAttribute:k=>attrs.get(k)??null};
    if(stack.length)stack.at(-1).children.push(el);
    else{assert.equal(root,undefined);root=el;}
    if(!selfClosing)stack.push(el);
  }
  assert.equal(end,xml.length);
  assert.equal(stack.length,0);
  return {documentElement:root};
}

function boot({selectedFolder='primary',response=noResults}={}){
  const b={email,gen:1,ready:true,dead:false,backoff:0,c:{getProperty:()=>false}};
  const bindings=new Map([[key,b]]),calls=[],parsed=[],saves=[],auth={};
  let credentials=0,lookups=0,release;
  const state={b,bindings,calls,parsed,saves,credentials:()=>credentials,lookups:()=>lookups,
    hold:()=>new Promise(started=>{state.resolveNames=()=>new Promise(done=>{release=done;started();});}),
    finish:()=>release(response)};
  const controller=new MeetingController({
    binding:k=>{lookups++;return bindings.get(k);},offline:()=>false,ownerStillMatches:()=>true,
    credentials:async binding=>{assert.equal(binding,b);credentials++;return auth;},
    parser:()=>({parseFromString(xml,mime){parsed.push(xml);return parseFixture(xml,mime);}}),
    readJournal:async()=>({}),saveJournal:async(...args)=>{saves.push(args);},
    async call(binding,credential,op,body){
      assert.equal(binding,b);
      assert.equal(credential,auth);
      calls.push({op,body});
      if(op==='GetFolder'){
        assert.match(body,/<t:DistinguishedFolderId Id="calendar">/);
        if(!body.includes('<t:Mailbox>'))return folderReply('primary');
        assert.ok(body.includes(`<t:Mailbox><t:EmailAddress>${email}</t:EmailAddress></t:Mailbox>`));
        return folderReply(selectedFolder);
      }
      assert.equal(op,'ResolveNames');
      return state.resolveNames?state.resolveNames():response;
    }
  });
  return {...state,search:(...args)=>controller.directory(key,...args)};
}

for(const {label,args,expected,source} of [
  {label:'без аргумента',args:[],expected:galRequest,source:'directory'},
  {label:'undefined',args:[undefined],expected:galRequest,source:'directory'},
  {label:'directory',args:['directory'],expected:galRequest,source:'directory'},
  {label:'contacts',args:['contacts'],expected:contactsRequest,source:'contacts'}
]){
  test(`ResolveNames: точные байты (${label})`,async()=>{
    assert.equal(PlannerWire.resolveRequest(raw,...args),expected);
    const s=boot();
    const result=await s.search(raw,...args);
    assert.equal(result.source,source);
    assert.deepEqual(s.calls.map(({op})=>op),['GetFolder','GetFolder','ResolveNames']);
    assert.equal(s.calls.at(-1).body,expected);
  });
}

test('Недопустимый источник отклоняется до проверки запроса и до I/O',async()=>{
  const s=boot();
  for(const source of ['Contacts','ActiveDirectory','ActiveDirectoryContacts','ContactsActiveDirectory',
    'Directory','',' ',' contacts','contacts ','directory ','\tdirectory',null,0,1,NaN,true,false,1n,
    Symbol('contacts'),{},[],['contacts'],new String('directory')]){
    for(const query of [raw,null]){
      assert.throws(()=>PlannerWire.resolveRequest(query,source),fault('DirectoryScope'));
      await assert.rejects(s.search(query,source),fault('DirectoryScope'));
    }
  }
  assert.throws(()=>PlannerWire.resolveRequest(null,'contacts'),fault('DirectoryQuery'));
  await assert.rejects(s.search(null,'contacts'),fault('DirectoryQuery'));
  assert.equal(s.lookups(),0);
  assert.equal(s.credentials(),0);
  assert.deepEqual(s.calls,[]);
});

for(const [code,invalidate] of [
  ['IdentityChanged',s=>{s.bindings.set(key,{...s.b});}],
  ['PreviewExpired',s=>{s.b.gen++;}]
]){
  test(`ResolveNames: ${code} после чтения, до разбора`,{timeout:2000},async()=>{
    const s=boot({response:multi(true)});
    const started=s.hold(),running=s.search(raw,'contacts');
    await started;
    assert.equal(s.calls.at(-1).op,'ResolveNames');
    invalidate(s);
    s.finish();
    await assert.rejects(running,fault(code));
    assert.deepEqual(s.parsed,[folderReply('primary'),folderReply('primary')]);
  });
}

test('Чужой ящик: WrongPrincipal для обоих источников',async()=>{
  for(const source of ['directory','contacts']){
    const s=boot({selectedFolder:'other'});
    await assert.rejects(s.search(raw,source),fault('WrongPrincipal'));
    assert.equal(s.credentials(),1);
    assert.deepEqual(s.calls.map(({op})=>op),['GetFolder','GetFolder']);
  }
});

test('Личные контакты: несколько совпадений, пропуск без SMTP и полнота',async()=>{
  for(const complete of [true,false]){
    const response=multi(complete),s=boot({response});
    const result=await s.search(raw,'contacts');
    const resolved=PlannerWire.resolution({parseFromString:parseFixture},response);
    assert.deepEqual({...result},{...resolved,source:'contacts'});
    assert.deepEqual(Array.from(result.items,({name,email})=>[name,email]),[
      ['Ольга','olga@example.invalid'],['Анна','anna@example.invalid']
    ]);
    assert.equal(result.complete,complete);
    assert.equal(result.omitted,true);
  }
});

test('Пустой поиск контактов не подменяется GAL',async()=>{
  const s=boot(),result=await s.search(raw,'contacts');
  assert.deepEqual({...result,items:Array.from(result.items)},{items:[],complete:true,source:'contacts'});
  assert.deepEqual(s.calls.map(({op})=>op),['GetFolder','GetFolder','ResolveNames']);
});

test('Оба поиска ничего не записывают',async()=>{
  const s=boot({response:multi(true)}),before=Object.getOwnPropertyDescriptors(s.b);
  for(const source of ['contacts','directory']){
    const result=await s.search(raw,source);
    assert.equal(result.items.length,2);
    assert.equal(result.source,source);
    assert.deepEqual(Object.getOwnPropertyDescriptors(s.b),before);
    assert.deepEqual(s.saves,[]);
  }
  assert.deepEqual(s.calls.map(({op})=>op),['GetFolder','GetFolder','ResolveNames','GetFolder','GetFolder','ResolveNames']);
});
