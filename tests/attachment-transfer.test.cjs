'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const file of ['xpi/core.js','xpi/meeting-wire.js','xpi/meeting-controller.js'])
  vm.runInContext(fs.readFileSync(file,'utf8'),ctx,{filename:file});
const W=ctx.MeetingWire;
const {soap,m,t}=ctx.Ews;
const cap=50*1024*1024;

// Адаптер DOM только для подмножества XML этих фикстур; SOAP разбирает реальный Ews.
const parser={parseFromString(xml,mime){
  assert.equal(mime,'application/xml');
  const tokens=/<\/?[\w:]+(?:\s+[\w:]+="[^"]*")*\s*\/?>|[^<]+/gy;
  const namespaces={}, stack=[];
  let root, pos=0, token;
  while((token=tokens.exec(xml))){
    const raw=token[0];pos=tokens.lastIndex;
    if(raw.startsWith('</')){
      if(stack.pop()?.tag!==raw.slice(2,-1))return {};
    }else if(raw.startsWith('<')){
      const tag=/^<([\w:]+)/.exec(raw)[1];
      const attrs=new Map([...raw.matchAll(/\s+([\w:]+)="([^"]*)"/g)].map(([,k,v])=>[k,v]));
      for(const [k,v] of attrs)if(k.startsWith('xmlns:'))namespaces[k.slice(6)]=v;
      const [prefix,localName]=tag.split(':');
      const el={tag,localName,namespaceURI:namespaces[prefix],children:[],textContent:'',getAttribute:k=>attrs.get(k)??null,
        getAttributeNS:(ns,k)=>[...attrs].find(([name])=>name.includes(':')&&name.split(':')[1]===k&&namespaces[name.split(':')[0]]===ns)?.[1]??null};
      if(stack.length)stack.at(-1).children.push(el);
      else if(root)return {};
      else root=el;
      if(!raw.endsWith('/>'))stack.push(el);
    }else if(stack.length)stack.at(-1).textContent+=raw;
    else if(raw.trim())return {};
  }
  return pos===xml.length&&!stack.length?{documentElement:root}:{};
}};
function envelope(op,body){
  return `<s:Envelope xmlns:s="${soap}" xmlns:m="${m}" xmlns:t="${t}"><s:Body><m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>${body}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;
}
function itemResponse({item='item-1',id='A1',size=5,type='text/plain'}={}){
  return envelope('GetItem',`<m:Items><t:CalendarItem><t:ItemId Id="${item}" ChangeKey="ck"/><t:ParentFolderId Id="cal"/><t:HasAttachments>true</t:HasAttachments><t:Attachments><t:FileAttachment><t:AttachmentId Id="${id}"/><t:Name>отчёт.txt</t:Name><t:ContentType>${type}</t:ContentType><t:Size>${size}</t:Size></t:FileAttachment></t:Attachments></t:CalendarItem></m:Items>`);
}
const details=options=>W.details(parser,itemResponse(options),'calendar');
const attachment=(fields,id='<t:AttachmentId Id="A1"/>',kind='FileAttachment')=>
  envelope('GetAttachment',`<m:Attachments><t:${kind}>${id}${fields}</t:${kind}></m:Attachments>`);
const content=base64=>`<t:Content>${base64}</t:Content>`;
const valid=attachment('<t:Name>отчёт.txt</t:Name><t:ContentType>text/plain</t:ContentType><t:Size>5</t:Size>'+content('aGVs\r\n bG8='),'<t:AttachmentId Id="A1" RootItemId="item-1"/>');
const parse=(xml,item=details())=>W.parseAttachment(parser,xml,item,'A1');
const invalid={code:'InvalidAttachmentResponse',message:'InvalidAttachmentResponse'};
const tooLarge={code:'AttachmentTooLarge',message:'AttachmentTooLarge'};
const unavailable={code:'AttachmentUnavailable',message:'AttachmentUnavailable'};

test('GetAttachment запрашивает одно файловое вложение из GetItem, только на чтение',()=>{
  const id='A<&"';
  const item=details();item.attachments.listed[0].id=id;
  const xml=W.attachmentRequest(item,id);
  assert.match(xml,/<s:Body><m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="A&lt;&amp;&quot;"\/><\/m:AttachmentIds><\/m:GetAttachment><\/s:Body>/);
  assert.equal(W.attachmentWrites(xml),0);
  assert.throws(()=>W.attachmentRequest(details({item:'other',id:'A2'}),'A1'),unavailable);
  item.attachments.listed[0].id='a'.repeat(4097);
  assert.throws(()=>W.attachmentRequest(item,item.attachments.listed[0].id),{code:'InvalidId'});
  const nested=details();nested.attachments.listed[0].kind='item';
  assert.throws(()=>W.attachmentRequest(nested,'A1'),unavailable);
  assert.throws(()=>W.attachmentRequest(details({type:''}),'A1'),unavailable);
  assert.doesNotThrow(()=>W.attachmentRequest(details({size:cap}),'A1'));
  assert.throws(()=>W.attachmentRequest(details({size:cap+1}),'A1'),tooLarge);
});

test('переносит содержимое и объявленные метаданные; GetAttachment может не повторять поля GetItem',()=>{
  const expected={name:'отчёт.txt',type:'text/plain',size:5,base64:'aGVsbG8='};
  assert.deepEqual({...parse(valid)},expected);
  assert.deepEqual({...parse(attachment('<t:Name>отчёт.txt</t:Name>'+content('aGVsbG8=')))},expected);
  assert.deepEqual({...parse(attachment('<t:Content/>'),details({size:0}))},{...expected,size:0,base64:''});
  const typed=attachment('<t:ContentType>Text/Plain; charset=utf-8</t:ContentType>'+content('aGVsbG8='));
  assert.equal(parse(typed,details({type:'text/plain; charset=utf-8'})).type,'Text/Plain; charset=utf-8');
});

test('перенос через контроллер проверяет папку, не меняя содержимое файла',async()=>{
  const b={key:'mailbox',email:'owner@example.invalid',ready:true,rows:[{id:'item-1'}],c:{getProperty:()=>false}};
  const folder=envelope('GetFolder','<m:Folders><t:CalendarFolder><t:FolderId Id="cal"/></t:CalendarFolder></m:Folders>');
  const calls=[];
  const controller=new ctx.MeetingController({binding:k=>k===b.key?b:null,offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>parser,
    async call(_binding,_auth,op){
      calls.push(op);
      if(op==='GetItem')return itemResponse();
      if(op==='GetFolder')return folder;
      if(op==='GetAttachment')return valid;
      assert.fail(`Неожиданный запрос ${op}`);
    }});
  assert.deepEqual({...await controller.attachment(b.key,'item-1','A1')},
    {name:'отчёт.txt',type:'text/plain',size:5,base64:'aGVsbG8='});
  assert.deepEqual(calls,['GetItem','GetFolder','GetFolder','GetAttachment']);
});

test('отклоняет отсутствие Content, усечение и неизвестную структуру',()=>{
  for(const xml of [attachment(''),attachment(content('aGVs')),valid.slice(0,-12),
    attachment(content('aGVsbG8='),undefined,'ItemAttachment'),
    attachment(content('aGVsbG8=')+content('aGVsbG8=')),
    attachment('<t:Content>aGVs<t:Name/>bG8=</t:Content>'),
    attachment(content('aGVsbG8=')).replace('</m:Attachments>','<t:ItemAttachment/></m:Attachments>')])
    assert.throws(()=>parse(xml),invalid);
  assert.throws(()=>parse(attachment('<t:Content xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:nil="true"/>'),details({size:0})),invalid);
});

test('отклоняет неверный ContentType и объявленный размер, не совпадающий с GetItem',()=>{
  for(const field of ['<t:ContentType>application/pdf</t:ContentType>',
    '<t:ContentType>text</t:ContentType>','<m:ContentType>text/plain</m:ContentType>',
    '<t:Size>6</t:Size>','<t:Size>unknown</t:Size>'])
    assert.throws(()=>parse(attachment(field+content('aGVsbG8='))),invalid);
});

test('отклоняет некорректный base64, в том числе ненулевые биты заполнения',()=>{
  for(const base64 of ['aGVsbG8','aGVsbG8-','aGVs=G8=','aGVsbG9=','aGVs\u00a0bG8='])
    assert.throws(()=>parse(attachment(content(base64))),invalid);
});

test('лимит применяется к объявленному и фактическому размеру и к XML до разбора',()=>{
  assert.throws(()=>parse(attachment(`<t:Size>${cap+1}</t:Size>`+content('aGVsbG8='))),tooLarge);
  // 50 МиБ + 1 — целое число троек байт: заполнение не требуется.
  const oversized='A'.repeat(4*Math.ceil(cap/3));
  assert.throws(()=>parse(attachment(content(oversized))),tooLarge);
  const atCap=oversized.slice(0,-1)+'=';
  assert.equal(parse(attachment(content(atCap)),details({size:cap})).size,cap);
  const noParse={parseFromString(){assert.fail('слишком большой XML передан парсеру');}};
  assert.throws(()=>W.parseAttachment(noParse,oversized+' '.repeat(3*1024*1024),details(),'A1'),tooLarge);
});

test('не принимает вложение другого элемента или другой идентификатор вложения',()=>{
  for(const id of ['<t:AttachmentId Id="A1" RootItemId="other"/>','<t:AttachmentId Id="A2"/>'])
    assert.throws(()=>parse(attachment(content('aGVsbG8='),id)),invalid);
  assert.throws(()=>parse(valid,details({item:'other',id:'A2'})),unavailable);
});
