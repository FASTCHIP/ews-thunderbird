/* Изоляция записи экземпляра: реальный контроллер и SOAP-запросы, сервер и журнал в памяти. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');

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

function boot({siblingAck=false,seedJournal=false}={}){
  const calls=[];
  let entries=seedJournal?{siblingReceipt:{state:'sent',at:Date.now(),verified:true}}:{};
  let saves=0;
  const common={folder:FOLDER,uid:'series-uid',subject:'Планёрка',organizer:OWNER,guests:[],cancelled:false,allDay:false};
  const master={...common,id:MASTER,ck:'master-key',itemType:'RecurringMaster',startTz:'UTC',
    ...times(dates[0],'09:00','09:30'),
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'count',start:dates[0],count:3}},
    exceptions:{modified:1,deleted:0}};
  const slots=dates.map((date,i)=>({...common,id:slotId(i),ck:`slot-key-${i}`,
    itemType:i===0?'Exception':'Occurrence',seriesId:MASTER,recurrenceId:at(date,'09:00'),
    ...times(i===0?'2026-12-08':date,'09:00','09:30')}));
  const ctx=vm.createContext({Intl,URL});
  for(const name of ['zones.js','core.js','recurrence.js','meeting-wire.js','meeting-controller.js',
    'organizer-controller.js','occurrence-controller.js']){
    vm.runInContext(fs.readFileSync('xpi/'+name,'utf8'),ctx,{filename:name});
  }
  const W=ctx.MeetingWire;
  // Чтение возвращает готовые записи; построение запросов и разбор ACK остаются реальными.
  W.series=W.occurrenceRead=W.parseFolder=(_,record)=>record;
  const b={key:OWNER,email:OWNER,hash:'mailbox',ready:true,backoff:0,c:{getProperty:()=>false}};
  const missing=()=>Object.assign(new Error('ErrorItemNotFound'),{code:'ErrorItemNotFound'});
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===OWNER?b:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>({}),parser:()=>({parseFromString:doc=>doc}),uuid:()=>'preview-token',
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
        return copy(item);
      }
      a.equal(ref?.tag,'OccurrenceItemId');
      const target=slots[index];
      a.ok(target,'запрошенный экземпляр существует');
      if(op==='UpdateItem'){
        for(const [field,tag] of [['start','Start'],['end','End']]){
          target[field]=body.match(new RegExp(`<t:${tag}>([^<]+)</t:${tag}>`))?.[1];
        }
        target.ck='updated-key';
        return reply(op,siblingAck?slots[0]:target);
      }
      a.equal(op,'DeleteItem');
      slots[index]=null;
      return reply(op);
    }
  });
  // Предпросмотр SendToNone сверяет идентичность и право записи по серверному GetItem;
  // записи здесь уже готовые, поэтому деталь отдаётся из той же фикстуры.
  ctl.orgDetail=async(_,id)=>{const d=slots.find(slot=>slot?.id===id)||master;
    return {...d,org:d.organizer,mine:'Organizer',type:d.itemType,allDay:false,
      meeting:true,sent:true,cancelled:false,modify:true,remove:true,complete:true,att:[]};};
  const preview=(i,cancel=false)=>{
    const input={date:dates[i],audience:'SendToNone'};
    return cancel?ctl.occCancelPreview(OWNER,MASTER,input):ctl.occPreview(OWNER,MASTER,{...input,change});
  };
  return {ctl,master,slots,calls,preview,b,journal:()=>copy(entries),saves:()=>saves,
    writes:()=>calls.filter(({op})=>op!=='GetItem'&&op!=='GetFolder')};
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

const verified={accepted:true,verified:true,duplicate:false};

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
