'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const file of ['xpi/core.js','xpi/meeting-wire.js','xpi/meeting-controller.js'])
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
const W=ctx.MeetingWire, {soap,m,t,esc}=ctx.Ews;
const ns={s:soap,m,t};
const owner='guest@example.invalid', organizer='host@example.invalid';
const source={kind:'calendar',id:'item-1'};

// Синтетический SOAP и соответствующее DOM-дерево: подменяется только DOMParser.
const node=(tag,attrs={},children=[],textContent='')=>{
  const [prefix,localName]=tag.split(':');
  return {localName,namespaceURI:ns[prefix],children,textContent,
    getAttribute:k=>Object.hasOwn(attrs,k)?attrs[k]:null,
    xml:`<${tag}${Object.entries(attrs).map(([k,v])=>` ${k}="${esc(v)}"`).join('')}>`+
      esc(textContent)+children.map(c=>c.xml).join('')+`</${tag}>`};
};
const text=(tag,value)=>node(tag,{},[],value);
function response(op,...content){
  return node('s:Envelope',{'xmlns:s':soap,'xmlns:m':m,'xmlns:t':t},[node('s:Body',{},[
    node(`m:${op}Response`,{},[node('m:ResponseMessages',{},[
      node(`m:${op}ResponseMessage`,{ResponseClass:'Success'},[text('m:ResponseCode','NoError'),...content])
    ])])
  ])]);
}
function attachment(i,id,size=i===2?'52428801':'3'){
  const big=i===2;
  return node('t:FileAttachment',{},[
    node('t:AttachmentId',{Id:id}),text('t:Name',`файл-${i}.txt`),text('t:ContentType','text/plain'),
    text('t:Size',size),text('t:IsInline',big?'true':'false')
  ]);
}
function fixture(duplicates,size21){
  // При неизменных строках A1 повторяется в listed, A3 — за пределом listed.
  const rows=Array.from({length:21},(_,j)=>{
    const i=j+1;
    return attachment(i,duplicates&&i===2?'A1':duplicates&&i===21?'A3':`A${i}`,i===21?size21:undefined);
  });
  rows.push(attachment(22,''));
  const mailbox=addr=>node('t:Mailbox',{},[text('t:EmailAddress',addr)]);
  const item=node('t:CalendarItem',{},[
    node('t:ItemId',{Id:source.id,ChangeKey:'ck-1'}),node('t:ParentFolderId',{Id:'cal-1'}),
    text('t:Subject','Встреча'),text('t:UID','uid-1'),text('t:IsMeeting','true'),
    text('t:CalendarItemType','Single'),text('t:MyResponseType','NoResponseReceived'),
    text('t:Start','2027-01-15T09:00:00Z'),text('t:End','2027-01-15T10:00:00Z'),
    node('t:Organizer',{},[mailbox(organizer)]),node('t:RequiredAttendees',{},[node('t:Attendee',{},[mailbox(owner)])]),
    node('t:ResponseObjects',{},[node('t:AcceptItem')]),text('t:HasAttachments','true'),node('t:Attachments',{},rows)
  ]);
  const replies={GetItem:response('GetItem',node('m:Items',{},[item])),
    GetFolder:response('GetFolder',node('m:Folders',{},[node('t:CalendarFolder',{},[node('t:FolderId',{Id:'cal-1'})])]))};
  const parser={parseFromString(xml,mime){
    assert.equal(mime,'application/xml');
    const documentElement=Object.values(replies).find(root=>root.xml===xml);
    assert.ok(documentElement,'неожиданный XML-ответ');
    return {documentElement};
  }};
  return {replies,parser};
}
function details(duplicates=true,size21){
  const {replies,parser}=fixture(duplicates,size21);
  return W.details(parser,replies.GetItem.xml,'calendar');
}
const roundTrip=value=>JSON.parse(JSON.stringify(value));
const unavailable={code:'AttachmentUnavailable'};

// api.js записывает строки snapshot (без GetItem) и записи журнала отправки, а не details.
// meetCall возвращает view/previewReply в meetings.js: showInfo читает метаданные,
// review хранит сам ответ предпросмотра в pending. JSON-границу проверяем без replacer.
test('JSON вложений из GetItem содержит данные, но не ключ counts',()=>{
  const json=JSON.stringify(details().attachments);
  assert.notEqual(json,'{}');
  const saved=JSON.parse(json);
  assert.deepEqual(Object.keys(saved).sort(),['bytes','count','invalid','listed','omitted','unparsed']);
});

test('JSON сохраняет точные поля и значения метаданных файлов',()=>{
  const item=details(), saved=roundTrip(item).attachments;
  assert.deepEqual(saved.listed,Array.from(item.attachments.listed,file=>({...file})));
  // type также нужен selectedAttachment для проверки MIME; это не служебный счётчик.
  assert.deepEqual(saved.listed,Array.from({length:20},(_,j)=>{
    const i=j+1, big=i===2;
    return {kind:'file',name:`файл-${i}.txt`,type:'text/plain',size:big?52428801:3,
      id:i===2?'A1':i===3?'':`A${i}`,inline:big,tooBig:big};
  }));
});

test('кратность ID не меняет структурные счётчики до и после JSON',()=>{
  const stats=({count,listed,omitted,invalid,unparsed,bytes})=>
    ({count,listed:listed.length,omitted,invalid,unparsed,bytes});
  const unique=stats(details(false).attachments);
  assert.deepEqual(unique,{count:22,listed:20,omitted:1,invalid:1,unparsed:false,bytes:57});
  const duplicate=details();
  assert.deepEqual(stats(duplicate.attachments),unique);
  assert.deepEqual(stats(roundTrip(duplicate).attachments),unique);
});

test('повтор A3 с отрицательным Size учитывается как invalid, а не omitted, и обнуляет ID',()=>{
  const valid=details(), invalid=details(true,'-1');
  const stats=({count,omitted,invalid})=>({count,omitted,invalid});
  assert.deepEqual(stats(valid.attachments),{count:22,omitted:1,invalid:1});
  for(const item of [invalid,roundTrip(invalid)]){
    assert.deepEqual(stats(item.attachments),{count:22,omitted:0,invalid:2});
    const files=item.attachments.listed;
    assert.deepEqual(Array.from(files,file=>file.id),Array.from(valid.attachments.listed,file=>file.id));
    assert.equal(files[2].name,'файл-3.txt');
    assert.equal(files[2].id,'');
    assert.throws(()=>W.attachmentRequest(item,'A3'),unavailable);
  }
});

for(const [id,where] of [['A1','обе строки в listed'],['A3','повтор в строке 21']]){
  test(`GetAttachment после JSON отклоняет ${id}: ${where}`,()=>{
    const item=details();
    // attachmentRef закрыта в модуле; публичная attachmentRequest вызывает её и проверяет кратность.
    assert.throws(()=>W.attachmentRequest(item,id),unavailable);
    assert.throws(()=>W.attachmentRequest(roundTrip(item),id),unavailable);
  });
}

test('после JSON разрешено запрашивать однозначное вложение A4',()=>{
  const item=details();
  const request=W.attachmentRequest(item,'A4');
  assert.match(request,/<t:AttachmentId Id="A4"\/>/);
  assert.equal(W.attachmentRequest(roundTrip(item),'A4'),request);
});

test('ответ previewReply передаёт метаданные, но не служебный counts',async()=>{
  const {replies,parser}=fixture(true);
  const b={key:'mailbox',email:owner,ready:true,rows:[{id:source.id}],c:{getProperty:()=>false}};
  const controller=new ctx.MeetingController({
    binding:key=>key===b.key?b:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>parser,hash:s=>s,uuid:()=> 'preview-token',
    async call(_binding,_auth,op){
      assert.ok(Object.hasOwn(replies,op),`неожиданная операция ${op}`);
      return replies[op].xml;
    }
  });
  const view=await controller.previewReply(b.key,source,'accept');
  assert.equal(view.kind,'reply');
  assert.equal(view.attachments.listed.length,20);
  // Проверяем передаваемый объект до JSON: Map может пройти границу как Map.
  assert.equal('counts' in view.attachments,false,'previewReply передаёт служебный counts');
});
