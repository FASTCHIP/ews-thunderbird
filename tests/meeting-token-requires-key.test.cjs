'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const file of ['xpi/core.js','xpi/meeting-wire.js','xpi/meeting-controller.js'])
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
const {soap,m,t,Fault}=ctx.Ews;
const draft={subject:'Планёрка',body:'',location:'',start:'2030-01-15T09:00:00.000Z',
  end:'2030-01-15T10:00:00.000Z',required:['guest@example.invalid'],optional:[]};

// DOM-адаптер для синтетических SOAP-ответов, как в attachment-controller.test.cjs.
const parser={parseFromString(xml,mime){
  assert.equal(mime,'application/xml');
  const namespaces={s:soap,m,t},stack=[];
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

function envelope(op,body){
  return `<s:Envelope xmlns:s="${soap}" xmlns:m="${m}" xmlns:t="${t}"><s:Body><m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>${body}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;
}

function boot(){
  const bindings=new Map(['k1','k2'].map(key=>[key,{key,email:`${key}@example.invalid`,hash:key,
    dead:false,ready:true,backoff:0,c:{getProperty:()=>false}}]));
  const calls=[],journals=new Map(),auth={};
  let issued=0;
  const controller=new ctx.MeetingController({binding:key=>bindings.get(key),offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>auth,parser:()=>parser,
    uuid:()=>`token-${++issued}`,hash:s=>createHash('sha256').update(s).digest('hex'),refresh:()=>{},
    readJournal:async b=>structuredClone(journals.get(b.hash)||{}),
    saveJournal:async(b,entries)=>{journals.set(b.hash,structuredClone(entries));},
    async call(b,credentials,op,xml){
      assert.equal(bindings.get(b.key),b);
      assert.equal(credentials,auth);
      calls.push({key:b.key,op,xml});
      const folder=`cal-${b.key}`,item=`<t:ItemId Id="item-1" ChangeKey="ck1"/>`;
      if(op==='GetFolder')return envelope(op,`<m:Folders><t:CalendarFolder><t:FolderId Id="${folder}"/></t:CalendarFolder></m:Folders>`);
      if(op==='CreateItem')return envelope(op,`<m:Items><t:CalendarItem>${item}</t:CalendarItem></m:Items>`);
      if(op==='GetItem')return envelope(op,`<m:Items><t:CalendarItem>${item}<t:ParentFolderId Id="${folder}"/><t:Subject>${draft.subject}</t:Subject><t:Start>${draft.start}</t:Start><t:End>${draft.end}</t:End><t:IsMeeting>true</t:IsMeeting><t:Organizer><t:Mailbox><t:EmailAddress>${b.email}</t:EmailAddress></t:Mailbox></t:Organizer><t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>${draft.required[0]}</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees></t:CalendarItem></m:Items>`);
      assert.fail(`Неожиданный запрос ${op}`);
    }});
  return {controller,calls,writes:()=>calls.filter(call=>call.op==='CreateItem'),issued:()=>issued};
}

const fault=code=>error=>error instanceof Fault&&error.code===code;

test('remember не выдаёт токен без строкового непустого ключа',async()=>{
  const {controller,calls,issued}=boot();
  for(const fields of [{},{key:''},{key:123}]){
    assert.throws(()=>controller.remember({kind:'create',draft,...fields},{}),fault('InvalidItem'));
    assert.equal(controller.previews.size,0);
    assert.equal(controller.revokePreviews(fields.key),0);
    await assert.rejects(controller.confirm('token-1'),fault('PreviewExpired'));
    assert.equal(issued(),0);
  }
  assert.deepEqual(calls,[]);
});

test('previewCreate выдаёт одноразовый токен, confirm делает ровно один CreateItem',async()=>{
  const {controller,writes}=boot();
  const {token}=await controller.previewCreate('k1',draft);
  assert.equal(typeof token,'string');
  assert.ok(token);
  assert.equal(writes().length,0);
  assert.deepEqual({...await controller.confirm(token)},{accepted:true,verified:true,duplicate:false});
  await assert.rejects(controller.confirm(token),fault('PreviewExpired'));
  assert.equal(writes().length,1);
  assert.equal(writes()[0].key,'k1');
  assert.match(writes()[0].xml,/<m:CreateItem\b/);
});

test('revokePreviews отзывает токен только указанного ящика',async()=>{
  const {controller,calls,writes}=boot();
  const first=await controller.previewCreate('k1',draft);
  const second=await controller.previewCreate('k2',draft);
  assert.equal(controller.revokePreviews('k1'),1);
  assert.equal(controller.revokePreviews('k1'),0);
  const before=calls.length;
  await assert.rejects(controller.confirm(first.token),fault('PreviewExpired'));
  assert.equal(calls.length,before);
  assert.equal((await controller.confirm(second.token)).accepted,true);
  assert.deepEqual(writes().map(call=>call.key),['k2']);
});

test('при 100 живых токенах remember возвращает TooManyPreviews',()=>{
  const {controller,issued}=boot();
  for(let i=0;i<100;i++)controller.remember({key:'k1',kind:'create',draft},{});
  assert.throws(()=>controller.remember({key:'k2',kind:'create',draft},{}),fault('TooManyPreviews'));
  assert.equal(issued(),100);
  assert.equal(controller.revokePreviews('k1'),100);
  assert.equal(controller.revokePreviews('k2'),0);
});
