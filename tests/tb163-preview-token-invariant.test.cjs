'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {createContext,runInContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const helpers=['zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller']
  .map(name=>readFileSync(`xpi/${name}.js`,'utf8')).join('\n;\n');
const key='binding',account='account',owner='owner@example.invalid',guest='guest@example.invalid';
const endpoint='https://ews.example.invalid/EWS/Exchange.asmx';
const folder='calendar',inbox='inbox-folder',single='item',master='master',occ='occurrence';
const invitation='invite',proposal='proposal',messageId='<proposal@example.invalid>';
const date='2030-07-01',audience='SendToNone',subject='Синтетическая встреча',location='Зал';
const slot=(start,end)=>({start:`${date}T${start}:00.000Z`,end:`${date}T${end}:00.000Z`});
const times=slot('09:00','09:30'),change=slot('10:00','10:30');
const personal={subject,...times,location,body:''},draft={...personal,required:[guest],optional:[]};
const plan={optionalConflicts:[],spec:{...times,required:[guest],optional:[],resources:[],duration:30,includeOptional:false}};
const masterEdit={subject:'Новая тема',audience};
const warning=/^В Thunderbird 163 запись в Exchange отключена:/;
const hash=value=>createHash('sha256').update(value).digest('hex');
class ExtensionError extends Error{}

// Подменены XML-байты и DOMParser, но не построение SOAP и не разбор ответов EWS.
function documents(E){
  const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
    getAttribute:name=>attrs[name]??null});
  const M=node(E.m),T=node(E.t),S=node(E.soap),success={ResponseClass:'Success'};
  const ok=()=>M('ResponseCode','NoError');
  const envelope=(op,children)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',children)])])});
  const reply=(op,payload)=>envelope(op,[M('ResponseMessages',[M(op+'ResponseMessage',[ok(),payload],success)])]);
  const id=value=>T('ItemId',[],{Id:value,ChangeKey:`ck-${value}`});
  const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
  const item=(value,type,extra=[])=>{
    const received=value===invitation;
    return T('CalendarItem',[
      id(value),T('ParentFolderId',[],{Id:folder}),T('UID',value===occ?master:value),
      T('Subject',subject),T('Location',location),T('Start',times.start),T('End',times.end),
      T('CalendarItemType',type),T('IsRecurring',String(type!=='Single')),T('IsAllDayEvent','false'),
      T('IsMeeting','true'),T('IsCancelled','false'),T('MeetingRequestWasSent','true'),
      T('MyResponseType',received?'NeedsAction':'Organizer'),T('Organizer',[mailbox(received?guest:owner)]),
      T('RequiredAttendees',[T('Attendee',[mailbox(received?owner:guest)])]),
      T('EffectiveRights',[T('Modify','true'),T('Delete','true')]),
      ...(received?[T('ResponseObjects',[T('AcceptItem')])]:[]),...extra
    ]);
  };
  const folderReply=(kind,value)=>reply('GetFolder',M('Folders',[T(kind,[T('FolderId',[],{Id:value})])]));
  const detail=value=>reply('GetItem',M('Items',[value]));
  const free=()=>M('FreeBusyResponse',[M('ResponseMessage',[ok()],success),M('FreeBusyView',[
    T('FreeBusyViewType','MergedOnly'),T('MergedFreeBusy','0'.repeat(96))
  ])]);
  return {
    calendar:folderReply('CalendarFolder',folder),inbox:folderReply('Folder',inbox),
    [single]:detail(item(single,'Single')),
    [invitation]:detail(item(invitation,'Single')),
    [master]:detail(item(master,'RecurringMaster',[T('StartTimeZone',[],{Id:'UTC'}),T('Recurrence',[
      T('DailyRecurrence',[T('Interval','1')]),T('NoEndRecurrence',[T('StartDate',date)])
    ])])),
    [occ]:detail(item(occ,'Occurrence',[T('SeriesId',[],{Id:master}),T('RecurrenceId',times.start)])),
    [proposal]:detail(T('MeetingResponse',[
      id(proposal),T('ParentFolderId',[],{Id:inbox}),T('InternetMessageId',messageId),
      T('AssociatedCalendarItemId',[],{Id:single}),T('From',[mailbox(guest)]),T('ResponseType','Tentative'),
      T('ProposedStart',change.start),T('ProposedEnd',change.end)
    ])),
    FindItem:reply('FindItem',M('RootFolder',[T('Items',[T('MeetingResponse',[id(proposal)])])],
      {IncludesLastItemInRange:'true',TotalItemsInView:'1'})),
    GetUserAvailability:envelope('GetUserAvailability',[M('FreeBusyResponseArray',[free(),free()])])
  };
}

function setup({version='163.0',apiSource=source}={}){
  const soap=[],fetches=[],journalWrites=[];
  let ensures=0,credentials=0,journalReads=0,tokens=0;
  const b={key,email:owner,hash:hash(owner),url:endpoint,ready:true,gen:1,c:{getProperty:()=>null},
    rows:[single,invitation].map(id=>({id,a:times.start,organizer:{address:id===single?owner:guest},
      guests:[{address:id===single?guest:owner}]}))};
  const w={AbortController,TextDecoder,fetch:async(url,{method,headers,body})=>{
    const tag=/<s:Body><m:(\w+)\b/.exec(body)?.[1];
    const op=tag==='GetUserAvailabilityRequest'?'GetUserAvailability':tag;
    fetches.push([method,headers.SOAPAction]);
    assert.equal(url,endpoint);
    assert.equal(headers.SOAPAction,action(op));
    let response=op;
    if(op==='GetFolder')response=body.includes('DistinguishedFolderId Id="inbox"')?'inbox':'calendar';
    if(op==='GetItem'){
      response=/<m:ItemIds><t:ItemId Id="([^"]+)"\/>/.exec(body)?.[1];
      if(!response&&body.includes(`<t:OccurrenceItemId RecurringMasterId="${master}" ChangeKey="ck-${master}" InstanceIndex="1"/>`))response=occ;
    }
    assert.ok(Object.hasOwn(replies,response),`Неожиданный SOAP: ${op} / ${response}`);
    let sent=false;
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
      if(sent)return {done:true};
      sent=true;return {done:false,value:Buffer.from(response,'utf8')};
    }})}};
  }};
  const clock=class extends Date{static now(){return Date.parse('2030-06-30T00:00:00Z');}};
  const env=createContext({Date:clock,ChromeUtils:{importESModule:()=>({
    ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},setTimeout,clearTimeout
  })},Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    console:{logStringMessage(){}},wm:{getMostRecentWindow:()=>w}}});
  runInContext(apiSource.replace('/* @ews:static-helpers */',()=>helpers),env,{filename:'xpi/api.js'});
  const {Ews:E,OccurrenceController}=runInContext('makeEwsRuntime()',env);
  const replies=documents(E),action=op=>`"${E.m}/${op}"`;
  const parser=()=>({parseFromString:response=>replies[response]});
  const api=Object.assign(new env.ewsReader(),{E,closed:false,ensure:async()=>{ensures++;}});
  const ctl=api.meet=new OccurrenceController({binding:k=>k===key?b:null,forAccount:a=>a===account?b:null,
    offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>{credentials++;return null;},
    hash,uuid:()=>`token-${++tokens}`,parser,
    call:(binding,auth,op,body)=>{soap.push(op);return api.call(binding,auth,op,body);},
    readJournal:async()=>{journalReads++;return {};},saveJournal:async(_b,entries)=>{journalWrites.push(entries);}});
  return {ctl,b,reader:api.getAPI({}).ewsReader,soap,fetches,journalWrites,
    effects:()=>({ensures,credentials,journalReads,tokens}),asFetch:ops=>ops.map(op=>['POST',action(op)]),
    // Stamp рассчитывается из той же XML-фикстуры, без вызова публичного API или транспорта.
    stamp:async id=>ctl.versionStamp(b,await ctl.orgDetail({parser:parser(),read:async()=>id},id))};
}

const blocked={
  meetCreate:()=>[key,draft],
  personalCreate:()=>[key,personal],
  meetReply:()=>[key,{kind:'calendar',id:invitation},'accept'],
  plannedCreate:()=>[key,draft,plan],
  orgPreview:async h=>[key,single,await h.stamp(single),'change',{...times,location,subject:masterEdit.subject}],
  orgProposalPreview:()=>[key,messageId],
  meetProposalMail:()=>[account,messageId], // proposalMail тоже вызывает orgProposalPreview.
  orgMasterPreview:async h=>[key,master,await h.stamp(master),masterEdit],
  occPreview:()=>[key,master,{date,audience,change}],
  occCancelPreview:()=>[key,master,{date,audience}],
  meetConfirm:()=>['token-absent']
};

const earlyGated=new Set(['orgPreview','orgMasterPreview','occPreview','meetConfirm']);

function assertIO(h,{credentials=0,journalReads=0,tokens=0,ops=[],ensures=1}={}){
  assert.deepEqual(h.journalWrites,[],'нет записей журнала отправки');
  assert.deepEqual(h.soap,ops,'журнал вызовов SOAP до транспортного гейта');
  assert.deepEqual(h.fetches,h.asFetch(ops),'журнал fetch');
  // meetCall вызывает ensure до проверки версии; четыре перенесённых входа отказывают до meetCall и ensure.
  assert.deepEqual(h.effects(),{ensures,credentials,journalReads,tokens});
}

const noToken='токен не создан';
async function assertBlocked(name,h){
  const args=await blocked[name](h);
  const outcome=Promise.resolve().then(()=>h.reader[name](...args));
  const error=await outcome.then(()=>null,e=>e);
  // Сначала проверяем сам инвариант: мутант с успешным предпросмотром должен упасть здесь,
  // а не на отсутствии предупреждения или на журналах чтения.
  assert.equal(h.ctl.previews.size,0,`${name}: ${noToken}`);
  assert.ok(error instanceof ExtensionError,`${name}: ожидается отказ ExtensionError`);
  assert.match(error.message,warning);
  assertIO(h,{ensures:earlyGated.has(name)?0:1});
}

for(const name of Object.keys(blocked)){
  test(`TB163: ${name} — отказ без токена и SOAP`,()=>assertBlocked(name,setup()));
}

async function assertConfirmWithToken(h){
  // Сеем ранее выданный токен напрямую, чтобы проверить confirm с непустым хранилищем.
  const {token}=h.ctl.remember({key,binding:h.b,bindingGen:h.b.gen,kind:'create',draft},{});
  const entry=h.ctl.previews.get(token);
  await assert.rejects(h.reader.meetConfirm(token),error=>error instanceof ExtensionError&&warning.test(error.message));
  assert.equal(h.ctl.previews.size,1);
  assert.equal(h.ctl.previews.get(token),entry);
  assertIO(h,{tokens:1,ensures:0});
}
test('TB163: meetConfirm не использует даже действующий токен',()=>assertConfirmWithToken(setup()));

// Восстановление и список pending не входят в гейт: это сверка, а не предпросмотр.
// Для пустого журнала они не обращаются к SOAP, но читают локальный журнал.
const recovery=[
  ['orgRecover',[key,single],1],['occRecover',[key,master,1,date],1],['occPending',[key],0]
];
async function assertEmptyRecovery(h,name,args,credentials){
  if(name==='occPending')assert.deepEqual(Array.from(await h.reader[name](...args)),[]);
  else await assert.rejects(h.reader[name](...args),error=>error instanceof ExtensionError&&
    error.message==='Для этой встречи нет неподтверждённой операции.');
  assert.equal(h.ctl.previews.size,0,`${name}: ${noToken}`);
  assertIO(h,{credentials,journalReads:1});
}
for(const [name,...args] of recovery){
  test(`TB163: ${name} не закрыт гейтом; пустой журнал не даёт токена или SOAP`,
    ()=>assertEmptyRecovery(setup(),name,...args));
}

const folderReads=['GetFolder','GetFolder'],masterReads=[...folderReads,'GetItem'];
for(const [name,kind,ops,journalReads] of [
  ['meetCreate','create',folderReads,0],['orgMasterPreview','masterChange',masterReads,1]
])test(`TB140: ${name} выдаёт токен и выполняет только ожидаемые чтения`,async()=>{
  const h=setup({version:'140.0'});
  const view=await h.reader[name](...await blocked[name](h));
  assert.equal(view.kind,kind);
  assert.equal(h.ctl.previews.size,1);
  assert.equal(h.ctl.previews.get(view.token)?.kind,kind);
  assertIO(h,{credentials:1,journalReads,tokens:1,ops});
});

test('TB163: удаление гейта orgMasterPreview ломает только его проверку отсутствия токена',async t=>{
  const removed='orgMasterPreview';
  // Гейт двухслойный: входной барьер в api.js плюс перечень в диспетчере meetCall.
  const list=/(async meetCall\(method,\.\.\.args\)\{\n    if\(method==='personalDaysDiscard'\)return discardPersonalDays\(this\.meet,\.\.\.args\);\n    const daysConfirm=method==='personalDaysConfirm';\n    const daysReview=method==='personalDaysCheck'\|\|method==='personalDaysStage'\|\|method==='personalDaysReconcile';\n    if\(daysConfirm\)validatePersonalDaysConfirm\(\.\.\.args\);\n    else if\(method==='personalDaysReconcile'\)validatePersonalDaysReconcile\(\.\.\.args\);\n    else if\(daysReview\)validatePersonalDaysCheck\(\.\.\.args\);\n    const deleteRecovery=method==='personalDeletePending'\|\|method==='personalDeleteReconcile';\n    const deleteReview=deleteRecovery\|\|method==='personalDeleteCheck'\|\|method==='personalDeleteStage';\n    const deleteConfirm=method==='personalDeleteConfirm';\n    if\(deleteConfirm\)validatePersonalDeleteConfirm\(\.\.\.args\);\n    else if\(deleteRecovery\)validatePersonalDeleteRecovery\(method==='personalDeletePending'\?1:2,\.\.\.args\);\n    else if\(deleteReview\)validatePersonalDeleteCheck\(\.\.\.args\);\n    const editPending=method==='personalEditPending';\n    if\(editPending\)validatePersonalEditPending\(\.\.\.args\);\n    const itemPending=method==='personalItemPending';\n    if\(itemPending\)validatePersonalItemPending\(\.\.\.args\);\n    if\(method==='personalBusyDiscard'\)return discardPersonalBusy\(this\.meet,\.\.\.args\);\n    const busyConfirm=method==='personalBusyConfirm';\n    const busyReview=method==='personalBusyCheck'\|\|method==='personalBusyStage'\|\|method==='personalBusyReconcile';\n    if\(busyConfirm\)validatePersonalBusyConfirm\(\.\.\.args\);\n    else if\(method==='personalBusyReconcile'\)validatePersonalBusyReconcile\(\.\.\.args\);\n    else if\(busyReview\)validatePersonalBusyCheck\(\.\.\.args\);\n    if\(method==='personalReminderDiscard'\)return discardPersonalReminder\(this\.meet,\.\.\.args\);\n    const reminderConfirm=method==='personalReminderConfirm';\n    const reminderReview=method==='personalReminderCheck'\|\|method==='personalReminderStage'\|\|method==='personalReminderReconcile';\n    if\(reminderConfirm\)validatePersonalReminderConfirm\(\.\.\.args\);\n    else if\(method==='personalReminderReconcile'\)validatePersonalReminderReconcile\(\.\.\.args\);\n    else if\(reminderReview\)validatePersonalReminderCheck\(\.\.\.args\);\n    if\(method==='personalSensitivityDiscard'\)return discardPersonalSensitivity\(this\.meet,\.\.\.args\);\n    const sensitivityConfirm=method==='personalSensitivityConfirm';\n    const sensitivityReview=method==='personalSensitivityCheck'\|\|method==='personalSensitivityStage'\|\|method==='personalSensitivityReconcile';\n    if\(sensitivityConfirm\)validatePersonalSensitivityConfirm\(\.\.\.args\);\n    else if\(method==='personalSensitivityReconcile'\)validatePersonalSensitivityReconcile\(\.\.\.args\);\n    else if\(sensitivityReview\)validatePersonalSensitivityCheck\(\.\.\.args\);\n    if\(method==='personalCategoriesDiscard'\)return discardPersonalCategories\(this\.meet,\.\.\.args\);\n    const categoriesConfirm=method==='personalCategoriesConfirm';\n    const categoriesReview=method==='personalCategoriesCheck'\|\|method==='personalCategoriesStage'\|\|method==='personalCategoriesReconcile';\n    if\(categoriesConfirm\)validatePersonalCategoriesConfirm\(\.\.\.args\);\n    else if\(method==='personalCategoriesReconcile'\)validatePersonalCategoriesReconcile\(\.\.\.args\);\n    else if\(categoriesReview\)validatePersonalCategoriesCheck\(\.\.\.args\);\n    if\(method==='personalDetailsDiscard'\)return discardPersonalDetails\(this\.meet,\.\.\.args\);\n    const detailsConfirm=method==='personalDetailsConfirm';\n    const detailsReview=method==='personalDetailsCheck'\|\|method==='personalDetailsStage'\|\|method==='personalDetailsReconcile';\n    if\(detailsConfirm\)validatePersonalDetailsConfirm\(\.\.\.args\);\n    else if\(method==='personalDetailsReconcile'\)validatePersonalDetailsReconcile\(\.\.\.args\);\n    else if\(detailsReview\)validatePersonalDetailsCheck\(\.\.\.args\);\n    if\(method==='personalDescriptionDiscard'\)return discardPersonalDescription\(this\.meet,\.\.\.args\);\n    const descriptionReview=method==='personalDescriptionCheck'\|\|method==='personalDescriptionStage';\n    if\(descriptionReview\)validatePersonalDescriptionCheck\(\.\.\.args\);\n    if\(method==='personalScheduleDiscard'\)return discardPersonalSchedule\(this\.meet,\.\.\.args\);\n    if\(method==='personalSchedulePairDiscard'\)return discardPersonalSchedulePair\(this\.meet,\.\.\.args\);\n    const scheduleConfirm=method==='personalScheduleConfirm'\|\|method==='personalSchedulePairConfirm';\n    const scheduleReconcile=method==='personalScheduleReconcile'\|\|method==='personalSchedulePairReconcile';\n    const scheduleReview=method==='personalScheduleCheck'\|\|method==='personalSchedulePairCheck'\|\|method==='personalSchedulePairStage'\|\|method==='personalScheduleStage'\|\|scheduleReconcile;\n    if\(scheduleConfirm\)validatePersonalScheduleConfirm\(\.\.\.args\);\n    else if\(scheduleReconcile\)validatePersonalScheduleReconcile\(\.\.\.args\);\n    else if\(method==='personalSchedulePairCheck'\|\|method==='personalSchedulePairStage'\)validatePersonalSchedulePairCheck\(\.\.\.args\);\n    else if\(scheduleReview\)validatePersonalScheduleCheck\(\.\.\.args\);\n    else if\(typeof method!=='string'\|\|method\.startsWith\('personalSchedule'\)\)throw new ExtensionUtils\.ExtensionError\('Недопустимый метод расписания\.'\);\n    const personalReview=deleteReview\|\|daysReview\|\|editPending\|\|itemPending\|\|busyReview\|\|reminderReview\|\|sensitivityReview\|\|categoriesReview\|\|detailsReview\|\|descriptionReview\|\|scheduleReview;\n    const masterConfirm=[^\n]+\n    try\{await this\.ensure\(\);\}catch\(e\)\{\n      if\(scheduleConfirm\)throw new ExtensionUtils\.ExtensionError\([^\n]+\n      if\(deleteConfirm\)throw new ExtensionUtils\.ExtensionError\([^\n]+\n      if\(daysConfirm\)throw new ExtensionUtils\.ExtensionError\([^\n]+\n      if\(busyConfirm\)throw new ExtensionUtils\.ExtensionError\([^\n]+\n      if\(reminderConfirm\)throw new ExtensionUtils\.ExtensionError\([^\n]+\n      if\(sensitivityConfirm\)throw new ExtensionUtils\.ExtensionError\([^\n]+\n      if\(categoriesConfirm\)throw new ExtensionUtils\.ExtensionError\([^\n]+\n      if\(detailsConfirm\)throw new ExtensionUtils\.ExtensionError\([^\n]+\n      if\(!personalReview\)throw e;\n      throw new ExtensionUtils\.ExtensionError\([^\n]+\n    \}\n    if\(writeRestricted\(\)&&\[)([^\]]+)(\]\.includes\(method\))/g;
  assert.equal([...source.matchAll(list)].length,1);
const lines=source.split('\n');
  // Барьер ищется внутри тела orgMasterPreview: у серии он стоит после проверки аргументов,
  // поэтому привязка к соседней строке с fail() не годится.
  const start=lines.findIndex(line=>line.includes('orgMasterPreview:async('));
  assert.ok(start>0,'Определение orgMasterPreview');
  const end=lines.findIndex((line,i)=>i>start&&line.includes("return this.meetCall('orgMasterPreview'"));
  const early=lines.findIndex((line,i)=>i>start&&i<end&&line.trim()==='if(writeRestricted())throw betaReadOnlyError();');
  assert.ok(early>start&&early<end,'Однозначный входной барьер пути');
  lines.splice(early,1);
  const unlisted=lines.join('\n');
  const mutant=unlisted.replace(list,(_all,prefix,methods,suffix)=>{
    const member=new RegExp(`'${removed}',`,'g');
    assert.equal([...methods.matchAll(member)].length,1);
    return prefix+methods.replace(member,'')+suffix;
  });
  assert.ok(mutant!==source&&mutant.length<source.length,'Мутация должна снять оба слоя гейта');
  for(const name of Object.keys(blocked))await t.test(name,async()=>{
    const h=setup({apiSource:mutant});
    if(name!==removed)return assertBlocked(name,h);
    await assert.rejects(assertBlocked(name,h),error=>{
      assert.equal(error.code,'ERR_ASSERTION');
      assert.ok(error.message.startsWith(`${name}: ${noToken}`));
      assert.equal(error.actual,1);
      assert.equal(error.expected,0);
      return true;
    });
    assert.equal([...h.ctl.previews.values()][0].kind,'masterChange');
    assertIO(h,{credentials:1,journalReads:1,tokens:1,ops:masterReads});
  });
  await t.test('meetConfirm с действующим токеном',()=>assertConfirmWithToken(setup({apiSource:mutant})));
  for(const [name,...args] of recovery){
    await t.test(name,()=>assertEmptyRecovery(setup({apiSource:mutant}),name,...args));
  }
});
