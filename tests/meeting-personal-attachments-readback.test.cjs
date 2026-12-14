'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash,webcrypto}=require('node:crypto');
const vm=require('node:vm');

function context(globals,restricted=false){
  const ctx=vm.createContext(globals);
  for(const name of ['core','meeting-wire','meeting-controller',...(restricted?['api']:[])]){
    const file=`xpi/${name}.js`;
    vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
  }
  return ctx;
}
const ctx=context({crypto:webcrypto,atob});
const W=ctx.MeetingWire,{soap,m,t}=ctx.Ews;
const OWNER='owner@example.invalid', FOLDER='cal', ID='test-item';
const BASE={subject:'Подготовка',start:'2026-12-15T09:00:00.000Z',end:'2026-12-15T09:30:00.000Z'};
const DRAFT={...BASE,attachments:[{name:' отчёт.txt ',base64:'/wA='},{name:'план.txt',base64:''}]};
const REPORT='report-id', PLAN='plan-id';
const content={[REPORT]:'\r\n /w\tA=\n',[PLAN]:''};
const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null});
const field=(name,value)=>node(t,name,[],{},value);
const attachmentId=(id,extra={})=>node(t,'AttachmentId',[],{Id:id,...extra});
const file=(name,size='2',id)=>node(t,'FileAttachment',[field('Name',name),field('ContentType','text/plain'),field('Size',size),...(id?[attachmentId(id)]:[])]);
const box=(...files)=>node(t,'Attachments',files);
const items=(...fields)=>node(m,'Items',[node(t,'CalendarItem',[node(t,'ItemId',[],{Id:ID,ChangeKey:'ck'}),...fields])]);
const response=(op,payload)=>({documentElement:node(soap,'Envelope',[node(soap,'Body',[
  node(m,`${op}Response`,[node(m,'ResponseMessages',[
    node(m,`${op}ResponseMessage`,[node(m,'ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'})
  ])])
])])});
const getItem=(...extra)=>response('GetItem',items(node(t,'ParentFolderId',[],{Id:FOLDER}),
  field('Subject',BASE.subject),field('Start',BASE.start),field('End',BASE.end),field('IsMeeting','false'),
  field('CalendarItemType','Single'),...extra));
const parse=(...extra)=>W.personalCheck({parseFromString:()=>getItem(...extra)},'GetItem');
const hash=s=>createHash('sha256').update(s).digest('hex');
const readOps=['GetFolder','GetFolder','GetFolder','GetFolder','CreateItem','GetItem'];
const readback=(report=REPORT,plan=PLAN)=>box(file('план.txt','0',plan),file('отчёт.txt','2',report));

function boot({extra=[],contents=content,restricted=false}={}){
  let journal={},serial=0;
  const calls=[],writes=[];
  const b={key:OWNER,email:OWNER,hash:'test',ready:true,url:'https://ews.example.invalid/',c:{getProperty:()=>false}};
  const documents={
    GetFolder:response('GetFolder',node(m,'Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],{Id:FOLDER})])])),
    CreateItem:response('CreateItem',items()),GetItem:getItem(...extra)
  };
  for(const [id,body] of Object.entries(contents)){
    const fields=typeof body==='string'?[attachmentId(id,{RootItemId:ID}),field('Content',body)]:body;
    documents[`attachment:${id}`]=response('GetAttachment',node(m,'Attachments',[node(t,'FileAttachment',fields)]));
  }
  const post=async(op,request)=>{
    calls.push({op,request});
    const key=op==='GetAttachment'?`attachment:${request.match(/<t:AttachmentId Id="([^"]+)"\/>/)?.[1]}`:op;
    a.ok(Object.hasOwn(documents,key),key);return key;
  };
  const window={crypto:webcrypto,atob,AbortController,TextDecoder,fetch:async(url,{method,headers,body})=>{
    a.equal(url,b.url);a.equal(method,'POST');
    const op=headers.SOAPAction.slice(m.length+2,-1);
    a.equal(headers.SOAPAction,`"${m}/${op}"`);
    let value=new TextEncoder().encode(await post(op,body));
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
      const chunk=value;value=null;return chunk?{value:chunk,done:false}:{done:true};
    }})}};
  }};
  const runtime=restricted?context({
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},ExtensionUtils:{ExtensionError:Error},setTimeout,clearTimeout})},
    Services:{appinfo:{version:'163.0'},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},wm:{getMostRecentWindow:()=>window}}
  },true):ctx;
  const api=restricted?Object.assign(Object.create(runtime.ewsReader.prototype),{E:runtime.Ews,ensure:async()=>{}}):null;
  const ctl=new runtime.MeetingController({binding:key=>key===OWNER?b:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>({parseFromString:op=>documents[op]}),uuid:()=>`token-${++serial}`,hash,refresh:()=>{},
    readJournal:async()=>journal,saveJournal:async(_,next)=>{journal=next;writes.push(Object.values(next).map(x=>x.state));},
    call:(_,auth,op,request)=>api?api.call(b,auth,op,request):post(op,request)
  });
  if(api)api.meet=ctl;
  return {api,ctl,b,calls,writes,entries:()=>Object.values(journal),confirm:async input=>ctl.confirm((await ctl.previewPersonal(OWNER,input)).token)};
}

// Снимок прежнего GetItem из случая meeting.personalCheckRequest, независимо от пересъёмки золота.
const oldShape=['item:ParentFolderId','item:Subject','item:Sensitivity','item:Categories','calendar:Start','calendar:End',
  'calendar:IsAllDayEvent','calendar:LegacyFreeBusyStatus','calendar:CalendarItemType','calendar:IsCancelled','calendar:IsMeeting',
  'calendar:ReminderIsSet','calendar:ReminderMinutesBeforeStart','calendar:Location','calendar:RequiredAttendees',
  'calendar:OptionalAttendees','calendar:Resources','calendar:Recurrence'];
const oldGetBody='<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:BodyType>Text</t:BodyType><t:AdditionalProperties>'+
  oldShape.map(f=>`<t:FieldURI FieldURI="${f}"/>`).join('')+'</t:AdditionalProperties></m:ItemShape>'+
  '<m:ItemIds><t:ItemId Id="AAMk&lt;&amp;&quot;"/></m:ItemIds></m:GetItem>';
const oldGet='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '+
  'xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">'+
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/>'+
  '</t:TimeZoneContext></s:Header><s:Body>'+oldGetBody+'</s:Body></s:Envelope>';

test('GetItem: только два новых FieldURI вложений и исправление двух URI напоминания',()=>{
  a.equal(hash(oldGet),'4d1150e22488a184a70701cc036ec0d67b432b90431b9666186c4a43290f5b14');
  const request=W.personalCheckRequest('AAMk<&"');
  const added='<t:FieldURI FieldURI="item:HasAttachments"/><t:FieldURI FieldURI="item:Attachments"/>';
  a.ok(request.includes(added+'</t:AdditionalProperties>'));
  const corrected=oldGet.replace('calendar:ReminderIsSet','item:ReminderIsSet')
    .replace('calendar:ReminderMinutesBeforeStart','item:ReminderMinutesBeforeStart');
  a.deepEqual(Buffer.from(request.replace(added,'')),Buffer.from(corrected));
});

test('GetItem: возвращает только метаданные файлов, не читая Content',()=>{
  const f=file('отчёт.txt','2',REPORT);
  f.children.push(Object.defineProperty(field('Content',''),'textContent',{get(){a.fail('Content не читается');}}));
  a.deepEqual(Array.from(parse(field('HasAttachments','true'),box(f,file('план.txt','0'))).attachments,x=>({...x})),[
    {name:'отчёт.txt',contentType:'text/plain',size:2,id:REPORT},{name:'план.txt',contentType:'text/plain',size:0}
  ]);
});
test('GetItem: отсутствие списка не равно пустому списку',()=>{
  a.equal(parse(field('HasAttachments','true')).attachments,undefined);
  a.deepEqual(Array.from(parse(box()).attachments),[]);
});
for(const [label,extra] of [
  ['два списка',[box(),box()]],['нечисловой размер',[box(file('a.txt','2x'))]],
  ['управляющий символ в имени',[box(file('отчёт\u0009.txt'))]]
])test(`GetItem: InvalidResponse — ${label}`,()=>a.throws(()=>parse(...extra),{code:'InvalidResponse'}));

for(const [label,extra,verified,reason] of [
  ['канонические имена в ином порядке',[readback()],true],
  ['расхождение имён',[box(file('план.txt','0'),file('другой.txt'))],false,'AttachmentNameMismatch'],
  ['расхождение числа',[box(file('отчёт.txt'))],false,'AttachmentCountMismatch'],
  ['пустой список',[box()],false,'AttachmentCountMismatch'],
  ['список не сообщён',[field('HasAttachments','true')],false,'AttachmentsNotReported'],
  ['нет Id у последнего файла',[readback(REPORT,'')],false,'AttachmentsNotReported'],
  ['повтор Id',[readback(REPORT,REPORT)],false,'AttachmentsNotReported']
])test(`Подтверждение после CreateItem: ${label}`,async()=>{
  const h=boot({extra}),result=await h.confirm(DRAFT);
  a.deepEqual({...result},{accepted:true,verified,duplicate:false,...(reason?{verificationReason:reason}:{})});
  a.deepEqual(h.calls.map(x=>x.op),[...readOps,...(verified?['GetAttachment','GetAttachment']:[])]);
  if(verified)for(const [i,id] of [REPORT,PLAN].entries())
    a.ok(h.calls[6+i].request.includes(`<m:AttachmentIds><t:AttachmentId Id="${id}"/></m:AttachmentIds>`));
  a.match(h.calls[4].request,/<t:Name>отчёт\.txt<\/t:Name>/);
  a.deepEqual(h.entries().map(({state,verified})=>({state,verified})),[{state:'sent',verified}]);
  a.deepEqual({...await h.confirm(DRAFT)},{accepted:true,verified,duplicate:true});
  a.equal(h.calls.filter(x=>x.op==='CreateItem').length,1);
  a.equal(h.calls.filter(x=>x.op==='GetItem').length,1);
});

async function sameSizeDifferentBytes(h){
  a.deepEqual({...await h.confirm(DRAFT)},{accepted:true,verified:false,duplicate:false,verificationReason:'AttachmentContentMismatch'});
  a.deepEqual(h.calls.map(({op})=>op),[...readOps,'GetAttachment']);
  a.deepEqual(h.entries().map(({state,verified})=>({state,verified})),[{state:'sent',verified:false}]);
  a.deepEqual(h.writes,[['pending'],['sent']]);
  a.deepEqual({...await h.confirm(DRAFT)},{accepted:true,verified:false,duplicate:true});
  a.equal(h.calls.filter(({op})=>op==='CreateItem').length,1);
}
const differentBytes=()=>boot({extra:[readback()],contents:{...content,[REPORT]:'/gA='}});
test('То же имя и размер, другие байты: запись принята, но не подтверждена',()=>sameSizeDifferentBytes(differentBytes()));
test('Негативный контроль: прежняя сверка метаданных пропускает подмену байтов',async()=>{
  const hashes=()=>['xpi/meeting-wire.js','xpi/meeting-controller.js','tests/meeting-personal-attachments-readback.test.cjs'].map(path=>hash(readFileSync(path)));
  const before=hashes();
  const h=differentBytes();
  h.ctl.verifyPersonalAttachments=(_ctx,item,draft)=>h.ctl.personalAttachmentIssue(item,draft);
  await a.rejects(sameSizeDifferentBytes(h),err=>err.code==='ERR_ASSERTION'&&err.actual?.verified===true);
  a.deepEqual(hashes(),before);
});

test('Суммарно больше 12 МиБ base64: подтверждения и GetAttachment нет',async()=>{
  const base64='AAAA'.repeat(12*1024*1024/4);
  const draft={...BASE,attachments:[{name:'big.bin',base64},{name:'small.bin',base64:'AA=='}]};
  const h=boot({extra:[box(file('big.bin',String(base64.length*3/4),REPORT),file('small.bin','1',PLAN))]});
  a.deepEqual({...await h.confirm(draft)},{accepted:true,verified:false,duplicate:false,verificationReason:'AttachmentContentMismatch'});
  a.deepEqual(h.calls.map(({op})=>op),readOps);
  a.deepEqual(h.writes,[['pending'],['sent']]);
});

test('GetItem сообщает больше 20 файлов: подтверждения и GetAttachment нет',async()=>{
  const h=boot({extra:[box(...Array.from({length:21},(_,i)=>file(`${i}.txt`,'0',String(i))))]});
  a.deepEqual({...await h.confirm(DRAFT)},{accepted:true,verified:false,duplicate:false,verificationReason:'AttachmentsNotReported'});
  a.deepEqual(h.calls.map(({op})=>op),readOps);
});

for(const [label,body] of [
  ['другой Id',[attachmentId(PLAN),field('Content',content[REPORT])]],
  ['другой RootItemId',[attachmentId(REPORT,{RootItemId:'other-item'}),field('Content',content[REPORT])]],
  ['нет Content',[attachmentId(REPORT)]],
  ['длина после декодирования отличается','/w==']
])test(`GetAttachment: ${label} не подтверждает запись`,async()=>{
  const h=boot({extra:[readback()],contents:{...content,[REPORT]:body}});
  a.deepEqual({...await h.confirm(DRAFT)},{accepted:true,verified:false,duplicate:false,verificationReason:'AttachmentContentMismatch'});
  a.deepEqual(h.calls.map(({op})=>op),[...readOps,'GetAttachment']);
});

test('TB163: GetAttachment проходит транспорт; создание, подтверждение и записи журнала отсутствуют',async()=>{
  const h=boot({extra:[readback()],restricted:true});
  await a.rejects(h.api.meetCall('previewPersonal',OWNER,DRAFT),{code:'BETA_READONLY'});
  await a.rejects(h.api.meetCall('confirm','token'),{code:'BETA_READONLY'});
  await a.rejects(h.api.call(h.b,null,'CreateItem',''),{code:'Unavailable'});
  const io=await h.ctl.io(OWNER);
  a.equal(await h.ctl.verifyPersonalAttachments(io,parse(readback()),W.personalDraft(DRAFT)),undefined);
  a.deepEqual(h.calls.map(({op})=>op),['GetAttachment','GetAttachment']);
  a.deepEqual(h.writes,[]);
  a.deepEqual(h.entries(),[]);
});

test('Без вложений: CreateItem прежний побайтно, результат по-прежнему verified',async()=>{
  const {cases}=JSON.parse(readFileSync('tests/golden/wire-golden.json','utf8'));
  const baseline=cases.find(x=>x.id==='meeting.personal.full');
  const [folder,draft,signature]=baseline.args;
  a.deepEqual(Buffer.from(W.personal(folder,draft,signature)),Buffer.from(baseline.xml));
  a.deepEqual(Buffer.from(W.personal(folder,{...draft,attachments:[]},signature)),Buffer.from(baseline.xml));
  const h=boot();
  a.deepEqual({...await h.confirm(BASE)},{accepted:true,verified:true,duplicate:false});
  a.equal(h.calls.filter(x=>x.op==='CreateItem').length,1);
  a.equal(h.calls.filter(x=>x.op==='GetAttachment').length,0);
});
