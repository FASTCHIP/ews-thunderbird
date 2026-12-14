'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const file of ['xpi/core.js','xpi/meeting-wire.js','xpi/meeting-controller.js'])
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
const {soap,m,t}=ctx.Ews;
const key='mailbox',email='owner@example.invalid',itemId='item-1',attachmentId='A1';
const file={name:'отчёт.txt',type:'text/plain',size:5,base64:'aGVsbG8='};
const scopeReads=['GetItem','GetFolder','GetFolder'];

// DOM-фикстуры ответов; проверку структуры SOAP выполняет настоящий Ews.
const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({
  namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null,getAttributeNS:()=>null,
});
const text=(ns,tag,value)=>node(ns,tag,[],{},value);
const envelope=(op,body)=>({documentElement:node(soap,'Envelope',[
  node(soap,'Body',[node(m,`${op}Response`,[node(m,'ResponseMessages',[
    node(m,`${op}ResponseMessage`,[text(m,'ResponseCode','NoError'),body],{ResponseClass:'Success'}),
  ])])]),
])});
const folderResponse=id=>envelope('GetFolder',node(m,'Folders',[
  node(t,'CalendarFolder',[node(t,'FolderId',[],{Id:id})]),
]));

function boot(testContext,{itemFolder='cal',selectedFolder='cal',dead=false,replaceOn}={}){
  const b={key,email,rows:[{id:itemId,folder:'cal'}],ready:true,dead,c:{getProperty:()=>false}};
  let binding=b;
  const responses={
    GetItem:envelope('GetItem',node(m,'Items',[node(t,'CalendarItem',[
      node(t,'ItemId',[],{Id:itemId,ChangeKey:'ck'}),node(t,'ParentFolderId',[],{Id:itemFolder}),
      text(t,'HasAttachments','true'),node(t,'Attachments',[node(t,'FileAttachment',[
        node(t,'AttachmentId',[],{Id:attachmentId}),text(t,'Name',file.name),
        text(t,'ContentType',file.type),text(t,'Size',String(file.size)),
      ])]),
    ])])),
    primary:folderResponse('cal'),selected:folderResponse(selectedFolder),
    GetAttachment:envelope('GetAttachment',node(m,'Attachments',[node(t,'FileAttachment',[
      node(t,'AttachmentId',[],{Id:attachmentId,RootItemId:itemId}),text(t,'Content',file.base64),
    ])])),
  };
  const calls=[];
  const controller=new ctx.MeetingController({binding:k=>k===key?binding:null,offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>({parseFromString:id=>responses[id]}),
    async call(current,_auth,op,xml){
      calls.push({op,xml});
      assert.equal(current,b);
      let reply=op;
      if(op==='GetFolder'){
        assert.match(xml,/<t:DistinguishedFolderId Id="calendar">/);
        reply=xml.includes('<t:Mailbox>')?'selected':'primary';
        if(reply==='selected')assert.ok(xml.includes(`<t:EmailAddress>${email}</t:EmailAddress>`));
      }
      assert.ok(Object.hasOwn(responses,reply),`Неожиданный запрос ${op}`);
      if(reply===replaceOn)binding={...b};
      return reply;
    }});
  testContext.after(()=>{
    const folders=calls.filter(({op})=>op==='GetFolder');
    if(folders[0])assert.doesNotMatch(folders[0].xml,/<t:Mailbox>/);
    if(folders[1])assert.match(folders[1].xml,/<t:Mailbox>/);
    for(const {xml} of calls)
      assert.doesNotMatch(xml,/<\/?(?:[\w.-]+:)?(?:CreateAttachment|DeleteAttachment|Attachments)(?=[\s/>])/);
  });
  return {read:()=>controller.attachment(key,itemId,attachmentId),ops:()=>calls.map(({op})=>op)};
}

test('вложение из основной папки читается один раз',async t=>{
  const h=boot(t);
  assert.deepEqual({...await h.read()},file);
  assert.deepEqual(h.ops(),[...scopeReads,'GetAttachment']);
});

for(const [label,options,code,ops] of [
  ['свежий GetItem указывает на другую папку',{itemFolder:'other-cal'},'WrongFolder',scopeReads],
  ['основная папка не совпадает с папкой владельца',{selectedFolder:'other-cal'},'WrongPrincipal',scopeReads],
  ['привязка отключена',{dead:true},'Unavailable',[]],
  ['привязка заменена во время GetItem',{replaceOn:'GetItem'},'IdentityChanged',['GetItem']],
  ['привязка заменена во время второго GetFolder',{replaceOn:'selected'},'IdentityChanged',scopeReads],
]){
  test(`GetAttachment не выполняется: ${label}`,async t=>{
    const h=boot(t,options);
    await assert.rejects(h.read,{code});
    assert.deepEqual(h.ops(),ops);
  });
}
