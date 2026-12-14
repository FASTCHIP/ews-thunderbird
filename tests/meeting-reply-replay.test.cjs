// tests/meeting-reply-replay.test.cjs — ответная ветка (RSVP) MeetingController без Thunderbird.
// Поддельный host: журнал, счётчик POST, изменяемое состояние приглашения на «сервере».
// Продукт — xpi/meeting-controller.js. Проверяем: одноразовость, сверку после потерянного
// ответа, блокировку при смене ChangeKey/UID и явный повтор только при неизменном приглашении.
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
const INV={id:'inv-1',ck:'ck1',folder:'cal-primary',kind:'calendar',isMeeting:true,org:'boss@dept.invalid',subject:'Совещание',
  start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',location:'Комната',
  guests:['a@dept.invalid','bob@dept.invalid'],resources:[],uid:'UID-1',cancelled:false,itemType:'Single',
  mine:'NeedsAction',actions:['accept','tentative','decline'],link:'',obsolete:false,processed:false,delegated:false,internetId:''};
const SOURCE={kind:'calendar',id:'inv-1'};
function boot(cfg={}){
  let tokens=0;const journals=cfg.journals||new Map();const state={detail:{...INV,guests:[...INV.guests],actions:[...INV.actions]}};
  const count={CreateItem:0,GetItem:0,GetFolder:0,FindItem:0};let saveCalls=0;
  class Fault extends Error{constructor(code){super(code);this.code=code;}}
  const W={response:{accept:'Accepted',tentative:'Tentative',decline:'Declined'},
    address:x=>String(x).toLowerCase(),messageId:x=>'<'+x+'>',
    reply:(a,id,ck)=>'reply:'+a+':'+id+':'+ck,proposal:v=>v,comment:v=>String(v===undefined?'':v).trim(),
    folderRequest:(f,o)=>f+'|'+(o||''),
    parseFolder:()=>'cal-primary',
    detailsRequest:(id,kind)=>({id,kind}),
    details:()=>state.detail,
    find:()=>({}),found:()=>null,parseWrite:()=>null,
    draft:()=>({}),create:()=>'create'};
  const b={key:'a@dept.invalid',email:'a@dept.invalid',hash:'HASH-A',dead:false,ready:true,backoff:0,
    rows:[{id:'inv-1'}],c:{getProperty:()=>false}};
  const bound={gone:false};
  const bind=k=>(bound.gone?null:(k===b.key?b:null));
  const posts=[];const host={binding:bind,offline:()=>false,ownerStillMatches:()=>true,forAccount:()=>b,
    credentials:async()=>({}),parser:()=>({}),uuid:()=>'tok-'+(++tokens),
    hash:s=>crypto.createHash('sha256').update(String(s)).digest('hex'),
    refresh:()=>{},
    readJournal:async bb=>JSON.parse(JSON.stringify(journals.get(bb.hash)||{})),
    saveJournal:async(bb,entries)=>{saveCalls++;
      if(cfg.failSave&&cfg.failSave.remaining>0&&saveCalls>(cfg.failSave.skip||0)){cfg.failSave.remaining--;throw Object.assign(new Error('disk full'),{code:'DiskFull'});}
      journals.set(bb.hash,JSON.parse(JSON.stringify(entries)));},
    async call(bb,auth,op){
      count[op]=(count[op]||0)+1;
      if(op==='CreateItem'){if(cfg.preSeen)cfg.preSeen(JSON.parse(JSON.stringify(journals.get(bb.hash)||{})));posts.push(1);}
      if(cfg.throwOn){const e=cfg.throwOn(op,count[op],count);if(e)throw e;}
      return op==='CreateItem'?{id:'inv-1'}:{};
    }};
  const ctx=vm.createContext({Ews:{Fault},MeetingWire:W,console});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meeting-controller.js'),'utf8'),ctx);
  const ctl=new ctx.MeetingController(host);
  const token=async(action='accept')=>(await ctl.previewReply(b.key,SOURCE,action)).token;
  const confirm=async(action='accept')=>ctl.confirm(await token(action));
  const journal=()=>journals.get('HASH-A')||{};
  const entries=()=>Object.values(journal());
  const pre=async(action='accept')=>ctl.previewReply(b.key,SOURCE,action);
  return {ctl,state,count,posts,journal,entries,confirm,token,pre,journals,bound,key:b.key};
}
const applied=(action='accept')=>({...INV,ck:'ck2',mine:{accept:'Accepted',tentative:'Tentative',decline:'Declined'}[action],
  actions:INV.actions.filter(a=>a!==action),guests:[...INV.guests]});

test('pending ответа записан в журнал ДО отправки командой',async()=>{
  let seen=null;const h=boot({preSeen:e=>{if(!seen)seen=e;}});
  await h.confirm();
  assert.ok(seen,'к моменту POST журнал был записан');
  const vals=Object.values(seen);
  assert.equal(vals.length,2,'основная запись и алиас «неподтверждённый ответ»');
  assert.ok(vals.every(x=>x.state==='pending'),'обе записи в состоянии pending');
  assert.ok(vals.some(x=>x.ck==='ck1'&&x.uid==='UID-1'&&x.org===INV.org&&x.start===INV.start),'в записи зафиксированы ChangeKey, UID, организатор и начало');
  assert.equal(h.posts.length,1);
});
test('потерянный ответ, ответ уже применён (сервер убрал действие): отказ AlreadyReplied, журнал очищен',async()=>{
  const h=boot({throwOn:(op,n)=>op==='CreateItem'&&n===1?Object.assign(new Error('socket hang up'),{code:'ECONNRESET'}):null});
  await assert.rejects(()=>h.confirm(),e=>e.code==='Uncertain');
  assert.equal(h.posts.length,1,'попытка была одна');
  h.state.detail=applied('accept');           // сервер применил ответ и убрал AcceptItem из ResponseObjects
  await assert.rejects(()=>h.confirm(),e=>e.code==='AlreadyReplied');
  assert.equal(h.posts.length,1,'второго CreateItem нет');
  assert.equal(h.entries().length,0,'незавершённая запись снята после чтения приглашения');
});
test('потерянный ответ, сервер записал другой ответ: не перезаписывает и не отправляет',async()=>{
  const h=boot({throwOn:(op,n)=>op==='CreateItem'&&n===1?Object.assign(new Error('socket hang up'),{code:'ECONNRESET'}):null});
  await assert.rejects(()=>h.confirm(),e=>e.code==='Uncertain');
  h.state.detail={...INV,ck:'ck2',mine:'Tentative',guests:[...INV.guests],actions:['accept','decline']};
  const r=await h.confirm().then(v=>({ok:true,v}),e=>({ok:false,code:e.code}));
  assert.equal(r.ok,false,'успех не выдаётся');
  assert.equal(r.code,'Uncertain');
  assert.equal(h.posts.length,1,'второго CreateItem нет');
  assert.ok(h.entries().some(x=>x.state==='pending'),'незавершённая запись сохранена для ручной сверки');
});
test('потерянный ответ, приглашение без изменений: явный повтор отправляет ровно одну команду',async()=>{
  const h=boot({throwOn:(op,n)=>op==='CreateItem'&&n===1?Object.assign(new Error('reset'),{code:'ECONNRESET'}):null});
  await assert.rejects(()=>h.confirm(),e=>e.code==='Uncertain');
  const r=await h.confirm();                  // пользователь нажал «Повторить» осознанно
  assert.equal(r.accepted,true);assert.equal(r.duplicate,false);
  assert.equal(h.posts.length,2,'первый запрос и один явный повтор');
  assert.ok(h.entries().every(x=>x.state==='sent'));
});
test('смена ChangeKey после потерянного ответа блокирует повтор',async()=>{
  const h=boot({throwOn:(op,n)=>op==='CreateItem'&&n===1?Object.assign(new Error('reset'),{code:'ECONNRESET'}):null});
  await assert.rejects(()=>h.confirm(),e=>e.code==='Uncertain');
  h.state.detail={...INV,ck:'ck2',guests:[...INV.guests],actions:[...INV.actions]};  // встреча изменена, ответ не применён
  await assert.rejects(()=>h.confirm(),e=>e.code==='Uncertain','повтор не должен отправляться');
  assert.equal(h.posts.length,1,'второго POST нет');
  assert.ok(h.entries().some(x=>x.state==='pending'),'состояние остаётся неподтверждённым');
});
test('смена UID после потерянного ответа блокирует повтор',async()=>{
  const h=boot({throwOn:(op,n)=>op==='CreateItem'&&n===1?Object.assign(new Error('reset'),{code:'ECONNRESET'}):null});
  await assert.rejects(()=>h.confirm(),e=>e.code==='Uncertain');
  h.state.detail={...INV,uid:'UID-2',ck:'ck2',guests:[...INV.guests],actions:[...INV.actions]};
  await assert.rejects(()=>h.confirm(),e=>e.code==='Uncertain');
  assert.equal(h.posts.length,1);
});
test('после успешной отправки новый токен даёт duplicate без второго POST (в т.ч. после рестарта)',async()=>{
  const h=boot();
  const first=await h.confirm();
  assert.equal(first.accepted,true);assert.equal(h.posts.length,1);
  const restarted=boot({journals:h.journals});   // тот же файл журнала, новый экземпляр контроллера
  const r=await restarted.confirm();
  assert.equal(r.duplicate,true,'подтверждённая операция не повторяется после перезапуска');
  assert.equal(restarted.posts.length,0,'после рестарта ни одного POST');
});
test('негативный контроль: журнал потерян, ответ применён → отказ AlreadyReplied, отправки нет',async()=>{
  const h=boot({throwOn:(op,n)=>op==='CreateItem'&&n===1?Object.assign(new Error('reset'),{code:'ECONNRESET'}):null});
  await assert.rejects(()=>h.confirm(),e=>e.code==='Uncertain');
  const fresh=boot();                            // журнал пуст (например, очищен)
  fresh.state.detail=applied('accept');
  const r=await fresh.confirm().then(v=>({ok:true,v}),e=>({ok:false,code:e.code}));
  assert.equal(r.ok,false,'без журнала успех не выдаётся');
  assert.equal(r.code,'AlreadyReplied');
  assert.equal(fresh.posts.length,0,'повторной отправки нет');
});
test('ответ отправлен, проверка чтением не удалась: accepted, verified=false, без повтора',async()=>{
  const h=boot({throwOn:(op,n,c)=>op==='GetItem'&&c.CreateItem>=1&&n>2?Object.assign(new Error('timeout'),{code:'Timeout'}):null});
  const r=await h.confirm();
  assert.equal(r.accepted,true);assert.equal(r.verified,false);
  assert.equal(h.posts.length,1,'повторной записи нет');
  assert.ok(h.entries().some(x=>x.state==='sent'&&x.verified===false),'отметка «подтверждено отправкой, не проверено»');
});
test('ответ на уже отвеченное приглашение (свежий предпросмотр) не отправляется',async()=>{
  const h=boot();h.state.detail=applied('accept');
  await assert.rejects(()=>h.confirm(),e=>e.code==='AlreadyReplied');
  assert.equal(h.posts.length,0);
});
test('два предпросмотра и два подтверждения одного ответа дают одну запись',async()=>{
  const h=boot();
  const t1=(await h.pre()).token,t2=(await h.pre()).token;
  const r1=await h.ctl.confirm(t1),r2=await h.ctl.confirm(t2);
  assert.equal(r1.duplicate,false);assert.equal(r2.duplicate,true,'второе подтверждение распознано как повтор');
  assert.equal(h.posts.length,1,'ровно один CreateItem на два клика');
});
test('ящик отключён между предпросмотром и подтверждением: отправки нет',async()=>{
  const h=boot();const t=await h.token();
  h.bound.gone=true;                                  // привязка исчезла (учётку отключили)
  const r=await h.ctl.confirm(t).then(v=>({ok:true,v}),e=>({ok:false,code:e.code}));
  assert.equal(r.ok,false);
  assert.ok(['Unavailable','IdentityChanged'].includes(r.code),'отказ по доступности/владельцу');
  assert.equal(h.posts.length,0,'ни одной отправки');
});
test('переполненный журнал блокирует ответ без отправки и не меняет файл',async()=>{
  const h=boot();const journals=h.journals;
  const full={};for(let i=0;i<4095;i++){const k=crypto.createHash('sha256').update('old'+i).digest('hex');full[k]={at:1,state:'pending'};}
  journals.set('HASH-A',full);
  await assert.rejects(()=>h.confirm(),e=>e.code==='JournalFull');
  assert.equal(h.posts.length,0,'ни одной отправки');
  assert.equal(Object.keys(journals.get('HASH-A')).length,4095,'журнал не изменён');
});
test('отменённое организатором приглашение не даёт ответа',async()=>{
  const h=boot();h.state.detail={...INV,cancelled:true,guests:[...INV.guests],actions:[...INV.actions]};
  await assert.rejects(()=>h.confirm(),e=>e.code==='NotInvitation');
  assert.equal(h.posts.length,0);
});
test('сбой записи журнала до отправки: код JournalWrite и ни одной попытки',async()=>{
  const h=boot({failSave:{remaining:1}});              // первая же запись журнала (pending) не удаётся
  const r=await h.confirm().then(v=>({ok:true,v}),e=>({ok:false,code:e.code}));
  assert.equal(r.ok,false,'успех без журнала не выдаётся');
  assert.equal(r.code,'JournalWrite','отдельный код, а не «снимок кэша»');
  assert.equal(h.posts.length,0,'pending не записан — отправки быть не должно');
  assert.equal(h.entries().length,0,'журнал не содержит записи об отправке');
});
test('сбой записи подтверждения после отправки: отправка не повторяется',async()=>{
  // первая запись (pending) проходит, вторая (отметка об отправке) — нет
  const h=boot({failSave:{remaining:1,skip:1}});
  await assert.rejects(()=>h.confirm(),e=>e.code==='Uncertain','без отметки об отправке успех не выдаётся');
  assert.equal(h.posts.length,1,'попытка была одна');
  assert.ok(h.entries().some(x=>x.state==='pending'),'запись «не подтверждено» сохранена');
  h.state.detail=applied('accept');                   // сервер ответ применил
  await assert.rejects(()=>h.confirm(),e=>e.code==='AlreadyReplied');
  assert.equal(h.posts.length,1,'повторной отправки нет');
});

test('ChangeKey сменился между предпросмотром и подтверждением: тот же алиас, отказ без отправки',async()=>{
  const h=boot({throwOn:(op,n)=>op==='CreateItem'&&n===1?Object.assign(new Error('reset'),{code:'ECONNRESET'}):null});
  await assert.rejects(()=>h.confirm(),e=>e.code==='Uncertain');       // незавершённая запись
  const t=await h.token();                                             // предпросмотр на текущей версии
  h.state.detail={...INV,ck:'ck2',guests:[...INV.guests],actions:[...INV.actions]};  // версия сменилась до клика
  await assert.rejects(()=>h.ctl.confirm(t),e=>e.code==='Uncertain','алиас не зависит от ChangeKey');
  assert.equal(h.posts.length,1,'второго POST нет');
});
test('действие не предложено сервером и ответ не применён: отказ NoReply, без отправки',async()=>{
  const h=boot();h.state.detail={...INV,actions:['tentative','decline'],guests:[...INV.guests]};  // Accept недоступен
  await assert.rejects(()=>h.confirm(),e=>e.code==='NoReply');
  assert.equal(h.posts.length,0);
  assert.equal(h.entries().length,0,'журнал не тронут');
});
