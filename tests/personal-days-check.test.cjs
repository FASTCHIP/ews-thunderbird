'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs'),{createHash}=require('node:crypto');
const owner='me@example.invalid',zone='Eastern Standard Time',iana='America/New_York';
const source=['zones','recurrence','core','meeting-wire','meeting-controller'].map(f=>fs.readFileSync(`xpi/${f}.js`,'utf8')).join('\n');
async function setup(t,z=zone,start='2025-03-09',end='2025-03-10',allDay=true,expectedSeq=0n){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:allDay,startTz:z,a:start,b:end};
  const item={id:'i',ck:'v',subject:row.title,folder:'f',organizer:owner,start,end,allDay,startTz:z,endTz:z};
  const s={row,item,b:{key:'k',gen:1,email:owner,ready:true,c:{getProperty:()=>false},rows:[row]},calls:[]};
  const ctx=vm.createContext({writeRestricted:()=>!!s.blocked});vm.runInContext(source,ctx);
  const step=op=>{s.calls.push(op);if(s.at===s.calls.length)s.change();};
  const ctl=new ctx.MeetingController({binding:()=>s.b,ownerStillMatches:()=>true,offline:()=>false,parser:()=>null,
    hash:v=>createHash('sha256').update(v).digest('hex'),credentials:async()=>step('auth'),
    async call(b,auth,op,body){step(op);return body;}});
  ctl.W={...ctx.MeetingWire,parseFolder:()=>'f',personalRead:(p,x,d,f,zones)=>{a.equal(zones,true);return item;},
    personalModifyFolder:(p,x)=>{a.match(x,/EffectiveRights/);return 'f';},
    personalModifyRead:(p,x,zones)=>{a.match(x,/EffectiveRights/);a.equal(zones,true);return item;}};
  const view=await ctl.personalInspect('k','i');s.calls.length=0;
  const args=['k','i',start,end,z,'2025-11-02','2025-11-02',view.revision];
  t.after(()=>{for(const m of [ctl.previews,ctl.personalEdits,ctl.activePersonalEdits,ctl.locks,ctl.journalQueues])a.equal(m.size,0);
    a.equal(ctl.personalEditSeq,expectedSeq);});
  return Object.assign(s,{ctx,view,args,ctl,run:()=>ctl.personalDaysCheck(...args)});
}
test('Windows и IANA: сутки 23 и 25 часов, обе конечные даты исключающие',async t=>{
  for(const zoneId of [zone,iana]){
    const s=await setup(t,zoneId),snapshot=structuredClone([s.item,s.row]);
    for(const key of ['startZone','endZone'])a.deepEqual(structuredClone(s.view[key]),{id:zoneId,timeZone:iana});
    const wall=t.mock.method(s.ctx.Recurrence,'utcToWall');
    a.deepEqual(structuredClone(await s.run()),{owner,zoneId,before:{start:'2025-03-09',end:'2025-03-10'},after:{start:'2025-11-02',end:'2025-11-03'}});
    a.deepEqual(wall.mock.calls.map(c=>c.arguments[0]).sort(),['2025-03-09T05:00:00.000Z','2025-03-10T04:00:00.000Z','2025-11-02T04:00:00.000Z','2025-11-03T05:00:00.000Z']);
    a.deepEqual(s.calls,['auth','GetFolder','GetFolder','GetItem']);a.deepEqual([s.item,s.row],snapshot);
    s.args.splice(5,2,'2028-02-28','2028-02-29');a.equal((await s.run()).after.end,'2028-03-01');
  }
});
test('Арность, пустые строки, формат, порядок, переполнение и прежние даты',async t=>{
  const s=await setup(t),v=s.args;
  for(const args of [v.slice(0,7),[...v,null],...v.flatMap((_,i)=>[v.with(i,''),v.with(i,1)]),
    v.with(7,'bad'),v.with(2,'2025-03-09Z'),v.with(5,'2025-02-29'),v.with(6,'9999-12-31'),v.with(6,'2025-11-01'),
    v.with(5,v[2]).with(6,v[2])])await a.rejects(s.ctl.personalDaysCheck(...args),{code:'InvalidDraft'});
});
test('Пропуск и повтор полуночи на любой границе; неверное обратное преобразование',async t=>{
  for(const [prev,date,next] of [['2025-03-08','2025-03-09','2025-03-10'],['2025-11-01','2025-11-02','2025-11-03']]){
    for(const [start,end,first,last] of [[date,next,next,next],[prev,date,next,next],['2025-01-01','2025-01-02',date,next],['2025-01-01','2025-01-02',prev,prev]]){
      const s=await setup(t,'America/Havana',start,end);s.args.splice(5,2,first,last);
      await a.rejects(s.run(),{code:'InvalidDraft'});
    }
  }
  const s=await setup(t);s.ctx.Recurrence.utcToWall=()=>({date:s.args[2],time:'01:00:00'});
  await a.rejects(s.run(),{code:'InvalidDraft'});
});
test('Нет преобразования обычного события, подмены зоны, владельца или версии',async t=>{
  const timed=await setup(t,zone,'2025-03-09T05:00:00Z','2025-03-10T04:00:00Z',false);
  timed.args.splice(2,2,'2025-03-09','2025-03-10');await a.rejects(timed.run());
  for(const patch of [{startTz:iana},{endTz:undefined},{endTz:iana},{organizer:''},{ck:'x'},{subject:'Другое'},
    {allDay:false},{folder:'g'},{start:'2025-03-08'},{end:'2025-03-11'}]){
    const s=await setup(t);Object.assign(s.item,patch);await a.rejects(s.run());
  }
  for(const [i,value] of [[2,'2025-03-08'],[3,'2025-03-11'],[7,'0'.repeat(64)]]){
    const s=await setup(t);s.args[i]=value;await a.rejects(s.run(),{code:'Stale'});
  }
});
test('Запрет и смена привязки или версии останавливают чтение',async t=>{
  const blocked=await setup(t);blocked.blocked=true;await a.rejects(blocked.run(),{code:'BETA_READONLY'});a.deepEqual(blocked.calls,[]);
  for(const at of [1,2,3,4])for(const [code,change] of [['BETA_READONLY',s=>s.blocked=true],['Stale',s=>s.row.ck='x'],['PreviewExpired',s=>s.b={...s.b}]]){
    const s=await setup(t);s.at=at;s.change=()=>change(s);await a.rejects(s.run(),{code});a.equal(s.calls.length,at);
  }
});
const expired={code:'PreviewExpired'},busy={code:'Uncertain'};
async function intent(t,count=1n){
  const s=await setup(t,zone,undefined,undefined,true,count),{ctl:c}=s,h=c.h,writes=[],call=h.call;
  s.b.hash=h.hash('box');
  const alias=h.hash(JSON.stringify(['personal-edit-lock-v1',s.b.hash,'i']));
  h.uuid=()=>'same';
  h.readJournal=async()=>{s.calls.push('journal');await s.wait;return s.busy?{[alias]:{state:'pending'}}:{};};
  h.saveJournal=()=>writes.push('journal');
  h.call=(b,auth,op,body)=>{if(!['GetFolder','GetItem'].includes(op))writes.push(op);return call(b,auth,op,body);};
  t.after(()=>a.deepEqual(writes,[]));
  return Object.assign(s,{stage:()=>c.personalDaysStage(...s.args),take:token=>c.personalDaysTake(token),
    async subject(){
      const read=t.mock.method(c.W,'personalModifyRead',(p,x,zones)=>{
        a.match(x,/EffectiveRights/);a.equal(zones,false);return s.item;
      });
      try{return await c.personalSubjectStage('k','i',s.item.subject,'Итоги',s.view.revision);}
      finally{read.mock.restore();}
    }});
}
test('Stage и Take: две строгие сверки, независимые даты и одноразовый токен',async t=>{
  const s=await intent(t),read=['auth','GetFolder','GetFolder','GetItem'],order=['journal',...read,'journal'];
  const expected=structuredClone(await s.run());a.deepEqual(s.calls.splice(0),read);
  for(const args of [s.args.slice(1),[...s.args,null],s.args.with(5,'2025-02-29'),s.args.with(4,' ')])
    await a.rejects(s.ctl.personalDaysStage(...args),{code:'InvalidDraft'});
  const p=await s.stage(),{token}=p;a.equal(typeof token,'string');a.equal(s.ctl.personalEdits.get(token).field,'days');
  a.deepEqual(structuredClone(p),{...expected,token});a.deepEqual(s.calls.splice(0),order);
  p.after.end='2026-01-01';const first=s.take(token);await a.rejects(s.take(token),expired);
  a.deepEqual(structuredClone(await first),expected);await a.rejects(s.take(token),expired);a.deepEqual(s.calls,order);
});
test('Discard и изоляция чужих Take и Confirm',async t=>{
  const s=await intent(t,8n),c=s.ctl,{token}=await s.stage();
  a.equal(c.personalTimeDiscard(token),false);a.equal(c.personalDaysDiscard(token),true);
  a.equal(c.personalDaysDiscard(token),false);await a.rejects(s.take(token),expired);
  const other=await s.subject();a.equal(c.personalDaysDiscard(other.token),false);await a.rejects(s.take(other.token),expired);
  for(const method of ['SubjectTake','DeleteTake','SubjectConfirm','LocationConfirm','TimeConfirm','DeleteConfirm']){
    const p=await s.stage();s.calls.length=0;await a.rejects(c['personal'+method](p.token),expired);
    await a.rejects(s.take(p.token),expired);a.deepEqual(s.calls,[]);
  }
});
test('Take повторно проверяет версию, зоны, полуночи, права, режим и привязку',async t=>{
  for(const [code,change] of [['Stale',s=>s.item.ck='x'],['Stale',s=>s.item.endTz=iana],['Stale',s=>s.row.startTz=iana],
    ['InvalidDraft',s=>s.ctx.Recurrence.utcToWall=()=>({})],['PreviewExpired',s=>s.b={...s.b}],
    ['PreviewExpired',(s,p)=>s.ctl.personalEdits.get(p.token).expires=0],['BETA_READONLY',s=>s.blocked=true],
    ['AccessDenied',s=>s.ctl.W.personalModifyRead=()=>s.ctl.fail('AccessDenied')]]){
    const s=await intent(t),p=await s.stage();change(s,p);
    await a.rejects(s.take(p.token),{code});await a.rejects(s.take(p.token),expired);
  }
});
test('Занятый журнал до и после чтения запрещает Stage и Take',async t=>{
  for(const take of [false,true])for(const late of [false,true]){
    const s=await intent(t,take?1n:0n),p=take&&await s.stage();s.calls.length=0;
    if(late){s.at=5;s.change=()=>s.busy=true;}else s.busy=true;
    await a.rejects(take?s.take(p.token):s.stage(),busy);
    if(!late)a.deepEqual(s.calls,['journal']);if(take)await a.rejects(s.take(p.token),expired);
  }
});
test('Общая блокировка до чтения журнала и отзыв в ожидании',async t=>{
  const s=await intent(t,2n),p=await s.stage(),other=await s.subject();s.calls.length=0;
  let release;s.wait=new Promise(resolve=>{release=resolve;});
  const first=s.take(p.token);
  const second=a.rejects(s.ctl.personalSubjectConfirm(other.token),busy);
  await new Promise(resolve=>setImmediate(resolve));s.ctl.revokePreviews('k');release();
  await a.rejects(first,expired);await second;a.deepEqual(s.calls,['journal']);
});
test('Wire: зоны только по запросу, отсутствие конечной зоны не мешает просмотру',async t=>{
  const {ctx:{MeetingWire:W,Ews:{soap,m,t:ns}}}=await setup(t);
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(x=>x.textContent).join(''),getAttribute:k=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  const parser=(strict,withEnd)=>{
    const fields=[n('ItemId',[],{Id:'i',ChangeKey:'v'}),n('ParentFolderId',[],{Id:'f'}),n('CalendarItemType','Single'),
      n('IsMeeting','false'),n('IsRecurring','false'),n('IsCancelled','false'),n('IsAllDayEvent','true'),
      n('Start','2025-03-09T05:00:00Z'),n('End','2025-03-10T04:00:00Z'),n('StartTimeZone',[],{Id:zone}),
      n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])])];
    if(withEnd)fields.push(n('EndTimeZone',[],{Id:zone}));
    if(strict)fields.push(n('EffectiveRights',[n('Read','true'),n('Modify','true')]));
    const box=n('Items',[n('CalendarItem',fields)],{},m),msg=n('GetItemResponseMessage',[n('ResponseCode','NoError',{},m),box],{ResponseClass:'Success'},m);
    const response=n('GetItemResponse',[n('ResponseMessages',[msg],{},m)],{},m);
    return {parseFromString:()=>({documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)})};
  };
  for(const strict of [false,true])for(const withEnd of [false,true])for(const zones of [false,true]){
    const p=parser(strict,withEnd),d=strict?W.personalModifyRead(p,'<xml/>',zones):W.personalRead(p,'<xml/>',false,false,zones);
    a.equal(d.startTz,zones?zone:undefined);a.equal(d.endTz,zones&&withEnd?zone:undefined);
  }
});
