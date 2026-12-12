/* Один экземпляр серии: предпросмотр, подтверждение, чтение после потери ответа (P2/09).
   Продукт: xpi/occurrence-controller.js. Сеть, диск и Thunderbird не используются:
   поддельный host хранит журнал и состояние «сервера», реальными остаются recurrence.js и логика
   контроллера. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');

const SRC=n=>fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8');
class Fault extends Error{constructor(code){super(code);this.code=code;}}

const DAY=86400000;
const at=(d,t)=>new Date(Date.parse(d+'T'+t+'.000Z')).toISOString();
function boot(cfg={}){
  const calls=[],n={};let tokens=0;const journals=new Map();
  const s={ck:cfg.ck||'mk1',start:cfg.start||'2026-12-14T09:00:00.000Z',end:cfg.end||'2026-12-14T09:30:00.000Z',deleted:false,
    guests:cfg.guests===undefined?['b@dept.invalid']:cfg.guests,type:cfg.type||'RecurringMaster'};
  const slotDate=i=>new Date(Date.parse('2026-12-07T00:00:00.000Z')+(i-1)*7*DAY).toISOString().slice(0,10);
  const master=()=>({id:'m1',ck:s.ck,folder:'cal-primary',itemType:s.type,seriesId:'',recurrenceId:'',uid:'u1',subject:'Планёрка',
    start:'2026-12-07T09:00:00.000Z',end:'2026-12-07T09:30:00.000Z',allDay:cfg.allDay===true,cancelled:false,isMeeting:true,
    organizer:'a@dept.invalid',guests:[...s.guests],resources:[],startTz:'UTC',
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:'2026-12-07'}},exceptions:{modified:0,deleted:0}});
  const occurrence=index=>({id:'o'+index,ck:'ok'+index,folder:'cal-primary',itemType:'Occurrence',seriesId:'m1',
    recurrenceId:at(slotDate(index),'09:00:00'),uid:'u1',subject:'Планёрка',start:s.start,end:s.end,allDay:false,cancelled:false,isMeeting:true,
    organizer:'a@dept.invalid',guests:[...s.guests],resources:[]});
  const W={response:{accept:'Accepted',tentative:'Tentative',decline:'Declined'},address:x=>String(x).toLowerCase(),
    seriesRequest:id=>({id}),
    series:(parser,body)=>{if(body.id==='m1')return master();return {id:body.id,folder:'cal-primary',itemType:'Single',seriesId:'',uid:'u1',start:s.start,end:s.end,recurrence:null,organizer:'a@dept.invalid',guests:[],allDay:false,cancelled:false};},
    occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),
    occurrenceRead:(parser,req)=>{if(s.deleted)throw new Fault('ErrorItemNotFound');if(req.ck!==s.ck)throw new Fault('ErrorInvalidChangeKey');return occurrence(req.index);},
    occurrenceChange:(id,ck,index,change,aud)=>({op:'change',id,ck,index,change,aud}),
    cancelOccurrence:(id,ck,index,aud)=>({op:'cancel',id,ck,index,aud}),
    occurrenceAck:()=>({id:'o1',ck:'ok-new'}),
    deleteAck:()=>true,
    detailsRequest:(id,kind)=>({id,kind}),
    details:(parser,body)=>({id:body.id,folder:'cal-primary',uid:'u1',start:s.start,end:s.end,organizer:'a@dept.invalid',guests:[...s.guests]}),
    folderRequest:()=>'',parseFolder:()=>'cal-primary'};
  const b={key:'a@dept.invalid',email:'a@dept.invalid',hash:'HASH-A',dead:false,ready:true,backoff:0,rows:[],c:{getProperty:()=>false}};
  const host={binding:k=>k===b.key?b:null,offline:()=>false,ownerStillMatches:()=>true,forAccount:()=>b,
    credentials:async()=>({}),parser:()=>({}),uuid:()=>'tok-'+(++tokens),
    hash:x=>crypto.createHash('sha256').update(String(x)).digest('hex'),refresh:()=>{},
    readJournal:async bb=>JSON.parse(JSON.stringify(journals.get(bb.hash)||{})),
    saveJournal:async(bb,e)=>{journals.set(bb.hash,JSON.parse(JSON.stringify(e)));},
    async call(bb,auth,op,body){calls.push({op,body});n[op]=(n[op]||0)+1;if(cfg.throwOn){const e=cfg.throwOn(op,n[op]);if(e)throw e;}
      if(op==='GetItem')return body;
      if(op==='UpdateItem'){s.start=body.change.start;s.end=body.change.end;s.ck='mk2';}
      if(op==='DeleteItem'){s.deleted=true;s.ck='mk3';}
      if(cfg.afterPost)cfg.afterPost(op,n[op]);
      return {};}};
  const ctx=vm.createContext({Ews:{Fault},MeetingWire:W,OrganizerWire:{},RosterWire:{},PlannerWire:{},Intl,URL,console});
  for(const n of ['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'])
    vm.runInContext(SRC(n),ctx,{filename:n});
  const ctl=new ctx.OccurrenceController(host);
  const writes=()=>calls.filter(c=>['UpdateItem','DeleteItem'].includes(c.op)).length;
  const pending=()=>Object.values(journals.get('HASH-A')||{}).filter(e=>e.state==='pending');
  const CHANGE={start:'2026-12-14T10:00:00.000Z',end:'2026-12-14T10:30:00.000Z'};
  const view=(over={})=>ctl.occPreview('a@dept.invalid','m1',{date:'2026-12-14',change:CHANGE,audience:'SendToAllAndSaveCopy',...over});
  return {ctl,host,b,s,calls,writes,pending,journals,W,view,CHANGE,slotDate};
}
const codeOf=async p=>p.then(v=>({ok:true,v}),e=>({ok:false,code:e.code}));

test('«вся серия» отвергается отдельным кодом и не читает сервер',async()=>{
  const h=boot();
  const r=await codeOf(h.view({scope:'series'}));
  a.deepEqual(r,{ok:false,code:'SeriesScopeUnsupported'});
  a.equal(h.calls.length,0,'ни одного запроса');
});
test('неизвестная область и отсутствующая аудитория отвергаются до записи',async()=>{
  const h=boot();
  a.equal((await codeOf(h.view({scope:'future'}))).code,'InvalidScope');
  a.equal((await codeOf(h.view({audience:undefined}))).code,'InvalidAudience');
  a.equal((await codeOf(h.view({audience:'SendToChangedAndSaveCopy'}))).code,'InvalidAudience');
  const quiet=await h.view({audience:'SendToNone'});
  a.equal(quiet.notify,false,'без писем — явный выбор, а не значение по умолчанию');
  a.deepEqual(JSON.parse(JSON.stringify(quiet.recipients)),[]);
  a.equal(h.writes(),0);
});
test('личная серия без участников: аудитория только SendToNone',async()=>{
  const h=boot({guests:[]});
  a.equal((await codeOf(h.view({audience:'SendToAllAndSaveCopy'}))).code,'InvalidAudience');
  const v=await h.view({audience:'SendToNone'});
  a.deepEqual(JSON.parse(JSON.stringify(v.recipients)),[]);a.equal(v.notify,false);
});
test('номер экземпляра считается по шаблону серии, а не по порядку в окне',async()=>{
  const h=boot();
  for(const [date,index] of [['2026-12-07',1],['2026-12-14',2],['2026-12-21',3]]){
    const v=await h.view({date,change:{start:at(date,'10:00:00'),end:at(date,'10:30:00')}});
    a.equal(v.index,index,'дата '+date);a.equal(v.date,date);a.ok(v.token);}
  a.equal(h.writes(),0);
});
test('дата вне серии и неизменённое время отвергаются',async()=>{
  const h=boot();
  a.equal((await codeOf(h.view({date:'2026-12-08',change:{start:at('2026-12-08','10:00:00'),end:at('2026-12-08','10:30:00')}}))).code,'SlotChanged');
  a.equal((await codeOf(h.view({change:{start:'2026-12-14T09:00:00.000Z',end:'2026-12-14T09:30:00.000Z'}}))).code,'NoChange');
  a.equal((await codeOf(h.view({change:{start:'2026-12-14T10:00:00Z',end:'2026-12-14T10:30:00Z'}}))).code,'InvalidDate','нестрогий ISO');
  a.equal(h.writes(),0);
});
test('мастер-серия обязательна, одиночная встреча — NotSeries',async()=>{
  const h=boot({type:'Single'});
  a.equal((await codeOf(h.view())).code,'NotSeries');
});
test('предпросмотр показывает аудиторию и адресатов, «вся серия» не предлагается',async()=>{
  const h=boot();
  const v=await h.view();
  a.equal(v.audience,'SendToAllAndSaveCopy');a.equal(v.notify,true);
  a.deepEqual(JSON.parse(JSON.stringify(v.recipients)),['b@dept.invalid']);
  a.equal(v.old.start,'2026-12-14T09:00:00.000Z');a.equal(v.start,h.CHANGE.start);
});
test('подтверждение: одна запись UpdateItem и проверка чтением',async()=>{
  const h=boot();
  const v=await h.view();
  const r=await h.ctl.confirm(v.token);
  a.deepEqual(JSON.parse(JSON.stringify(r)),{accepted:true,verified:true,duplicate:false});
  a.equal(h.writes(),1);a.equal(h.calls.filter(c=>c.op==='UpdateItem').length,1);
  a.equal(h.calls.find(c=>c.op==='UpdateItem').body.op,'change');
  a.equal(h.pending().length,0,'pending снят');
  a.equal(Object.values(h.journals.get('HASH-A')).filter(e=>e.state==='sent').length,1);
});
test('мастер чужого организатора не принимается за свой',async()=>{
  const h=boot();
  const orig=h.W.series;
  h.W.series=(p,body)=>body.id==='m1'?{...orig(p,body),organizer:'other@dept.invalid'}:orig(p,body);
  a.equal((await codeOf(h.view())).code,'NotOrganizer');
  a.equal(h.writes(),0,'записи нет');
  a.equal(h.calls.filter(c=>!['GetItem','GetFolder'].includes(c.op)).length,0,'ни одной команды записи');
});
test('ответ получен, чтение не удалось: accepted без verified, журнал и без повтора',async()=>{
  const h=boot();
  const origCall=h.host.call;
  h.host.call=async(bb,auth,op,body)=>{
    if(op==='GetItem'&&body&&body.kind==='calendar')throw Object.assign(new Error('timeout'),{code:'ErrorTimeoutExpired'});
    return origCall(bb,auth,op,body);};
  const v=await h.view();
  const r=await h.ctl.confirm(v.token);
  a.deepEqual(JSON.parse(JSON.stringify(r)),{accepted:true,verified:false,duplicate:false});
  a.equal(h.writes(),1,'одна команда и никакого повтора после неудачного чтения');
  const sent=Object.values(h.journals.get('HASH-A')).filter(e=>e.state==='sent');
  a.equal(sent.length,1);a.equal(sent[0].verified,false,'непроверенное не выдаётся за проверенное');
  a.equal(h.pending().length,0);
  a.deepEqual(JSON.parse(JSON.stringify(await h.ctl.occPending('a@dept.invalid'))),[]);
});
test('токен одноразовый: второй confirm не делает второй записи',async()=>{
  const h=boot();
  const v=await h.view();
  await h.ctl.confirm(v.token);
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'PreviewExpired');
  a.equal(h.writes(),1);
});
test('два предпросмотра одного изменения: второй confirm — duplicate без записи',async()=>{
  const h=boot();
  const v1=await h.view(),v2=await h.view();
  await h.ctl.confirm(v1.token);
  const r=await h.ctl.confirm(v2.token);
  a.equal(r.duplicate,true);a.equal(r.accepted,true);
  a.equal(h.writes(),1,'вторая команда не отправлена');
});
test('потерянный ответ: OccurrenceUncertain, ровно одна попытка, pending сохранён',async()=>{
  const h=boot({throwOn:(op,n)=>op==='UpdateItem'&&n===1?Object.assign(new Error('reset'),{code:'ECONNRESET'}):null});
  const v=await h.view();
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'OccurrenceUncertain');
  a.equal(h.writes(),1,h.calls.map(c=>c.op).join(','));
  a.equal(new Set(h.pending().map(x=>x.index)).size,1);
  a.equal(h.pending()[0].index,2);
});
test('чтение после потери ответа: применённое изменение подтверждается без второй отправки',async()=>{
  let applied=false;
  const h=boot({throwOn:(op,n)=>{if(op==='UpdateItem'&&n===1){h.s.start=h.CHANGE.start;h.s.end=h.CHANGE.end;h.s.ck='mk2';throw Object.assign(new Error('reset'),{code:'ECONNRESET'});}return null;}});
  const v=await h.view();
  await codeOf(h.ctl.confirm(v.token));
  a.equal(h.writes(),1);a.ok(applied===false);
  const r=await h.ctl.occRecover('a@dept.invalid','m1',2,'2026-12-14');
  a.deepEqual(JSON.parse(JSON.stringify(r)),{applied:true,verified:true});
  a.equal(h.writes(),1,'повторной команды нет');
  a.equal(h.pending().length,0);
});
test('чтение показало исходное время: applied=false, затем только явный повтор даёт одну запись',async()=>{
  const h=boot({throwOn:(op,n)=>op==='UpdateItem'&&n===1?Object.assign(new Error('reset'),{code:'ECONNRESET'}):null});
  const v1=await h.view();
  await codeOf(h.ctl.confirm(v1.token));
  const r=await h.ctl.occRecover('a@dept.invalid','m1',2,'2026-12-14');
  a.deepEqual(JSON.parse(JSON.stringify(r)),{applied:false,retry:true});
  a.equal(h.pending().length,0,'блокировка снята только на явный повтор');
  const v2=await h.view();
  const ok=await h.ctl.confirm(v2.token);
  a.equal(ok.accepted,true);
  a.equal(h.writes(),2,'ровно одна новая команда');
});
test('время изменил кто-то другой: recover не угадывает и оставляет блокировку',async()=>{
  const h=boot({throwOn:(op,n)=>op==='UpdateItem'&&n===1?Object.assign(new Error('reset'),{code:'ECONNRESET'}):null});
  const v=await h.view();
  await codeOf(h.ctl.confirm(v.token));
  h.s.start='2026-12-14T12:00:00.000Z';h.s.end='2026-12-14T12:30:00.000Z';h.s.ck='mk9';
  a.equal((await codeOf(h.ctl.occRecover('a@dept.invalid','m1',2,'2026-12-14'))).code,'OccurrenceUncertain');
  a.ok(h.pending().length>=1,'блокировка остаётся');
});
test('отмена одного экземпляра: DeleteItem, проверка исчезновением и запись в журнал',async()=>{
  const h=boot();
  const v=await h.ctl.occCancelPreview('a@dept.invalid','m1',{date:'2026-12-14',audience:'SendToAllAndSaveCopy'});
  const r=await h.ctl.confirm(v.token);
  a.deepEqual(JSON.parse(JSON.stringify(r)),{accepted:true,verified:true,duplicate:false});
  a.equal(h.calls.filter(c=>c.op==='DeleteItem').length,1);
  a.equal(h.calls.find(c=>c.op==='DeleteItem').body.op,'cancel');
  a.equal(h.s.deleted,true);
  a.equal(h.pending().length,0);
});
test('отмена с потерей ответа: чтение подтверждает исчезновение без повторной отправки',async()=>{
  const h=boot({throwOn:(op,n)=>{if(op==='DeleteItem'){h.s.deleted=true;h.s.ck='mk3';} return op==='DeleteItem'?Object.assign(new Error('reset'),{code:'ECONNRESET'}):null;}});
  const v=await h.ctl.occCancelPreview('a@dept.invalid','m1',{date:'2026-12-14',audience:'SendToAllAndSaveCopy'});
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'OccurrenceUncertain');
  const r=await h.ctl.occRecover('a@dept.invalid','m1',2,'2026-12-14');
  a.deepEqual(JSON.parse(JSON.stringify(r)),{applied:true,verified:true});
  a.equal(h.calls.filter(c=>c.op==='DeleteItem').length,1);
});
test('журнал потерян после записи: чтение перед повтором не даёт второй команды',async()=>{
  const h=boot();
  const v1=await h.view(),v2=await h.view();
  const r1=await h.ctl.confirm(v1.token);
  a.equal(r1.accepted,true);
  a.equal(h.writes(),1);
  h.journals.clear();
  const r2=await h.ctl.confirm(v2.token);
  a.equal(r2.duplicate,true,'применённое изменение признано без отправки');
  a.equal(r2.accepted,true);
  a.equal(h.writes(),1,'второй команды нет');
});
test('устаревший ChangeKey мастера: Stale до записи',async()=>{
  const h=boot();
  const v=await h.view();
  h.s.ck='mk2';
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'Stale');
  a.equal(h.writes(),0);
});
test('событие «весь день» не пишется через экземпляры',async()=>{
  const h=boot({allDay:true});
  a.equal((await codeOf(h.view())).code,'AllDayUnsupported');
  a.equal(h.writes(),0,'ни одной записи');
});
test('чтение без незавершённой операции: NothingPending, дата и индекс сверяются',async()=>{
  const h=boot();
  a.equal((await codeOf(h.ctl.occRecover('a@dept.invalid','m1',2,'2026-12-14'))).code,'NothingPending');
  a.deepEqual(JSON.parse(JSON.stringify(await h.ctl.occPending('a@dept.invalid'))),[]);
  const v=await h.view();
  await codeOf(h.ctl.confirm(v.token));
  a.equal((await codeOf(h.ctl.occRecover('a@dept.invalid','m1',2,'2026-12-14'))).code,'NothingPending','завершённая операция не выдаётся за незавершённую');
});
test('occPending показывает только незавершённые и только для своего ящика',async()=>{
  const h=boot({throwOn:(op,n)=>{if(op==='UpdateItem'&&n===1){h.s.start='2026-12-14T10:00:00.000Z';h.s.end='2026-12-14T10:30:00.000Z';h.s.ck='mk2';throw Object.assign(new Error('reset'),{code:'ECONNRESET'});}return null;}});
  const v=await h.view();
  await codeOf(h.ctl.confirm(v.token));
  const list=JSON.parse(JSON.stringify(await h.ctl.occPending('a@dept.invalid')));
  a.equal(list.length,1,'одна операция не задваивается в журнале');
  a.deepEqual(list[0],{...list[0],id:'m1',index:2,date:'2026-12-14',kind:'occChange'});
  a.equal(typeof list[0].at,'number');
  a.deepEqual(JSON.parse(JSON.stringify(await h.ctl.occPending('b@dept.invalid'))),[],'чужой ящик не видит журнал');
  const r2=await h.ctl.occRecover('a@dept.invalid','m1',2,'2026-12-14');
  a.equal(r2.applied,true,'изменение применено — блокировка снята');
  a.deepEqual(JSON.parse(JSON.stringify(await h.ctl.occPending('a@dept.invalid'))),[],'завершённое не числится незавершённым');
  a.equal(h.writes(),1,'повторной отправки не было');
});