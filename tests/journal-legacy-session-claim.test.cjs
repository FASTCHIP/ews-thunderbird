/* Совместимость pending экземпляра без session: реальный контроллер, поддельные SOAP и журнал. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {createContext,runInContext}=require('node:vm');

const now=Date.UTC(2026,11,13,12),date='2026-12-14',audience='SendToAllAndSaveCopy';
const old={start:date+'T09:00:00.000Z',end:date+'T09:30:00.000Z'};
const change={start:date+'T10:00:00.000Z',end:date+'T10:30:00.000Z'};
const hash=value=>createHash('sha256').update(value).digest('hex');
const copy=value=>JSON.parse(JSON.stringify(value));
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function boot(){
  const bindings=new Map(),server=new Map(),entries=new Map(),saves=new Map(),calls=[];
  const W={folderRequest:()=>null,parseFolder:(_,body)=>body,
    seriesRequest:id=>({id}),series:(_,body)=>body,
    occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),occurrenceRead:(_,body)=>body,
    occurrenceChange:(id,ck,index,change,audience)=>({id,ck,index,change,audience}),occurrenceAck:(_,body)=>body};
  const OrganizerWire={detailXml:id=>({id}),detail:(_,row)=>({
    ...row,type:row.itemType,org:row.organizer,mine:'Organizer',allDay:false,
    meeting:true,sent:true,modify:true,complete:true,att:[{role:'Required',email:'guest@dept.invalid'}]
  })};
  const ctx=createContext({Ews:{Fault},MeetingWire:W,OrganizerWire,Intl,URL,Date:class extends Date{static now(){return now;}}});
  for(const name of ['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js']){
    const filename='xpi/'+name;
    runInContext(readFileSync(filename,'utf8'),ctx,{filename});
  }
  const read=b=>copy(entries.get(b.hash)||{});
  const ctl=new ctx.OccurrenceController({binding:key=>bindings.get(key),offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>({}),parser:()=>null,session:()=>'current-session',hash,refresh:()=>{},
    readJournal:async b=>read(b),saveJournal:async(b,value)=>{
      saves.set(b.hash,(saves.get(b.hash)||0)+1);entries.set(b.hash,copy(value));
    },
    async call(b,_auth,op,body){
      calls.push({hash:b.hash,op});
      const {master,occ}=server.get(b.hash);
      if(op==='GetFolder')return master.folder;
      if(op==='GetItem'){
        if(body.id===occ.id)return {...occ};
        assert.equal(body.id,master.id);
        if(!Object.hasOwn(body,'index'))return {...master};
        assert.equal(body.ck,master.ck);
        assert.equal(body.index,2);
        return {...occ};
      }
      assert.equal(op,'UpdateItem');
      assert.deepEqual(body,{id:master.id,ck:master.ck,index:2,change,audience});
      Object.assign(occ,body.change);master.ck='mk2';
      return {id:occ.id};
    }});
  assert.equal(ctl.startedAt,now);

  function mailbox(label){
    const ownerHash=hash(label),b={hash:ownerHash,key:'ews-reader://mailbox/'+ownerHash,
      email:label+'@dept.invalid',ready:true,c:{getProperty:()=>false}};
    const common={folder:'cal-primary',uid:'u1',organizer:b.email,cancelled:false};
    const master={...common,id:'m1',ck:'mk1',itemType:'RecurringMaster',subject:'Планёрка',startTz:'UTC',
      start:'2026-12-07T09:00:00.000Z',end:'2026-12-07T09:30:00.000Z',guests:['guest@dept.invalid'],
      recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:'2026-12-07'}}};
    const occ={...common,id:'o2',ck:'ok2',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start,...old};
    bindings.set(b.key,b);server.set(b.hash,{master,occ});
    const p={key:b.key,binding:b,kind:'occurrence',id:master.id,ck:master.ck,folder:master.folder,
      roster:['Required guest@dept.invalid'],
      occId:occ.id,occCk:occ.ck,recurrenceId:occ.recurrenceId,index:2,date,old,change,audience};
    const alias=ctl.guard(b,p.id,p.index),sig=ctl.sig(b,p.id,p.ck,p.index,p.change,p.audience);
    const legacy={state:'pending',at:ctl.startedAt-1,orgOp:'occChange',item:p.id,ck:p.ck,folder:p.folder,
      occId:p.occId,occCk:p.occCk,recurrenceId:p.recurrenceId,index:p.index,date,title:master.subject,old,expected:change,sig,audience};
    return {b,p,alias,sig,legacy,read:()=>read(b),saves:()=>saves.get(b.hash)||0,
      seed:record=>entries.set(b.hash,copy({[alias]:record}))};
  }
  return {ctl,calls,mailbox};
}

async function rejectsUnchanged(h,box,record){
  box.seed(record);
  await assert.rejects(h.ctl.occSubmit(box.p),{code:'OccurrenceUncertain'});
  assert.deepEqual(h.calls,[],'ни чтений SOAP, ни POST');
  assert.equal(box.saves(),0);
  assert.deepEqual(box.read(),{[box.alias]:record});
}

async function postsOnce(h,box){
  assert.deepEqual(copy(await h.ctl.occSubmit(box.p)),{accepted:true,verified:true,duplicate:false});
  assert.deepEqual(h.calls.filter(({op})=>op!=='GetFolder'&&op!=='GetItem'),[{hash:box.b.hash,op:'UpdateItem'}]);
  assert.equal(box.saves(),3);
  assert.deepEqual(box.read(),{[box.sig]:{state:'sent',at:now,verified:true}});
}

test('pending без session строго до запуска блокирует совпадающий occSubmit',async()=>{
  const h=boot(),box=h.mailbox('a');
  await rejectsUnchanged(h,box,box.legacy);
});

test('pending без session строго после запуска блокирует команду с чужой сигнатурой',async()=>{
  const h=boot(),box=h.mailbox('a');
  const other={start:date+'T11:00:00.000Z',end:date+'T11:30:00.000Z'};
  const sig=h.ctl.sig(box.b,box.p.id,box.p.ck,box.p.index,other,audience);
  assert.notEqual(sig,box.sig);
  await rejectsUnchanged(h,box,{...box.legacy,at:now+1,sig,expected:other});
});

test('pending без session в момент запуска: совпадающая команда доходит до POST',async()=>{
  const h=boot(),box=h.mailbox('a');
  // Известная щель эвристики, не подтверждение безопасности. Замена < на <= блокирует этот POST.
  box.seed({...box.legacy,at:h.ctl.startedAt});
  await postsOnce(h,box);
});

test('pending без session строго после запуска: совпадающая команда тоже доходит до POST',async()=>{
  const h=boot(),box=h.mailbox('a');
  // Более позднее время само по себе не блокирует: выше отказ даёт несовпадение sig.
  box.seed({...box.legacy,at:now+1});
  await postsOnce(h,box);
});

for(const field of ['folder','recurrenceId']){
  test('pending без session и без '+field+' блокирует корректную команду до SOAP',async()=>{
    const h=boot(),box=h.mailbox('a'),{[field]:_missing,...record}=box.legacy;
    await rejectsUnchanged(h,box,record);
  });
}

test('folder отсутствует и в записи, и в команде: отказ при проверке папки до POST',async()=>{
  const h=boot(),box=h.mailbox('a'),{folder:_recordFolder,...record}=box.legacy;
  const {folder:_commandFolder,...incomplete}=box.p;
  box.seed(record);
  // Без pend.folder в эвристике этот случай даст OccurrenceUncertain вместо WrongFolder.
  // При корректной команде отсутствие folder в записи отсекается раньше, по несовпадению полей.
  await assert.rejects(h.ctl.occSubmit(incomplete),{code:'WrongFolder'});
  assert.deepEqual(h.calls.map(({op})=>op),['GetFolder','GetFolder','GetItem']);
  assert.equal(box.saves(),0);
  assert.deepEqual(box.read(),{[box.alias]:record});
});

test('pending с тем же session доходит до POST ровно один раз даже при раннем at',async()=>{
  const h=boot(),box=h.mailbox('a');
  box.seed({...box.legacy,session:h.ctl.session});
  await postsOnce(h,box);
});

test('старая запись в одном журнале не мешает команде для другого hash',async()=>{
  const h=boot(),a=h.mailbox('a'),b=h.mailbox('b');
  assert.notEqual(a.b.hash,b.b.hash);
  await rejectsUnchanged(h,a,a.legacy);
  await postsOnce(h,b);
  assert.ok(h.calls.every(call=>call.hash===b.b.hash));
  assert.equal(a.saves(),0);
  assert.deepEqual(a.read(),{[a.alias]:a.legacy});
});
