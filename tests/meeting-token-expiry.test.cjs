'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ttl=5*60*1000;
const key='k1',email='owner@example.invalid';
const draft={subject:'Планёрка',body:'',location:'',start:'2030-01-15T09:00:00.000Z',
  end:'2030-01-15T10:00:00.000Z',required:['guest@example.invalid'],optional:[]};

// DOM-адаптер для синтетических SOAP-ответов, как в meeting-token-requires-key.test.cjs.
function parserFor(namespaces){
  return {parseFromString(xml,mime){
    assert.equal(mime,'application/xml');
    const stack=[];
    let root,end=0;
    for(const match of xml.matchAll(/<\/?([\w:]+)((?:\s+[\w:]+="[^"]*")*)(\/?)>|([^<]+)/g)){
      const [raw,tag,attributes,selfClosing,text]=match;
      assert.equal(match.index,end);
      end+=raw.length;
      if(!tag){stack.at(-1).textContent+=text;continue;}
      if(raw.startsWith('</')){assert.equal(stack.pop()?.tag,tag);continue;}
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
  }};
}

function boot(){
  let now=Date.parse('2030-01-01T00:00:00Z'),issued=0;
  const ctx=vm.createContext({clock:()=>now,setTimeout,clearTimeout,setInterval,clearInterval});
  vm.runInContext('Date.now = clock',ctx);
  for(const file of ['xpi/core.js','xpi/meeting-wire.js','xpi/meeting-controller.js'])
    vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
  const {soap,m,t,Fault}=ctx.Ews;
  const parser=parserFor({s:soap,m,t});
  const binding={key,email,hash:key,dead:false,ready:true,backoff:0,c:{getProperty:()=>false}};
  const calls=[],saves=[];
  let journal={};
  const folder='cal-1',item='<t:ItemId Id="item-1" ChangeKey="ck1"/>';
  const replies={
    GetFolder:`<m:Folders><t:CalendarFolder><t:FolderId Id="${folder}"/></t:CalendarFolder></m:Folders>`,
    CreateItem:`<m:Items><t:CalendarItem>${item}</t:CalendarItem></m:Items>`,
    GetItem:`<m:Items><t:CalendarItem>${item}<t:ParentFolderId Id="${folder}"/><t:Subject>${draft.subject}</t:Subject><t:Start>${draft.start}</t:Start><t:End>${draft.end}</t:End><t:IsMeeting>true</t:IsMeeting><t:Organizer><t:Mailbox><t:EmailAddress>${email}</t:EmailAddress></t:Mailbox></t:Organizer><t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>${draft.required[0]}</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees></t:CalendarItem></m:Items>`
  };
  const controller=new ctx.MeetingController({binding:k=>k===key?binding:undefined,offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>({}),parser:()=>parser,
    uuid:()=>`token-${++issued}`,hash:s=>createHash('sha256').update(s).digest('hex'),refresh:()=>{},
    readJournal:async()=>structuredClone(journal),
    saveJournal:async(_b,entries)=>{journal=structuredClone(entries);saves.push(journal);},
    async call(_b,_auth,op,xml){
      calls.push({op,xml});
      assert.ok(Object.hasOwn(replies,op),`Неожиданный запрос ${op}`);
      return `<s:Envelope xmlns:s="${soap}" xmlns:m="${m}" xmlns:t="${t}"><s:Body><m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>${replies[op]}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;
    }});
  return {controller,calls,saves,entries:()=>Object.values(journal),advance:ms=>{now+=ms;},
    expired:error=>error instanceof Fault&&error.code==='PreviewExpired'};
}

// Ровно на границе (age===ttl) токен недействителен: базовый confirm использует `expires<=Date.now()`,
// как override для `change` с планом. Границы всех пяти операций проверяет tests/confirm-expiry-boundary.test.cjs.
for(const [age,label] of [[ttl-1,'за 1 мс до границы']]){
  test(`confirm ${label} делает один CreateItem и оставляет одну запись в журнале`,async()=>{
    const {controller,calls,entries,advance}=boot();
    const {token}=await controller.previewCreate(key,draft);
    advance(age);
    assert.deepEqual({...await controller.confirm(token)},{accepted:true,verified:true,duplicate:false});
    const posts=calls.filter(({op})=>op==='CreateItem');
    assert.equal(posts.length,1);
    assert.match(posts[0].xml,/<m:CreateItem\b/);
    const records=entries();
    assert.equal(records.length,1);
    assert.equal(records[0].state,'sent');
  });
}

test('через 5 минут и 1 мс confirm возвращает PreviewExpired без SOAP и записи журнала',async()=>{
  const {controller,calls,saves,entries,advance,expired}=boot();
  const {token}=await controller.previewCreate(key,draft);
  const before=calls.length;
  advance(ttl+1);
  for(let attempt=0;attempt<2;attempt++){
    await assert.rejects(controller.confirm(token),expired);
    assert.equal(calls.length,before);
    assert.deepEqual(saves,[]);
    assert.deepEqual(entries(),[]);
  }
  assert.equal(controller.revokePreviews(key),0);
});

test('remember ровно на границе удаляет старый токен, и confirm его уже не примет',async()=>{
  const {controller,calls,saves,advance,expired}=boot();
  const {token}=await controller.previewCreate(key,draft);
  const before=calls.length;
  advance(ttl);
  const next=controller.remember({key,kind:'create',draft},{});
  assert.notEqual(next.token,token);
  await assert.rejects(controller.confirm(token),expired);
  assert.equal(controller.revokePreviews(key),1);
  assert.equal(calls.length,before);
  assert.deepEqual(saves,[]);
});

test('после 10 минут простоя revokePreviews удаляет один просроченный токен',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const {controller,advance}=boot();
  await controller.previewCreate(key,draft);
  // Истечение срока не запускает очистку: без remember запись остаётся в карте.
  advance(2*ttl);
  t.mock.timers.tick(2*ttl);
  assert.equal(controller.revokePreviews(key),1);
  assert.equal(controller.revokePreviews(key),0);
});

test('второй confirm после истечения возвращает PreviewExpired и не добавляет POST',async()=>{
  const {controller,calls,saves,advance,expired}=boot();
  const {token}=await controller.previewCreate(key,draft);
  advance(ttl-1);
  assert.equal((await controller.confirm(token)).accepted,true);
  const countPosts=()=>calls.filter(({op})=>op==='CreateItem').length;
  assert.equal(countPosts(),1);
  const before={calls:calls.length,saves:saves.length};
  advance(2);
  await assert.rejects(controller.confirm(token),expired);
  assert.equal(countPosts(),1);
  assert.deepEqual({calls:calls.length,saves:saves.length},before);
});
