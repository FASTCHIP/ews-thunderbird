// tests/meeting-controller-replay.test.cjs — защита от повторной записи в MeetingController (без Thunderbird)
// Поддельный host: журнал, счётчик CreateItem, настраиваемые сбои. Продукт — xpi/meeting-controller.js.
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
const DRAFT={subject:'Планёрка',body:'Повестка',location:'Комната',start:'2030-01-15T09:00:00.000Z',end:'2030-01-15T10:00:00.000Z',required:['ivan@dept.invalid'],optional:['petr@dept.invalid'],resources:['room1@dept.invalid']};
const GUESTS=[...DRAFT.required,...DRAFT.optional,...DRAFT.resources].sort();
const DETAIL={id:'item-1',folder:'cal-primary',isMeeting:true,org:'a@dept.invalid',subject:DRAFT.subject,start:DRAFT.start,end:DRAFT.end,guests:GUESTS,resources:DRAFT.resources,uid:'u1',ck:'ck1',mine:'Accepted',actions:['accept','tentative','decline']};
function boot(cfg={}){
  const posts=[];let attempts=0,tokens=0;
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
    saveJournal:async(bb,entries)=>{journals.set(bb.hash,entries);},
    async call(bb,auth,op){
      if(op==='CreateItem'){attempts++;posts.push(attempts);if(cfg.postSeen)cfg.postSeen(journals.get(bb.hash)||{});}
      if(cfg.throwOn){const e=cfg.throwOn(op,attempts);if(e)throw e;}
      return op==='CreateItem'?{id:'item-1'}:{};
    }};
  const ctx=vm.createContext({Ews:{Fault},MeetingWire:W,console});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meeting-controller.js'),'utf8'),ctx);
  const ctl=new ctx.MeetingController(host);
  const token=async()=>(await ctl.previewCreate('a@dept.invalid',DRAFT)).token;
  const pending=()=>Object.values(journals.get('HASH-A')||{});
  return {ctl,host,token,pending,journals,posts,setFound:v=>{cfg.found=v;}};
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
