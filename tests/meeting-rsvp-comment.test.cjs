// tests/meeting-rsvp-comment.test.cjs — комментарий при RSVP (P2, строка 08).
// Провод: реальные xpi/core.js + xpi/meeting-wire.js собранным сериализатором.
// Контроллер: реальный xpi/meeting-controller.js с поддельным host, но с РЕАЛЬНЫМ MeetingWire,
// поэтому тело CreateItem и отпечатки проверяются по настоящему коду, а не по заглушке.
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const ctx={URL,Intl};vm.createContext(ctx);for(const n of ['zones.js','core.js','meeting-wire.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8'),ctx);const M=ctx.MeetingWire;

// Эталон ответа БЕЗ комментария: прежняя строка 0.6.7, ровно 576 байт (сверено с v0.6.7).
const LEGACY_ACCEPT='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body><m:CreateItem MessageDisposition="SendAndSaveCopy"><m:Items><t:AcceptItem><t:ReferenceItemId Id="inv-1" ChangeKey="ck1"/></t:AcceptItem></m:Items></m:CreateItem></s:Body></s:Envelope>';
// SHA-256 по MeetingWire.reply из v0.6.7 (fb0ee9bffdf2661f9ff7fc99c399e75c238fb04d).
// Не сравниваем с HEAD: после коммита это сам проверяемый код.
const LEGACY_SHA = {
  "accept": "ee52f1cecab1dc99e94134e3000632eb4e417f4d12c25a25ec23a268678a47d1",
  "tentative": "dc673d5c780a6e0ab16517a493cdd5603e9a97ce10bd212a8995185db80599cd",
  "decline": "176ce762ba254f3472e2d52f6deb2465fd26f5b2a8994471e558813a55dd303c"
};

// ---- 1. провод: комментарий без предложения времени ----
test('без комментария ответ побайтно прежний (эталон 0.6.7)',()=>{
  a.equal(M.reply('accept','inv-1','ck1'),LEGACY_ACCEPT);
  a.equal(LEGACY_ACCEPT.length,576);
  for(const act of ['accept','tentative','decline']){
    const digest=crypto.createHash('sha256').update(M.reply(act,'inv-1','ck1')).digest('hex');
    a.equal(digest,LEGACY_SHA[act],'совпадает с опубликованным 0.6.7: '+act);
  }
});
test('пустой, пробельный и null-комментарий не добавляют Body',()=>{
  for(const c of ['', '   ', '\t\n ', null, undefined])a.equal(M.reply('accept','inv-1','ck1',undefined,c),LEGACY_ACCEPT,JSON.stringify(c));
});
test('комментарий: Body первым, затем ReferenceItemId; Proposed* нет; экранирование',()=>{
  const x=M.reply('decline','inv-1','ck"1',undefined,'  после обеда & <ok> "да"  ');
  const iB=x.indexOf('<t:Body BodyType="Text">'),iR=x.indexOf('<t:ReferenceItemId');
  a.ok(iB>0&&iB<iR,'Body раньше ReferenceItemId');
  a.equal(x.indexOf('<t:Body',iB+1),-1,'ровно один Body');
  a.doesNotMatch(x,/Proposed/);
  a.match(x,/>после обеда &amp; &lt;ok&gt; &quot;да&quot;</);
  a.match(x,/<t:DeclineItem><t:Body/);
  a.equal((x.match(/<m:CreateItem /g)||[]).length,1);
  a.match(x,/MessageDisposition="SendAndSaveCopy"/);
  a.match(x,/<t:ReferenceItemId Id="inv-1" ChangeKey="ck&quot;1"\/>/);
});
test('комментарий с переводом строки и кириллицей сохраняется, обрезка по краям',()=>{
  const x=M.reply('tentative','i','c',undefined,'Первая строка\nВторая — ок ');
  a.match(x,/<t:TentativelyAcceptItem><t:Body BodyType="Text">Первая строка\nВторая — ок<\/t:Body>/);
});
test('пределы комментария: 1024 проходит, 1025/служебный/суррогат/не строка — InvalidComment',()=>{
  a.equal(M.comment('x'.repeat(1024)).length,1024);
  for(const c of ['x'.repeat(1025),'bad\u0001','ok \uD83D','\uDE00 ok',7,{}]){
    a.throws(()=>M.comment(c),e=>e.code==='InvalidComment',String(c).slice(0,12));
    a.throws(()=>M.reply('accept','i','c',undefined,c),e=>e.code==='InvalidComment');
  }
  a.equal(M.comment('ok \uD83D\uDE00'),'ok \uD83D\uDE00','пара суррогатов допустима');
});
test('одновременно предложение и отдельный комментарий — CommentConflict (даже если у предложения нет текста)',()=>{
  const P={start:'2030-02-01T14:00:00.000Z',end:'2030-02-01T15:00:00.000Z',comment:'в блоке'};
  a.throws(()=>M.reply('accept','i','c',P,'ещё текст'),e=>e.code==='CommentConflict');
  a.throws(()=>M.reply('accept','i','c',{start:P.start,end:P.end},'ещё текст'),e=>e.code==='CommentConflict');
  const ok=M.reply('accept','i','c',P,'   ');
  a.match(ok,/в блоке/);a.equal((ok.match(/<t:Body/g)||[]).length,1,'один Body');
});

// ---- 2. контроллер: предпросмотр, отпечаток, одна отправка ----
const INV={id:'inv-1',ck:'ck1',folder:'cal-primary',kind:'calendar',isMeeting:true,org:'boss@dept.invalid',subject:'Совещание',
  start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',location:'Комната',
  guests:['a@dept.invalid'],resources:[],uid:'UID-1',cancelled:false,itemType:'Single',
  mine:'NeedsAction',actions:['accept','tentative','decline'],proposable:false,link:'',obsolete:false,processed:false,delegated:false,internetId:''};
const SOURCE={kind:'calendar',id:'inv-1'};
function boot(cfg={}){
  let tokens=0;const journals=new Map();const state={detail:{...INV,guests:[...INV.guests],actions:[...INV.actions]}};
  const count={CreateItem:0,GetItem:0,GetFolder:0,FindItem:0};const posted=[];const journalAtPost=[];
  class Fault extends Error{constructor(code){super(code);this.code=code;}}
  const W={response:M.response,address:x=>String(x).toLowerCase(),messageId:M.messageId,
    reply:(act,id,ck,p,c)=>M.reply(act,id,ck,p,c),comment:v=>M.comment(v),proposal:v=>M.proposal(v),
    folderRequest:(f,o)=>f+'|'+(o||''),parseFolder:()=>'cal-primary',
    detailsRequest:(id,kind)=>({id,kind}),details:()=>state.detail,
    find:()=>({}),found:()=>({id:state.detail.id}),parseWrite:()=>null,draft:()=>({}),create:()=>'create'};
  const b={key:'a@dept.invalid',email:'a@dept.invalid',hash:'HASH-A',dead:false,ready:true,backoff:0,rows:[{id:'inv-1'}],c:{getProperty:()=>false}};
  const host={binding:k=>k===b.key?b:null,offline:()=>false,ownerStillMatches:()=>true,forAccount:()=>b,credentials:async()=>({}),parser:()=>({}),
    uuid:()=>'tok-'+(++tokens),hash:s=>crypto.createHash('sha256').update(String(s)).digest('hex'),refresh:()=>{},
    readJournal:async bb=>JSON.parse(JSON.stringify(journals.get(bb.hash)||{})),saveJournal:async(bb,e)=>{journals.set(bb.hash,JSON.parse(JSON.stringify(e)));},
    async call(bb,auth,op,body){count[op]=(count[op]||0)+1;
      if(op==='CreateItem'){posted.push(body);journalAtPost.push(JSON.parse(JSON.stringify(journals.get(bb.hash)||{})));if(cfg.throwOn){const e=cfg.throwOn();if(e)throw e;}}
      return op==='CreateItem'?{id:'inv-1'}:{};}};
  const c=vm.createContext({Ews:{Fault},MeetingWire:W,console});vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meeting-controller.js'),'utf8'),c);
  return {ctl:new c.MeetingController(host),count,posted,state,journals,journalAtPost,journal:()=>JSON.parse(JSON.stringify(journals.get('HASH-A')||{}))};
}
test('предпросмотр с комментарием ничего не пишет, комментарий виден в сводке',async()=>{
  const {ctl,count}=boot();
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',undefined,'  согласен, но опоздаю  ');
  a.equal(v.note,'согласен, но опоздаю');a.equal(count.CreateItem,0);a.equal(count.GetItem>0,true,'приглашение прочитано');
});
test('подтверждение: ровно один CreateItem с Body и без Proposed*',async()=>{
  const {ctl,count,posted}=boot();
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'decline',undefined,'не смогу');
  const r=await ctl.confirm(v.token);
  a.equal(r.accepted,true);a.equal(count.CreateItem,1);
  a.match(posted[0],/<t:DeclineItem><t:Body BodyType="Text">не смогу<\/t:Body><t:ReferenceItemId/);
  a.doesNotMatch(posted[0],/Proposed/);
  await a.rejects(()=>ctl.confirm(v.token),e=>e.code==='PreviewExpired');a.equal(count.CreateItem,1);
});
test('ответ без комментария по-прежнему без Body (регрессия)',async()=>{
  const {ctl,count,posted}=boot();
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'accept');
  a.equal(v.note,undefined);await ctl.confirm(v.token);
  a.equal(count.CreateItem,1);a.doesNotMatch(posted[0],/<t:Body/);
});
test('разные комментарии при том же действии — разные отпечатки (второй ответ не считается повтором)',async()=>{
  const {ctl,count,posted}=boot();
  const v1=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',undefined,'первый');
  a.equal((await ctl.confirm(v1.token)).duplicate,false);
  const v2=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',undefined,'второй');
  a.equal(v2.token!==v1.token,true);
  const r2=await ctl.confirm(v2.token);
  a.equal(r2.duplicate,false,'другой текст при том же действии — не повтор');
  a.equal(count.CreateItem,2);a.match(posted[1],/>второй</);a.match(posted[1],/<t:AcceptItem>/);
});
test('тот же комментарий повторно — duplicate без второго POST',async()=>{
  const {ctl,count,journal}=boot();
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',undefined,'одинаково');
  await ctl.confirm(v.token);
  const v2=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',undefined,'  одинаково ');
  const r=await ctl.confirm(v2.token);
  a.equal(r.duplicate,true);a.equal(count.CreateItem,1,'второй POST не отправлялся');
  a.equal(Object.values(journal()).every(e=>e.state==='sent'),true);
});
test('комментарий при предложении времени одновременно — CommentConflict, ноль записи',async()=>{
  const {ctl,count,state}=boot();state.detail.proposable=true;
  const P={start:'2030-02-01T14:00:00.000Z',end:'2030-02-01T15:00:00.000Z'};
  await a.rejects(()=>ctl.previewReply('a@dept.invalid',SOURCE,'accept',P,'и текст'),e=>e.code==='CommentConflict');
  a.equal(count.CreateItem,0);
});
test('негодный комментарий отклоняется до любых команд записи',async()=>{
  const {ctl,count}=boot();
  for(const c of ['x'.repeat(1025),'bad\u0001','ok \uD83D',5])
    await a.rejects(()=>ctl.previewReply('a@dept.invalid',SOURCE,'accept',undefined,c),e=>e.code==='InvalidComment');
  a.equal(count.CreateItem,0);
});
test('ожидание в журнале до POST и снято после; комментарий попадает в отпечаток записи',async()=>{
  const {ctl,count,journal,journalAtPost}=boot();
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',undefined,'текст ответа');
  await ctl.confirm(v.token);
  a.equal(count.CreateItem,1);
  const at=journalAtPost[0];
  a.equal(Object.values(at).every(e=>e.state==='pending'),true,'до POST — pending');
  a.equal(Object.values(journal()).every(e=>e.state==='sent'),true,'после успеха pending снят');
});
test('старая запись журнала без комментария (0.6.7) остаётся повтором и не отправляется заново',async()=>{
  const {ctl,count,journals}=boot();
  // Отпечаток ровно прежнего формата: без note и без proposal.
  const old=crypto.createHash('sha256').update(JSON.stringify(['rsvp','a@dept.invalid','UID-1','2030-02-01T09:00:00.000Z','boss@dept.invalid','accept','ck1'])).digest('hex');
  journals.set('HASH-A',{[old]:{at:Date.now(),state:'sent',verified:true}});
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'accept');
  const r=await ctl.confirm(v.token);
  a.equal(r.duplicate,true,'прежняя успешная отправка распознана');
  a.equal(count.CreateItem,0,'второго POST нет');
});
test('потерянный ответ с комментарием: автоповтора нет, повтор только явным предпросмотром',async()=>{
  let thrown=false;
  const {ctl,count,posted}=boot({throwOn:()=>{if(!thrown){thrown=true;return Object.assign(new Error('timeout'),{code:'ETIMEDOUT'});}return null;}});
  const v=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',undefined,'первый раз');
  await a.rejects(()=>ctl.confirm(v.token),e=>e.code==='Uncertain');
  a.equal(count.CreateItem,1,'ровно одна попытка после обрыва');
  const again=await ctl.previewReply('a@dept.invalid',SOURCE,'accept',undefined,'первый раз');
  await ctl.confirm(again.token);
  a.equal(count.CreateItem,2,'явный повтор по неизменному приглашению разрешён');
  a.match(posted[1],/>первый раз</);
});