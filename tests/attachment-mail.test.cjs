'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const file of ['xpi/core.js','xpi/meeting-wire.js','xpi/meeting-controller.js'])
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
const {soap,m,t}=ctx.Ews;
const key='mailbox-a', email='owner@example.invalid', itemId='request-1', attachmentId='A1';
const messageId='invite@example.invalid', folders=Array(4).fill('GetFolder');
const lookupOps=[...folders,'FindItem'], detailOps=[...lookupOps,'GetItem'], transferOps=[...detailOps,'GetAttachment'];

// DOM-адаптер хоста только для XML фикстур; SOAP разбирают настоящие Ews и MeetingWire.
const parser={parseFromString(xml,mime){
  assert.equal(mime,'application/xml');
  const namespaces={s:soap,m,t}, entities={lt:'<',gt:'>',amp:'&',quot:'"',apos:"'"};
  const decode=s=>s.replace(/&(lt|gt|amp|quot|apos);/g,(_,name)=>entities[name]);
  const stack=[];
  let root, end=0;
  for(const match of xml.matchAll(/<\/?([\w:]+)((?:\s+[\w:]+="[^"]*")*)(\/?)>|([^<]+)/g)){
    const [raw,tag,attributes,selfClosing,text]=match;
    assert.equal(match.index,end);
    end+=raw.length;
    if(!tag){stack.at(-1).textContent+=decode(text);continue;}
    if(raw.startsWith('</')){assert.equal(stack.pop()?.tag,tag);continue;}
    const [prefix,localName]=tag.split(':');
    const attrs=new Map([...attributes.matchAll(/\s+([\w:]+)="([^"]*)"/g)].map(([,k,v])=>[k,decode(v)]));
    const el={tag,localName,namespaceURI:namespaces[prefix],children:[],textContent:'',getAttribute:k=>attrs.get(k)??null,
      getAttributeNS:(ns,k)=>[...attrs].find(([name])=>name.includes(':')&&name.split(':')[1]===k&&namespaces[name.split(':')[0]]===ns)?.[1]??null};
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
function boot(testContext,options={}){
  const {folder='inbox', delegated=false, returnedMessage=messageId, rootItem=itemId, returnedAttachment=attachmentId, replaceDuringTransfer=false}=options;
  const requestId=`<t:ItemId Id="${itemId}" ChangeKey="ck"/>`;
  const details=envelope('GetItem',`<m:Items><t:MeetingRequest>${requestId}<t:ParentFolderId Id="${folder}"/>
<t:InternetMessageId>&lt;${returnedMessage}&gt;</t:InternetMessageId><t:IsDelegated>${delegated}</t:IsDelegated>
<t:Subject>Приглашение</t:Subject><t:UID>uid-1</t:UID><t:IsMeeting>true</t:IsMeeting><t:CalendarItemType>Single</t:CalendarItemType>
<t:Start>2026-12-15T10:00:00Z</t:Start><t:End>2026-12-15T11:00:00Z</t:End>
<t:Organizer><t:Mailbox><t:EmailAddress>organizer@example.invalid</t:EmailAddress></t:Mailbox></t:Organizer>
<t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>${email}</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees>
<t:HasAttachments>true</t:HasAttachments><t:Attachments><t:FileAttachment><t:AttachmentId Id="${attachmentId}"/><t:Name>файл.bin</t:Name><t:ContentType>application/octet-stream</t:ContentType><t:Size>3</t:Size></t:FileAttachment></t:Attachments>
</t:MeetingRequest></m:Items>`);
  const transfer=envelope('GetAttachment',`<m:Attachments><t:FileAttachment><t:AttachmentId Id="${returnedAttachment}" RootItemId="${rootItem}"/><t:Content>AP\n 8Q</t:Content></t:FileAttachment></m:Attachments>`);
  const b={key,email,rows:[],ready:true,c:{getProperty:()=>false}};
  const bindings=new Map([[key,b]]), calls=[], journal={}, journalOps=[], auth={};
  const controller=new ctx.MeetingController({binding:k=>bindings.get(k),offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>auth,parser:()=>parser,hash:s=>s,
    async readJournal(){journalOps.push('read');return journal;},
    async saveJournal(){journalOps.push('write');},
    async call(binding,action,op,xml){
      calls.push({op,xml});
      assert.equal(binding,b);
      assert.equal(action,auth);
      if(op==='GetFolder'){
        const id=/<t:DistinguishedFolderId Id="(calendar|inbox)">/.exec(xml)?.[1];
        assert.ok(id);
        const tag=id==='calendar'?'CalendarFolder':'Folder';
        return envelope(op,`<m:Folders><t:${tag}><t:FolderId Id="${id}"/></t:${tag}></m:Folders>`);
      }
      if(op==='FindItem'){
        assert.match(xml,/<t:FieldURI FieldURI="message:InternetMessageId"\/>/);
        assert.match(xml,/<m:ParentFolderIds><t:FolderId Id="inbox"\/><\/m:ParentFolderIds>/);
        const found=xml.includes(`<t:Constant Value="&lt;${messageId}&gt;"/>`);
        return envelope(op,`<m:RootFolder IncludesLastItemInRange="true" TotalItemsInView="${found?1:0}">${found?`<t:Items><t:MeetingRequest>${requestId}</t:MeetingRequest></t:Items>`:''}</m:RootFolder>`);
      }
      if(op==='GetItem'){
        assert.match(xml,/<m:ItemIds><t:ItemId Id="request-1"\/><\/m:ItemIds>/);
        return details;
      }
      if(op==='GetAttachment'){
        assert.match(xml,/<s:Body><m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="A1"\/><\/m:AttachmentIds><\/m:GetAttachment><\/s:Body>/);
        if(replaceDuringTransfer)bindings.set(key,{...b});
        return transfer;
      }
      assert.fail(`Неожиданный запрос ${op}`);
    }});
  testContext.after(()=>{
    assert.deepEqual(journalOps,[]);
    assert.deepEqual(journal,{});
  });
  return {bindings,b,ops:()=>calls.map(({op})=>op),
    read:(internetId=messageId,id=attachmentId,k=key)=>controller.attachmentMail(k,internetId,id)};
}

test('читает точные байты из письма без встречи: один GetItem, один GetAttachment, журнал пуст',async t=>{
  const h=boot(t), result=await h.read();
  assert.deepEqual({...result},{name:'файл.bin',type:'application/octet-stream',size:3,base64:'AP8Q'});
  assert.deepEqual(Buffer.from(result.base64,'base64'),Buffer.from([0,255,16]));
  assert.deepEqual(h.ops(),transferOps);
});

test('неизвестный Message-ID: RequestMissing до чтения вложения',async t=>{
  const h=boot(t);
  await assert.rejects(()=>h.read('unknown@example.invalid'),{code:'RequestMissing'});
  assert.deepEqual(h.ops(),lookupOps);
});

test('битый или слишком длинный после нормализации Message-ID: отказ до сети',async t=>{
  const h=boot(t);
  for(const invalid of ['not-an-id',`${'x'.repeat(996)}@y`])
    await assert.rejects(()=>h.read(invalid),{code:'InvalidMessageId'});
  assert.deepEqual(h.ops(),[]);
});

test('непривязанный или подменённый ключ ящика: отказ до сети',async t=>{
  const h=boot(t), other='mailbox-b';
  await assert.rejects(()=>h.read(messageId,attachmentId,other),{code:'Unavailable'});
  h.bindings.set(other,h.b);
  await assert.rejects(()=>h.read(messageId,attachmentId,other),{code:'IdentityChanged'});
  assert.deepEqual(h.ops(),[]);
});

test('пустой, нестроковый или слишком длинный attachmentId: отказ до сети',async t=>{
  const h=boot(t);
  for(const id of ['',123,'A'.repeat(4097)])
    await assert.rejects(()=>h.read(messageId,id),{code:'InvalidItem'});
  assert.deepEqual(h.ops(),[]);
});

for(const [label,options,code] of [
  ['чужая папка',{folder:'other-inbox'},'WrongFolder'],
  ['чужой Message-ID в GetItem',{returnedMessage:'other@example.invalid'},'WrongFolder'],
  ['делегированное приглашение',{delegated:true},'WrongPrincipal'],
]){
  test(`${label}: отказ до GetAttachment`,async t=>{
    const h=boot(t,options);
    await assert.rejects(h.read,{code});
    assert.deepEqual(h.ops(),detailOps);
  });
}

for(const [label,options] of [['RootItemId',{rootItem:'other-request'}],['AttachmentId',{returnedAttachment:'A2'}]]){
  test(`чужой ${label} в GetAttachment: InvalidResponse`,async t=>{
    const h=boot(t,options);
    await assert.rejects(h.read,{code:'InvalidResponse'});
    assert.deepEqual(h.ops(),transferOps);
  });
}

test('вложения нет в метаданных письма: AttachmentUnavailable без GetAttachment',async t=>{
  const h=boot(t);
  await assert.rejects(()=>h.read(messageId,'A2'),{code:'AttachmentUnavailable'});
  assert.deepEqual(h.ops(),detailOps);
});

test('привязка заменена во время GetAttachment: байты не возвращаются',async t=>{
  const h=boot(t,{replaceDuringTransfer:true});
  await assert.rejects(h.read,{code:'IdentityChanged'});
  assert.deepEqual(h.ops(),transferOps);
});
