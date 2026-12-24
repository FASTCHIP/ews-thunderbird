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
  const occurrence=index=>({id:'o'+index,ck:'ok'+index,folder:'cal-primary',itemType:cfg.exception?'Exception':'Occurrence',seriesId:'m1',
    recurrenceId:at(slotDate(index),'09:00:00'),uid:'u1',subject:'Планёрка',start:s.start,end:s.end,allDay:false,cancelled:false,isMeeting:true,
    organizer:'a@dept.invalid',guests:[...s.guests],resources:[]});
  const W={response:{accept:'Accepted',tentative:'Tentative',decline:'Declined'},address:x=>String(x).toLowerCase(),
    seriesRequest:id=>({id}),
    series:(parser,body)=>{if(body.id==='m1')return master();if(/^o\d+$/.test(body.id)){if(s.deleted)throw new Fault('ErrorItemNotFound');return occurrence(Number(body.id.slice(1)));}
      return {id:body.id,folder:'cal-primary',itemType:'Single',seriesId:'',uid:'u1',start:s.start,end:s.end,recurrence:null,organizer:'a@dept.invalid',guests:[],allDay:false,cancelled:false};},
    occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),
    occurrenceRead:(parser,req)=>{if(s.deleted)throw new Fault('ErrorItemNotFound');if(req.ck!==s.ck)throw new Fault('ErrorInvalidChangeKey');return occurrence(req.index);},
    occurrenceChange:(id,ck,index,change,aud)=>({op:'change',id,ck,index,change,aud}),
    cancelOccurrence:(id,ck,index,aud)=>({op:'cancel',id,ck,index,aud}),
    occurrenceAck:()=>({id:'o'+calls.find(c=>c.op==='UpdateItem').body.index,ck:'ok-new'}),
    deleteAck:()=>true,
    folderRequest:()=>'',parseFolder:()=>'cal-primary'};
  const b={key:'a@dept.invalid',email:'a@dept.invalid',hash:'HASH-A',dead:false,ready:true,backoff:0,rows:[],c:{getProperty:()=>false}};
  const host={binding:k=>k===b.key?b:null,offline:()=>false,ownerStillMatches:()=>true,forAccount:()=>b,
    credentials:async()=>({}),parser:()=>({}),uuid:()=>'tok-'+(++tokens),
    hash:x=>crypto.createHash('sha256').update(String(x)).digest('hex'),refresh:()=>{},
    readJournal:async bb=>JSON.parse(JSON.stringify(journals.get(bb.hash)||{})),
    saveJournal:async(bb,e)=>{journals.set(bb.hash,JSON.parse(JSON.stringify(e)));},
    async call(bb,auth,op,body){calls.push({op,body});n[op]=(n[op]||0)+1;if(cfg.throwOn){const e=cfg.throwOn(op,n[op]);if(e)throw e;}
      if(op==='GetItem')return body;
      /* Сервер EWS: запись идёт с ConflictResolution=NeverOverwrite, поэтому элемент с версией,
         изменившейся после чтения, отвергается. cfg.blindOverwrite моделирует прежний
         AlwaysOverwrite — он нужен только негативному контролю. */
      if(op==='UpdateItem'){if(cfg.beforeWrite)cfg.beforeWrite(s,n[op]);
        if(!cfg.blindOverwrite&&body.ck!==s.ck)throw new Fault(cfg.staleFault||'ErrorIrresolvableConflict');
        s.start=body.change.start;s.end=body.change.end;s.ck='mk2';}
      if(op==='DeleteItem'){s.deleted=true;s.ck='mk3';}
      if(cfg.afterPost)cfg.afterPost(op,n[op]);
      return {};}};
  /* Полный состав и права читаются отдельным GetItem: слот-читатель серии теряет
     неразрешённые ящики, поэтому предпросмотр отправки сверяет экземпляр по Id. */
  const detailOf=id=>{
    const att=(list)=>list.map(e=>({email:e,role:'Required'}));
    if(id==='m1')return {id:'m1',ck:s.ck,folder:'cal-primary',uid:'u1',type:'RecurringMaster',org:'a@dept.invalid',mine:'Organizer',
      allDay:cfg.allDay===true,meeting:true,sent:true,cancelled:false,complete:true,modify:true,remove:true,cancelAction:true,
      subject:'Планёрка',location:'',start:'2026-12-07T09:00:00.000Z',end:'2026-12-07T09:30:00.000Z',att:att(s.guests)};
    if(/^o\d+$/.test(id)){const o=occurrence(Number(id.slice(1)));
      return {id:o.id,ck:o.ck,folder:o.folder,uid:o.uid,type:o.itemType,org:o.organizer,mine:'Organizer',
        allDay:false,meeting:true,sent:true,cancelled:o.cancelled,complete:true,modify:true,remove:true,cancelAction:true,
        subject:o.subject,location:'',start:o.start,end:o.end,att:att(o.guests)};}
    return {id,ck:'',folder:'cal-primary',uid:'',type:'Single',org:'a@dept.invalid',mine:'Organizer',allDay:false,meeting:false,sent:false,cancelled:false,complete:false,modify:false,remove:false,cancelAction:false,subject:'',location:'',start:'',end:'',att:[]};};
  const OW={detailXml:id=>({detail:id}),detail:(parser,body)=>detailOf(body.detail)};
  const ctx=vm.createContext({Ews:{Fault},MeetingWire:W,OrganizerWire:OW,RosterWire:{},PlannerWire:{},Intl,URL,console});
  for(const n of ['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'])
    vm.runInContext(SRC(n),ctx,{filename:n});
  const ctl=new ctx.OccurrenceController(host);
  const writes=()=>calls.filter(c=>['UpdateItem','DeleteItem'].includes(c.op)).length;
  const pending=()=>Object.values(journals.get('HASH-A')||{}).filter(e=>e.state==='pending');
  const CHANGE={start:'2026-12-14T10:00:00.000Z',end:'2026-12-14T10:30:00.000Z'};
  const view=(over={},id='m1')=>ctl.occPreview('a@dept.invalid',id,{date:'2026-12-14',change:CHANGE,audience:'SendToAllAndSaveCopy',...over});
  return {ctl,host,b,s,calls,writes,pending,journals,W,view,CHANGE,slotDate,tokens:()=>tokens};
}
const codeOf=async p=>p.then(v=>({ok:true,v}),e=>({ok:false,code:e.code}));

test('GetItem с чужим ItemId не создаёт токен: исходная строка, мастер и экземпляр',async()=>{
  for(const [input,wrong] of [['o2','o2'],['o2','m1'],['m1','o2']]){
    const h=boot(),series=h.W.series;
    h.W.series=(p,req)=>req.id===wrong?{...series(p,req),id:'other-id'}:series(p,req);
    a.deepEqual(await codeOf(h.view({},input)),{ok:false,code:'InvalidResponse'});
    a.equal(h.tokens(),0);a.equal(h.writes(),0);
  }
});
test('одинаковое начало не подменяет слот, которого нет в списке',async()=>{
  const h=boot({exception:true,start:at('2026-12-21','09:00:00'),end:at('2026-12-21','09:30:00')});
  h.b.rows=[{id:'o2',a:h.s.start}];
  const input={date:'2026-12-21',audience:'SendToNone'};
  for(const preview of [()=>h.view(input,'o2'),()=>h.ctl.occCancelPreview(h.b.key,'o2',input)]){
    a.deepEqual(await codeOf(preview()),{ok:false,code:'SlotChanged'});
    a.equal(h.calls.filter(c=>c.op==='GetItem').at(-1).body.index,3);
  }
  a.equal(h.tokens(),0);a.equal(h.writes(),0);
});
test('изменение RecurrenceId блокирует запись даже при совпадении времени с целью',async()=>{
  for(const applied of [false,true]){
    const h=boot(),v=await h.view(),series=h.W.series;
    if(applied)Object.assign(h.s,h.CHANGE);
    h.W.series=(p,req)=>req.id==='o2'?{...series(p,req),recurrenceId:at('2026-12-21','09:00:00')}:series(p,req);
    a.deepEqual(await codeOf(h.ctl.confirm(v.token)),{ok:false,code:'SlotChanged'});
    a.equal((await codeOf(h.ctl.confirm(v.token))).code,'PreviewExpired');
    a.equal(h.tokens(),1);a.equal(h.writes(),0);a.equal(h.journals.size,0);
  }
});
test('отправленная запись в журнале не обходит повторную проверку RecurrenceId',async()=>{
  const h=boot(),v1=await h.view(),v2=await h.view();
  a.equal((await h.ctl.confirm(v1.token)).verified,true);
  const read=h.W.occurrenceRead;
  h.W.occurrenceRead=(p,req)=>({...read(p,req),recurrenceId:at('2026-12-21','09:00:00')});
  a.equal((await codeOf(h.ctl.confirm(v2.token))).code,'SlotChanged');
  a.equal(h.writes(),1);
});
test('обычный и перенесённый экземпляры сохраняют исходный RecurrenceId: один токен, одна команда',async()=>{
  for(const exception of [false,true]){
    const h=boot(exception?{exception,start:at('2026-12-15','12:00:00'),end:at('2026-12-15','12:30:00')}:{});
    const v=await h.view({},'o2'),p=h.ctl.previews.get(v.token);
    a.equal(h.tokens(),1);a.equal(h.writes(),0);
    a.equal(p.id,'m1');a.equal(p.ck,'mk1');a.equal(p.occId,'o2');a.equal(p.occCk,'ok2');
    a.equal(p.recurrenceId,at('2026-12-14','09:00:00'));
    a.equal(v.old.start,h.s.start);
    a.deepEqual(JSON.parse(JSON.stringify(await h.ctl.confirm(v.token))),{accepted:true,verified:true,duplicate:false});
    a.equal((await codeOf(h.ctl.confirm(v.token))).code,'PreviewExpired');
    a.equal(h.tokens(),1);a.equal(h.writes(),1);
  }
});
test('чужой Id или папка при повторном чтении не дают записать экземпляр',async()=>{
  for(const [change,code] of [[{id:'other-id'},'InvalidResponse'],[{folder:'other-cal'},'WrongFolder']]){
    const h=boot(),v=await h.view(),series=h.W.series;
    h.W.series=(p,req)=>req.id==='o2'?{...series(p,req),...change}:series(p,req);
    a.equal((await codeOf(h.ctl.confirm(v.token))).code,code);
    a.equal(h.writes(),0);a.equal(h.journals.size,0);
  }
});
test('совпадение нового времени не подтверждает запись при чужом Id или RecurrenceId',async()=>{
  for(const change of [{id:'other-id'},{recurrenceId:at('2026-12-21','09:00:00')}]){
    const h=boot(),v=await h.view(),series=h.W.series;
    h.W.series=(p,req)=>req.id==='o2'&&h.writes()?{...series(p,req),...change}:series(p,req);
    a.deepEqual(JSON.parse(JSON.stringify(await h.ctl.confirm(v.token))),{accepted:true,verified:false,duplicate:false});
    a.equal(h.writes(),1);
  }
});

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
const sendPreview=(h,cancel)=>cancel?h.ctl.occCancelPreview(h.b.key,'m1',{date:'2026-12-14',audience:'SendToAllAndSaveCopy'}):h.view();
for(const cancel of [false,true])test(`${cancel?'Отмена':'Изменение'}: одинаковая замена обоих составов без смены версий запрещена`,async()=>{
  const h=boot(),v=await sendPreview(h,cancel);
  h.s.guests=['other@dept.invalid'];
  a.deepEqual(await codeOf(h.ctl.confirm(v.token)),{ok:false,code:'RosterInvalid'});
  a.equal(h.writes(),0);a.equal(h.journals.size,0);a.equal(h.tokens(),1);
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'PreviewExpired');
});
test('подтверждение сверяет роли, полноту, идентичность и права до резерва',async()=>{
  const optional={att:[{email:'b@dept.invalid',role:'Optional'}]};
  for(const cancel of [false,true])for(const [target,fields,code] of [
    [null,optional,'RosterInvalid'],['o2',optional,'RosterInvalid'],['m1',optional,'RosterInvalid'],
    ['o2',{complete:false},'RosterInvalid'],['m1',{complete:false},'RosterInvalid'],
    ['o2',{uid:'other'},'Stale'],['m1',{id:'other'},'Stale'],
    ['o2',{ck:'other'},'Stale'],['m1',{ck:'other'},'Stale'],
    ['o2',{mine:'Unknown'},'NotOrganizer'],['m1',{folder:'other'},'RosterInvalid'],
    ['m1',{mine:'Unknown'},'NotOrganizer'],['m1',{allDay:true},'OrganizerAllDay'],
    ['m1',{cancelled:true},'NotSentMeeting'],['m1',{sent:false},'NotSentMeeting'],
    ['m1',{meeting:false},'NotSentMeeting'],
    ['o2',cancel?{remove:false}:{modify:false},'OrganizerRights'],
    ['m1',cancel?{remove:false}:{modify:false},'OrganizerRights']
  ]){
    const h=boot(),v=await sendPreview(h,cancel),detail=h.ctl.orgDetail.bind(h.ctl);
    h.ctl.orgDetail=async(ctx,id)=>{
      const d=await detail(ctx,id);
      return !target||id===target?{...d,...fields}:d;};
    a.deepEqual(await codeOf(h.ctl.confirm(v.token)),{ok:false,code});
    a.equal(h.writes(),0);a.equal(h.journals.size,0);a.equal(h.tokens(),1);
  }
});
test('перестановка участников и правка публичной сводки не меняют намерение',async()=>{
  for(const cancel of [false,true]){
    const h=boot({guests:['b@dept.invalid','c@dept.invalid']}),v=await sendPreview(h,cancel);
    a.equal(Object.hasOwn(v,'roster'),false);
    v.recipients.length=0;v.masterRoster.addresses.length=0;
    h.s.guests.reverse();
    const start=h.calls.length;
    a.equal((await h.ctl.confirm(v.token)).verified,true);
    a.deepEqual(h.calls.slice(start).filter(c=>c.body?.detail).map(c=>c.body.detail),['o2','m1']);
    a.equal(h.writes(),1);a.equal(h.tokens(),1);
  }
});
test('смена привязки после каждого полного чтения прерывает подтверждение',async()=>{
  for(const target of ['o2','m1']){
    const h=boot(),v=await h.view(),detail=h.ctl.orgDetail.bind(h.ctl),ids=[];
    h.ctl.orgDetail=async(ctx,id)=>{
      ids.push(id);
      const d=await detail(ctx,id);
      if(id===target)h.host.binding=()=>({...h.b});
      return d;};
    a.deepEqual(await codeOf(h.ctl.confirm(v.token)),{ok:false,code:'PreviewExpired'});
    a.deepEqual(ids,target==='o2'?['o2']:['o2','m1']);
    a.equal(h.writes(),0);a.equal(h.journals.size,0);
  }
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
    if(op==='GetItem'&&body.id==='o2'&&h.writes())throw Object.assign(new Error('timeout'),{code:'ErrorTimeoutExpired'});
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
test('отмена с потерей ответа: одно исчезновение не подтверждает отмену и не снимает блокировку',async()=>{
  const h=boot({throwOn:(op,n)=>{if(op==='DeleteItem'){h.s.deleted=true;h.s.ck='mk3';} return op==='DeleteItem'?Object.assign(new Error('reset'),{code:'ECONNRESET'}):null;}});
  const v=await h.ctl.occCancelPreview('a@dept.invalid','m1',{date:'2026-12-14',audience:'SendToAllAndSaveCopy'});
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'OccurrenceUncertain');
  a.equal((await codeOf(h.ctl.occRecover('a@dept.invalid','m1',2,'2026-12-14'))).code,'OccurrenceUncertain');
  a.equal(h.pending().length,1);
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
/* ── безопасность записи одного экземпляра (NeverOverwrite и отказ по версии) ───────── */

test('гонка в момент записи: сервер отвергает устаревший ChangeKey, перезаписи нет',async()=>{
  /* Предпросмотр и проверка перед записью прошли, но между ними и POST мастер сменил версию:
     локально это окно закрыть нельзя, защищает NeverOverwrite на стороне сервера. */
  const h=boot({beforeWrite:(st,n)=>{if(n===1)st.ck='mk-raced';}});
  const v=await h.view();
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'Stale');
  a.equal(h.writes(),1,'попытка записи была ровно одна');
  a.equal(h.s.start,'2026-12-14T09:00:00.000Z','чужое изменение не перезаписано');
  a.equal(h.s.end,'2026-12-14T09:30:00.000Z');
  a.equal(h.pending().length,0,'ожидание снято: повтор возможен только новым предпросмотром');
  const sent=Object.values(h.journals.get('HASH-A')||{}).filter(e=>e.state==='sent');
  a.equal(sent.length,0,'отвергнутая запись не записана как отправленная');
  a.equal(h.calls.find(c=>c.op==='UpdateItem').body.ck,'mk1','в запросе был ChangeKey из предпросмотра');
});
test('негативный контроль: слепая перезапись (AlwaysOverwrite) действительно меняет экземпляр',async()=>{
  /* Тот же сценарий, но поддельный сервер ведёт себя как прежний AlwaysOverwrite. Время
     экземпляра меняется — значит утверждение предыдущего кейса проверяет реальное поведение,
     а не пустоту. */
  const h=boot({blindOverwrite:true,beforeWrite:(st,n)=>{if(n===1)st.ck='mk-raced';}});
  const v=await h.view();
  const r=await h.ctl.confirm(v.token);
  a.equal(r.accepted,true);
  a.equal(h.s.start,h.CHANGE.start,'слепая перезапись применяется — этот контроль не вакуумный');
  a.notEqual(h.s.start,'2026-12-14T09:00:00.000Z');
});
test('отказ по версии на записи: все коды версии дают Stale, одна попытка, без «отправлено»',async()=>{
  for(const f of ['ErrorIrresolvableConflict','ErrorStaleObject','ErrorInvalidChangeKey','ErrorChangeKeyRequired']){
    const h=boot({staleFault:f,beforeWrite:(st,n)=>{if(n===1)st.ck='mk-raced';}});
    const v=await h.view();
    a.equal((await codeOf(h.ctl.confirm(v.token))).code,'Stale',f);
    a.equal(h.writes(),1,f+': одна попытка');
    a.equal(h.s.start,'2026-12-14T09:00:00.000Z',f+': перезаписи нет');
    a.equal(h.pending().length,0,f+': ожидание снято');
    a.equal(Object.values(h.journals.get('HASH-A')||{}).filter(e=>e.state==='sent').length,0,f+': нет ложного «отправлено»');
  }
});
test('экземпляр исчез при записи: OccurrenceDeleted, ожидание снято',async()=>{
  const h=boot({throwOn:(op,n)=>op==='UpdateItem'&&n===1?new Fault('ErrorItemNotFound'):null});
  const v=await h.view();
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'OccurrenceDeleted');
  a.equal(h.writes(),1);
  a.equal(h.pending().length,0);
});
test('отказ доступа при записи: исходная ошибка пробрасывается, ожидание снято',async()=>{
  const h=boot({throwOn:(op,n)=>op==='UpdateItem'&&n===1?new Fault('ErrorAccessDenied'):null});
  const v=await h.view();
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'ErrorAccessDenied');
  a.equal(h.writes(),1);
  a.equal(h.pending().length,0);
});
test('отмена: ErrorItemNotFound сохраняет прежнее поведение и не выдаётся за удаление',async()=>{
  const h=boot({throwOn:(op,n)=>op==='DeleteItem'&&n===1?new Fault('ErrorItemNotFound'):null});
  const v=await h.ctl.occCancelPreview('a@dept.invalid','m1',{date:'2026-12-14',audience:'SendToAllAndSaveCopy'});
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'ErrorItemNotFound');
  a.equal(h.calls.filter(c=>c.op==='DeleteItem').length,1);
  a.equal(h.pending().length,0);
});
test('положительный контроль: без вмешательства запись применяется одной командой',async()=>{
  const h=boot();
  const v=await h.view();
  const r=await h.ctl.confirm(v.token);
  a.equal(r.accepted,true);
  a.equal(h.writes(),1);
  a.equal(h.s.start,h.CHANGE.start);
  a.equal(h.pending().length,0);
});
test('неизвестный сбой (HTTP 500) при записи: OccurrenceUncertain и ожидание сохранено',async()=>{
  const h=boot({throwOn:(op,n)=>op==='UpdateItem'&&n===1?new Fault('HTTP500'):null});
  const v=await h.view();
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'OccurrenceUncertain');
  a.equal(h.writes(),1);
  a.equal(h.pending().length,1,'неизвестный исход оставляет ожидание для чтения, а не притворяется отказом');
});
test('после Stale тот же токен не даёт второй записи: нужен новый предпросмотр',async()=>{
  const h=boot({beforeWrite:(st,n)=>{if(n===1)st.ck='mk-raced';}});
  const v=await h.view();
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'Stale');
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'PreviewExpired','токен одноразовый');
  a.equal(h.writes(),1,'повторной отправки нет');
});
test('отмена при устаревшей версии мастера: Stale до DeleteItem',async()=>{
  const h=boot();
  const v=await h.ctl.occCancelPreview('a@dept.invalid','m1',{date:'2026-12-14',audience:'SendToAllAndSaveCopy'});
  h.s.ck='mk2';
  a.equal((await codeOf(h.ctl.confirm(v.token))).code,'Stale');
  a.equal(h.calls.filter(c=>c.op==='DeleteItem').length,0,'удаления не было');
  a.equal(h.pending().length,0);
});