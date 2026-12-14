// tests/meeting-controller-replay.test.cjs — защита от повторной записи в MeetingController (без Thunderbird)
// Поддельный host: журнал, счётчик CreateItem, настраиваемые сбои. Продукт — xpi/meeting-controller.js.
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
const DRAFT={subject:'Планёрка',body:'Повестка',location:'Комната',start:'2030-01-15T09:00:00.000Z',end:'2030-01-15T10:00:00.000Z',required:['ivan@dept.invalid'],optional:['petr@dept.invalid'],resources:['room1@dept.invalid']};
const GUESTS=[...DRAFT.required,...DRAFT.optional,...DRAFT.resources].sort();
const DETAIL={id:'item-1',folder:'cal-primary',isMeeting:true,org:'a@dept.invalid',subject:DRAFT.subject,start:DRAFT.start,end:DRAFT.end,guests:GUESTS,resources:DRAFT.resources,uid:'u1',ck:'ck1',mine:'Accepted',actions:['accept','tentative','decline']};
const DEFAULTS=[['без полей',{}],['Busy',{busy:'Busy'}],['Normal',{sensitivity:'Normal'}],['Busy и Normal',{busy:'Busy',sensitivity:'Normal'}]];
const createSig=(h,fields)=>h.host.hash(JSON.stringify(['new','a@dept.invalid',{...DRAFT,...fields}]));
function boot(cfg={}){
  const posts=[],markers=[],saves=[];let attempts=0,tokens=0;
  const journals=new Map();
  class Fault extends Error{constructor(code){super(code);this.code=code;}}
  const W={response:{accept:'Accepted',tentative:'Tentative',decline:'Declined'},
    address:x=>String(x).toLowerCase(),messageId:x=>'<'+x+'>',
    draft:()=>({...DRAFT}),
    create:(folder,d,sig)=>'create:'+sig,
    reply:(a,id,ck)=>'reply:'+id,
    folderRequest:(folder,owner)=>folder+'|'+owner,
    parseFolder:()=>'cal-primary',
    detailsRequest:(id,kind)=>({id,kind}),
    find:(folder,by,v)=>({folder,by,v}),
    found:()=>cfg.found||null,
    parseWrite:()=>({id:'item-1'}),
    details:()=>cfg.detail||DETAIL};
  const b={key:'a@dept.invalid',email:'a@dept.invalid',hash:'HASH-A',dead:false,ready:true,backoff:0,rows:[],c:{getProperty:()=>false}};
  const host={binding:k=>k===b.key?b:null,offline:()=>false,ownerStillMatches:()=>true,forAccount:()=>b,
    credentials:async()=>({}),parser:()=>({}),uuid:()=>'tok-'+(++tokens),
    hash:s=>crypto.createHash('sha256').update(String(s)).digest('hex'),
    refresh:()=>{},
    readJournal:async bb=>journals.get(bb.hash)||{},
    saveJournal:async(bb,entries)=>{saves.push(bb.hash);journals.set(bb.hash,entries);},
    async call(bb,auth,op,body){
      if(op==='FindItem'&&body.by==='marker')markers.push(body.v);
      if(op==='CreateItem'){attempts++;posts.push(attempts);if(cfg.postSeen)cfg.postSeen(journals.get(bb.hash)||{});}
      if(cfg.throwOn){const e=cfg.throwOn(op,attempts);if(e)throw e;}
      return op==='CreateItem'?{id:'item-1'}:{};
    }};
  const ctx=vm.createContext({Ews:{Fault},MeetingWire:W,console});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meeting-controller.js'),'utf8'),ctx);
  const ctl=new ctx.MeetingController(host);
  const token=async()=>(await ctl.previewCreate('a@dept.invalid',DRAFT)).token;
  const pending=()=>Object.values(journals.get('HASH-A')||{});
  return {ctl,host,token,pending,journals,posts,markers,saves,setFound:v=>{cfg.found=v;}};
}
test('обновление: значения Busy и Normal не обходят старую защиту от повторной отправки',async()=>{
  const h=boot();
  const first=await h.ctl.confirm(await h.token());
  assert.equal(first.accepted,true);
  h.ctl.W.draft=()=>({...DRAFT,busy:'Busy',sensitivity:'Normal'});
  const again=await h.ctl.confirm(await h.token());
  assert.equal(again.duplicate,true);
  assert.equal(h.posts.length,1);
  for(const delta of [{busy:'Free'},{sensitivity:'Private'},{reminder:0},{categories:['Важное']}]){
    h.ctl.W.draft=()=>({...DRAFT,busy:'Busy',sensitivity:'Normal',...delta});
    const n=h.posts.length;
    await h.ctl.confirm(await h.token());
    assert.equal(h.posts.length,n+1);
  }
});
test('старый pending и промежуточный ключ с явными полями не допускают нового POST',async()=>{
  const draft={...DRAFT,busy:'Busy',sensitivity:'Normal'};
  for(const initial of [DRAFT,draft]){
    const h=boot();h.ctl.W.draft=()=>({...draft});
    const sig=h.host.hash(JSON.stringify(['new','a@dept.invalid',initial]));
    h.journals.set('HASH-A',{[sig]:{state:'pending',sig,at:Date.now()}});
    await assert.rejects(h.ctl.confirm(await h.token()),e=>e.code==='Uncertain');
    assert.equal(h.posts.length,0);assert.equal(h.pending().length,1);
  }
});
for(const [priorName,prior] of DEFAULTS)for(const [repeatName,repeat] of DEFAULTS){
  test(`ключ журнала: ${priorName} → ${repeatName} (pending и sent)`,async()=>{
    const h=boot({found:{id:'item-1'}});h.ctl.W.draft=()=>({...DRAFT,...repeat});
    const sig=createSig(h,prior);
    h.journals.set('HASH-A',{[sig]:{state:'pending',sig,at:Date.now()}});
    for(let i=0;i<2;i++){
      const r=await h.ctl.confirm(await h.token());
      assert.equal(r.accepted,true);assert.equal(r.duplicate,true);assert.equal(r.verified,true);
    }
    assert.deepEqual(h.markers,[sig]);assert.equal(h.saves.length,1);
    const entries=h.journals.get('HASH-A');
    assert.deepEqual(Object.keys(entries),[sig]);assert.equal(entries[sig].state,'sent');
    assert.equal(h.posts.length,0);
  });
}
for(const [label,cfg] of [['нет маркера',{}],['не совпадает тема',{found:{id:'item-1'},detail:{...DETAIL,subject:'Другая встреча'}}]]){
  test(`промежуточный pending остаётся без изменений: ${label}`,async()=>{
    const h=boot(cfg);h.ctl.W.draft=()=>({...DRAFT,busy:'Busy',sensitivity:'Normal'});
    const sig=createSig(h,{sensitivity:'Normal'}),entry={state:'pending',sig,at:Date.now()};
    h.journals.set('HASH-A',{[sig]:entry});
    await assert.rejects(h.ctl.confirm(await h.token()),e=>e.code==='Uncertain');
    assert.deepEqual(h.markers,[sig]);assert.deepEqual(h.journals.get('HASH-A'),{[sig]:entry});
    assert.equal(h.saves.length,0);assert.equal(h.posts.length,0);
  });
}
test('старый и промежуточный ключи: точный ключ первый, без точного — старый',async()=>{
  const h=boot(),busy={busy:'Busy'},oldSig=createSig(h,{}),busySig=createSig(h,busy);
  h.journals.set('HASH-A',{
    [busySig]:{state:'pending',sig:busySig,at:Date.now()},
    [oldSig]:{state:'sent',verified:true,at:Date.now()},
  });
  h.ctl.W.draft=()=>({...DRAFT,...busy});
  await assert.rejects(h.ctl.confirm(await h.token()),e=>e.code==='Uncertain');
  h.ctl.W.draft=()=>({...DRAFT,...busy,sensitivity:'Normal'});
  assert.equal((await h.ctl.confirm(await h.token())).duplicate,true);
  assert.deepEqual(h.markers,[busySig]);assert.equal(h.saves.length,0);assert.equal(h.posts.length,0);
});
for(const fields of [{busy:'Free'},{busy:'Tentative'},{busy:'OOF'},{sensitivity:'Private'},{sensitivity:'Confidential'},{reminder:0},{categories:['Важное']}]){
  test(`отдельный ключ для ${JSON.stringify(fields)}`,async()=>{
    const h=boot();
    const defaults={busy:'Busy',sensitivity:'Normal'},draft={...defaults,...fields};
    const entries=Object.fromEntries(DEFAULTS.map(([,v])=>[createSig(h,v),{state:'sent',verified:true,at:Date.now()}]));
    h.journals.set('HASH-A',entries);h.ctl.W.draft=()=>({...DRAFT,...draft});
    assert.equal((await h.ctl.confirm(await h.token())).duplicate,false);
    assert.equal(h.posts.length,1);assert.equal(h.markers.length,0);
    assert.equal(h.journals.get('HASH-A')[createSig(h,draft)].state,'sent');
  });
}
test('токен предпросмотра одноразовый: второй confirm не делает второй записи',async()=>{
  const h=boot();const t=await h.token();
  assert.equal((await h.ctl.confirm(t)).accepted,true);
  await assert.rejects(()=>h.ctl.confirm(t),e=>e.code==='PreviewExpired');
  assert.equal(h.posts.length,1,'ровно один CreateItem');
});
test('два одновременных подтверждения одного токена дают одну запись',async()=>{
  const h=boot();const t=await h.token();
  const out=await Promise.allSettled([h.ctl.confirm(t),h.ctl.confirm(t)]);
  assert.equal(out.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(out.filter(x=>x.status==='rejected'&&x.reason.code==='PreviewExpired').length,1);
  assert.equal(h.posts.length,1);
});
test('состояние pending сохраняется ДО отправки запроса',async()=>{
  let seen=null;
  const h=boot({postSeen:entries=>{if(!seen)seen=JSON.parse(JSON.stringify(entries));}});
  await h.ctl.confirm(await h.token());
  assert.ok(seen,'к моменту POST журнал уже был записан');
  const vals=Object.values(seen);
  assert.equal(vals.length,1);
  assert.equal(vals[0].state,'pending');
});
test('потерянный ответ после записи: повтор не отправляет команду, а сверяет по маркеру',async()=>{
  const h=boot({throwOn:(op,n)=>op==='CreateItem'&&n===1?Object.assign(new Error('socket hang up'),{code:'ECONNRESET'}):null});
  const t1=await h.token();
  await assert.rejects(()=>h.ctl.confirm(t1),e=>e.code==='Uncertain');
  assert.equal(h.posts.length,1,'попытка была одна');
  assert.ok(h.pending().some(x=>x.state==='pending'),'состояние uncertain сохранено');
  // сервер уже принял встречу: повторный предпросмотр и confirm должны найти её по маркеру и не отправлять команду
  h.setFound({id:'item-1'});
  const r=await h.ctl.confirm(await h.token());
  assert.equal(r.duplicate,true,'признано уже выполненным');
  assert.equal(h.posts.length,1,'повторного CreateItem нет');
});
test('успешная запись, но неудачная проверка чтением: accepted, verified=false, без повтора',async()=>{
  const h=boot({throwOn:op=>op==='GetItem'?Object.assign(new Error('boom'),{code:'ErrorItemNotFound'}):null});
  const r=await h.ctl.confirm(await h.token());
  assert.equal(r.accepted,true);assert.equal(r.verified,false);
  assert.equal(h.posts.length,1,'повторной записи нет');
});
test('негативный контроль: если записи на сервере нет, повтор отклоняется, а не выдаёт успех',async()=>{
  const h=boot({throwOn:(op,n)=>op==='CreateItem'&&n===1?Object.assign(new Error('socket hang up'),{code:'ECONNRESET'}):null});
  const t=await h.token();
  await assert.rejects(()=>h.ctl.confirm(t),e=>e.code==='Uncertain');
  const r=await h.ctl.confirm(await h.token()).then(()=>({ok:true}),e=>({ok:false,code:e.code}));
  assert.deepEqual(r,{ok:false,code:'Uncertain'},'без подтверждённой записи успех не выдаётся');
  assert.equal(h.posts.length,1,'повторной записи нет и в этом случае');
});
test('сбой до фиксации ответа (Uncertain) не оставляет состояния sent',async()=>{
  const h=boot({throwOn:op=>op==='CreateItem'?new Error('network down'):null});
  const t2=await h.token();
  await assert.rejects(()=>h.ctl.confirm(t2),e=>e.code==='Uncertain');
  const vals=h.pending();
  assert.ok(vals.length>=1&&vals.every(x=>x.state==='pending'),'журнал хранит только pending');
});
test('сведения о встрече передают вложения из разбора, отсутствие — null',()=>{
  const h=boot();
  const info=h.ctl.view({d:Object.assign({},DETAIL,{attachments:{count:2,listed:[{name:'a.txt'}],omitted:0,invalid:0,unparsed:false,bytes:1}}),actions:['accept'],mine:'Accepted'},'a@dept.invalid');
  assert.equal(info.attachments&&info.attachments.count,2,'вложения доходят до страницы');
  assert.equal(info.owner,'a@dept.invalid');
  const plain=h.ctl.view({d:Object.assign({},DETAIL),actions:[],mine:'Accepted'},'a@dept.invalid');
  assert.equal(plain.attachments,null,'без сведений о вложениях поле пустое, а не выдуманное');
  assert.equal(plain.subject,DETAIL.subject);
});
