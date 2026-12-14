'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const name of ['core','meeting-wire','meeting-controller']){
  const file=`xpi/${name}.js`;
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
}
const {soap,m,t}=ctx.Ews;
const owner='owner@example.invalid',folder='cal',id='test-item';
const base={subject:'Личное событие',start:'2026-12-15T09:00:00.000Z',end:'2026-12-15T09:30:00.000Z'};
const draft={...base,attachments:[
  {name:'пустой.txt',base64:''},
  {name:'один.txt',base64:'YQ=='},
  {name:'два.txt',base64:'YWI='},
  {name:'три.txt',base64:'YWJj'}
]};
const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null});
const field=(name,value)=>node(t,name,[],{},String(value));
const attachment=(name,size)=>node(t,'FileAttachment',[field('Name',name),field('Size',size)]);
const box=(...files)=>node(t,'Attachments',files);
const items=(...fields)=>node(m,'Items',[node(t,'CalendarItem',[node(t,'ItemId',[],{Id:id,ChangeKey:'ck'}),...fields])]);
const response=(op,payload)=>({documentElement:node(soap,'Envelope',[node(soap,'Body',[
  node(m,`${op}Response`,[node(m,'ResponseMessages',[
    node(m,`${op}ResponseMessage`,[node(m,'ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'})
  ])])
])])});

function boot(...extra){
  let journal={},serial=0;
  const calls=[],writes=[];
  const b={key:owner,email:owner,hash:'test',ready:true,c:{getProperty:()=>false}};
  const documents={
    GetFolder:response('GetFolder',node(m,'Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],{Id:folder})])])),
    CreateItem:response('CreateItem',items()),
    GetItem:response('GetItem',items(node(t,'ParentFolderId',[],{Id:folder}),field('Subject',base.subject),
      field('Start',base.start),field('End',base.end),field('IsMeeting','false'),field('CalendarItemType','Single'),...extra))
  };
  const parser={parseFromString:op=>documents[op]};
  const ctl=new ctx.MeetingController({binding:key=>key===owner?b:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>parser,uuid:()=>`token-${++serial}`,
    hash:s=>createHash('sha256').update(s).digest('hex'),refresh:()=>{},
    readJournal:async()=>journal,saveJournal:async(_,next)=>{
      journal=next;
      writes.push(Object.values(next).map(({state,verified})=>({state,verified})));
    },
    call:async(_,auth,op)=>{calls.push(op);assert.ok(Object.hasOwn(documents,op),op);return op;}
  });
  return {ctl,parser,calls,writes,confirm:async input=>ctl.confirm((await ctl.previewPersonal(owner,input)).token)};
}

const readback=(two=2,name='два.txt')=>box(attachment('три.txt',3),attachment(name,two),
  attachment('один.txt',1),attachment('пустой.txt',0));
for(const [label,input,extra,verified,reason] of [
  // С grid146 (X2) сверки размера недостаточно: без AttachmentId содержимое не читается,
  // поэтому результат обязан быть не подтверждён. Успешная сверка байтов — в
  // tests/meeting-personal-attachments-readback.test.cjs.
  ['размеры совпали при ином порядке, но AttachmentId нет',draft,readback(),false,'AttachmentsNotReported'],
  ['то же имя, размер больше на байт',draft,readback(3),false,'AttachmentSizeMismatch'],
  ['число проверяется раньше имён и размеров',draft,box(attachment('другой.txt',2),attachment('три.txt',4)),false,'AttachmentCountMismatch'],
  ['имена проверяются раньше размеров',draft,readback(4,'три.txt'),false,'AttachmentNameMismatch'],
  ['блок вложений отсутствует',draft,field('HasAttachments','true'),false,'AttachmentsNotReported'],
  ['без вложений в черновике размер не проверяется',base,field('HasAttachments','true'),true]
])test(`Сверка GetItem: ${label}`,async()=>{
  const h=boot(extra);
  // AttachmentsNotReported теперь приходит из двух мест (нет блока вложений либо нет AttachmentId),
  // поэтому проверяется по фактическому результату, а не вызовом personalAttachmentIssue.
  if(reason&&reason!=='AttachmentsNotReported'){
    const item=ctx.MeetingWire.personalCheck(h.parser,'GetItem');
    assert.equal(h.ctl.personalAttachmentIssue(item,input),reason);
  }
  const result=await h.confirm(input);
  const exposed=reason?{verificationReason:reason}:{};
  assert.deepEqual({...result},{accepted:true,verified,duplicate:false,...exposed});
  assert.deepEqual(h.calls,['GetFolder','GetFolder','GetFolder','GetFolder','CreateItem','GetItem']);
  assert.deepEqual(h.writes,[[{state:'pending',verified:undefined}],[{state:'sent',verified:false}],
    ...(verified?[[{state:'sent',verified:true}]]:[])]);
});
