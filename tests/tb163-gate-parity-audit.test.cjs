'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash,randomUUID}=require('node:crypto');
const {Script,createContext}=require('node:vm');

const backend=['zones','core','recurrence','meeting-wire','planner-wire','roster-wire','organizer-wire',
  'meeting-controller','organizer-controller','occurrence-controller'].map(name=>{
  const filename=`xpi/${name}.js`;
  return new Script(readFileSync(filename,'utf8'),{filename});
});
const apiPath='xpi/api.js',source=readFileSync(apiPath,'utf8');
const gate="return Services.vc.compare(Services.appinfo.version,'163.0')>=0;";
const refusal={code:'BETA_READONLY',message:/^В Thunderbird 163 запись в Exchange отключена:/};
const writes=new Set(['CreateItem','UpdateItem','DeleteItem','SendItem','RespondToMeetingInvitation',
  'CreateAttachment','DeleteAttachment']);
const key='audit-calendar',url='https://exchange.example.invalid/EWS/Exchange.asmx',folder='audit-folder';
const owner='owner@example.invalid',guest='guest@example.invalid',added='added@example.invalid';
const master='audit-master',slot='audit-slot',invitation='audit-invitation',created='audit-created';
const single='audit-single',proposal='audit-proposal',inbox='audit-inbox',messageId='<proposal@example.invalid>';
const date='2030-07-01',start=`${date}T09:00:00.000Z`,end=`${date}T10:00:00.000Z`;
const change={start:`${date}T11:00:00.000Z`,end:`${date}T12:00:00.000Z`};
const subject='Синтетическая встреча',newSubject='Изменённая тема',audience='SendToAllAndSaveCopy';
const fields={subject,start,end,location:''};
const members={required:[guest],optional:[],resources:[]};
const roster={...members,required:[guest,added]};
const draft={...fields,...members,body:''};
const occurrence={scope:'occurrence',date,audience};
const attachment={name:'audit.txt',contentType:'text/plain',base64:'eA=='};
const unusedToken='00112233-4455-4677-8899-aabbccddee01';
class ExtensionError extends Error{}

function exchange(E){
  const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
    textContent:typeof content==='string'?content:'',children:Array.isArray(content)?content:[],
    getAttribute:name=>attrs[name]??null,getAttributeNS:()=>null});
  const T=node(E.t),M=node(E.m),S=node(E.soap);
  const envelope=(op,...payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',payload)])])});
  const ok=(name,...payload)=>M(name,[M('ResponseCode','NoError'),...payload],{ResponseClass:'Success'});
  const reply=(op,...payload)=>envelope(op,M('ResponseMessages',[ok(op+'ResponseMessage',...payload)]));
  const box=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
  const file=content=>T('FileAttachment',[T('AttachmentId',[],{Id:'audit-file'}),T('Name',attachment.name),
    T('ContentType',attachment.contentType),T('Size','1'),...(content?[T('Content',attachment.base64)]:[])]);
  const items=item=>M('Items',[item]);
  const state={masterKey:'m1',slotKey:'o1',subject,att:[guest],start,end,cancelled:false,accepted:false,file:true};
  function item(id){
    const isMaster=id===master,isSlot=id===slot,isInvitation=id===invitation;
    const fields={Subject:isMaster?state.subject:subject,Start:isSlot?state.start:start,End:isSlot?state.end:end,
      UID:isMaster||isSlot?'audit-series-uid':`${id}-uid`,CalendarItemType:isMaster?'RecurringMaster':isSlot?'Occurrence':'Single',
      IsRecurring:String(isMaster||isSlot),IsMeeting:'true',IsAllDayEvent:'false',MeetingRequestWasSent:'true',
      IsCancelled:String((isSlot&&state.cancelled)||(id===single&&!!state.singleCancelled)),
      MyResponseType:isInvitation?(state.accepted?'Accept':'NoResponseReceived'):'Organizer'};
    const series=isMaster?[T('Recurrence',[T('DailyRecurrence',[T('Interval','1')]),
      T('NoEndRecurrence',[T('StartDate',date)])])]:isSlot?[T('SeriesId',[],{Id:master}),T('RecurrenceId',start)]:[];
    const files=id===created&&state.file?[T('HasAttachments','true'),T('Attachments',[file(false)])]:[];
    return T('CalendarItem',[T('ItemId',[],{Id:id,ChangeKey:isMaster?state.masterKey:isSlot?state.slotKey:'v1'}),
      T('ParentFolderId',[],{Id:folder}),...Object.entries(fields).map(([field,value])=>T(field,value)),...series,...files,
      T('StartTimeZone',[],{Id:'UTC'}),T('Organizer',[box(isInvitation?guest:owner)]),
      T('RequiredAttendees',(isMaster?state.att:[isInvitation?owner:guest]).map(email=>T('Attendee',[box(email)]))),
      T('EffectiveRights',[T('Modify','true'),T('Delete','true')]),
      T('ResponseObjects',[T(isInvitation?'AcceptItem':'CancelCalendarItem')])]);
  }
  return function respond(op,xml){
    assert.match(xml,new RegExp(`<m:${op==='GetUserAvailability'?op+'Request':op}[\\s>]`));
    const slotRef=/<t:OccurrenceItemId RecurringMasterId="audit-master" ChangeKey="m1" InstanceIndex="1"\/>/;
    const field=name=>new RegExp(`<t:${name}>([^<]+)</t:${name}>`).exec(xml)?.[1];
    if(op==='GetFolder'){
      const isInbox=xml.includes('<t:DistinguishedFolderId Id="inbox">');
      return reply(op,M('Folders',[T(isInbox?'Folder':'CalendarFolder',[T('FolderId',[],{Id:isInbox?inbox:folder})])]));
    }
    if(op==='GetUserAvailability'){
      const free=()=>M('FreeBusyResponse',[ok('ResponseMessage'),M('FreeBusyView',[
        T('FreeBusyViewType','MergedOnly'),T('MergedFreeBusy','0'.repeat(96))])]);
      return envelope(op,M('FreeBusyResponseArray',[free(),free()]));
    }
    if(op==='FindItem'){
      assert.match(xml,/<t:FolderId Id="audit-inbox"\/>/);
      return reply(op,M('RootFolder',[T('Items',[T('MeetingResponse',[T('ItemId',[],{Id:proposal,ChangeKey:'v1'})])])],
        {IncludesLastItemInRange:'true',TotalItemsInView:'1'}));
    }
    if(op==='GetItem'){
      const id=slotRef.test(xml)?slot:/<m:ItemIds><t:ItemId Id="([^"]+)"/.exec(xml)?.[1];
      if(id===proposal)return reply(op,items(T('MeetingResponse',[
        T('ItemId',[],{Id:proposal,ChangeKey:'v1'}),T('ParentFolderId',[],{Id:inbox}),T('InternetMessageId',messageId),
        T('AssociatedCalendarItemId',[],{Id:single,ChangeKey:'v1'}),T('ProposedStart',change.start),T('ProposedEnd',change.end),
        T('ResponseType','Tentative'),T('From',[box(guest)])])));
      assert.ok([master,slot,single,invitation,created].includes(id),`Неизвестный ItemId: ${id}`);
      return reply(op,items(item(id)));
    }
    if(op==='CreateItem'){
      if(xml.includes('<t:AcceptItem>')){
        assert.match(xml,/<t:ReferenceItemId Id="audit-invitation" ChangeKey="v1"\/>/);
        state.accepted=true;
        return reply(op);
      }
      if(xml.includes('<t:CancelCalendarItem>')){
        assert.match(xml,/<t:ReferenceItemId Id="audit-single" ChangeKey="v1"\/>/);
        state.singleCancelled=true;
        return reply(op);
      }
      assert.equal(field('Subject'),subject);
      state.file=xml.includes('<t:Attachments>');
      return reply(op,items(item(created)));
    }
    if(op==='UpdateItem'){
      if(slotRef.test(xml)){
        state.start=field('Start');state.end=field('End');state.slotKey='o2';
        return reply(op,items(item(slot)));
      }
      if(/<t:ItemId Id="audit-single" ChangeKey="v1"\/>/.test(xml))return reply(op,items(item(single)));
      assert.match(xml,/<t:ItemId Id="audit-master" ChangeKey="m1"\/>/);
      if(field('Subject'))state.subject=field('Subject');
      if(xml.includes(`<t:EmailAddress>${added}</t:EmailAddress>`))state.att.push(added);
      state.masterKey='m2';
      return reply(op,items(item(master)),M('ConflictResults',[T('Count','0')]));
    }
    if(op==='DeleteItem'){
      assert.match(xml,slotRef);
      state.cancelled=true;state.slotKey='o2';
      return reply(op,items(item(slot)));
    }
    if(op==='GetAttachment'){
      assert.match(xml,/<t:AttachmentId Id="audit-file"\/>/);
      assert.equal(state.file,true);
      return reply(op,M('Attachments',[file(true)]));
    }
    assert.fail(`Нет синтетического ответа для ${op}`);
  };
}

function boot(version,apiSource=source){
  const appinfo={version},requests=[],posts=[],responses=new Map(),fixtureErrors=[];
  let responseNumber=0;
  const window={AbortController,TextDecoder,fetch:async(target,{headers,body})=>{
    const action=headers.SOAPAction;
    const op=action?.slice(E.m.length+2,-1);
    posts.push({op,body});
    try{
      assert.equal(target,url);
      assert.equal(action,`"${E.m}/${op}"`);
      const token=String(++responseNumber);
      responses.set(token,respond(op,body));
      let sent=false;
      return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
        if(sent)return {done:true};
        sent=true;return {done:false,value:new TextEncoder().encode(token)};
      }})}};
    }catch(error){fixtureErrors.push(error);throw error;}
  }};
  const clock=class extends Date{static now(){return Date.parse(`${date}T00:00:00Z`);}};
  const env=createContext({Date:clock,ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},setTimeout,clearTimeout})},
    Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
      wm:{getMostRecentWindow:()=>window},console:{logStringMessage(){}}}});
  for(const script of backend)script.runInContext(env);
  new Script(apiSource,{filename:apiPath}).runInContext(env);
  const {Ews:E,OccurrenceController,ewsReader:API}=env,respond=exchange(E);
  const binding={key,email:owner,url,ready:true,gen:1,hash:'audit-mailbox',c:{getProperty:()=>false},rows:[
    {id:slot,itemType:'Occurrence',a:start,organizer:{address:owner},guests:[{address:guest}]},
    {id:single,itemType:'Single',a:start,organizer:{address:owner},guests:[{address:guest}]},
    {id:invitation,itemType:'Single',a:start},{id:created,itemType:'Single',a:start}
  ]};
  const api=Object.assign(new API(),{E,closed:false,initPromise:Promise.resolve(),bindings:new Map([[key,binding]])});
  const call=api.call.bind(api);
  // Фиксируем попытку до транспортного allowlist и фактическую отправку после него.
  api.call=(b,auth,op,body)=>{requests.push({op,body});return call(b,auth,op,body);};
  let journal={},journalWrites=0;
  const ctl=api.meet=new OccurrenceController({binding:k=>api.bindings.get(k),offline:()=>false,
    ownerStillMatches:()=>true,forAccount:k=>k==='audit-account'?binding:null,
    credentials:async()=>null,hash:s=>createHash('sha256').update(s).digest('hex'),
    uuid:randomUUID,refresh(){},readJournal:async()=>structuredClone(journal),
    saveJournal:async(_b,entries)=>{journalWrites++;journal=structuredClone(entries);},
    parser:()=>({parseFromString(token,mime){assert.equal(mime,'application/xml');return responses.get(token);}}),
    call:(...args)=>api.call(...args)});
  return {reader:api.getAPI({}).ewsReader,ctl,appinfo,requests,posts,fixtureErrors,
    resetTrace(){requests.length=posts.length=0;},journalWrites:()=>journalWrites};
}

const ops=log=>log.map(({op})=>op);
const writeOps=log=>ops(log.filter(({op})=>writes.has(op)));
function assertReadTrace(h,expected){
  assert.deepEqual(writeOps(h.requests),[],'Попытки записи до транспортного барьера');
  assert.deepEqual(writeOps(h.posts),[],'Запросы записи после транспортного барьера');
  assert.deepEqual(ops(h.requests),expected,'Бюджет чтения до транспортного барьера');
  assert.deepEqual(ops(h.posts),expected,'Бюджет чтения после транспортного барьера');
}

const cases=[
  {name:'создание одиночной встречи',entry:'meetCreate',args:()=>[key,draft],op:'CreateItem',xml:/<t:CalendarItem>/},
  {name:'ответ на приглашение',entry:'meetReply',args:()=>[key,{kind:'calendar',id:invitation},'accept'],
    op:'CreateItem',xml:/<t:AcceptItem>/},
  {name:'правка экземпляра серии',entry:'occPreview',args:()=>[key,slot,{...occurrence,change}],
    op:'UpdateItem',xml:/<t:OccurrenceItemId .*InstanceIndex="1"/},
  {name:'отмена экземпляра серии',entry:'occCancelPreview',args:()=>[key,slot,occurrence],
    op:'DeleteItem',xml:/<t:OccurrenceItemId .*InstanceIndex="1"/},
  {name:'правка серии',entry:'orgMasterPreview',inspect:slot,args:c=>[key,c.id,c.stamp,{subject:newSubject,audience}],
    confirm:'orgMasterConfirm',op:'UpdateItem',xml:/<t:Subject>Изменённая тема<\/t:Subject>/},
  {name:'отмена серии',entry:'occCancelPreview',args:()=>[key,master,{date,audience,scope:'series'}],
    unsupported:/SeriesScopeUnsupported/,reads:[]},
  {name:'отмена серии через общий вход',entry:'orgPreview',inspect:slot,
    args:c=>[key,slot,c.stamp,'cancel',{reason:''}],unsupported:/Это серия или отдельное вхождение серии/,
    reads:['GetFolder','GetFolder','GetItem']},
  {name:'изменение состава участников серии',entry:'orgMasterRosterPreview',inspect:slot,
    args:c=>[key,c.id,c.stamp,{members:roster,notifyAll:true}],
    confirm:'orgMasterConfirm',op:'UpdateItem',xml:/<t:EmailAddress>added@example\.invalid<\/t:EmailAddress>/},
  {name:'создание встречи с вложением',entry:'meetCreate',args:()=>[key,{...draft,attachments:[attachment]}],
    op:'CreateItem',xml:/<t:Attachments><t:FileAttachment>.*<t:Content>eA==<\/t:Content>/},
  {name:'изменение состава одиночной встречи',entry:'orgPreview',inspect:single,
    args:c=>[key,c.id,c.stamp,'change',{...fields,members:roster,notifyAll:true}],
    op:'UpdateItem',xml:/<t:EmailAddress>added@example\.invalid<\/t:EmailAddress>/},
  {name:'правка одиночной встречи',entry:'orgPreview',inspect:single,
    args:c=>[key,c.id,c.stamp,'change',{...fields,subject:newSubject}],
    op:'UpdateItem',xml:/<t:Subject>Изменённая тема<\/t:Subject>/},
  {name:'отмена одиночной встречи',entry:'orgPreview',inspect:single,
    args:c=>[key,c.id,c.stamp,'cancel',{reason:''}],op:'CreateItem',xml:/<t:CancelCalendarItem>/},
  {name:'плановая встреча',entry:'plannedCreate',args:()=>[key,draft,{
    spec:{...members,start,end,duration:60,includeOptional:false},optionalConflicts:[],
  }],op:'CreateItem',xml:/<t:CalendarItem>/},
  {name:'личное событие с вложением',entry:'personalCreate',args:()=>[key,{...fields,attachments:[attachment]}],
    op:'CreateItem',xml:/SendMeetingInvitations="SendToNone".*<t:Attachments>/},
  {name:'принятие предложения нового времени',entry:'orgProposalPreview',args:()=>[key,messageId],
    op:'UpdateItem',xml:/<t:Start>2030-07-01T11:00:00\.000Z<\/t:Start>/},
  {name:'принятие предложения нового времени из письма',entry:'meetProposalMail',args:()=>['audit-account',messageId],
    tokenFrom:result=>result.view.token,op:'UpdateItem',xml:/<t:Start>2030-07-01T11:00:00\.000Z<\/t:Start>/},
];

async function inputs(h,route){
  if(!route.inspect)return route.args();
  const card=await h.reader.orgInspect(key,route.inspect);
  const series=route.inspect===slot;
  assert.equal(card.id,series?master:single);
  assert.match(card.stamp,/^[a-f0-9]{64}$/);
  assertReadTrace(h,['GetFolder','GetFolder','GetItem',...(series?['GetItem','GetItem','GetItem']:[])]);
  h.resetTrace();
  return route.args(card);
}

const tokenOf=(route,result)=>route.tokenFrom?route.tokenFrom(result):result.token;

async function blocked(h,phase,action,previews){
  const before=h.journalWrites();
  // Даже при неожиданном успехе проверяем обе границы транспорта, а не только результат API.
  const error=await Promise.resolve().then(action).then(()=>null,error=>error);
  assertReadTrace(h,[]);
  assert.equal(h.ctl.previews.size,previews,'Отказ должен предшествовать выдаче или потреблению токена');
  assert.equal(h.journalWrites(),before,'Отказ должен предшествовать записи журнала');
  assert.ok(error instanceof ExtensionError,`${phase}: нет публичного отказа`);
  assert.equal(error.code,refusal.code,`${phase}: ожидается отказ режима только чтения`);
  assert.match(error.message,refusal.message,`${phase}: нет видимого предупреждения`);
}

for(const version of ['163.0','164.0']){
  test(`TB${version}: публичные пути записи`,async t=>{
    for(const route of cases)await t.test(`${route.name} (${route.entry})`,async()=>{
      const h=boot(version),args=await inputs(h,route),confirm=route.confirm??'meetConfirm';
      await blocked(h,route.entry,()=>h.reader[route.entry](...args),0);
      // Проверяем подтверждение отдельно, с настоящим живым токеном из той же VM.
      // Для неподдерживаемой отмены серии токена не существует; проверяем вход подтверждения с валидным UUID.
      let token=unusedToken;
      if(!route.unsupported){
        h.appinfo.version='140.0';
        try{token=tokenOf(route,await h.reader[route.entry](...args));}
        finally{h.appinfo.version=version;}
        assert.ok(h.ctl.previews.has(token),'Не получен живой токен для проверки подтверждения');
        assert.deepEqual(writeOps(h.requests),[],'Стабильный предпросмотр не пишет в EWS');
        h.resetTrace();
      }
      await blocked(h,confirm,()=>h.reader[confirm](token),route.unsupported?0:1);
    });
    await t.test('чтение вложения (meetAttachment) сохраняется',async()=>{
      const h=boot(version);
      const file=await h.reader.meetAttachment(key,created,'audit-file');
      assert.equal(file.base64,attachment.base64);
      assertReadTrace(h,['GetItem','GetFolder','GetFolder','GetAttachment']);
    });
  });
}

test('Негативный контроль TB163: флаг выключен только в копии VM',async t=>{
  assert.equal(source.split(gate).length-1,1,'Якорь снятия ограничения должен встретиться ровно один раз в xpi/api.js');
  const mutant=source.replace(gate,'return false;');
  for(const route of cases)await t.test(route.name,async sub=>{
    const h=boot('163.0',mutant),args=await inputs(h,route);
    const preview=()=>h.reader[route.entry](...args);
    if(route.unsupported){
      await assert.rejects(async()=>preview(),{message:route.unsupported});
      assertReadTrace(h,route.reads);
      assert.equal(h.ctl.previews.size,0);
      sub.diagnostic('Отмена всей серии не поддерживается даже без флага; запись такой операции не ожидается.');
      return;
    }
    const token=tokenOf(route,await preview());
    assert.ok(h.ctl.previews.has(token));
    assert.deepEqual(writeOps(h.requests),[],'Предпросмотр без флага ещё не пишет');
    assert.deepEqual(writeOps(h.posts),[],'Предпросмотр без флага ещё не отправляет запись');
    const result=await h.reader[route.confirm??'meetConfirm'](token).catch(error=>{
      throw h.fixtureErrors[0]??error;
    });
    assert.deepEqual(h.fixtureErrors,[]);
    assert.equal(result.accepted,true,'Контроль должен получить ACK записи через публичный API');
    assert.equal(result.duplicate,false);
    assert.deepEqual(writeOps(h.requests),[route.op]);
    assert.deepEqual(writeOps(h.posts),[route.op]);
    assert.match(h.posts.find(({op})=>op===route.op).body,route.xml);
  });
});
