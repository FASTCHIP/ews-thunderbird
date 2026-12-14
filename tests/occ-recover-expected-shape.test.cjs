/* Форма записи ожидания: реальный контроллер, транспорт и журнал в памяти. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['zones.js','core.js','recurrence.js','meeting-controller.js',
  'organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const key='owner@example.invalid',id='master',ck='mk',folder='calendar',occId='occ',occCk='ok';
const first='2026-12-07',date='2026-12-14',index=2,audience='SendToNone';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const expected={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const hash=value=>createHash('sha256').update(value).digest('hex');
const alias=hash(JSON.stringify(['occ-lock-v1',key,id,index]));

function boot(orgOp,overrides={},applied=true){
  const cancel=orgOp==='occCancel';
  const sig=hash(JSON.stringify(cancel?['occ-cancel-v1',key,id,ck,index,audience]:
    ['occ-command-v1',key,id,ck,index,expected.start,expected.end,audience]));
  const pending={state:'pending',at:Date.now(),orgOp,item:id,ck,folder,occId,occCk,
    recurrenceId:old.start,index,date,old,expected:cancel?null:expected,sig,audience,
    session:'тестовый сеанс',...overrides};
  let bytes=Buffer.from(JSON.stringify({[alias]:pending},null,2)+'\n');
  const entries=()=>JSON.parse(bytes);
  const calls=[],writes=[];
  const box={key,email:key,hash:'mailbox',ready:true,c:{getProperty:()=>false}};
  const master={id,ck,folder,itemType:'RecurringMaster',uid:'series',organizer:key,startTz:'UTC',
    start:`${first}T09:00:00.000Z`,end:`${first}T09:30:00.000Z`,
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:first}}};
  const occ={id:occId,ck:occCk,folder,itemType:'Occurrence',uid:master.uid,organizer:key,
    seriesId:id,recurrenceId:old.start,cancelled:cancel&&applied,...(applied&&!cancel?expected:old)};
  const MeetingWire={folderRequest:()=>({folder}),parseFolder:(_,data)=>data,
    seriesRequest:item=>({id:item}),series:(_,data)=>data,
    occurrenceReadRequest:(masterId,masterCk,instance)=>({masterId,masterCk,index:instance}),
    occurrenceRead:(_,data)=>data};
  const ctx=createContext({Intl,URL,MeetingWire});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.OccurrenceController({
    binding:mailbox=>mailbox===key?box:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,hash,session:()=>pending.session,
    refresh:()=>{},readJournal:async()=>entries(),
    async saveJournal(_,next){bytes=Buffer.from(JSON.stringify(next));writes.push(bytes);},
    async call(_,__,op,body){
      calls.push(op);
      if(op==='GetFolder')return folder;
      assert.equal(op,'GetItem','неожиданная команда SOAP');
      if(body.id===id)return master;
      if(body.id!==occId)assert.deepEqual(body,{masterId:id,masterCk:ck,index});
      return occ;
    }
  });
  return {calls,writes,sig,entries,bytes:()=>Buffer.from(bytes),recover:()=>ctl.occRecover(key,id,index,date)};
}

async function rejectUnchanged(h,code){
  const before=h.bytes();
  await assert.rejects(h.recover(),{code});
  assert.deepEqual(h.calls,[],'без SOAP-вызовов');
  assert.deepEqual(h.writes,[],'без сохранений журнала');
  assert.deepEqual(h.bytes(),before,'байты журнала не изменились');
}

// Отрицательные контроли (мутации только в отдельной копии вне tests/):
// Без проверки old сценарий «old без end» восстановит квитанцию вместо отказа.
// Без проверки expected сценарий «expected без start» вернёт retry и удалит pending.
// После переноса guard за occState сценарий «old без start» вернёт нужный код,
// но провалит проверку отсутствия SOAP-вызовов.
for(const [orgOp,label,overrides,applied] of [
  ['occChange','нет old',{old:undefined},true],
  ['occChange','old не объект',{old:old.start},true],
  ['occChange','old без start',{old:{end:old.end}},true],
  ['occChange','old без end',{old:{start:old.start}},true],
  ['occChange','old.start — пустая строка',{old:{...old,start:''}},true],
  ['occChange','нет expected',{expected:undefined},true],
  ['occChange','expected не объект',{expected:null},true],
  ['occChange','expected без start',{expected:{end:expected.end}},false],
  ['occChange','expected без end',{expected:{start:expected.start}},true],
  ['occChange','expected.start — число',{expected:{...expected,start:42}},true],
  ['occChange','expected.start — пустая строка',{expected:{...expected,start:''}},true],
  ['occCancel','нет old',{old:undefined},true],
  ['occCancel','old.end — число',{old:{...old,end:42}},true],
]){
  test(`${orgOp}: ${label} — отказ до SOAP, байты журнала неизменны`,async()=>{
    await rejectUnchanged(boot(orgOp,overrides,applied),'OccurrenceUncertain');
  });
}

test('occChange: другая дата записи и повреждённый expected — Stale до SOAP',async()=>{
  await rejectUnchanged(boot('occChange',{date:first,expected:{end:expected.end}}),'Stale');
});

for(const [orgOp,label] of [['occCancel','expected равен null'],['occChange','полная запись']]){
  test(`${orgOp}: ${label} — восстановление записывает проверенную квитанцию`,async()=>{
    const h=boot(orgOp);
    assert.deepEqual({...await h.recover()},{applied:true,verified:true});
    assert.deepEqual(h.calls,['GetFolder','GetFolder','GetItem','GetItem','GetItem']);
    assert.equal(h.writes.length,1);
    const entries=h.entries();
    assert.deepEqual(Object.keys(entries),[h.sig]);
    assert.equal(entries[h.sig].state,'sent');
    assert.equal(entries[h.sig].verified,true);
  });
}
