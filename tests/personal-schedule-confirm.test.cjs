'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=read('api').split('var {ExtensionUtils}')[0].replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const hash=v=>createHash('sha256').update(v).digest('hex'),owner='me@example.invalid',zoneId='Eastern Standard Time';
const before={subject:'Планы',location:'Зал',start:'2025-01-15T14:00:00.000Z',end:'2025-01-15T15:00:00.000Z'};
const start='2025-07-15T13:15:00.000Z',end='2025-07-15T14:30:00.000Z',uncertain={code:'Uncertain'};
async function setup(location='<Дом>',subject='А & Б',pair=null){
  const initial=pair?.before??before;
  const row={id:'i',ck:'v',title:before.subject,itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:before.start.replace('.000Z','Z'),b:before.end,startTz:zoneId};
  const box={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',box.hash,'i'])),after={subject,location,start,end};
  const s={...initial,start:row.a,ck:'v',busy:'Busy',startTz:zoneId,endTz:zoneId,version:162,entries:{neighbor:{}},log:[],writes:[]};
  const ctx=vm.createContext({Intl,writeRestricted:()=>s.version>=163});vm.runInContext(source,ctx);
  const {Ews,OccurrenceController}=ctx.makeEwsRuntime(URL),{m,t,soap}=Ews;
  const n=(localName,v=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,nodeType:1,
    children:Array.isArray(v)?v:[],childNodes:Array.isArray(v)?v:[{nodeType:3,textContent:v}],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  function parseFromString(){
    const op=s.log.at(-1),update=op==='UpdateItem',kind=op==='GetFolder'?'Folder':'Item';
    const fields=update?[n('ItemId',[],{Id:s.ackId??'i',ChangeKey:s.ackCk??'new'})]:
      kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
        n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',s.subject),
        n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
        n('IsAllDayEvent','false'),n('Start',s.start),n('End',s.end),n('LegacyFreeBusyStatus',s.busy),
        n('StartTimeZone',[],{Id:s.startTz}),n('EndTimeZone',[],{Id:s.endTz}),...(s.location?[n('Location',s.location)]:[]),
        n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])])];
    if(s.strict&&!update)fields.push(n('EffectiveRights',['Modify','Read'].map(r=>n(r,String(s.deny!==kind+r)))));
    const items=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const c=new OccurrenceController({hash,uuid:()=>'token',binding:()=>box,ownerStillMatches:()=>true,offline:()=>false,
    parser:()=>({parseFromString}),credentials:async()=>s.log.push('auth'),readJournal:async()=>structuredClone(s.entries),
    saveJournal:async(_,entries)=>{s.entries=structuredClone(entries);s.log.push(entries[alias]?'reserve':'clear');s.onSave?.();},
    async call(b,auth,op,body){
      s.log.push(op);
      if(op==='UpdateItem'){
        s.writes.push(body);s.sent=structuredClone(s.entries);
        if(s.lostBefore)throw Error('Потеря ответа до применения');
        Object.assign(s,after,{ck:'new',start:start.replace('.000Z','Z'),end:end.replace('.000Z','.0000000+00:00')},s.diff);
        if(s.lost)throw Error('Потеря ответа');
      }else if(pair&&s.strict&&op==='GetFolder'){
        a.equal(body,W.personalModifyFolderRequest(s.log.at(-2)==='GetFolder'?owner:''));
      }else if(s.strict&&op==='GetItem')a.equal(body,W.personalModifyRequest('i'));
      if(op==='GetItem'&&s.writes.length)s.onReadback?.();
      return '<synthetic/>';
    }});
  const W=c.W,{revision}=await c.personalInspect('k','i');s.strict=true;
  const stage=pair?'personalSchedulePairStage':'personalScheduleStage';
  const {token}=await c[stage]('k','i',initial.subject,initial.location,row.a,row.b,zoneId,subject,location,
    '2025-07-15T09:15','2025-07-15T10:30',revision);
  c.W={...W,personalScheduleUpdate(...args){s.log.push('build');s.pending=structuredClone(s.entries[alias]);return W.personalScheduleUpdate(...args);},
    personalSchedulePairUpdate(...args){s.log.push('buildPair');s.built=structuredClone(s.entries);return W.personalSchedulePairUpdate(...args);}};
  s.log.length=0;
  const confirm=pair?()=>c.personalSchedulePairConfirm(token):()=>c.personalScheduleConfirm(token);
  return Object.assign(s,{c,alias,after,Ews,confirm,busyStage:()=>c.personalBusyStage('k','i','Busy','Free',revision)});
}
test('Резерв до сборки XML, один перенос через DST, строгая сверка и очистка',async()=>{
  for(const args of [[],[''],['Ю'.repeat(255),'Я'.repeat(255)]]){
    const s=await setup(...args),{after,Ews}=s,{subject,location}=after;
    a.deepEqual(structuredClone(await s.confirm()),{owner,zoneId,before,after,verified:true});
    await a.rejects(s.confirm(),{code:'PreviewExpired'});
    a.deepEqual(s.log,['auth','GetFolder','GetFolder','GetItem','reserve','build','UpdateItem','GetItem','clear']);
    a.deepEqual(s.pending,{state:'pending',at:s.pending.at,personalOp:'schedule',item:'i',ck:'v',
      target:hash(JSON.stringify([subject,location,zoneId,start,end]))});
    a.deepEqual(s.entries,{neighbor:{}});
    const set=(uri,tag,v)=>`<t:SetItemField><t:FieldURI FieldURI="${uri}"/><t:CalendarItem><t:${tag}>${v}</t:${tag}></t:CalendarItem></t:SetItemField>`;
    a.deepEqual(s.writes,[Ews.wrap('<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
      '<m:ItemChanges><t:ItemChange><t:ItemId Id="i" ChangeKey="v"/><t:Updates>'+set('item:Subject','Subject',subject.replace('&','&amp;'))+
      (location?set('calendar:Location','Location',location.replace('<','&lt;').replace('>','&gt;')):
        '<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>')+
      set('calendar:End','End',end)+set('calendar:Start','Start',start)+'</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>')]);
  }
});
test('До записи заново проверяются права, версия, зоны, запрет TB163+ и цель резерва',async()=>{
  for(const [change,code] of [[{deny:'FolderRead'},'InvalidResponse'],[{deny:'ItemModify'},'InvalidResponse'],
    [{ck:'other'},'Stale'],[{busy:'Free'},'Stale'],[{startTz:'UTC'},'Stale'],[{endTz:'UTC'},'Stale'],[{version:163},'BETA_READONLY']]){
    const s=await setup();Object.assign(s,change);await a.rejects(s.confirm(),{code});a.deepEqual(s.entries,{neighbor:{}});a.deepEqual(s.writes,[]);
  }
  const s=await setup();s.onSave=()=>s.version=164;await a.rejects(s.confirm(),{code:'BETA_READONLY'});a.equal(s.log.at(-1),'reserve');
  for(const raw of ['[]',JSON.stringify(['Иное','',zoneId,start,end]),JSON.stringify(['А & Б','<Дом>',zoneId,start.replace('.000Z','Z'),end])]){
    const x=await setup(),reserve=x.c.personalSubjectReserve.bind(x.c);
    x.c.personalSubjectReserve=(b,id,ck,target,guard)=>reserve(b,id,ck,raw,guard);
    await a.rejects(x.confirm(),{code:'InvalidDraft'});a.deepEqual(x.entries,{neighbor:{}});a.deepEqual(x.writes,[]);
  }
});
test('Потеря ответа, неверный ACK или подмена одного поля сохраняют общий резерв',async()=>{
  for(const fault of [{lost:true},{ackId:'other'},{ackCk:'v'},...[{subject:'Иное'},{location:''},{ck:'third'},
    {start:before.start},{end:'2025-07-15T14:31:00Z'},{startTz:'UTC'},{endTz:'UTC'},{busy:'Free'},{deny:'ItemModify'},
    {start:'2025-07-15T14:15:00+01:00'},{end:'2025-07-15T14:30:00.0000001Z'}].map(diff=>({diff}))]){
    const s=await setup();Object.assign(s,fault);await a.rejects(s.confirm(),uncertain);
    a.equal(s.log.at(-1),fault.diff?'GetItem':'UpdateItem');a.equal(s.pending.personalOp,'schedule');
    a.deepEqual(s.entries[s.alias],s.pending);await a.rejects(s.busyStage(),uncertain);
    await a.rejects(s.confirm(),{code:'PreviewExpired'});a.equal(s.writes.length,1);
  }
});

const topic={subject:'А & Б',location:before.location},place={subject:before.subject,location:'<Дом>'};
const setupPair=({subject,location,before:initial=before}=topic)=>setup(location,subject,{before:initial});
const pairLog=['auth','GetFolder','GetFolder','GetItem','reserve','buildPair','UpdateItem'];
function pairJournal(s){
  const {subject,location}=s.after,at=s.built[s.alias].at;
  a.ok(Number.isSafeInteger(at)&&at>0);
  const entries={neighbor:{},[s.alias]:{state:'pending',at,personalOp:'schedulePair',item:'i',ck:'v',
    target:hash(JSON.stringify([subject,location,zoneId,start,end]))}};
  a.deepEqual(s.built,entries);a.deepEqual(s.sent,entries);
  return entries;
}
const field=(uri,tag,v)=>`<t:SetItemField><t:FieldURI FieldURI="${uri}"/><t:CalendarItem><t:${tag}>${v}</t:${tag}></t:CalendarItem></t:SetItemField>`;
const subjectXml=field('item:Subject','Subject','А &amp; Б');
for(const [name,draft,text] of [
  ['тема',topic,subjectXml],
  ['тема без заданного места',{...topic,before:{...before,location:''},location:''},subjectXml],
  ['место',place,field('calendar:Location','Location','&lt;Дом&gt;')],
  ['очистка места',{...place,location:''},'<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>']
])test(`Пара: перенос и ${name} — точный XML и общий резерв`,async()=>{
  const s=await setupPair(draft);
  a.deepEqual(structuredClone(await s.confirm()),{owner,zoneId,before:draft.before??before,after:s.after,verified:true});
  await a.rejects(s.confirm(),{code:'PreviewExpired'});
  a.deepEqual(s.log,[...pairLog,'GetItem','clear']);pairJournal(s);a.deepEqual(s.entries,{neighbor:{}});
  a.deepEqual(s.writes,[s.Ews.wrap('<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
    '<m:ItemChanges><t:ItemChange><t:ItemId Id="i" ChangeKey="v"/><t:Updates>'+text+
    field('calendar:End','End',end)+field('calendar:Start','Start',start)+'</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>')]);
});

test('Пара: отказ до резерва при смене Busy или только EndTimeZone без смены ck, отказе в правах и TB163+',async()=>{
  for(const [change,code] of [[{busy:'Free'},'Stale'],[{endTz:'America/New_York'},'Stale'],
    ...['FolderRead','FolderModify','ItemRead','ItemModify'].map(deny=>[{deny},'InvalidResponse']),[{version:163},'BETA_READONLY']]){
    const s=await setupPair();Object.assign(s,change);await a.rejects(s.confirm(),{code});
    a.equal(s.ck,'v');a.deepEqual(s.entries,{neighbor:{}});a.deepEqual(s.writes,[]);
    a.ok(!s.log.includes('reserve')&&!s.log.includes('buildPair'));
  }
  const s=await setupPair(place);s.onSave=()=>s.version=164;
  await a.rejects(s.confirm(),{code:'BETA_READONLY'});a.equal(s.log.at(-1),'reserve');a.deepEqual(s.writes,[]);
});

test('Пара: нельзя зарезервировать чужую цель или время без миллисекунд',async()=>{
  for(const values of [[topic.subject,'Иное',zoneId,start,end],[topic.subject,topic.location,zoneId,start.replace('.000Z','Z'),end]]){
    const s=await setupPair(),reserve=s.c.personalSubjectReserve.bind(s.c);
    s.c.personalSubjectReserve=(b,id,ck,target,guard)=>reserve(b,id,ck,JSON.stringify(values),guard);
    await a.rejects(s.confirm(),{code:'InvalidDraft'});a.deepEqual(s.entries,{neighbor:{}});a.deepEqual(s.writes,[]);
    a.equal(s.log.at(-1),'GetItem');
  }
});

test('Пара: потеря ответа до и после применения, неверный ACK и расхождения строгого чтения не допускают повтора',async()=>{
  for(const fault of [{lostBefore:true},{lost:true},{ackId:'other'},{ackCk:'v'},
    ...[{location:''},{subject:'Иное'},{start:'2025-07-15T13:16:00Z'},{end:'2025-07-15T14:31:00Z'},
      {ck:'third'},{deny:'ItemModify'},{endTz:'America/New_York'}].map(diff=>({diff}))]){
    const s=await setupPair(fault.diff?.subject?place:topic);Object.assign(s,fault);
    await a.rejects(s.confirm(),uncertain);a.equal(s.log.at(-1),fault.diff?'GetItem':'UpdateItem');
    if(s.lostBefore||s.lost)a.equal(s.ck,s.lostBefore?'v':'new');
    const entries=pairJournal(s);a.deepEqual(s.entries,entries);
    await a.rejects(s.busyStage(),uncertain);await a.rejects(s.confirm(),{code:'PreviewExpired'});
    a.equal(s.writes.length,1);a.deepEqual(s.entries,entries);
  }
});

test('Пара: после успешного чтения чужой резерв под тем же ключом остаётся цел',async()=>{
  const s=await setupPair(place);
  const foreign={state:'pending',at:Date.now(),personalOp:'schedulePair',item:'i',ck:'v',
    target:hash(JSON.stringify([before.subject,'Другое место',zoneId,start,end]))};
  s.onReadback=()=>s.entries[s.alias]={...foreign};
  await a.rejects(s.confirm(),uncertain);pairJournal(s);
  await a.rejects(s.confirm(),{code:'PreviewExpired'});
  a.deepEqual(s.log,[...pairLog,'GetItem']);a.equal(s.writes.length,1);
  a.deepEqual(s.entries,{neighbor:{},[s.alias]:foreign});
});
