/* Личная запись календаря без приглашений (P2, строка 08): провод и контроллер.
   Продукт: xpi/meeting-wire.js (personalDraft/personal) и xpi/meeting-controller.js
   (previewPersonal/submitPersonal/matchesPersonal). Сети и диска нет: провод строится
   как строка, контроллер работает с поддельным host и поддельным проводом — тот же
   приём, что в tests/meeting-controller-replay.test.cjs. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');

const ctx={URL,Intl};
vm.createContext(ctx);
for(const n of ['zones.js','core.js','meeting-wire.js'])
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8'),ctx,{filename:n});
const M=ctx.MeetingWire;

const SIG='b'.repeat(64);
const BASE={subject:'Подготовка',start:'2026-12-15T09:00:00.000Z',end:'2026-12-15T09:30:00.000Z'};
const PERSONAL={
  subject:'Подготовка',body:'Тезисы',location:'Кабинет 12',
  start:'2026-12-15T09:00:00.000Z',end:'2026-12-15T09:30:00.000Z'
};
const code=f=>{try{f();}catch(e){return e.code;}return 'NO_THROW';};

/* ── провод: валидатор ─────────────────────────────────────────────────── */

test('PersonalDraft: минимум полей даёт безопасные умолчания',()=>{
  const v=M.personalDraft({...BASE});
  a.equal(v.subject,'Подготовка');
  a.equal(v.body,'');
  a.equal(v.location,'');
  a.equal(v.allDay,false);
  a.equal(v.busy,'Busy');
  a.equal(v.sensitivity,'Normal');
  a.deepEqual(JSON.parse(JSON.stringify(v.reminder)),{set:false,minutes:0});
  a.deepEqual(JSON.parse(JSON.stringify(v.categories)),[]);
});

test('PersonalDraft: личная запись не принимает участников и приглашения',()=>{
  for(const extra of [{required:['a@example.invalid']},{optional:[]},{resources:[]},{attendees:[]},{organizer:'a@example.invalid'}]){
    a.equal(code(()=>M.personalDraft({...BASE,...extra})),'InvalidDraft',JSON.stringify(extra));
  }
  a.doesNotThrow(()=>M.personalDraft({...BASE}));
});

test('PersonalDraft: напоминание только целое 0..20160',()=>{
  for(const r of [0,1,15,20160]){
    const v=M.personalDraft({...BASE,reminder:r});
    a.equal(v.reminder.set,true);
    a.equal(v.reminder.minutes,r);
  }
  for(const r of [20161,-1,1.5,'15',NaN,Infinity,null])
    a.equal(code(()=>M.personalDraft({...BASE,reminder:r})),'InvalidReminder',String(r));
});

test('PersonalDraft: занятость и видимость — только известные значения',()=>{
  for(const busy of ['Free','Tentative','Busy','OOF'])
    a.equal(M.personalDraft({...BASE,busy}).busy,busy);
  for(const bad of ['WorkingElsewhere','busy','FREE',''])
    a.equal(code(()=>M.personalDraft({...BASE,busy:bad})),'InvalidBusy',bad);
  for(const sensitivity of ['Normal','Personal','Private','Confidential'])
    a.equal(M.personalDraft({...BASE,sensitivity}).sensitivity,sensitivity);
  for(const bad of ['Secret','secret',''])
    a.equal(code(()=>M.personalDraft({...BASE,sensitivity:bad})),'InvalidSensitivity',bad);
});

test('PersonalDraft: категории — предел, дубли, пустые и управляющие символы',()=>{
  const twenty=Array.from({length:20},(_,i)=>'К'+i);
  a.deepEqual(JSON.parse(JSON.stringify(M.personalDraft({...BASE,categories:twenty}).categories)),twenty);
  a.equal(code(()=>M.personalDraft({...BASE,categories:[...twenty,'К20']})),'InvalidCategories','21 категория');
  a.equal(code(()=>M.personalDraft({...BASE,categories:['Важное',' Важное ']})),'InvalidCategories','дубль после trim');
  a.equal(code(()=>M.personalDraft({...BASE,categories:['Важное','   ']})),'InvalidCategories','пустая после trim');
  a.equal(code(()=>M.personalDraft({...BASE,categories:['Важное','пло\u0001хо']})),'InvalidCategories','управляющий символ');
  a.equal(code(()=>M.personalDraft({...BASE,categories:'Важное'})),'InvalidCategories','не массив');
  a.equal(code(()=>M.personalDraft({...BASE,categories:[42]})),'InvalidCategories','не строка');
  a.equal(code(()=>M.personalDraft({...BASE,categories:['x'.repeat(256)]})),'InvalidCategories','длиннее 255');
  /* Обрезка пробелов не должна менять регистр и содержимое. */
  a.deepEqual(JSON.parse(JSON.stringify(M.personalDraft({...BASE,categories:[' Важное ']}).categories)),['Важное']);
});

test('PersonalDraft: событие на весь день — полные сутки, конец не включается',()=>{
  a.equal(M.personalDraft({subject:'Отпуск',start:'2026-12-12T00:00:00.000Z',end:'2026-12-13T00:00:00.000Z',allDay:true}).allDay,true);
  a.equal(M.personalDraft({subject:'Отпуск',start:'2026-12-12T00:00:00.000Z',end:'2026-12-15T00:00:00.000Z',allDay:true}).allDay,true);
  a.equal(code(()=>M.personalDraft({subject:'Отпуск',start:'2026-12-12T00:00:00.000Z',end:'2026-12-13T12:00:00.000Z',allDay:true})),'InvalidAllDay');
  a.equal(code(()=>M.personalDraft({subject:'Отпуск',start:'2026-12-12T12:00:00.000Z',end:'2026-12-14T00:00:00.000Z',allDay:true})),'InvalidAllDay');
  a.equal(code(()=>M.personalDraft({subject:'Отпуск',start:'2026-12-12T00:00:00.000Z',end:'2026-12-12T00:00:00.000Z',allDay:true})),'InvalidDate');
  a.equal(code(()=>M.personalDraft({subject:'Отпуск',start:'2026-12-12T00:00:00.000Z',end:'2026-12-13T00:00:00.000Z',allDay:'true'})),'InvalidAllDay');
});

test('PersonalDraft: строгий формат дат',()=>{
  for(const bad of ['2026-12-12T10:00:00Z','2026-12-12T10:00:00.000+03:00','2026-12-12T10:00:00.000z','2026-12-12','мусор'])
    a.equal(code(()=>M.personalDraft({subject:'x',start:bad,end:'2026-12-12T11:00:00.000Z'})),'InvalidDate',bad);
  a.equal(code(()=>M.personalDraft({subject:'x',start:'2026-12-12T11:00:00.000Z',end:'2026-12-12T11:00:00.000Z'})),'InvalidDate');
  a.equal(code(()=>M.personalDraft({subject:'  ',start:BASE.start,end:BASE.end})),'InvalidDraft');
});

/* ── провод: XML ──────────────────────────────────────────────────────── */

test('PersonalXML: базовый случай без приглашений, без напоминания и категорий',()=>{
  const x=M.personal('f<&"',M.personalDraft({...PERSONAL}),SIG);
  a.match(x,/^<\?xml version="1\.0" encoding="utf-8"\?><s:Envelope/);
  a.equal((x.match(/SendMeetingInvitations="([^"]+)"/g)||[]).length,1,'ровно один атрибут аудитории');
  a.match(x,/SendMeetingInvitations="SendToNone"/);
  for(const forbidden of ['RequiredAttendees','OptionalAttendees','Resources','SendToAllAndSaveCopy','Impersonation','SendOnlyToAll'])
    a.doesNotMatch(x,new RegExp(forbidden));
  a.match(x,/PropertyName="EwsTbMeetingSubmission"/);
  a.match(x,new RegExp('<t:Value>'+SIG+'</t:Value>'));
  a.match(x,/FolderId Id="f&lt;&amp;&quot;"/);
  a.match(x,/IsAllDayEvent>false</);
  a.match(x,/LegacyFreeBusyStatus>Busy</);
  a.match(x,/Sensitivity>Normal</);
  a.match(x,/ReminderIsSet>false</);
  a.doesNotMatch(x,/ReminderMinutesBeforeStart/);
  a.doesNotMatch(x,/Categories/);
  a.match(x,/TimeZoneDefinition Id="UTC"/);
  /* Никаких получателей и запросов встречи: рассылка невозможна не только атрибутом. */
  a.doesNotMatch(x,/ToRecipients|CcRecipients|BccRecipients|MeetingRequest|ResponseObjects/);
});

test('PersonalXML: пустые тело и место — пустые элементы, без строки undefined',()=>{
  const x=M.personal('f1',M.personalDraft({...BASE}),SIG);
  a.match(x,/<t:Body BodyType="Text"><\/t:Body>/);
  a.match(x,/<t:Location><\/t:Location>/);
  a.doesNotMatch(x,/undefined/);
});

test('PersonalXML: напоминание, категории, занятость и видимость вместе',()=>{
  const v=M.personalDraft({
    subject:'Годовой отчёт',body:'Черновик',location:'Зал',
    start:'2026-12-31T00:00:00.000Z',end:'2027-01-01T00:00:00.000Z',
    allDay:true,reminder:15,busy:'OOF',sensitivity:'Confidential',categories:['Важное','<x>']
  });
  const x=M.personal('f1',v,SIG);
  a.match(x,/IsAllDayEvent>true</);
  a.match(x,/LegacyFreeBusyStatus>OOF</);
  a.match(x,/Sensitivity>Confidential</);
  a.match(x,/ReminderIsSet>true</);
  a.match(x,/ReminderMinutesBeforeStart>15</);
  a.match(x,/<t:Categories><t:String>Важное<\/t:String><t:String>&lt;x&gt;<\/t:String><\/t:Categories>/);
  a.doesNotMatch(x,/<t:String><x>/);
  /* Порядок: Location → Categories → Reminder → Sensitivity. */
  const order=['<t:Location>','<t:Categories>','<t:ReminderIsSet>','<t:Sensitivity>'].map(s=>x.indexOf(s));
  a.ok(order.every((p,i)=>p>0&&(i===0||p>order[i-1])),'порядок элементов: '+order.join(','));
});

test('PersonalXML: экранирование всех пяти сущностей',()=>{
  const x=M.personal('f1',M.personalDraft({...BASE,subject:'a & b < c > d " e \' f',body:'<план>',location:'"Зал" & B'}),SIG);
  a.match(x,/<t:Subject>a &amp; b &lt; c &gt; d &quot; e &apos; f<\/t:Subject>/);
  a.match(x,/<t:Body BodyType="Text">&lt;план&gt;<\/t:Body>/);
  a.match(x,/<t:Location>&quot;Зал&quot; &amp; B<\/t:Location>/);
});

test('PersonalXML: подпись сверки обязательна и строга',()=>{
  const v=M.personalDraft({...BASE});
  for(const bad of ['', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'g'.repeat(64), 123])
    a.equal(code(()=>M.personal('f1',v,bad)),'InvalidId',String(bad));
  a.match(M.personal('f1',v,'0123456789abcdef'.repeat(4)),/<t:Value>0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef<\/t:Value>/);
});

/* ── контроллер: поддельный host и поддельный провод ──────────────────── */

const PDRAFT={subject:'Подготовка',body:'Тезисы',location:'Кабинет 12',start:BASE.start,end:BASE.end,allDay:false,reminder:{set:false,minutes:0},busy:'Busy',sensitivity:'Normal',categories:[]};
const DETAIL={id:'item-1',ck:'ck1',folder:'cal-primary',kind:'calendar',subject:PDRAFT.subject,start:PDRAFT.start,end:PDRAFT.end,location:PDRAFT.location,org:'',guests:[],resources:[],uid:'',cancelled:false,isMeeting:false,itemType:'Single',mine:'',actions:[],link:'',obsolete:false,processed:false,delegated:false,internetId:''};

const CHECK={...DETAIL,id:'item-1',folder:'cal-primary',subject:PDRAFT.subject,start:PDRAFT.start,end:PDRAFT.end,isMeeting:false,cancelled:false,guests:[],resources:[],itemType:'Single',allDay:false,busy:'Busy',sensitivity:'Normal',reminderSet:false,reminderMinutes:0,categories:[]};

function boot(cfg={}){
  let posts=0,tokens=0;
  const sent=[];
  const journals=new Map();
  class Fault extends Error{constructor(code){super(code);this.code=code;}}
  const W={
    personalDraft:d=>{if(Object.keys(d).some(k=>['required','optional','resources'].includes(k)))throw new Fault('InvalidDraft');return {...PDRAFT,subject:String(d.subject||''),start:d.start,end:d.end};},
    personal:(folder,d,sig)=>{sent.push({folder,sig});return 'personal-xml:'+sig;},
    folderRequest:(f,o)=>f+'|'+o,
    parseFolder:()=>'cal-primary',
    detailsRequest:(id,kind)=>({id,kind}),
    find:(folder,by,v)=>({folder,by,v}),
    found:()=>cfg.found||null,
    parseWrite:()=>({id:'item-1'}),
    personalCheckRequest:id=>({id}),
    personalCheck:()=>cfg.check||CHECK,
    details:()=>cfg.detail||DETAIL
  };
  const b={key:'a@dept.invalid',email:'a@dept.invalid',hash:'HASH-A',dead:false,ready:true,backoff:0,rows:[],c:{getProperty:()=>false}};
  const host={binding:k=>k===b.key?b:null,offline:()=>false,ownerStillMatches:()=>true,forAccount:()=>b,
    credentials:async()=>({}),parser:()=>({}),uuid:()=>'tok-'+(++tokens),
    hash:s=>crypto.createHash('sha256').update(String(s)).digest('hex'),
    refresh:()=>{},
    readJournal:async bb=>journals.get(bb.hash)||{},
    saveJournal:async(bb,entries)=>{journals.set(bb.hash,entries);},
    async call(bb,auth,op){
      if(op==='CreateItem'){posts++;if(cfg.postSeen)cfg.postSeen(journals.get(bb.hash)||{});}
      if(cfg.throwOn){const e=cfg.throwOn(op,posts);if(e)throw e;}
      return op==='CreateItem'?{id:'item-1'}:{};
    }};
  const c={Ews:{Fault},MeetingWire:W,console};
  vm.createContext(c);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meeting-controller.js'),'utf8'),c);
  const ctl=new c.MeetingController(host);
  const entries=()=>Object.values(journals.get('HASH-A')||{});
  return {ctl,host,journals,sent,entries,posts:()=>posts};
}

test('Контроллер: личная запись отправляется без приглашений и проверяется чтением',async()=>{
  const h=boot();
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  a.equal(v.kind,'personal');
  a.equal(v.owner,'a@dept.invalid');
  a.equal(v.allDay,false);
  a.equal(v.busy,'Busy');
  a.equal(v.sensitivity,'Normal');
  a.ok(v.token);
  const r=await h.ctl.confirm(v.token);
  a.deepEqual(JSON.parse(JSON.stringify(r)),{accepted:true,verified:true,duplicate:false});
  a.equal(h.posts(),1);
  a.equal(h.sent.length,1,'провод получил ровно один черновик');
  a.equal(h.sent[0].folder,'cal-primary');
  a.equal(h.entries().filter(e=>e.state==='sent'&&e.verified===true).length,1,'журнал помечен отправленным и проверенным');
});

test('Контроллер: токен предпросмотра одноразовый, второй POST не выполняется',async()=>{
  const h=boot();
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  await h.ctl.confirm(v.token);
  await a.rejects(()=>h.ctl.confirm(v.token),e=>e.code==='PreviewExpired');
  a.equal(h.posts(),1);
});

test('Контроллер: сервер вернул встречу вместо личной записи — успех не выдумывается',async()=>{
  const h=boot({check:{...DETAIL,isMeeting:true,org:'a@dept.invalid',guests:['b@dept.invalid']}});
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  const r=await h.ctl.confirm(v.token);
  a.equal(r.accepted,true);
  a.equal(r.verified,false,'проверка обязана провалиться: участники появились');
  a.equal(h.posts(),1);
  a.equal(h.entries().filter(e=>e.state==='sent'&&e.verified===true).length,0);
});

test('Контроллер: встреча без участников всё равно не считается личной записью',async()=>{
  const h=boot({check:{...DETAIL,isMeeting:true}});
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  const r=await h.ctl.confirm(v.token);
  a.equal(r.accepted,true);
  a.equal(r.verified,false,'IsMeeting=true обязан провалить проверку даже без участников');
  a.equal(h.posts(),1);
});

test('Контроллер: повторяющаяся запись не принимается за новую личную',async()=>{
  const h=boot({check:{...DETAIL,itemType:'RecurringMaster'}});
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  const r=await h.ctl.confirm(v.token);
  a.equal(r.verified,false);
});

test('Контроллер: участники в черновике отвергаются до любых запросов',async()=>{
  const h=boot();
  await a.rejects(()=>h.ctl.previewPersonal('a@dept.invalid',{...BASE,required:['x@dept.invalid']}),e=>e.code==='InvalidDraft');
  a.equal(h.posts(),0);
});

test('Контроллер: повторный цикл на тот же черновик даёт duplicate без второго POST',async()=>{
  const h=boot();
  await h.ctl.confirm((await h.ctl.previewPersonal('a@dept.invalid',{...BASE})).token);
  const r=await h.ctl.confirm((await h.ctl.previewPersonal('a@dept.invalid',{...BASE})).token);
  a.equal(r.duplicate,true);
  a.equal(r.verified,true);
  a.equal(h.posts(),1);
});

test('Контроллер: постоянная ошибка сервера снимает pending и не оставляет ложного успеха',async()=>{
  const err=new Error('denied');err.code='ErrorAccessDenied';
  const h=boot({throwOn:(op,n)=>op==='CreateItem'&&n===1?err:null});
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  await a.rejects(()=>h.ctl.confirm(v.token),e=>e.code==='ErrorAccessDenied');
  a.equal(h.posts(),1);
  a.equal(h.entries().filter(e=>e.state==='pending').length,0,'pending снят после явного отказа');
});

test('Контроллер: потерянный ответ оставляет pending, автоповтора нет',async()=>{
  const err=new Error('reset');err.code='ECONNRESET';
  const h=boot({throwOn:(op,n)=>op==='CreateItem'&&n===1?err:null});
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  await a.rejects(()=>h.ctl.confirm(v.token),e=>e.code==='Uncertain');
  a.equal(h.posts(),1);
  a.equal(h.entries().filter(e=>e.state==='pending').length,1,'непроверенная отправка сохранена в журнале');
  const again=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  await a.rejects(()=>h.ctl.confirm(again.token),e=>e.code==='Uncertain','без сверки по маркеру повтора нет');
  a.equal(h.posts(),1);
});

test('Контроллер: расхождение занятости, видимости, напоминания или категорий отменяет подтверждение',async()=>{
  const cases=[
    [{busy:'Free'},'занятость'],
    [{sensitivity:'Private'},'видимость'],
    [{reminderSet:true,reminderMinutes:10},'напоминание'],
    [{categories:['Другое']},'категории'],
    [{allDay:true},'весь день']
  ];
  for(const [patch,what] of cases){
    const h=boot({check:{...CHECK,...patch}});
    const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
    const r=await h.ctl.confirm(v.token);
    a.equal(r.accepted,true,what);
    a.equal(r.verified,false,'расхождение «'+what+'» должно провалить проверку');
    a.equal(h.posts(),1,what);
  }
});

test('Контроллер: сервер не сообщил необязательные признаки — отказ не выдумывается',async()=>{
  const c={...CHECK};
  for(const k of ['busy','sensitivity','reminderSet','categories','allDay'])delete c[k];
  const h=boot({check:c});
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  const r=await h.ctl.confirm(v.token);
  a.equal(r.verified,true,'отсутствие признака в ответе не должно давать ложный отказ');
});

test('Контроллер: сбой проверочного чтения не превращается в успех и не повторяет отправку',async()=>{
  const h=boot();
  h.ctl.W.personalCheck=()=>{const e=new Error('reset');e.code='ECONNRESET';throw e;};
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  const r=await h.ctl.confirm(v.token);
  a.equal(r.accepted,true);
  a.equal(r.verified,false);
  a.equal(h.posts(),1);
  a.equal(h.entries().filter(e=>e.state==='sent'&&e.verified===true).length,0);
});

test('Контроллер: заполненный журнал блокирует отправку личной записи',async()=>{
  const h=boot();
  const full={};for(let i=0;i<4096;i++)full['old-'+i]={at:Date.now(),state:'sent'};
  h.journals.set('HASH-A',full);
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  await a.rejects(()=>h.ctl.confirm(v.token),e=>e.code==='JournalFull');
  a.equal(h.posts(),0);
});

test('Контроллер: сбой записи журнала останавливает отправку',async()=>{
  const h=boot();
  h.host.saveJournal=async()=>{throw new Error('disk');};
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  await a.rejects(()=>h.ctl.confirm(v.token),e=>e.code==='JournalWrite');
  a.equal(h.posts(),0);
});

test('Контроллер: два одновременных подтверждения дают одну запись',async()=>{
  const h=boot();
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  const out=await Promise.allSettled([h.ctl.confirm(v.token),h.ctl.confirm(v.token)]);
  a.equal(out.filter(x=>x.status==='fulfilled').length,1);
  a.equal(out.filter(x=>x.status==='rejected'&&x.reason.code==='PreviewExpired').length,1);
  a.equal(h.posts(),1);
});

test('Контроллер: неизвестный ящик не даёт ни предпросмотра, ни отправки',async()=>{
  const h=boot();
  await a.rejects(()=>h.ctl.previewPersonal('other@dept.invalid',{...BASE}),e=>e.code==='Unavailable');
  a.equal(h.posts(),0);
});

test('Контроллер: pending сверяется по маркеру и не отправляется второй раз',async()=>{
  const err=new Error('reset');err.code='ECONNRESET';
  const h=boot({throwOn:(op,n)=>op==='CreateItem'&&n===1?err:null});
  const v=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  await a.rejects(()=>h.ctl.confirm(v.token),e=>e.code==='Uncertain');
  /* Сервер уже создал запись: поиск по маркеру возвращает её, чтение совпадает с черновиком. */
  h.ctl.W.found=()=>({id:'item-1'});
  const again=await h.ctl.previewPersonal('a@dept.invalid',{...BASE});
  const r=await h.ctl.confirm(again.token);
  a.equal(r.duplicate,true);
  a.equal(r.verified,true);
  a.equal(h.posts(),1,'второго CreateItem не было');
});