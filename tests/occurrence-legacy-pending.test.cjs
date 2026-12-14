/* Подтверждение и восстановление незавершённого изменения экземпляра: поддельный EWS и журнал в памяти. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');

const SRC=n=>fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8');
class Fault extends Error{constructor(code){super(code);this.code=code;}}
const date='2026-12-14',audience='SendToAllAndSaveCopy';
const old={start:date+'T09:00:00.000Z',end:date+'T09:30:00.000Z'};
const change={start:date+'T10:00:00.000Z',end:date+'T10:30:00.000Z'};
const copy=v=>JSON.parse(JSON.stringify(v));

function boot(occCk){
  const calls=[];let entries={},saves=0,tokens=0,times=old;
  const b={key:'a@dept.invalid',email:'a@dept.invalid',hash:'HASH-A',ready:true,backoff:0,c:{getProperty:()=>false}};
  const master={id:'m1',ck:'mk1',folder:'cal-primary',itemType:'RecurringMaster',uid:'u1',subject:'Планёрка',
    start:'2026-12-07T09:00:00.000Z',end:'2026-12-07T09:30:00.000Z',startTz:'UTC',allDay:false,cancelled:false,
    organizer:b.email,guests:['b@dept.invalid'],
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:'2026-12-07'}}};
  const occurrence=()=>({id:'o2',ck:'ok2',folder:master.folder,itemType:'Occurrence',seriesId:master.id,
    recurrenceId:old.start,uid:master.uid,organizer:master.organizer,cancelled:false,...times});
  const W={folderRequest:()=>'',parseFolder:()=>master.folder,
    seriesRequest:id=>({id}),
    series:(_parser,{id})=>{if(id===master.id)return master;a.equal(id,'o2');return occurrence();},
    occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),
    occurrenceRead:(_parser,{id,ck,index})=>{a.equal(id,master.id);a.equal(ck,master.ck);a.equal(index,2);return occurrence();},
    occurrenceChange:(id,ck,index,change,aud)=>({id,ck,index,change,aud}),
    occurrenceAck:()=>({id:'o2',ck:'ok2'})};
  const host={binding:k=>k===b.key?b:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>({}),parser:()=>({}),uuid:()=>'tok-'+(++tokens),
    hash:x=>crypto.createHash('sha256').update(String(x)).digest('hex'),refresh:()=>{},
    readJournal:async()=>copy(entries),saveJournal:async(_b,e)=>{saves++;entries=copy(e);},
    async call(_b,_auth,op,body){calls.push(op);
      if(op==='GetFolder'||op==='GetItem')return body;
      a.equal(op,'UpdateItem');a.equal(body.ck,master.ck);
      times=body.change;master.ck='mk2';return {};}};
  const OW={detailXml:id=>({id}),detail:(_parser,body)=>{
    const d=W.series(null,body);
    return {id:d.id,ck:d.ck,uid:d.uid,type:d.itemType,folder:d.folder,org:d.organizer,mine:'Organizer',
      allDay:false,meeting:true,sent:true,cancelled:false,complete:true,modify:true,
      att:master.guests.map(email=>({email,role:'Required'}))};}};
  const ctx=vm.createContext({Ews:{Fault},MeetingWire:W,OrganizerWire:OW,Intl,URL,console});
  for(const n of ['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'])
    vm.runInContext(SRC(n),ctx,{filename:n});
  const ctl=new ctx.OccurrenceController(host),index=2;
  const alias=ctl.guard(b,master.id,index),sig=ctl.sig(b,master.id,master.ck,index,change,audience);
  const record={state:'pending',at:Date.now(),orgOp:'occChange',item:master.id,ck:master.ck,folder:master.folder,
    occId:'o2',recurrenceId:old.start,index,date,title:master.subject,old,expected:change,sig,audience};
  if(occCk!==undefined)record.occCk=occCk;
  entries=copy({[alias]:record});
  return {ctl,host,b,calls,alias,sig,record,saves:()=>saves,tokens:()=>tokens,
    writes:()=>calls.filter(op=>op!=='GetFolder'&&op!=='GetItem').length,
    view:()=>ctl.occPreview(b.key,master.id,{date,change,audience})};
}

for(const [label,occCk] of [['без ChangeKey экземпляра',undefined],['с другим ChangeKey экземпляра','ok-old']]){
  test('подтверждение '+label+' оставляет незавершённую запись без отправки',async()=>{
    const h=boot(occCk),v=await h.view(),before=h.calls.length;
    await a.rejects(h.ctl.confirm(v.token),{code:'OccurrenceUncertain'});
    a.equal(h.writes(),0);
    a.equal(h.calls.length,before);
    a.equal(h.saves(),0);
    a.deepEqual(await h.host.readJournal(h.b),{[h.alias]:h.record});
    a.equal(h.tokens(),1);
    await a.rejects(h.ctl.confirm(v.token),{code:'PreviewExpired'});
  });
}

test('совпадающий ChangeKey экземпляра: одна запись и проверка чтением',async()=>{
  const h=boot('ok2'),v=await h.view();
  a.deepEqual(copy(await h.ctl.confirm(v.token)),{accepted:true,verified:true,duplicate:false});
  a.equal(h.writes(),1);
  a.deepEqual(h.calls.slice(-2),['UpdateItem','GetItem']);
  const entries=await h.host.readJournal(h.b);
  a.deepEqual(Object.keys(entries),[h.sig]);
  a.equal(entries[h.sig].state,'sent');
  a.equal(entries[h.sig].verified,true);
});

test('восстановление без ChangeKey экземпляра оставляет незавершённую запись без отправки',async()=>{
  const h=boot();
  await a.rejects(h.ctl.occRecover(h.b.key,h.record.item,h.record.index,h.record.date),{code:'OccurrenceUncertain'});
  a.equal(h.calls.length,0);
  a.equal(h.saves(),0);
  a.equal(h.tokens(),0);
  a.deepEqual(await h.host.readJournal(h.b),{[h.alias]:h.record});
});
