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
const {Ews,MeetingController}=ctx;
const key='selected',email='owner@example.invalid';
const namespaces={s:'http://schemas.xmlsoap.org/soap/envelope/',
  m:'http://schemas.microsoft.com/exchange/services/2006/messages',
  t:'http://schemas.microsoft.com/exchange/services/2006/types'};
const envelope=`<s:Envelope xmlns:s="${namespaces.s}" xmlns:m="${namespaces.m}" xmlns:t="${namespaces.t}">`;
function reply(op,body){
  return envelope+`<s:Body><m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>${body}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;
}
const folderReply=reply('GetFolder','<m:Folders><t:CalendarFolder><t:FolderId Id="primary"/></t:CalendarFolder></m:Folders>');
const namesReply=reply('ResolveNames','<m:ResolutionSet IncludesLastItemInRange="true">'+
  '<t:Resolution><t:Mailbox><t:Name>Анна</t:Name><t:EmailAddress>anna@example.invalid</t:EmailAddress></t:Mailbox></t:Resolution></m:ResolutionSet>');

// DOM-адаптер для локальных SOAP-ответов.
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

function boot({hold=false}={}){
  const b={email,gen:1,ready:true,dead:false,backoff:0,c:{getProperty:()=>false}};
  const auth={},calls=[],parsed=[],saves=[],ownerChecks=[];
  let signal,release;
  const started=new Promise(resolve=>{signal=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const state={b,current:b,ownerMatches:true,calls,parsed,saves,ownerChecks,started,release};
  const controller=new MeetingController({
    binding:k=>{assert.equal(k,key);return state.current;},offline:()=>false,
    ownerStillMatches:binding=>{ownerChecks.push(binding);return state.ownerMatches;},
    credentials:async binding=>{assert.equal(binding,b);return auth;},
    parser:()=>({parseFromString(xml,mime){parsed.push(xml);return parseFixture(xml,mime);}}),
    readJournal:async()=>({}),saveJournal:async(...args)=>{saves.push(args);},
    async call(binding,credential,op){
      assert.equal(binding,b);
      assert.equal(credential,auth);
      calls.push(op);
      if(op==='GetFolder')return folderReply;
      assert.equal(op,'ResolveNames');
      signal();
      if(hold)await gate;
      return namesReply;
    }
  });
  state.search=source=>controller.directory(key,'Анна',source);
  return state;
}

const searchOps=['GetFolder','GetFolder','ResolveNames'];
test('Неизменный ящик: два поиска разбирают ответ и возвращают source без лишних запросов',async()=>{
  const s=boot();
  for(const source of ['contacts','directory']){
    const start=s.calls.length,parsed=s.parsed.length;
    const result=await s.search(source);
    assert.equal(result.source,source);
    assert.deepEqual(Array.from(result.items,({name,email})=>[name,email]),[['Анна','anna@example.invalid']]);
    assert.deepEqual(s.calls.slice(start),searchOps);
    assert.deepEqual(s.parsed.slice(parsed),[folderReply,folderReply,namesReply]);
  }
});

for(const {label,code,invalidate,checks} of [
  {label:'Смена ящика без смены привязки и поколения',code:'IdentityChanged',checks:1,
    invalidate:s=>{s.ownerMatches=false;}},
  {label:'Замена привязки важнее смены поколения и ящика',code:'IdentityChanged',checks:0,
    invalidate:s=>{s.current={...s.b};s.b.gen++;s.ownerMatches=false;}},
  {label:'Смена поколения при неизменном ящике',code:'PreviewExpired',checks:0,
    invalidate:s=>{s.b.gen++;}},
  {label:'Смена поколения важнее смены ящика',code:'PreviewExpired',checks:0,
    invalidate:s=>{s.b.gen++;s.ownerMatches=false;}}
]){
  test(`${label}: ${code} до разбора и без записей`,{timeout:2000},async()=>{
    const s=boot({hold:true});
    const running=s.search('contacts');
    await s.started;
    assert.deepEqual(s.calls,searchOps);
    const ownerChecks=s.ownerChecks.length;
    invalidate(s);
    const bindings=[...new Set([s.b,s.current])];
    const before=bindings.map(binding=>Object.getOwnPropertyDescriptors(binding));
    const rejected=assert.rejects(running,error=>error instanceof Ews.Fault&&error.code===code);
    s.release();
    await rejected;
    assert.deepEqual(s.ownerChecks.slice(ownerChecks),checks?[s.b]:[]);
    assert.deepEqual(s.parsed,[folderReply,folderReply]);
    assert.deepEqual(s.saves,[]);
    assert.deepEqual(bindings.map(binding=>Object.getOwnPropertyDescriptors(binding)),before);
  });
}
