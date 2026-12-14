'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const scripts=['zones','core','meeting-wire','planner-wire','meeting-controller','api'].map(name=>{
  const filename=`xpi/${name}.js`;
  return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
const owner='owner@example.invalid',guest='guest@example.invalid',key='test-mailbox';
const subject='Повестка',start='2030-07-15T09:00:00.000Z',end='2030-07-15T10:00:00.000Z';
const fields={subject,start,end,body:'Обсуждение',location:'Кабинет'};
const meeting={...fields,required:[guest],optional:[],resources:[]};
const guard={spec:{start,end,duration:60,includeOptional:false,required:[guest],optional:[],resources:[]},optionalConflicts:[]};
const accepted={accepted:true,verified:true,duplicate:false};
const copy=value=>structuredClone(value);
const file=(name,contentType,bytes)=>({name,contentType,base64:Buffer.from(bytes).toString('base64')});

// Синтетические SOAP-ответы на границе Gecko DOMParser; код разбора, предпросмотра и записи настоящий.
function setup({createReply='CreateItem'}={}){
  class Clock extends Date {static now(){return Date.parse('2030-07-01T00:00:00.000Z');}}
  const ctx=vm.createContext({Date:Clock,Intl,URL,
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
      ExtensionUtils:{ExtensionError:class extends Error{}}})},
    Services:{appinfo:{version:'140.15.0'},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},console:{logStringMessage(){}}}});
  for(const script of scripts)script.runInContext(ctx);
  const {Ews:{soap,m,t},MeetingController,ewsReader}=ctx;
  const node=(namespaceURI,localName,value=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
  const M=(...args)=>node(m,...args),T=(...args)=>node(t,...args);
  const envelope=response=>({documentElement:node(soap,'Envelope',[node(soap,'Body',[response])])});
  const success=(tag,...children)=>M(tag,[M('ResponseCode','NoError'),...children],{ResponseClass:'Success'});
  const reply=(op,payload)=>envelope(M(op+'Response',[M('ResponseMessages',[success(op+'ResponseMessage',payload)])]));
  const folderId='cal-1',itemId=()=>T('ItemId',[],{Id:'item-1',ChangeKey:'ck-1'});
  const mailbox=email=>T('Mailbox',[T('EmailAddress',email)]);
  const freeBusy=slots=>M('FreeBusyResponse',[success('ResponseMessage'),
    M('FreeBusyView',[T('FreeBusyViewType','MergedOnly'),T('MergedFreeBusy',slots)])]);
  const free='0'.repeat(96),busy='2'.repeat(96);
  const availability=slots=>envelope(M('GetUserAvailabilityResponse',[
    M('FreeBusyResponseArray',[freeBusy(free),freeBusy(slots)])]));
  const documents={
    GetFolder:reply('GetFolder',M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folderId})])])),
    // ACK CreateItem не обязан возвращать Attachments: для созданного события достаточно ItemId.
    CreateItem:reply('CreateItem',M('Items',[T('CalendarItem',[itemId()])])),
    CreateItemWithAttachments:reply('CreateItem',M('Items',[T('CalendarItem',[itemId(),
      T('Attachments',[T('FileAttachment',[T('AttachmentId',[],{Id:'attachment-1',RootItemId:'item-1'})])])
    ])])),
    GetItem:reply('GetItem',M('Items',[T('CalendarItem',[
      itemId(),T('ParentFolderId',[],{Id:folderId}),T('Subject',subject),T('Start',start),T('End',end),
      T('IsMeeting','true'),T('Organizer',[mailbox(owner)]),T('RequiredAttendees',[T('Attendee',[mailbox(guest)])])
    ])])),
    free:availability(free),busy:availability(busy)
  };
  const requests=[],state={busy:false};
  let journal={},serial=0;
  const b={key,email:owner,ready:true,gen:1,c:{getProperty:()=>null}};
  const ctl=new MeetingController({binding:k=>k===key?b:undefined,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>({parseFromString(response,type){
      assert.equal(type,'application/xml');
      assert.equal(Object.hasOwn(documents,response),true);
      return documents[response];
    }}),hash:value=>createHash('sha256').update(value).digest('hex'),uuid:()=>`preview-${++serial}`,
    readJournal:async()=>copy(journal),saveJournal:async(_,next)=>{journal=copy(next);},refresh() {},
    async call(binding,auth,op,xml){
      assert.equal(binding,b);
      requests.push({op,xml});
      if(op==='GetUserAvailability')return state.busy?'busy':'free';
      return op==='CreateItem'?createReply:op;
    }});
  const api=Object.assign(Object.create(ewsReader.prototype),{meet:ctl,ensure:async()=>{}});
  return {ctl,state,requests,reader:api.getAPI({}).ewsReader,
    ops:()=>requests.map(r=>r.op),writes:()=>requests.filter(r=>r.op==='CreateItem').map(r=>r.xml)};
}

function assertAttachments(h,audience,expected){
  const writes=h.writes();
  assert.equal(writes.length,1);
  const [xml]=writes;
  assert.deepEqual(xml.match(/<m:CreateItem\b[^>]*>/g),[`<m:CreateItem SendMeetingInvitations="${audience}">`]);
  assert.deepEqual(xml.match(/<t:Attachments\b(?:[^>]*\/>|[^>]*>[\s\S]*?<\/t:Attachments>)/g)??[],
    expected.length?[`<t:Attachments>${expected.join('')}</t:Attachments>`]:[]);
}

const first=file('z <&".bin','application/octet-stream',[251,255,255,0,10]);
const firstXml='<t:FileAttachment><t:Name>z &lt;&amp;&quot;.bin</t:Name><t:ContentType>application/octet-stream</t:ContentType><t:Content>+///AAo=</t:Content></t:FileAttachment>';
const firstSummary={count:1,names:['z <&".bin'],bytes:5};
const invite='SendToAllAndSaveCopy';

test('одно вложение: точное XML-имя, MIME и base64; размер только в сводке',async()=>{
  const h=setup({createReply:'CreateItemWithAttachments'});
  const preview=await h.reader.meetCreate(key,{...meeting,attachments:[first]});
  assert.deepEqual(copy(preview.attachments),firstSummary);
  assert.deepEqual(h.ops(),['GetFolder','GetFolder']);
  assert.deepEqual(copy(await h.ctl.confirm(preview.token)),accepted);
  assertAttachments(h,invite,[firstXml]);
});

test('два вложения сохраняют порядок выбора и не смешивают имена и содержимое',async()=>{
  const h=setup(),second=file('a.txt','text/plain',[0,65,66,67]);
  const preview=await h.ctl.previewCreate(key,{...meeting,attachments:[first,second]});
  assert.deepEqual(copy(preview.attachments),{count:2,names:[first.name,'a.txt'],bytes:9});
  assert.deepEqual(copy(await h.ctl.confirm(preview.token)),accepted);
  assertAttachments(h,invite,[firstXml,
    '<t:FileAttachment><t:Name>a.txt</t:Name><t:ContentType>text/plain</t:ContentType><t:Content>AEFCQw==</t:Content></t:FileAttachment>']);
});

test('личное событие: пустой файл, не-ASCII имя и MIME по умолчанию',async()=>{
  const h=setup(),preview=await h.reader.personalCreate(key,{...fields,attachments:[{name:'отчёт 📎.txt',base64:''}]});
  assert.deepEqual(copy(preview.attachments),{count:1,names:['отчёт 📎.txt'],bytes:0});
  assert.deepEqual(copy(await h.ctl.confirm(preview.token)),{
    accepted:true,verified:false,duplicate:false,verificationReason:'AttachmentsNotReported'
  });
  assertAttachments(h,'SendToNone',[
    '<t:FileAttachment><t:Name>отчёт 📎.txt</t:Name><t:ContentType>application/octet-stream</t:ContentType><t:Content></t:Content></t:FileAttachment>']);
});

test('trim удаляет только крайние пробелы имени, внутренние сохраняются',async()=>{
  const h=setup(),file={...first,name:'  два  слова.bin  '};
  const preview=await h.ctl.previewCreate(key,{...meeting,attachments:[file]});
  assert.deepEqual(copy(preview.attachments),{count:1,names:['два  слова.bin'],bytes:5});
  assert.deepEqual(copy(await h.ctl.confirm(preview.token)),accepted);
  assertAttachments(h,invite,[
    '<t:FileAttachment><t:Name>два  слова.bin</t:Name><t:ContentType>application/octet-stream</t:ContentType><t:Content>+///AAo=</t:Content></t:FileAttachment>']);
});

test('повторный предпросмотр того же черновика не меняет и не дублирует вложение',async()=>{
  const h=setup(),draft={...meeting,attachments:[first]},original=copy(draft);
  const one=await h.ctl.previewCreate(key,draft),two=await h.ctl.previewCreate(key,draft);
  assert.deepEqual(copy(one.attachments),firstSummary);
  assert.deepEqual(copy(two.attachments),firstSummary);
  assert.deepEqual(draft,original);
  assert.deepEqual(h.writes(),[]);
  assert.deepEqual(copy(await h.ctl.confirm(two.token)),accepted);
  assertAttachments(h,invite,[firstXml]);
});

test('SlotChanged расходует подтверждение; после удаления файла новый CreateItem без вложений',async()=>{
  const h=setup(),draft={...meeting,attachments:[first]};
  const preview=await h.ctl.previewPlanned(key,draft,guard);
  assert.deepEqual(copy(preview.attachments),firstSummary);
  h.state.busy=true;
  await assert.rejects(h.ctl.confirm(preview.token),{code:'SlotChanged',message:'SlotChanged'});
  assert.deepEqual(h.ops(),['GetFolder','GetFolder','GetUserAvailability','GetFolder','GetFolder','GetUserAvailability']);
  await assert.rejects(h.ctl.confirm(preview.token),{code:'PreviewExpired'});

  delete draft.attachments;
  h.state.busy=false;
  const retry=await h.ctl.previewPlanned(key,draft,guard);
  assert.equal(retry.attachments,null);
  assert.deepEqual(copy(await h.ctl.confirm(retry.token)),accepted);
  assertAttachments(h,invite,[]);
});

const mib=1024*1024;
const fullFile='A'.repeat(4*Math.ceil(50*mib/3)-1)+'=';
for(const [limit,files,message,code] of [
  ['20 файлов',()=>Array.from({length:21},(_,i)=>({name:`${i}.bin`,base64:''})),'Можно приложить не более 20 файлов.','AttachmentCountLimit'],
  ['50 МиБ на файл',()=>[{name:'big.bin',base64:'A'.repeat(4*Math.ceil((50*mib+1)/3))}],'Размер одного вложения не должен превышать 50 МиБ.','AttachmentFileSizeLimit'],
  ['100 МиБ суммарно',()=>[{name:'first.bin',base64:fullFile},{name:'second.bin',base64:fullFile},{name:'extra.bin',base64:'AA=='}],'Общий размер вложений не должен превышать 100 МиБ.','AttachmentTotalSizeLimit']
])test(`превышение лимита (${limit}): InvalidDraft на контроллере, точная причина в API и ни одного запроса EWS`,async()=>{
  const h=setup(),draft={...meeting,attachments:files()};
  await assert.rejects(h.ctl.previewCreate(key,draft),{code:'InvalidDraft',message:'InvalidDraft'});
  // С grid165 API различает причины лимита и не выдаёт ошибку темы/текста.
  await assert.rejects(h.reader.meetCreate(key,draft),{message,code});
  assert.deepEqual(h.requests,[]);
  assert.equal(h.ctl.previews.size,0);
});
