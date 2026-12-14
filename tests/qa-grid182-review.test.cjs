'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const read=path=>readFileSync(path,'utf8');
const wirePath='xpi/meeting-wire.js',ctlPath='xpi/meeting-controller.js',optionsPath='xpi/options.js';
const wire=read(wirePath),controller=read(ctlPath),options=read(optionsPath);
function mutate(source,anchor,replacement){
  assert.equal(source.split(anchor).length-1,1,`Неединственный якорь: ${anchor}`);
  return source.replace(anchor,()=>replacement);
}
const startTag='<t:Start>${start}</t:Start><t:End>${end}</t:End><t:IsAllDayEvent>';
const shortWire=()=>mutate(wire,startTag,
  '<t:Start>${v.start}</t:Start><t:End>${v.end}</t:End><t:IsAllDayEvent>');
const permissiveWire=()=>mutate(wire,String.raw`if(typeof v!=='string'||!/^\d{4}-\d\d-\d\d$/.test(v))bad('InvalidAllDay');
    return date(v+'T00:00:00.000Z');`,"return date(v.length===10?v+'T00:00:00.000Z':v);");

const key='review-mailbox',owner='owner@example.invalid',guest='guest@example.invalid',folder='review-calendar';
// Порядок свойств — часть сериализации прежнего отпечатка; не брать форму из текущего draft().
const legacy={subject:'Весь день',start:'2032-02-29',end:'2032-03-01',location:'',body:'',required:[guest],optional:[],allDay:true};
const startUtc='2032-02-29T00:00:00.000Z',endUtc='2032-03-01T00:00:00.000Z';
const hash=text=>createHash('sha256').update(text).digest('hex');
const legacySig=hash(JSON.stringify(['new',key,legacy]));
function meeting({wireSource=wire,ctlSource=controller,pending=false}={}){
  const ctx=vm.createContext({});
  for(const [path,source] of [['xpi/core.js',read('xpi/core.js')],[wirePath,wireSource],[ctlPath,ctlSource]])
    vm.runInContext(source,ctx,{filename:path});
  const node=ns=>(localName,value=[],attrs={})=>({namespaceURI:ns,localName,
    textContent:typeof value==='string'?value:'',children:Array.isArray(value)?value:[],getAttribute:k=>attrs[k]??null});
  const T=node(ctx.Ews.t),M=node(ctx.Ews.m),S=node(ctx.Ews.soap);
  const envelope=(op,payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
    M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),payload],{ResponseClass:'Success'})])
  ])])])});
  const itemId=T('ItemId',[],{Id:'review-item',ChangeKey:'ck'}),item=(...fields)=>T('CalendarItem',[itemId,...fields]);
  const mail=email=>T('Mailbox',[T('EmailAddress',email)]);
  const responses={
    GetFolder:M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]),
    CreateItem:M('Items',[item()]),
    FindItem:M('RootFolder',[T('Items',[item()])],{IncludesLastItemInRange:'true'}),
    GetItem:M('Items',[item(T('ParentFolderId',[],{Id:folder}),T('Subject',legacy.subject),
      T('Start',startUtc),T('End',endUtc),T('IsAllDayEvent','true'),T('IsMeeting','true'),
      T('Organizer',[mail(owner)]),T('RequiredAttendees',[T('Attendee',[mail(guest)])]))])
  };
  let journal=pending?{[legacySig]:{state:'pending',sig:legacySig,at:Date.now()}}:{};
  const calls=[],binding={key,email:owner,hash:'review-binding',ready:true,gen:1,c:{getProperty:()=>false}};
  const ctl=new ctx.MeetingController({binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,hash,uuid:()=>'review-token',refresh(){},
    parser:()=>({parseFromString:op=>envelope(op,responses[op])}),
    readJournal:async()=>structuredClone(journal),saveJournal:async(_,next)=>{journal=structuredClone(next);},
    async call(b,auth,op,body){
      assert.equal(b,binding);assert.equal(auth,null);
      assert.ok(Object.hasOwn(responses,op));assert.ok(body.includes(`<m:${op}`));
      calls.push({op,body});return op;
    }});
  return {W:ctx.MeetingWire,ctl,calls,journal:()=>journal,preview:input=>ctl.previewCreate(key,input)};
}
function checkDates(W){
  const xml=W.create(folder,W.draft(legacy,owner),legacySig);
  const bounds=Array.from(xml.matchAll(/<t:(Start|End)>([^<]+)<\/t:\1>/g),m=>m[2]);
  assert.deepEqual(bounds,[startUtc,endUtc]);
  assert.ok(xml.includes(`<t:End>${endUtc}</t:End><t:IsAllDayEvent>true</t:IsAllDayEvent>`));
}
function checkInput(W,start,end){
  const input={...legacy,start,end};
  assert.throws(()=>W.draft(input,owner),{code:'InvalidAllDay'});
  assert.throws(()=>W.create(folder,input,legacySig),{code:'InvalidAllDay'});
}
function checkDraft(W){assert.equal(JSON.stringify(W.draft(legacy,owner)),JSON.stringify(legacy));}
async function checkPending(h){
  const view=await h.preview(legacy);
  assert.deepEqual([view.start,view.end],[legacy.start,legacy.end]);
  const result=await h.ctl.confirm(view.token).then(value=>({...value}),error=>({code:error.code}));
  assert.deepEqual(result,{accepted:true,duplicate:true,verified:true});
  assert.deepEqual(h.calls.map(x=>x.op),['GetFolder','GetFolder','GetFolder','GetFolder','FindItem','GetItem']);
  assert.ok(h.calls[4].body.includes('PropertyName="EwsTbMeetingSubmission"'));
  assert.ok(h.calls[4].body.includes(`<t:Constant Value="${legacySig}"/>`));
  assert.ok(h.calls[5].body.includes('<t:ItemId Id="review-item"/>'));
  assert.ok(h.calls[5].body.includes('FieldURI="calendar:IsAllDayEvent"'));
  assert.deepEqual(Object.keys(h.journal()),[legacySig]);
  assert.equal(h.journal()[legacySig].state,'sent');
  assert.equal(h.journal()[legacySig].verified,true);
}

test('Встреча на весь день: SOAP в UTC, канонический черновик и прежний маркер',async()=>{
  const h=meeting();
  checkDates(h.W);checkDraft(h.W);
  const {token}=await h.preview(legacy);
  assert.deepEqual({...await h.ctl.confirm(token)},{accepted:true,duplicate:false,verified:true});
  const create=h.calls.filter(x=>x.op==='CreateItem');
  assert.equal(create.length,1);
  assert.ok(create[0].body.includes(`<t:Value>${legacySig}</t:Value>`));
  assert.deepEqual(Object.keys(h.journal()),[legacySig]);
});
test('Вход: обе смешанные пары и две метки времени отвергаются до транспортного вызова',async()=>{
  const h=meeting();
  for(const [start,end] of [[startUtc,legacy.end],[legacy.start,endUtc],[startUtc,endUtc],
    ['2032-02-29T12:00:00.000Z',legacy.end]]){
    checkInput(h.W,start,end);
    await assert.rejects(h.preview({...legacy,start,end}),{code:'InvalidAllDay'});
  }
  assert.throws(()=>h.W.draft({...legacy,start:'2032-02-30'},owner),{code:'InvalidDate'});
  assert.deepEqual(h.calls,[]);
});
test('Старый pending: подтверждение через FindItem/GetItem, без повторного CreateItem',()=>checkPending(meeting({pending:true})));
test('Контроль SOAP: прежние короткие границы ломают проверку XML',()=>{
  assert.throws(()=>checkDates(meeting({wireSource:shortWire()}).W),
    {code:'ERR_ASSERTION',actual:[legacy.start,legacy.end],expected:[startUtc,endUtc]});
});
test('Контроль входа: допуск метки ломает отказ смешанной пары',()=>{
  const {W}=meeting({wireSource:permissiveWire()});
  for(const [start,end] of [[startUtc,legacy.end],[legacy.start,endUtc]])
    assert.throws(()=>checkInput(W,start,end),{code:'ERR_ASSERTION',message:'Missing expected exception.'});
});
test('Контроль черновика: попадание меток в черновик меняет сериализацию отпечатка',()=>{
  const changed=mutate(wire,'start:v.allDay?start.slice(0,10):start,end:v.allDay?end.slice(0,10):end','start,end');
  assert.throws(()=>checkDraft(meeting({wireSource:changed}).W),{code:'ERR_ASSERTION',
    actual:JSON.stringify({...legacy,start:startUtc,end:endUtc}),expected:JSON.stringify(legacy)});
});
test('Контроль pending: буквальное сравнение границ не подтверждает прежнюю запись',async()=>{
  const ctlSource=mutate(controller,'Date.parse(d.start)===Date.parse(v.start)&&Date.parse(d.end)===Date.parse(v.end)',
    'd.start===v.start&&d.end===v.end');
  const h=meeting({pending:true,ctlSource});
  await assert.rejects(checkPending(h),{code:'ERR_ASSERTION',actual:{code:'Uncertain'}});
  assert.deepEqual(h.calls.slice(-2).map(x=>x.op),['FindItem','GetItem']);
  assert.ok(h.calls.every(x=>x.op!=='CreateItem'));
  assert.equal(h.journal()[legacySig].state,'pending');
});

const reason='Причина: в событиях календаря неизвестный часовой пояс.';
const partial='Копия неполная: пропущено 2 событий',unknownCount='Копия неполная: число пропущенных событий неизвестно';
const unpublished='Новый снимок календаря не опубликован. ',unknown='Результат проверки неизвестен.';
const synced='Синхронизировано',known='UnknownTimeZone',foreign='ForeignReason';
class Element{
  constructor(){this.textContent='';this.children=[];this.attrs={};}
  append(...nodes){for(const node of nodes){node.parentNode=this;this.children.push(node);}}
  setAttribute(name,value){this.attrs[name]=value;}
}
async function checkOptions(source,{status,why=undefined,count=3,outcome='no-publication',notice,cardStatus=status}){
  const boxes=new Element(),message=new Element();
  const base={key:'review',mail:owner,status:synced,count:3,last:0};
  let calendar=base;
  const ctx=vm.createContext({setInterval(){},document:{getElementById:id=>({boxes,message})[id]??null,
    createElement:()=>new Element()},browser:{ewsReader:{
    inspect:async()=>({cfg:{},calendars:[{...calendar}]}),
    async refresh(...args){
      assert.deepEqual(args,['review','outcome']);
      calendar={...base,status,count,reason:why};
      if(outcome==='no-publication')throw Object.assign(new Error('synthetic'),{code:'NoPublication'});
      if(outcome==='deferred')throw Object.assign(new Error('synthetic'),{code:'RefreshDeferred',reason:'offline'});
      return {outcome};
    }
  }}});
  vm.runInContext(source,ctx,{filename:optionsPath});
  await vm.runInContext('update()',ctx);
  const [,detail,actions,announcement]=boxes.children[0].children;
  assert.equal(announcement.attrs.role,'status');
  await actions.children.find(x=>x.textContent==='Обновить').onclick();
  assert.equal(message.textContent,'');
  assert.equal(announcement.textContent,notice);
  assert.equal(detail.textContent,[cardStatus,...(why===known?[reason]:[]),...(outcome==='published'?['Снимок опубликован.']:[]),
    'Последняя проверка: ещё не проверялось','Последняя публикация: локальная копия не загружена',
    'покрытие по датам: неизвестно (период не загружался)',...(count?['событий: '+count]:[])].join(' · '));
}
const withReason={status:partial,why:known,notice:unpublished+partial+'. '+reason};
const withoutReason={status:partial,why:foreign,notice:unpublished+partial+'.'};
test('Настройки: точный текст объявления и карточки для известной, чужой и отсутствующей причины',async()=>{
  for(const c of [withReason,withoutReason,{...withoutReason,why:undefined},
    {status:unknownCount,why:known,notice:unpublished+unknownCount+'. '+reason}])await checkOptions(options,c);
});
test('Настройки: прочие объявления не заимствуют причину карточки',async()=>{
  for(const status of [synced,'Обновляется…','Подключение…','Последняя копия','Локальные данные удалены',
    'Копия устарела…','Локальная копия…',''])await checkOptions(options,{status,why:known,notice:unpublished+unknown});
  const copyError='Ошибка обновления — показана последняя копия.';
  for(const c of [
    {status:'Сервер не ответил',notice:copyError},
    {status:'Сервер не ответил',count:0,notice:'Ошибка обновления — локальной копии нет.'},
    {status:'Сервер не ответил',outcome:'error',notice:copyError},
    {status:'Сервер не ответил',outcome:'error',count:0,notice:unknown},
    {status:synced,outcome:'published',notice:''},
    {status:synced,outcome:'unchanged',notice:'Нет изменений: прочитанный снимок совпадает с текущим',
      cardStatus:'Нет изменений с прошлого обновления'},
    {status:partial,outcome:'deferred',notice:'Нет сети. Показана последняя локальная копия календаря.'}
  ])await checkOptions(options,{...c,why:known});
});
test('Контроль объявления: потеря известной причины и пропуск чужой причины обнаруживаются отдельно',async()=>{
  const suffix="(c.reason==='UnknownTimeZone'?' Причина: в событиях календаря неизвестный часовой пояс.':'')";
  await assert.rejects(checkOptions(mutate(options,suffix,"''"),withReason),
    {code:'ERR_ASSERTION',actual:unpublished+partial+'.',expected:withReason.notice});
  await assert.rejects(checkOptions(mutate(options,suffix,"(c.reason?' '+c.reason:'')"),withoutReason),
    {code:'ERR_ASSERTION',actual:withoutReason.notice+' '+foreign,expected:withoutReason.notice});
});
test('Контроль карточки: правка её текста обнаруживается независимо от объявления',async()=>{
  const changed=mutate(options,`p.push('${reason}');`,"p.push('Причина: изменённый текст.');");
  await assert.rejects(checkOptions(changed,withReason),error=>error.code==='ERR_ASSERTION'&&
    error.actual.includes('Причина: изменённый текст.')&&error.expected.includes(reason));
});

// Запускаем именно зарегистрированные проверки соседних файлов, без их правки и без повторной регистрации в node:test.
function collect(path,overrides=new Map()){
  const callbacks=new Map(),reads=[];
  const requireLocal=id=>{
    if(id==='node:test')return {test(name,fn){assert.ok(!callbacks.has(name),name);callbacks.set(name,fn);}};
    if(id==='node:fs')return {readFileSync(file,encoding){
      assert.match(file,/^(?:xpi\/[\w-]+\.(?:js|json)|tests\/tb163-gate-parity-audit\.test\.cjs)$/);
      assert.equal(encoding,'utf8');reads.push(file);return overrides.get(file)??read(file);
    }};
    assert.ok(['node:assert/strict','node:crypto','node:vm'].includes(id),id);
    return require(id);
  };
  vm.runInNewContext(read(path),{require:requireLocal,AbortController,TextDecoder,TextEncoder,setTimeout,clearTimeout,structuredClone},
    {filename:path});
  return {reads,async run(name){const fn=callbacks.get(name);assert.equal(typeof fn,'function',name);await fn();}};
}
const parityPath='tests/tb163-grid181-parity.test.cjs',apiPath='xpi/api.js';
const refusalCase=method=>`TB163.0: ${method} с timeZone отклонён до чтения и записи`;
const apiGate="return Services.vc.compare(Services.appinfo.version,'163.0')>=0;";
const backends=['zones','core','recurrence','meeting-wire','planner-wire','roster-wire','organizer-wire',
  'meeting-controller','organizer-controller','occurrence-controller'];
test('Parity: чтение реальных модулей и выполнение исходных проверок отказа',async()=>{
  const h=collect(parityPath);
  assert.deepEqual(h.reads,['tests/tb163-gate-parity-audit.test.cjs',...backends.map(name=>`xpi/${name}.js`),apiPath]);
  for(const method of ['meetCreate','personalCreate'])await h.run(refusalCase(method));
  await h.run('Негативный контроль TB163: без флага падает именно проверка отказа');
});
test('Контроль parity: правка реального xpi/api.js в VM ломает обе исходные проверки отказа',async()=>{
  const h=collect(parityPath,new Map([[apiPath,mutate(read(apiPath),apiGate,'return false;')]]));
  for(const method of ['meetCreate','personalCreate'])await assert.rejects(h.run(refusalCase(method)),{
    code:'ERR_ASSERTION',message:'Missing expected rejection: Ожидается публичный отказ режима только чтения'
  });
});

const grid181='tests/qa-grid181-review.test.cjs';
const finding='Находка закрыта в grid182 S1: границы дня идут полной полночью UTC, метка времени отклоняется';
test('Grid181: переписанная находка выполняется против текущего meeting-wire.js',async()=>{
  const h=collect(grid181);await h.run(finding);
  assert.equal(h.reads.filter(path=>path===wirePath).length,1);
});
test('Контроль grid181: исходная проверка краснеет и на коротком SOAP, и на разрешённой метке',async()=>{
  await assert.rejects(collect(grid181,new Map([[wirePath,shortWire()]])).run(finding),
    {code:'ERR_ASSERTION',actual:false,expected:true});
  await assert.rejects(collect(grid181,new Map([[wirePath,permissiveWire()]])).run(finding),
    {code:'ERR_ASSERTION',message:'Missing expected exception.'});
});
