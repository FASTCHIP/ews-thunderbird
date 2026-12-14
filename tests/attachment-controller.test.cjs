'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const file of ['xpi/core.js','xpi/meeting-wire.js','xpi/meeting-controller.js'])
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
const {soap,m,t}=ctx.Ews;
const cap=50*1024*1024, key='mailbox-a', other='mailbox-b', itemId='item-1', attachmentId='A1';

// Минимальный DOM-адаптер для XML фикстур; проверку SOAP выполняет настоящий Ews.
const parser={parseFromString(xml,mime){
  assert.equal(mime,'application/xml');
  const namespaces={s:soap,m,t}, stack=[];
  let root, end=0;
  for(const match of xml.matchAll(/<\/?([\w:]+)((?:\s+[\w:]+="[^"]*")*)(\/?)>|([^<]+)/g)){
    const [raw,tag,attributes,selfClosing,text]=match;
    assert.equal(match.index,end);
    end+=raw.length;
    if(!tag){stack.at(-1).textContent+=text;continue;}
    if(raw.startsWith('</')){assert.equal(stack.pop()?.tag,tag);continue;}
    const [prefix,localName]=tag.split(':');
    const attrs=new Map([...attributes.matchAll(/\s+([\w:]+)="([^"]*)"/g)].map(([,k,v])=>[k,v]));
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
  const {size=5, returnedItem=itemId, rootItem=itemId, content='<t:Content>aGVs\r\n bG8=</t:Content>'}=options;
  const details=envelope('GetItem',`<m:Items><t:CalendarItem><t:ItemId Id="${returnedItem}" ChangeKey="ck"/><t:ParentFolderId Id="cal"/><t:HasAttachments>true</t:HasAttachments><t:Attachments><t:FileAttachment><t:AttachmentId Id="A1"/><t:Name>отчёт.txt</t:Name><t:ContentType>text/plain</t:ContentType><t:Size>${size}</t:Size></t:FileAttachment></t:Attachments></t:CalendarItem></m:Items>`);
  const transfer=envelope('GetAttachment',`<m:Attachments><t:FileAttachment><t:AttachmentId Id="A1" RootItemId="${rootItem}"/>${content}</t:FileAttachment></m:Attachments>`);
  const folder=envelope('GetFolder','<m:Folders><t:CalendarFolder><t:FolderId Id="cal"/></t:CalendarFolder></m:Folders>');
  const b={key,email:'owner@example.invalid',rows:[{id:itemId}],dead:!!options.dead,ready:true,c:{getProperty:()=>false}};
  const otherBinding={...b,key:other,rows:[{id:'item-2'}]};
  const bindings=new Map([[key,b],[other,otherBinding]]),calls=[],auth={};
  const controller=new ctx.MeetingController({binding:k=>bindings.get(k),offline:()=>!!options.offline,
    ownerStillMatches:()=>true,credentials:async()=>auth,parser:()=>parser,
    async call(binding,action,op,xml){
      calls.push({binding,action,op,xml});
      assert.equal(binding,b);
      assert.equal(action,auth);
      if(op==='GetItem')return details;
      if(op==='GetFolder')return folder;
      if(op==='GetAttachment'){
        if(options.dieDuringTransfer)b.dead=true;
        return transfer;
      }
      assert.fail(`Неожиданный запрос ${op}`);
    }});
  testContext.after(()=>{
    for(const {xml} of calls)
      assert.equal([...xml.matchAll(/<(?:[\w.-]+:)?(?:CreateAttachment|DeleteAttachment|Attachments)(?=[\s/>])/g)].length,0);
  });
  return {controller,calls,bindings,b,ops:()=>calls.map(({op})=>op),read:()=>controller.attachment(key,itemId,attachmentId)};
}

test('GetAttachment возвращает содержимое только выбранного вложения',async t=>{
  const h=boot(t);
  assert.deepEqual({...await h.read()},{name:'отчёт.txt',type:'text/plain',size:5,base64:'aGVsbG8='});
  assert.deepEqual(h.ops(),['GetItem','GetFolder','GetFolder','GetAttachment']);
  assert.match(h.calls[0].xml,/<m:ItemIds><t:ItemId Id="item-1"\/><\/m:ItemIds>/);
  assert.match(h.calls[3].xml,/<s:Body><m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="A1"\/><\/m:AttachmentIds><\/m:GetAttachment><\/s:Body>/);
});

test('файл больше 50 МиБ не запрашивается',async t=>{
  const h=boot(t,{size:cap+1});
  await assert.rejects(h.read,{code:'AttachmentTooLarge'});
  assert.deepEqual(h.ops(),['GetItem','GetFolder','GetFolder']);
});

test('GetItem с другим идентификатором не приводит к GetAttachment',async t=>{
  const h=boot(t,{returnedItem:'item-2'});
  await assert.rejects(h.read,{code:'InvalidResponse'});
  assert.deepEqual(h.ops(),['GetItem']);
});

for(const [label,options] of [['с другим RootItemId',{rootItem:'item-2'}],['без Content',{content:''}]]){
  test(`GetAttachment отклоняет ответ ${label}`,async t=>{
    const h=boot(t,options);
    await assert.rejects(h.read,{code:'InvalidAttachmentResponse'});
    assert.deepEqual(h.ops(),['GetItem','GetFolder','GetFolder','GetAttachment']);
  });
}

for(const [label,options] of [['отключённой привязке',{dead:true}],['отсутствии сети',{offline:true}]]){
  test(`нет запросов при ${label}`,async t=>{
    const h=boot(t,options);
    await assert.rejects(h.read,{code:'Unavailable'});
    assert.deepEqual(h.ops(),[]);
  });
}

test('нет запросов без привязки или при несовпадении ящика с элементом',async t=>{
  const h=boot(t);
  await assert.rejects(h.controller.attachment('missing',itemId,attachmentId),{code:'Unavailable'});
  await assert.rejects(h.controller.attachment(other,itemId,attachmentId),{code:'RequestMissing'});
  h.bindings.set(other,h.b);
  await assert.rejects(h.controller.attachment(other,itemId,attachmentId),{code:'IdentityChanged'});
  assert.deepEqual(h.ops(),[]);
});

test('содержимое не возвращается после отключения привязки во время передачи',async t=>{
  const h=boot(t,{dieDuringTransfer:true});
  await assert.rejects(h.read,{code:'Unavailable'});
  assert.deepEqual(h.ops(),['GetItem','GetFolder','GetFolder','GetAttachment']);
});

test('транспорт в режиме только чтения пропускает GetAttachment и ограничивает размер ответа',async t=>{
  const h=boot(t);
  await h.read();
  const body=h.calls[3].xml, limit=4*Math.ceil(cap/3)+2*1024*1024;
  let declared=4*1024*1024+1, streamed=0, cancelled=false;
  const w={AbortController,TextDecoder,async fetch(_url,request){
    assert.equal(request.headers.SOAPAction,`"${m}/GetAttachment"`);
    assert.equal(request.cache,'no-store');
    assert.equal(request.body,body);
    return {ok:true,headers:{get:()=>String(declared)},body:{getReader:()=>({
      read:async()=>streamed?{value:{length:streamed}}:{done:true},
      cancel:async()=>{cancelled=true;},
    })}};
  }};
  const apiContext={ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},setTimeout,clearTimeout})},
    Services:{appinfo:{version:'163.0'},vc:{compare:()=>0},wm:{getMostRecentWindow:()=>w}}};
  vm.runInNewContext(readFileSync('xpi/api.js','utf8'),apiContext,{filename:'xpi/api.js'});
  const api=new apiContext.ewsReader();
  api.E=ctx.Ews;
  const call=()=>api.call(h.b,null,'GetAttachment',body);
  assert.equal(await call(),'');
  declared=limit+1;
  await assert.rejects(call,{code:'AttachmentTooLarge'});
  declared=0;
  streamed=limit+1;
  await assert.rejects(call,{code:'AttachmentTooLarge'});
  assert.equal(cancelled,true);
});
