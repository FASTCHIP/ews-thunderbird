'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync('xpi/meeting-controller.js','utf8');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const owner='me@example.invalid',subject='Планы',expired={code:'PreviewExpired'},busy={code:'Uncertain'};
const order=['journal','auth','GetFolder','Read+Delete','GetFolder','Read+Delete','GetItem','Read+Delete:item','journal'];
class Fault extends Error{constructor(code){super(code);this.code=code;}}
async function setup(t,allDay=false){
  const start=allDay?'2030-01-02':'2030-01-02T10:00:00Z',end=allDay?'2030-01-03':'2030-01-02T11:00:00Z';
  const row={id:'i',ck:'v',title:subject,itemType:'Single',cancelled:false,guests:[],dateOnly:allDay,startTz:'UTC',a:start,b:end};
  const s={now:1000,log:[],entries:{},restricted:false,view:{owner,subject,start,end,allDay},
    b:{key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]},
    item:{id:'i',ck:'v',subject,folder:'f',organizer:owner,start,end,allDay,location:'Зал'}};
  const step=name=>{s.log.push(name);s.hook?.(name);};
  const writes=[];
  const host={hash,uuid:()=>'same',binding:key=>key==='k'?s.b:null,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({}),
    credentials:async()=>step('auth'),call:async(b,auth,op)=>{if(!['GetFolder','GetItem'].includes(op))writes.push(op);step(op);},
    readJournal:async()=>{step('journal');return {...s.entries};},saveJournal:()=>writes.push('journal')};
  const W={folderRequest:()=>'',parseFolder:()=>'f',personalReadRequest:()=>'',personalRead:()=>s.item};
  const C=vm.runInNewContext(source+'\nMeetingController',{MeetingWire:W,Ews:{Fault,mail:x=>x},
    Date:class extends Date{static now(){return s.now;}},writeRestricted:()=>s.restricted});
  const ctl=new C(host),{revision}=await ctl.personalInspect('k','i');s.log.length=0;
  ctl.W={personalModifyFolderRequest:()=>'',personalModifyRequest:()=>'',personalModifyFolder:()=>'f',personalModifyRead:()=>s.item,
    personalDeleteFolder(){step('Read+Delete');return 'f';},personalDeleteRead(){step('Read+Delete:item');return s.item;}};
  t.after(()=>{a.deepEqual(writes,[]);a.equal(ctl.activePersonalEdits.size,0);});
  const pending=()=>{s.entries[hash(JSON.stringify(['personal-edit-lock-v1',s.b.hash,'i']))]={state:'pending'};};
  return Object.assign(s,{ctl,revision,pending,stage:()=>ctl.personalDeleteStage('k','i',revision),take:x=>ctl.personalDeleteTake(x),
    edit:()=>ctl.personalSubjectStage('k','i',subject,'Итоги',revision)});
}
test('Две строгие сверки, минимальный результат и поглощение до ожидания',async t=>{
  for(const allDay of [false,true]){
    const s=await setup(t,allDay),p=await s.stage(),{token}=p;
    a.equal(typeof token,'string');a.ok(token);a.deepEqual({...p},{...s.view,token});a.deepEqual(s.log.splice(0),order);
    const first=s.take(token);await a.rejects(s.take(token),expired);
    a.deepEqual({...await first},s.view);a.deepEqual(s.log,order);await a.rejects(s.take(token),expired);
  }
});
test('Discard различает назначение; чужие Take и Confirm не дают доступа',async t=>{
  const s=await setup(t),c=s.ctl,{token}=await s.stage();
  a.equal(c.personalSubjectDiscard(token),false);a.equal(c.personalDeleteDiscard(token),true);
  a.equal(c.personalDeleteDiscard(token),false);await a.rejects(s.take(token),expired);
  const edit=await s.edit();a.equal(c.personalDeleteDiscard(edit.token),false);await a.rejects(s.take(edit.token),expired);
  for(const method of ['personalSubjectTake','personalSubjectConfirm','personalLocationConfirm','personalTimeConfirm']){
    const p=await s.stage();s.log.length=0;await a.rejects(c[method](p.token),expired);a.deepEqual(s.log,[]);
  }
  const general=c.remember({key:'k'},{});await a.rejects(s.take(general.token),expired);a.ok(c.previews.has(general.token));
});
test('Лимит, граница пяти минут, истечение во время чтения и отзыв',async t=>{
  const s=await setup(t),tokens=new Set();
  for(let i=0;i<100;i++)tokens.add((await s.stage()).token);
  a.equal(tokens.size,100);await a.rejects(s.stage(),{code:'TooManyPreviews'});
  const [x,y,z]=tokens;s.now+=299999;await s.take(x);
  s.hook=name=>{if(name==='GetItem')s.now++;};await a.rejects(s.take(y),expired);
  s.log.length=0;await a.rejects(s.take(z),expired);a.deepEqual(s.log,[]);
  const p=await s.stage();a.ok(!tokens.has(p.token));a.equal(s.ctl.revokePreviews('k'),1);await a.rejects(s.take(p.token),expired);
});
test('Исходная строка, привязка и ревизия обязательны',async t=>{
  const s=await setup(t);
  for(const args of [['k','i','bad'],['k','i',s.revision,null]])await a.rejects(s.ctl.personalDeleteStage(...args),{code:'InvalidDraft'});
  a.deepEqual(s.log,[]);
  for(const [change,code] of [[s=>s.b.rows=[{...s.b.rows[0]}],'Stale'],[s=>s.b={...s.b},'PreviewExpired'],
    [s=>s.b.gen++,'PreviewExpired'],[s=>s.b.hash=hash('other'),'IdentityChanged'],[s=>s.item.subject='Другое','Stale']]){
    const s=await setup(t),p=await s.stage();change(s);await a.rejects(s.take(p.token),{code});await a.rejects(s.take(p.token),expired);
  }
});
for(const phase of ['Stage','Take'])test(`${phase}: запрет, журнал, отказ в правах и отзыв в полёте`,async t=>{
  for(const [change,code,n] of [[s=>s.restricted=true,'BETA_READONLY',0],[s=>s.pending(),'Uncertain',1],
    [s=>s.hook=name=>{if(name==='GetItem')s.pending();},'Uncertain',order.length],
    [s=>s.hook=name=>{if(name==='Read+Delete')throw new Fault('Denied');},'Denied',4],
    [s=>s.hook=name=>{if(name==='Read+Delete:item')throw new Fault('Denied');},'Denied',8],
    [s=>s.hook=name=>{if(name==='auth')s.restricted=true;},'BETA_READONLY',2],
    [s=>s.hook=()=>{if(s.log.length===order.length)s.ctl.revokePreviews('k');},'PreviewExpired',order.length]]){
    const s=await setup(t),p=phase==='Take'?await s.stage():null;s.log.length=0;change(s);
    await a.rejects(p?s.take(p.token):s.stage(),{code});a.deepEqual(s.log,order.slice(0,n));
    if(p)await a.rejects(s.take(p.token),expired);
  }
});
test('Take и подтверждение правки исключают друг друга до отказа и освобождают слот',async t=>{
  for(const deletionFirst of [true,false]){
    const s=await setup(t),p=await s.stage(),edit=await s.edit(),retry=await s.stage();s.log.length=0;
    const take=()=>s.take(p.token),confirm=()=>s.ctl.personalSubjectConfirm(edit.token);
    let conflict;
    s.hook=()=>{if(s.log.length===(deletionFirst?order.length:2)){
      conflict=a.rejects(deletionFirst?confirm():take(),busy);throw new Fault('Denied');
    }};
    await a.rejects(deletionFirst?take():confirm(),{code:'Denied'});a.ok(conflict);await conflict;
    s.hook=null;await a.rejects(take(),expired);await a.rejects(confirm(),expired);await s.take(retry.token);
  }
});
