'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {createContext,runInContext}=require('node:vm');

const now=Date.UTC(2026,11,13,12),date='2026-12-14';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const receipt={state:'sent',at:now,verified:true};
const readsBeforeFinish=['GetFolder','GetFolder','GetItem','GetItem','GetItem'];
const sources=['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});

function setup(){
  const box={key:'box',hash:'box',email:'owner@example.invalid',ready:true,c:{getProperty:()=>false}};
  const master={id:'master',ck:'master-key',folder:'calendar',itemType:'RecurringMaster',uid:'series',
    subject:'Серия',organizer:box.email,startTz:'UTC',...old,
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:date}}};
  const p={key:box.key,kind:'occurrence',id:master.id,ck:master.ck,folder:master.folder,
    occId:'occ',occCk:'occ-key',recurrenceId:old.start,index:1,date,old,change,audience:'SendToNone'};
  // Чтение видит уже применённое изменение: submit должен дойти до occFinish без повторного POST.
  const occurrence={id:p.occId,ck:p.occCk,folder:p.folder,itemType:'Occurrence',uid:master.uid,
    organizer:box.email,seriesId:master.id,recurrenceId:p.recurrenceId,cancelled:false,...change};
  const parse=(_parser,response)=>response;
  const ctx=createContext({Intl,Date:class extends Date{static now(){return now;}},MeetingWire:{
    folderRequest:()=>({}),parseFolder:parse,seriesRequest:id=>({id}),series:parse,
    occurrenceReadRequest:()=>({id:p.occId}),occurrenceRead:parse,
    occurrenceChange:(_id,_ck,_index,times)=>times,occurrenceAck:parse,
  }});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const soap={reads:[],writes:[]},savedCounts=[];
  let bytes;
  const seed=entries=>{bytes=Buffer.from(JSON.stringify(entries));};
  const journal=()=>JSON.parse(bytes.toString('utf8'));
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===box.key?box:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>({}),parser:()=>null,refresh:()=>{},session:()=>'session',
    hash:value=>createHash('sha256').update(value).digest('hex'),readJournal:async()=>journal(),
    saveJournal:async(_,next)=>{savedCounts.push(Object.keys(next).length);seed(next);},
    call:async(_,__,op,body)=>{
      if(op==='GetFolder'){soap.reads.push(op);return master.folder;}
      if(op==='GetItem'){
        soap.reads.push(op);
        if(body.id===master.id)return master;
        assert.equal(body.id,p.occId);
        return occurrence;
      }
      soap.writes.push(op);
      assert.fail('Неожиданная запись SOAP: '+op);
    },
  });
  const alias=ctl.guard(box,p.id,p.index),sig=ctl.sig(box,p.id,p.ck,p.index,change,p.audience);
  const pending={state:'pending',at:now,orgOp:'occChange',item:p.id,ck:p.ck,folder:p.folder,
    occId:p.occId,occCk:p.occCk,recurrenceId:p.recurrenceId,index:p.index,date,title:master.subject,
    old,expected:change,sig,audience:p.audience,session:ctl.session};
  return {alias,sig,pending,soap,savedCounts,seed,journal,bytes:()=>Buffer.from(bytes),
    submit:(checked=true)=>ctl.occSubmit(checked?{...p,binding:box}:p),
    recover:()=>ctl.occRecover(box.key,p.id,p.index,date),
    list:async()=>Array.from(await ctl.occPending(box.key),entry=>({...entry}))};
}

function filled(count){
  return Object.fromEntries(Array.from({length:count},(_,i)=>[
    i.toString(16).padStart(64,'0'),{state:'sent',at:now,verified:false},
  ]));
}

async function finish(h,checked){
  assert.deepEqual({...await h.submit(checked)},{accepted:true,duplicate:true,verified:true});
  assert.deepEqual(h.soap.reads,readsBeforeFinish);
  assert.deepEqual(h.soap.writes,[]);
}

// Сдвиг лимита вниз (>= 4095) отклонит последнюю допустимую квитанцию.
test('occFinish добавляет ровно одну квитанцию к 4095 записям',async()=>{
  const h=setup(),entries=filled(4095);
  h.seed(entries);
  await finish(h);
  assert.deepEqual(h.savedCounts,[4096]);
  assert.deepEqual(h.journal(),{...entries,[h.sig]:receipt});
});

// Замена >= на > пропустит 4097-ю запись вместо JournalFull.
test('occFinish при 4096 записях без alias и sig не пишет ни в SOAP, ни в журнал',async()=>{
  const h=setup(),entries=filled(4096);
  assert.equal(Object.hasOwn(entries,h.alias),false);
  assert.equal(Object.hasOwn(entries,h.sig),false);
  h.seed(entries);
  const before=h.bytes();
  await assert.rejects(h.submit(),{code:'JournalFull'});
  assert.deepEqual(h.soap.reads,readsBeforeFinish);
  assert.deepEqual(h.soap.writes,[]);
  assert.deepEqual(h.savedCounts,[]);
  assert.deepEqual(h.bytes(),before);
});

// Без исключения для существующего alias замена ошибочно даст JournalFull;
// без удаления alias число ключей вырастет до 4097.
test('occFinish при 4096 записях заменяет существующий alias квитанцией',async()=>{
  const h=setup(),others=filled(4095);
  h.seed({...others,[h.alias]:h.pending});
  await finish(h);
  assert.deepEqual(h.savedCounts,[4096]);
  assert.deepEqual(h.journal(),{...others,[h.sig]:receipt});
});

// Удаление фильтра state покажет sent с историческими полями, удаление фильтра orgOp — чужой pending.
test('occPending показывает только pending для occChange и occCancel',async()=>{
  const h=setup();
  h.seed({[h.alias]:h.pending,
    cancel:{...h.pending,item:'cancel-master',orgOp:'occCancel',expected:null,title:'Отмена'},
    sent:{...h.pending,item:'sent-master',state:'sent'},
    other:{...h.pending,item:'other-master',orgOp:'cancel'},
  });
  assert.deepEqual(await h.list(),[
    {id:'master',index:1,date,kind:'occChange',title:'Серия',at:now},
    {id:'cancel-master',index:1,date,kind:'occCancel',title:'Отмена',at:now},
  ]);
  assert.deepEqual(h.savedCounts,[]);
});

// Если occFinish оставит alias, операция останется видимой; если не запишет sig, потеряется квитанция.
test('после occFinish восстановленная операция исчезает из occPending, квитанция остаётся',async()=>{
  const h=setup();
  h.seed({[h.alias]:h.pending});
  assert.deepEqual(await h.list(),[{id:'master',index:1,date,kind:'occChange',title:'Серия',at:now}]);
  assert.deepEqual({...await h.recover()},{applied:true,verified:true});
  assert.deepEqual(await h.list(),[]);
  assert.deepEqual(h.journal(),{[h.sig]:receipt});
  assert.deepEqual(h.savedCounts,[1]);
  assert.deepEqual(h.soap.reads,readsBeforeFinish);
  assert.deepEqual(h.soap.writes,[]);
});

for(const checked of [true,false]){
  // Без проверки state в occWriteChecked или journal старый pending исчезнет из сохранённого
  // журнала. Замена < на <= также удалит квитанцию ровно 400-дневной давности.
  test(`очистка старше 400 дней сохраняет pending (${checked?'occWriteChecked':'journal'})`,async()=>{
    const h=setup(),boundary=now-400*86400000;
    const oldPending={...h.pending,item:'old-master',at:boundary-1};
    const boundaryReceipt={...receipt,at:boundary};
    h.seed({oldPending,expired:{...receipt,at:boundary-1},boundary:boundaryReceipt});
    await finish(h,checked);
    assert.deepEqual(h.savedCounts,[3]);
    assert.deepEqual(h.journal(),{oldPending,boundary:boundaryReceipt,[h.sig]:receipt});
    assert.deepEqual(await h.list(),[{id:'old-master',index:1,date,kind:'occChange',title:'Серия',at:boundary-1}]);
  });
}
