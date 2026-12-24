/* Изоляция записи экземпляра: реальный контроллер и SOAP-запросы, сервер и журнал в памяти. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');
const {join}=require('node:path');
const xpiDir=process.env.EWS_SERIES_XPI_DIR;
if(xpiDir!==undefined)a.ok(xpiDir.trim(),'Не задан каталог EWS_SERIES_XPI_DIR');
const {EWS_OLD_DIR:oldDir,EWS_NEW_DIR:newDir}=process.env;
const upgrade=oldDir!==undefined||newDir!==undefined;
if(upgrade)a.ok(oldDir?.trim()&&newDir?.trim(),'Нужны оба каталога: EWS_OLD_DIR и EWS_NEW_DIR');
const oldRuntime={dir:oldDir,legacy:true},newRuntime={dir:newDir};
const read=(name,dir=xpiDir)=>fs.readFileSync(join(dir??'xpi',name),'utf8');

function parentRuntime({dir=xpiDir,legacy=false}={}){
  const ctx=vm.createContext({Intl,URL});
  if(dir!==undefined){
    const api=read('api.js',dir);
    function unique(anchor){
      const index=api.indexOf(anchor);
      a.ok(index>=0&&index===api.lastIndexOf(anchor),`В api.js ожидается ровно один якорь: ${anchor}`);
      return index;
    }
    const start=unique('function makeEwsRuntime(URL){');
    const end=unique(legacy?
      'return {Ews,OrganizerController,OccurrenceController:ReaderMeetingController,cacheSync};':
      'return {Ews,OrganizerController,OccurrenceController:ReaderMeetingController,cacheSync,createSharedPeriod};');
    a.ok(start<end,'Неверный порядок якорей makeEwsRuntime');
    // Открываем MeetingWire только в тестовой VM, без запуска Thunderbird.
    const runtime=api.slice(start,end)+'return {MeetingWire,OccurrenceController:ReaderMeetingController};\n}';
    return vm.runInContext(runtime+'\nmakeEwsRuntime(URL)',ctx,{filename:'api.js'});
  }
  for(const name of ['zones.js','core.js','recurrence.js','meeting-wire.js','meeting-controller.js',
    'organizer-controller.js','occurrence-controller.js']){
    vm.runInContext(read(name),ctx,{filename:name});
  }
  return ctx;
}

const S='http://schemas.xmlsoap.org/soap/envelope/';
const M='http://schemas.microsoft.com/exchange/services/2006/messages';
const T='http://schemas.microsoft.com/exchange/services/2006/types';
const OWNER='a@dept.invalid', FOLDER='cal-primary', MASTER='series-master';
const dates=['2026-12-07','2026-12-14','2026-12-21'];
const at=(date,time)=>`${date}T${time}:00.000Z`;
const times=(date,start,end)=>({start:at(date,start),end:at(date,end)});
const change=times(dates[1],'10:00','10:30');
const slotId=i=>`slot-${i}`;
const copy=value=>JSON.parse(JSON.stringify(value));

function node(namespaceURI,localName,children=[],attrs={},textContent=''){
  return {namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null};
}
function reply(op,occ){
  const fields=[node(M,'ResponseCode',[],{},'NoError')];
  if(occ)fields.push(node(M,'Items',[node(T,'CalendarItem',[
    node(T,'ItemId',[],{Id:occ.id,ChangeKey:occ.ck}),
    node(T,'SeriesId',[],{Id:occ.seriesId}),
    node(T,'RecurrenceId',[],{},occ.recurrenceId)
  ])]));
  const msg=node(M,op+'ResponseMessage',fields,{ResponseClass:'Success'});
  return {documentElement:node(S,'Envelope',[node(S,'Body',[
    node(M,op+'Response',[node(M,'ResponseMessages',[msg])])
  ])])};
}

// Читаем адресацию из отправленного XML, а не из аргументов построителя запроса.
function references(xml){
  return [...xml.matchAll(/<t:(\w*Id)\b([^>]*)>/g)].map(([,tag,attrs])=>({
    tag,attrs:Object.fromEntries([...attrs.matchAll(/([\w:]+)="([^"]*)"/g)].map(([,k,v])=>[k,v]))
  }));
}

function boot({siblingAck=false,seedJournal=false,loseUpdate,loseDelete,snapshot,indexRecurrenceId,details={},runtime}={}){
  const calls=[],restored=snapshot&&JSON.parse(snapshot);
  let entries=restored?.journal??(seedJournal?{siblingReceipt:{state:'sent',at:Date.now(),verified:true}}:{});
  let saves=0,tokens=0,journalAtWrite;
  const common={folder:FOLDER,uid:'series-uid',subject:'Планёрка',organizer:OWNER,guests:[],cancelled:false,allDay:false};
  const master=restored?.master??{...common,id:MASTER,ck:'master-key',itemType:'RecurringMaster',startTz:'UTC',
    ...times(dates[0],'09:00','09:30'),
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'count',start:dates[0],count:3}},
    exceptions:{modified:1,deleted:0}};
  const slots=restored?.slots??dates.map((date,i)=>({...common,id:slotId(i),ck:`slot-key-${i}`,
    itemType:i===0?'Exception':'Occurrence',seriesId:MASTER,recurrenceId:at(date,'09:00'),
    ...times(i===0?'2026-12-08':date,'09:00','09:30')}));
  const {MeetingWire:W,OccurrenceController}=parentRuntime(runtime);
  // Чтение возвращает готовые записи; построение запросов и разбор ACK остаются реальными.
  W.series=W.occurrenceRead=W.parseFolder=(_,record)=>record;
  const b={key:OWNER,email:OWNER,hash:'mailbox',ready:true,backoff:0,c:{getProperty:()=>false}};
  const missing=()=>Object.assign(new Error('ErrorItemNotFound'),{code:'ErrorItemNotFound'});
  const ctl=new OccurrenceController({
    binding:key=>key===OWNER?b:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>({}),parser:()=>({parseFromString:doc=>doc}),uuid:()=>{tokens++;return 'preview-token';},
    hash:x=>crypto.createHash('sha256').update(x).digest('hex'),refresh:()=>{},
    readJournal:async()=>copy(entries),saveJournal:async(_,next)=>{saves++;entries=copy(next);},
    async call(_,__,op,body){
      calls.push({op,body});
      a.equal(/<s:Body><m:(\w+)\b/.exec(body)?.[1],op);
      if(op==='GetFolder')return FOLDER;
      const [ref]=references(body);
      const index=Number(ref?.attrs.InstanceIndex)-1;
      if(op==='GetItem'){
        const item=ref?.tag==='OccurrenceItemId'?slots[index]:
          ref?.attrs.Id===master.id?master:slots.find(slot=>slot?.id===ref?.attrs.Id);
        if(!item)throw missing();
        if(ref?.tag==='OccurrenceItemId'&&indexRecurrenceId)return {...copy(item),recurrenceId:indexRecurrenceId};
        return copy(item);
      }
      journalAtWrite=copy(entries);
      a.equal(ref?.tag,'OccurrenceItemId');
      const target=slots[index];
      a.ok(target,'запрошенный экземпляр существует');
      if(op==='UpdateItem'){
        if(loseUpdate==='before')throw new Error('Обрыв до применения UpdateItem');
        for(const [field,tag] of [['start','Start'],['end','End']]){
          target[field]=body.match(new RegExp(`<t:${tag}>([^<]+)</t:${tag}>`))?.[1];
        }
        target.ck='updated-key';
        if(loseUpdate==='after')throw new Error('Обрыв после применения UpdateItem');
        return reply(op,siblingAck?slots[0]:target);
      }
      a.equal(op,'DeleteItem');
      if(loseDelete==='before')throw new Error('Обрыв до применения DeleteItem');
      slots[index]=null;
      if(loseDelete==='after')throw new Error('Обрыв после применения DeleteItem');
      return reply(op);
    }
  });
  // Полный состав в деталях организатора задаётся отдельно от краткого списка гостей.
  const detailReads=[];
  ctl.orgDetail=async(_,id)=>{
    detailReads.push({id,saves,beforeWrite:journalAtWrite===undefined});
    const d=slots.find(slot=>slot?.id===id)||master;
    return {...d,org:d.organizer,mine:'Organizer',type:d.itemType,allDay:false,
      meeting:true,sent:true,cancelled:false,modify:true,remove:true,complete:true,att:copy(details[id]??[])};};
  const preview=(i,cancel=false,next=change,audience='SendToNone')=>{
    const input={date:dates[i],audience};
    return cancel?ctl.occCancelPreview(OWNER,MASTER,input):ctl.occPreview(OWNER,MASTER,{...input,change:next});
  };
  return {ctl,master,slots,calls,details,detailReads,preview,b,journal:()=>copy(entries),saves:()=>saves,tokens:()=>tokens,
    journalAtWrite:()=>journalAtWrite,writes:()=>calls.filter(({op})=>op!=='GetItem'&&op!=='GetFolder')};
}

function assertSingleWrite(h,op,i){
  const writes=h.writes();
  a.deepEqual(writes.map(call=>call.op),[op]);
  // RecurringMasterId задаёт серию, но не является отдельной целью записи (ItemId).
  // Индексы фикстуры 0..2 соответствуют InstanceIndex EWS 1..3.
  const {body}=writes[0];
  a.deepEqual(references(body),[{tag:'OccurrenceItemId',attrs:{
    RecurringMasterId:MASTER,ChangeKey:'master-key',InstanceIndex:String(i+1)
  }}]);
  a.equal(body.replace(`RecurringMasterId="${MASTER}"`,'').includes(MASTER),false);
  for(const [j,date] of dates.entries()){
    if(j===i)continue;
    a.equal(body.includes(slotId(j)),false);
    a.equal(body.includes(at(date,'09:00')),false);
  }
  return writes[0];
}

for(const [name,code] of [
  ['09:00 сохраняется, индекс 2 соответствует 07:00Z',null],
  ['прежние 08:00Z в RecurrenceId ответа по индексу отклоняются','SlotChanged'],
  ['несуществующие 02:30 отклоняются до чтения по индексу','InvalidLocalTime']
]){
  test(`Берлин, переход на летнее время: ${name}`,async()=>{
    const first='2026-03-28',date='2026-03-29',gap=code==='InvalidLocalTime';
    const h=boot({seedJournal:true,indexRecurrenceId:code==='SlotChanged'?at(date,'08:00'):undefined});
    const initial=gap?times(first,'01:30','02:00'):times(first,'08:00','08:30');
    const old=times(date,'07:00','07:30');
    Object.assign(h.master,initial,{startTz:'W. Europe Standard Time',exceptions:{modified:0,deleted:0},
      recurrence:{type:'Daily',interval:1,range:{kind:'count',start:first,count:2}}});
    h.slots.length=2;
    Object.assign(h.slots[0],initial,{itemType:'Occurrence',recurrenceId:initial.start});
    h.slots[1]=gap?null:{...h.slots[1],...old,recurrenceId:old.start};
    const master=copy(h.master),slots=copy(h.slots),journal=h.journal();
    const preview=h.ctl.occPreview(OWNER,MASTER,{date,audience:'SendToNone',change:times(date,'10:00','10:30')});
    if(code){
      await a.rejects(preview,{code});
      a.equal(h.ctl.previews.size,0);
    }else{
      const v=await preview;
      a.equal(v.date,date);
      a.equal(v.index,2);
      a.deepEqual(copy(v.old),old);
      a.equal(v.token,'preview-token');
      a.deepEqual([...h.ctl.previews.keys()],[v.token]);
      const p=h.ctl.previews.get(v.token);
      a.equal(p.id,MASTER);
      a.equal(p.occId,slotId(1));
      a.equal(p.date,date);
      a.equal(p.index,2);
      a.equal(p.recurrenceId,at(date,'07:00'));
      a.deepEqual(copy(p.old),old);
    }
    const reads=[[{tag:'ItemId',attrs:{Id:MASTER}}]];
    if(!gap)reads.push([{tag:'OccurrenceItemId',attrs:{RecurringMasterId:MASTER,ChangeKey:master.ck,InstanceIndex:'2'}}]);
    if(!code)reads.push([{tag:'ItemId',attrs:{Id:slotId(1)}}]);
    // Перед выдачей токена occState повторно сверяет мастер и экземпляр.
    const trace=['GetFolder','GetFolder',...reads.map(()=>'GetItem')];
    a.deepEqual(h.calls.map(c=>c.op),code?trace:trace.concat(trace));
    a.deepEqual(h.calls.filter(c=>c.op==='GetItem').map(c=>references(c.body)),code?reads:reads.concat(reads));
    a.deepEqual(h.writes(),[]);
    a.equal(h.saves(),0);
    a.deepEqual(h.journal(),journal);
    a.deepEqual(h.master,master);
    a.deepEqual(h.slots,slots);
  });
}

const verified={accepted:true,verified:true,duplicate:false};

const movedChange=times('2026-12-08','10:00','10:30');
async function previewMoved(h,cancel,audience){
  const journal=h.journal();
  a.equal(h.slots[0].itemType,'Exception');
  a.equal(h.slots[0].recurrenceId,at('2026-12-07','09:00'));
  const v=await h.preview(0,cancel,movedChange,audience);
  a.equal(v.date,'2026-12-07');
  a.equal(v.index,1);
  a.deepEqual(copy(v.old),times('2026-12-08','09:00','09:30'));
  a.deepEqual(h.writes(),[]);
  a.equal(h.saves(),0);
  a.deepEqual(h.journal(),journal);
  return v;
}

const sendAll='SendToAllAndSaveCopy';
function bootMovedMeeting(mismatch=false,loss={}){
  const guest={role:'Required',email:'b@dept.invalid'},room={role:'Resource',email:'room@dept.invalid'};
  const h=boot({...loss,seedJournal:true,details:{[MASTER]:[guest,room],
    [slotId(0)]:[mismatch?{...guest,email:'other@dept.invalid'}:guest,room]}});
  h.master.guests=[guest.email,room.email];
  h.slots[0].guests=[...h.master.guests];
  return h;
}

for(const [op,cancel] of [['UpdateItem',false],['DeleteItem',true]]){
  test(`перенесённый Exception: ${sendAll}, разные адресаты блокируют ${op} до выдачи токена`,async()=>{
    const h=bootMovedMeeting(true),master=copy(h.master),before=copy(h.slots),journal=h.journal();
    await a.rejects(h.preview(0,cancel,movedChange,sendAll),{code:'RosterInvalid'});
    a.equal(h.tokens(),0);
    a.equal(h.ctl.previews.size,0);
    a.deepEqual(h.writes(),[]);
    a.equal(h.saves(),0);
    a.deepEqual(h.journal(),journal);
    a.deepEqual(h.master,master);
    a.deepEqual(h.slots,before);
  });

  for(const [field,value] of [['email','other@dept.invalid'],['role','Optional']]){
    test(`перенесённый Exception: ${sendAll}, смена ${field} после просмотра блокирует ${op} до резерва`,async()=>{
      const h=bootMovedMeeting(),journal=h.journal();
      const v=await previewMoved(h,cancel,sendAll);
      a.ok(h.ctl.previews.has(v.token));
      // Оба состава по-прежнему совпадают между собой, но не с просмотренным.
      for(const item of [h.master,h.slots[0]]){
        const att=h.details[item.id];
        att[0]={...att[0],[field]:value};
        if(field==='email')item.guests=[value,item.guests[1]];
      }
      const master=copy(h.master),slots=copy(h.slots);
      await a.rejects(h.ctl.confirm(v.token),{code:'RosterInvalid'});
      a.equal(h.ctl.previews.has(v.token),false);
      a.equal(h.saves(),0);
      a.deepEqual(h.journal(),journal);
      a.deepEqual(h.writes(),[]);
      a.deepEqual(h.master,master);
      a.deepEqual(h.slots,slots);
    });
  }

  test(`перенесённый Exception: ${sendAll}, резерв до одного ${op} по исходному индексу`,async()=>{
    const h=bootMovedMeeting(),master=copy(h.master),before=copy(h.slots),journal=h.journal();
    const v=await previewMoved(h,cancel,sendAll);
    a.equal(v.kind,cancel?'occCancel':'occurrence');
    a.equal(v.audience,sendAll);
    a.equal(v.notify,true);
    a.deepEqual(copy(v.recipients),['b@dept.invalid','room@dept.invalid']);
    a.deepEqual(copy(v.resources),['room@dept.invalid']);
    a.deepEqual(copy(v.masterRoster),{label:'Состав мастера серии (справочно, не список рассылки)',
      addresses:['b@dept.invalid','room@dept.invalid']});
    a.equal(h.tokens(),1);
    a.equal(h.ctl.previews.get(v.token).audience,sendAll);
    const afterPreview=h.detailReads.length;
    a.deepEqual(copy(await h.ctl.confirm(v.token)),verified);
    const {body}=assertSingleWrite(h,op,0);
    const reads=h.detailReads.slice(afterPreview).filter(r=>r.saves===0&&r.beforeWrite);
    for(const id of [slotId(0),MASTER]){
      a.ok(reads.some(r=>r.id===id),`При подтверждении до резерва нужны полные детали ${id}`);
    }
    a.equal(body.match(/<s:Body>(<m:\w+[^>]*>)/)?.[1],cancel?
      '<m:DeleteItem DeleteType="MoveToDeletedItems" SendMeetingCancellations="SendToAllAndSaveCopy">':
      '<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToAllAndSaveCopy">');
    const alias=h.ctl.guard(h.b,MASTER,1),pending=h.journalAtWrite()[alias];
    a.deepEqual(pending,{state:'pending',at:pending.at,orgOp:cancel?'occCancel':'occChange',item:MASTER,
      ck:master.ck,folder:FOLDER,occId:slotId(0),occCk:before[0].ck,recurrenceId:before[0].recurrenceId,
      index:1,date:dates[0],title:master.subject,old:copy(v.old),expected:cancel?null:movedChange,
      sig:pending.sig,audience:sendAll,session:h.ctl.session});
    a.deepEqual(h.journalAtWrite(),{...journal,[alias]:pending});
    const entries=h.journal();
    a.deepEqual(entries,{...journal,[pending.sig]:{state:'sent',verified:true,at:entries[pending.sig].at}});
    a.deepEqual(h.master,master);
    a.deepEqual(h.slots,[cancel?null:{...before[0],...movedChange,ck:'updated-key'},before[1],before[2]]);
  });

  test(`перенесённый Exception: один ${op} по исходной дате слота 0`,async()=>{
    const h=boot({seedJournal:true}),master=copy(h.master),before=copy(h.slots),journal=h.journal();
    const v=await previewMoved(h,cancel);
    a.deepEqual(copy(await h.ctl.confirm(v.token)),verified);
    const {body}=assertSingleWrite(h,op,0);
    const target=`<t:OccurrenceItemId RecurringMasterId="${MASTER}" ChangeKey="master-key" InstanceIndex="1"/>`;
    const xml=cancel?
      `<m:DeleteItem DeleteType="MoveToDeletedItems" SendMeetingCancellations="SendToNone"><m:ItemIds>${target}</m:ItemIds></m:DeleteItem>`:
      `<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone"><m:ItemChanges><t:ItemChange>${target}<t:Updates>`+
      `<t:SetItemField><t:FieldURI FieldURI="calendar:Start"/><t:CalendarItem><t:Start>${movedChange.start}</t:Start></t:CalendarItem></t:SetItemField>`+
      `<t:SetItemField><t:FieldURI FieldURI="calendar:End"/><t:CalendarItem><t:End>${movedChange.end}</t:End></t:CalendarItem></t:SetItemField>`+
      '</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>';
    a.equal(body.match(/<s:Body>.*<\/s:Body>/s)?.[0],`<s:Body>${xml}</s:Body>`);
    a.deepEqual(h.master,master);
    a.deepEqual(h.slots,[cancel?null:{...before[0],...movedChange,ck:'updated-key'},before[1],before[2]]);

    const alias=h.ctl.guard(h.b,MASTER,1),pending=h.journalAtWrite()[alias];
    a.equal(pending.state,'pending');
    a.equal(pending.orgOp,cancel?'occCancel':'occChange');
    a.equal(pending.index,1);
    a.equal(pending.date,dates[0]);
    a.equal(pending.occId,before[0].id);
    a.equal(pending.occCk,before[0].ck);
    a.equal(pending.recurrenceId,before[0].recurrenceId);
    a.deepEqual(pending.old,copy(v.old));
    a.deepEqual(pending.expected,cancel?null:movedChange);
    a.deepEqual(h.journalAtWrite(),{...journal,[alias]:pending});
    const entries=h.journal(),sig=pending.sig;
    a.notEqual(sig,alias);
    a.deepEqual(entries,{...journal,[sig]:{state:'sent',verified:true,at:entries[sig].at}});
  });

  test(`перенесённый Exception: смена ChangeKey слота 0 после просмотра блокирует ${op}`,async()=>{
    const h=boot({seedJournal:true}),master=copy(h.master),before=copy(h.slots),journal=h.journal();
    const v=await previewMoved(h,cancel);
    h.slots[0].ck='concurrent-key';
    await a.rejects(h.ctl.confirm(v.token),{code:'Stale'});
    a.deepEqual(h.writes(),[]);
    a.equal(h.saves(),0);
    a.deepEqual(h.journal(),journal);
    a.deepEqual(h.master,master);
    a.deepEqual(h.slots,[{...before[0],ck:'concurrent-key'},before[1],before[2]]);
  });
}

function assertRecoveryReads(calls,master){
  a.deepEqual(calls.map(c=>c.op),['GetFolder','GetFolder','GetItem','GetItem','GetItem']);
  a.deepEqual(calls.slice(0,2).map(c=>c.body.match(/<m:FolderIds>(.*?)<\/m:FolderIds>/)?.[1]),[
    '<t:DistinguishedFolderId Id="calendar"></t:DistinguishedFolderId>',
    `<t:DistinguishedFolderId Id="calendar"><t:Mailbox><t:EmailAddress>${OWNER}</t:EmailAddress></t:Mailbox></t:DistinguishedFolderId>`
  ]);
  a.deepEqual(calls.slice(2).map(c=>references(c.body)),[
    [{tag:'ItemId',attrs:{Id:MASTER}}],
    [{tag:'OccurrenceItemId',attrs:{RecurringMasterId:MASTER,ChangeKey:master.ck,InstanceIndex:'1'}}],
    [{tag:'ItemId',attrs:{Id:slotId(0)}}]
  ]);
}

async function lostResponse(cancel,loss,audience){
  const h=audience===sendAll?bootMovedMeeting(false,loss):boot({seedJournal:true,...loss});
  const journal=h.journal(),master=copy(h.master),before=copy(h.slots);
  const v=await previewMoved(h,cancel,audience),afterPreview=h.detailReads.length;
  a.equal(v.audience,audience);
  if(audience===sendAll){
    a.deepEqual(copy(v.recipients),['b@dept.invalid','room@dept.invalid']);
    a.deepEqual(copy(v.resources),['room@dept.invalid']);
  }
  await a.rejects(h.ctl.confirm(v.token),{code:'OccurrenceUncertain'});
  const write=assertSingleWrite(h,cancel?'DeleteItem':'UpdateItem',0);
  a.equal(h.calls.at(-1),write);
  const attr=cancel?'SendMeetingCancellations':'SendMeetingInvitationsOrCancellations';
  a.ok(write.body.includes(`${attr}="${audience}"`));
  if(audience===sendAll){
    const reads=h.detailReads.slice(afterPreview).filter(r=>r.saves===0&&r.beforeWrite);
    for(const id of [MASTER,slotId(0)])a.ok(reads.some(r=>r.id===id));
    // Единственное сохранение — резерв без приватного состава, а не подтверждение доставки.
    a.equal(h.saves(),1);
  }
  return {h,journal,master,before,v,write};
}

function restart(h,transition){
  const snapshot=JSON.stringify({journal:h.journal(),master:h.master,slots:h.slots});
  const r=boot({snapshot,runtime:transition?newRuntime:undefined});
  if(transition)a.equal(JSON.stringify({journal:r.journal(),master:r.master,slots:r.slots}),snapshot);
  return r;
}

for(const [loseUpdate,when,external,audience='SendToNone',transition] of [
  ['before','до'],['after','после'],['after','после',true],['after','после',false,sendAll],
  ...(upgrade?[['after','после',false,'SendToNone',true]]:[])
]){
  test(`перенесённый Exception: ${audience}, потеря ответа ${when} применения UpdateItem, восстановление после ${transition?'обновления с 0.7.1':'перезапуска'}${external?' со сторонним изменением времени':''}`,async()=>{
    const {h,journal,master,before,v,write}=await lostResponse(false,{loseUpdate,runtime:transition?oldRuntime:undefined},audience);
    a.ok(write.body.includes(`<t:Start>${movedChange.start}</t:Start>`));
    a.ok(write.body.includes(`<t:End>${movedChange.end}</t:End>`));
    const applied=loseUpdate==='after';
    const slots=[applied?{...before[0],...movedChange,ck:'updated-key'}:before[0],before[1],before[2]];
    a.deepEqual(h.master,master);
    a.deepEqual(h.slots,slots);
    const alias=h.ctl.guard(h.b,MASTER,1),pending=h.journalAtWrite()[alias];
    const sig=h.ctl.sig(h.b,MASTER,master.ck,1,movedChange,audience);
    a.deepEqual(pending,{state:'pending',at:pending.at,orgOp:'occChange',item:MASTER,ck:master.ck,folder:FOLDER,
      occId:slotId(0),occCk:before[0].ck,recurrenceId:before[0].recurrenceId,index:1,date:dates[0],title:master.subject,
      old:copy(v.old),expected:movedChange,sig,audience,session:h.ctl.session});
    const waiting={...journal,[alias]:pending};
    a.deepEqual(h.journalAtWrite(),waiting);
    a.deepEqual(h.journal(),waiting);

    if(external){
      const third=times('2026-12-08','11:00','11:30');
      a.notDeepEqual(third,pending.old);
      a.notDeepEqual(third,pending.expected);
      Object.assign(h.slots[0],third,{ck:'external-key'});
      slots[0]={...before[0],...third,ck:'external-key'};
    }
    // В новый контекст передаём только сохранённый журнал и данные сервера, без ACK и предпросмотра.
    const r=restart(h,transition);
    a.notEqual(r.ctl.session,pending.session);
    a.deepEqual(r.master,master);
    a.deepEqual(r.slots,slots);
    const list=async()=>copy(await r.ctl.occPending(OWNER));
    const expected=[{id:MASTER,index:1,date:dates[0],kind:'occChange',title:master.subject,at:pending.at}];
    a.deepEqual(await list(),expected);
    await a.rejects(r.ctl.occRecover(OWNER,MASTER,1,'2026-12-08'),{code:'Stale'});
    if(transition)await a.rejects(r.ctl.occRecover(OWNER,MASTER,2,dates[0]),{code:'NothingPending'});
    a.deepEqual(await list(),expected);
    a.deepEqual(r.journal(),waiting);
    a.equal(r.saves(),0);
    a.deepEqual(r.calls,[]);

    const clickCheck=await pendingPage(r.ctl,'Изменение экземпляра',transition?newDir:xpiDir);
    a.deepEqual(r.calls,[]);
    a.deepEqual(r.journal(),waiting);
    a.equal(r.saves(),0);
    if(external){
      await clickCheck('uncertain');
      a.deepEqual(await list(),expected);
      a.deepEqual(r.journal(),waiting);
      a.equal(r.saves(),0);
      a.deepEqual(r.master,master);
      a.deepEqual(r.slots,slots);
      assertRecoveryReads(r.calls,master);

      // Сервер независимо вернулся к цели с новой версией того же исключения.
      Object.assign(r.slots[0],movedChange,{ck:'confirmed-key'});
      slots[0]={...before[0],...movedChange,ck:'confirmed-key'};
    }
    await clickCheck(applied?'applied':'retry');
    assertRecoveryReads(r.calls.slice(external?5:0),master);
    const final=r.journal();
    a.deepEqual(final,applied?{...journal,[sig]:{state:'sent',at:final[sig].at,verified:true}}:journal);
    a.deepEqual(await list(),[]);
    await a.rejects(r.ctl.occRecover(OWNER,MASTER,1,dates[0]),{code:'NothingPending'});
    a.equal(r.calls.length,external?10:5);
    a.equal(r.saves(),1);
    a.deepEqual(r.journal(),final);
    a.deepEqual(r.writes(),[]);
    a.deepEqual(r.master,master);
    a.deepEqual(r.slots,slots);
  });
}

// Подменяем только окружение вкладки. Решение и сообщение формируют контроллер и OrganizerUI.
async function pendingPage(ctl,action,dir){
  function element(tag){
    return {tag,dataset:{},value:'',textContent:'',children:[],
      append(child){this.children.push(child);},replaceChildren(){this.children=[];}};
  }
  const orgPending=element('div'),status=element('div'),calls=[],results=[];
  const nodes={owner:{value:OWNER},orgEvent:element('select'),orgPending,status};
  const api={
    orgList:()=>({items:[],pending:[]}),
    occPending(...args){calls.push(['occPending',...args]);return ctl.occPending(...args);},
    occRecover(...args){
      calls.push(['occRecover',...args]);
      const result=ctl.occRecover(...args);
      results.push(result);
      return result;
    }
  };
  const ctx=vm.createContext({api,$:id=>nodes[id],document:{createElement:element},
    work:fn=>fn(),tell:text=>{status.textContent=text;},RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
  vm.runInContext(read('organizer-ui.js',dir),ctx,{filename:'organizer-ui.js'});
  await ctx.OrganizerUI.list();
  a.deepEqual(calls,[['occPending',OWNER]]);
  function checkButton(){
    a.equal(orgPending.children.length,1);
    const [row]=orgPending.children;
    a.equal(row.textContent,`${action} 2026-12-07 «Планёрка» — результат не подтверждён. `);
    a.equal(row.children.length,1);
    const [button]=row.children;
    a.equal(button.tag,'button');
    a.equal(button.type,'button');
    a.equal(button.textContent,'Проверить чтением');
    a.equal(button.disabled,false);
    return button;
  }
  return async outcome=>{
    calls.length=0;
    status.textContent='';
    await checkButton().onclick();
    a.deepEqual(calls,[['occRecover',OWNER,MASTER,1,dates[0]],['occPending',OWNER]]);
    const result=results.shift();
    if(outcome==='missing'||outcome==='uncertain'){
      await a.rejects(result,{code:'OccurrenceUncertain'});
      a.equal(status.textContent,'Результат операции неизвестен. Ничего не отправлялось повторно. Проверьте состояние повторным чтением Exchange.');
      checkButton();
      return;
    }
    if(outcome==='applied'){
      a.deepEqual(copy(await result),{applied:true,verified:true});
      a.equal(status.textContent,'Экземпляр уже изменён на сервере. Повторной отправки не было.');
    }else{
      a.equal(outcome,'retry');
      a.deepEqual(copy(await result),{applied:false,retry:true});
      a.equal(status.textContent,'При чтении состояние экземпляра совпало с исходным. Блокировка снята. Повтор возможен только вручную, с новым подтверждением.');
    }
    a.equal(orgPending.children.length,0);
  };
}

for(const [loseDelete,when,audience='SendToNone',transition] of [
  ['before','до'],['after','после'],['after','после',sendAll],
  ...(upgrade?[['after','после','SendToNone',true]]:[])
]){
  test(`перенесённый Exception: ${audience}, потеря ответа ${when} применения DeleteItem, восстановление после ${transition?'обновления с 0.7.1':'перезапуска'}`,async()=>{
    const {h,journal,master,before,v}=await lostResponse(true,{loseDelete,runtime:transition?oldRuntime:undefined},audience);
    const missing=loseDelete==='after';
    const slots=[missing?null:before[0],before[1],before[2]];
    a.deepEqual(h.master,master);
    a.deepEqual(h.slots,slots);
    const alias=h.ctl.guard(h.b,MASTER,1),pending=h.journalAtWrite()[alias];
    const sig=crypto.createHash('sha256').update(JSON.stringify(['occ-cancel-v1',OWNER,MASTER,master.ck,1,audience])).digest('hex');
    a.deepEqual(pending,{state:'pending',at:pending.at,orgOp:'occCancel',item:MASTER,ck:master.ck,folder:FOLDER,
      occId:slotId(0),occCk:before[0].ck,recurrenceId:before[0].recurrenceId,index:1,date:dates[0],title:master.subject,
      old:copy(v.old),expected:null,sig,audience,session:h.ctl.session});
    const waiting={...journal,[alias]:pending};
    a.deepEqual(h.journalAtWrite(),waiting);
    a.deepEqual(h.journal(),waiting);

    const r=restart(h,transition);
    a.notEqual(r.ctl.session,pending.session);
    const list=async()=>copy(await r.ctl.occPending(OWNER));
    const expected=[{id:MASTER,index:1,date:dates[0],kind:'occCancel',title:master.subject,at:pending.at}];
    a.deepEqual(await list(),expected);
    await a.rejects(r.ctl.occRecover(OWNER,MASTER,1,'2026-12-08'),{code:'Stale'});
    await a.rejects(r.ctl.occRecover(OWNER,MASTER,2,dates[0]),{code:'NothingPending'});
    a.deepEqual(await list(),expected);
    a.deepEqual(r.journal(),waiting);
    a.equal(r.saves(),0);
    a.deepEqual(r.calls,[]);

    const clickCheck=await pendingPage(r.ctl,'Отмена экземпляра',transition?newDir:xpiDir);
    a.deepEqual(r.calls,[]);
    await clickCheck(missing?'missing':'retry');
    const reads=[{tag:'ItemId',attrs:{Id:MASTER}},
      {tag:'OccurrenceItemId',attrs:{RecurringMasterId:MASTER,ChangeKey:master.ck,InstanceIndex:'1'}}];
    if(missing){
      // Без ACK отсутствие слота не доказывает отмену даже при повторном чтении.
      a.deepEqual(r.journal(),waiting);
      a.deepEqual(await list(),expected);
      await clickCheck('missing');
      reads.push(...reads);
      a.deepEqual(await list(),expected);
      a.deepEqual(r.journal(),waiting);
      a.equal(r.saves(),0);
    }else{
      reads.push({tag:'ItemId',attrs:{Id:slotId(0)}});
      a.deepEqual(await list(),[]);
      await a.rejects(r.ctl.occRecover(OWNER,MASTER,1,dates[0]),{code:'NothingPending'});
      a.deepEqual(r.journal(),journal);
      a.equal(r.saves(),1);
    }
    a.deepEqual(r.calls.filter(c=>c.op==='GetItem').flatMap(c=>references(c.body)),reads);
    a.deepEqual(r.writes(),[]);
    a.deepEqual(r.master,master);
    a.deepEqual(r.slots,slots);
  });
}

test('изменение слота 1: один UpdateItem, мастер и соседние экземпляры не меняются',async()=>{
  const h=boot(),master=copy(h.master),before=copy(h.slots);
  const v=await h.preview(1);
  a.equal(v.index,2);
  a.deepEqual(h.writes(),[]);
  a.deepEqual(copy(await h.ctl.confirm(v.token)),verified);
  assertSingleWrite(h,'UpdateItem',1);
  a.deepEqual(h.master,master);
  a.deepEqual(h.slots,[before[0],{...before[1],...change,ck:'updated-key'},before[2]]);
});

test('отмена слота 2: один DeleteItem, мастер и соседние экземпляры остаются',async()=>{
  const h=boot(),master=copy(h.master),before=copy(h.slots);
  const v=await h.preview(2,true);
  a.equal(v.index,3);
  a.deepEqual(h.writes(),[]);
  a.deepEqual(copy(await h.ctl.confirm(v.token)),verified);
  assertSingleWrite(h,'DeleteItem',2);
  a.deepEqual(h.master,master);
  a.deepEqual(h.slots,[before[0],before[1],null]);
});

test('ACK соседнего исключения оставляет целевой слот в ожидании без новых SOAP-запросов',async()=>{
  const h=boot({siblingAck:true});
  const v=await h.preview(1);
  a.deepEqual(h.writes(),[]);
  a.deepEqual(copy(await h.ctl.confirm(v.token)),{accepted:true,verified:false,duplicate:false,slotStatus:'different-slot',ackIdDiffers:true});
  const write=assertSingleWrite(h,'UpdateItem',1);
  a.equal(h.calls.at(-1),write);
  const entries=h.journal(),pending=entries[h.ctl.guard(h.b,MASTER,2)];
  a.equal(pending?.state,'pending');
  a.equal(pending.occId,h.slots[1].id);
  a.equal(pending.recurrenceId,h.slots[1].recurrenceId);
  a.equal(pending.index,2);
  a.deepEqual(Object.keys(entries).sort(),[h.ctl.guard(h.b,MASTER,2),pending.sig].sort());
  a.deepEqual({...entries[pending.sig],at:0},{state:'sent',verified:false,at:0});
});

for(const {name,cancel=false,code,alter} of [
  {name:'неверный индекс',code:'SlotChanged',alter:(h,v)=>{h.ctl.previews.get(v.token).index=1;}},
  {name:'устаревший слот',code:'SlotChanged',alter:h=>{h.slots[1].recurrenceId=h.slots[0].recurrenceId;}},
  {name:'нет ChangeKey экземпляра',cancel:true,code:'InvalidResponse',alter:h=>{delete h.slots[2].ck;}}
]){
  test(`${name}: отказ до записи, журнал не меняется`,async()=>{
    const h=boot({seedJournal:true}),before=h.journal();
    const v=await h.preview(cancel?2:1,cancel);
    alter(h,v);
    await a.rejects(h.ctl.confirm(v.token),{code});
    a.deepEqual(h.writes(),[]);
    a.equal(h.saves(),0);
    a.deepEqual(h.journal(),before);
  });
}
