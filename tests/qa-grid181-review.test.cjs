'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext,runInNewContext}=require('node:vm');

const occurrencePath='xpi/occurrence-controller.js',apiPath='xpi/api.js',wirePath='xpi/meeting-wire.js';
const read=path=>readFileSync(path,'utf8');
const occurrenceSource=read(occurrencePath),apiSource=read(apiPath),wireSource=read(wirePath);
const count=(source,anchor)=>source.split(anchor).length-1;
function mutate(source,anchor,replacement){
  assert.equal(count(source,anchor),1,'Якорь мутации должен встретиться ровно один раз');
  return source.replace(anchor,()=>replacement);
}

const owner='owner@example.invalid',folder='calendar';
const start='2026-03-29T10:00:00.000Z',end='2026-03-29T11:00:00.000Z';
function series(source,itemType,overrides={}){
  const selected=Object.freeze({itemType,id:'instance',seriesId:'master',uid:'series-uid',folder,
    organizer:owner,ck:'instance-ck',recurrenceId:start});
  const master=Object.freeze({itemType:'RecurringMaster',id:'master',uid:selected.uid,folder,
    organizer:owner,ck:'master-ck',start,end,recurrence:{},...overrides});
  const Controller=runInNewContext(source+'\n;OccurrenceController',{
    OrganizerController:class {
      async owned(){return folder;}
      fail(code){throw Object.assign(new Error(code),{code});}
    },
    MeetingWire:{seriesRequest:id=>id,series:(_,response)=>response},
  },{filename:occurrencePath});
  const reads=[],ctl=new Controller({session:()=> 'synthetic'});
  const ctx={b:{email:owner},async read(op,id){
    assert.equal(op,'GetItem');reads.push(id);
    assert.ok(id===selected.id||id==='master','Только чтение по заданному Id');
    return id===selected.id?selected:master;
  }};
  return {master,selected,reads,enter:(id='instance',allow=true)=>ctl.seriesMaster(ctx,id,allow)};
}
async function checkUid(source,itemType){
  for(const other of [{},{folder:'other-calendar',itemType:'Single',organizer:'other@example.invalid'}]){
    const h=series(source,itemType,{...other,uid:'substitute-uid'});
    const code=await h.enter().then(()=> 'accepted',error=>error.code);
    assert.deepEqual(h.reads,['instance','master']);
    assert.equal(code,'InvalidResponse','Несовпадение UID должно быть обнаружено до проверки папки');
  }
}
for(const type of ['Occurrence','Exception'])test(`${type}: ссылка на мастер, исходный selected и приоритет проверки UID`,async()=>{
  const h=series(occurrenceSource,type);
  const result=await h.enter();
  assert.equal(result.master,h.master);
  assert.equal(result.selected,h.selected);
  assert.deepEqual(h.reads,['instance','master']);
  await checkUid(occurrenceSource,type);
});
test('Прямой вход по мастеру не требует выбранного экземпляра',async()=>{
  const h=series(occurrenceSource,'Occurrence');
  const result=await h.enter('master',false);
  assert.equal(result.master,h.master);
  assert.equal(result.selected,null);
  assert.deepEqual(h.reads,['master']);
  for(const [fields,code] of [[{itemType:'Single'},'NotSeries'],[{organizer:'other@example.invalid'},'NotOrganizer']]){
    const invalid=series(occurrenceSource,'Occurrence',fields);
    await assert.rejects(invalid.enter('master',false),{code});
    assert.deepEqual(invalid.reads,['master']);
  }
});
test('Отрицательный контроль: без сверки связанного мастера первая ошибка — WrongFolder',async()=>{
  const mutated=mutate(occurrenceSource,
    "if(d.id!==(selected?selected.seriesId:id)||(selected&&d.uid!==selected.uid))this.fail('InvalidResponse');",
    "if(!selected&&d.id!==id)this.fail('InvalidResponse');");
  for(const type of ['Occurrence','Exception']){
    await assert.rejects(checkUid(mutated,type),{code:'ERR_ASSERTION',actual:'WrongFolder',expected:'InvalidResponse'});
    // Id и папка подменены одновременно: это не изолированное покрытие чужого Id.
    const overrides={id:'substitute-id',folder:'other-calendar'};
    for(const [source,code] of [[occurrenceSource,'InvalidResponse'],[mutated,'WrongFolder']]){
      const h=series(source,type,overrides);
      await assert.rejects(h.enter(),{code});
      assert.deepEqual(h.reads,['instance','master']);
    }
  }
});

const now=Date.parse(start),from=now-86400000,to=now+86400000;
const known='UnknownTimeZone',foreign='OtherReason';
const partial='Копия неполная: пропущено 2 событий';
const unknown='Копия неполная: число пропущенных событий неизвестно';
const synced='Синхронизировано',empty='Нет событий';
const phrase='Причина: в событиях календаря неизвестный часовой пояс.';
const optionsSource=read('xpi/options.js');
function element(){
  return {children:[],textContent:'',append(...nodes){for(const node of nodes){node.parentNode=this;this.children.push(node);}}};
}
async function checkPublication(source,complete,skipped,status,reason){
  const Api=runInNewContext(source+'\n;this.ewsReader',{
    Date:class extends Date{static now(){return now;}},
    Services:{io:{offline:false},vc:{compare:()=>-1},appinfo:{version:'140.0'},wm:{getMostRecentWindow:()=>({DOMParser:class{}})}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},cal:{dtz:{defaultTimezone:{tzid:'UTC'}}}})},
  },{filename:apiPath});
  const coverage={from,to,complete,covered:[{from,to:complete?to:now}]};
  const b={key:'binding',gen:1,ready:true,auth:'system',rows:[],last:0,c:{mItems:new Map(),
    getProperty:()=>null,startBatch(){},endBatch(){},observers:{notify(){}}}};
  const snapshot={rows:[],coverage,...(skipped?{skipped}:{})};
  const api=Object.assign(new Api(),{bindings:new Map([[b.key,b]]),cfg:{endpoint:'',domains:[],auth:'system'},
    E:{snapshot:({call})=>call('FindItem','synthetic')},
    async call(binding,auth,op,body){assert.deepEqual([binding,auth,op,body],[b,null,'FindItem','synthetic']);return snapshot;},
    async writeCache(){},async journalState(){return {};},
  });
  const publication=await api.syncFor(b.key);
  assert.ok(publication,'Ожидается публикация снимка');
  const [calendar]=(await api.inspectCalendars()).calendars;
  for(const info of [publication,calendar]){
    assert.equal(info.status,status);
    assert.equal(Object.hasOwn(info,'reason'),reason!==undefined,'Наличие reason');
    assert.equal(info.reason,reason);
  }
  const boxes=element();
  const update=runInNewContext(optionsSource+'\n;update',{
    Date:class extends Date{static now(){return now;}},
    document:{getElementById:id=>id==='boxes'?boxes:null,createElement:element},
    browser:{ewsReader:{inspect:()=>api.inspectCalendars()}},setInterval(){},
  },{filename:'xpi/options.js'});
  await update();
  assert.equal(boxes.children.length,1);
  const text=boxes.children[0].children[1].textContent,parts=text.split(' · ');
  assert.equal(parts[0],status);
  assert.deepEqual(parts.filter(part=>part.startsWith('Причина:')),reason?[phrase]:[]);
  assert.doesNotMatch(text,/UnknownTimeZone|OtherReason/);
  assert.equal(parts.includes(empty),status===synced);
}
test('Неполная копия: белый список reason и точный текст карточки',async()=>{
  await checkPublication(apiSource,true,{count:2,reason:known},partial,known);
  await checkPublication(apiSource,false,{reason:known},unknown,known);
  await checkPublication(apiSource,true,{count:2,reason:foreign},partial,undefined);
  await checkPublication(apiSource,false,undefined,unknown,undefined);
  await checkPublication(apiSource,true,{count:0,reason:known},synced,undefined);
});
test('Отрицательный контроль: публикация чужой причины нарушает ту же проверку',async()=>{
  const mutated=mutate(apiSource,
    "const reason=(skipped>0||snapshot.coverage?.complete===false)&&snapshot.skipped?.reason==='UnknownTimeZone'?'UnknownTimeZone':undefined;",
    'const reason=(skipped>0||snapshot.coverage?.complete===false)?snapshot.skipped?.reason:undefined;');
  await assert.rejects(checkPublication(mutated,true,{count:2,reason:foreign},partial,undefined),
    {code:'ERR_ASSERTION',actual:true,expected:false,message:'Наличие reason\n\ntrue !== false\n'});
});

const sig='a'.repeat(64),personal={subject:'Личное событие',start,end};
const invitation={...personal,body:'',location:'',required:['guest@example.invalid'],optional:[]};
const zone=id=>`<t:StartTimeZone Id="${id}"/><t:EndTimeZone Id="${id}"/>`;
const utcContext='<t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext>';
const rawZone=` A<&>"' 😀 `,escapedZone=' A&lt;&amp;&gt;&quot;&apos; 😀 ';
const zoneExpr="Object.hasOwn(v,'timeZone')?esc(invitationTimeZone(v.timeZone)):'UTC'";
function wire(source=wireSource){
  const ctx=createContext({});
  for(const path of ['xpi/core.js',wirePath,'xpi/organizer-wire.js'])
    runInContext(path===wirePath?source:read(path),ctx,{filename:path});
  return ctx;
}
function checkPersonalZone(W){
  const draft=W.personalDraft({...personal,timeZone:rawZone});
  assert.equal(draft.timeZone,rawZone);
  const xml=W.personal(folder,draft,sig);
  assert.ok(xml.includes(utcContext));
  const tags=xml.match(/<t:(?:Start|End)TimeZone\b[^>]*\/>/g).join('');
  assert.equal(tags,zone(escapedZone));
  const absent=W.personalDraft(personal);
  assert.equal(Object.hasOwn(absent,'timeZone'),false);
  const baseline=W.personal(folder,absent,sig);
  assert.ok(baseline.includes(zone('UTC')));
  assert.equal(baseline,W.personal(folder,W.personalDraft({...personal,timeZone:'UTC'}),sig));
  assert.equal(xml,baseline.replace(zone('UTC'),zone(escapedZone)));
}
test('Личное событие: общая валидация зоны, UTC без ключа, экранирование обоих Id',()=>{
  const {MeetingWire:W}=wire();
  checkPersonalZone(W);
  const plain=W.personalDraft(personal);
  for(const timeZone of ['', '  ',undefined,42,'a\tb','\ud800','\ufffe']){
    for(const build of [()=>W.personalDraft({...personal,timeZone}),()=>W.personal(folder,{...plain,timeZone},sig),
      ()=>W.draft({...invitation,timeZone},owner),()=>W.create(folder,{...invitation,timeZone},sig)]){
      assert.throws(build,{code:'InvalidTimeZone'});
    }
  }
});
test('Отрицательный контроль: только personal использует жёсткий UTC',()=>{
  const declaration='function personal(folder,v,signature){if(!/^[a-f0-9]{64}$/.test(signature))bad(\'InvalidId\');\n    const zone=';
  const mutated=mutate(wireSource,declaration+zoneExpr,declaration+"'UTC'");
  assert.throws(()=>checkPersonalZone(wire(mutated).MeetingWire),
    {code:'ERR_ASSERTION',actual:zone('UTC'),expected:zone(escapedZone)});
});
test('S3: по одному выражению зоны в create и personal; разные черновики не делят зону',()=>{
  const createAt=wireSource.indexOf('function create(folder,v,signature)');
  const personalAt=wireSource.indexOf('function personal(folder,v,signature)');
  const replyAt=wireSource.indexOf('const PROPOSE_MAX',personalAt);
  assert.ok(createAt>=0&&personalAt>createAt&&replyAt>personalAt);
  assert.equal(count(wireSource,zoneExpr),2);
  assert.equal(count(wireSource.slice(createAt,personalAt),zoneExpr),1);
  assert.equal(count(wireSource.slice(personalAt,replyAt),zoneExpr),1);
  const {MeetingWire:W}=wire(),meetingZone='FLE Standard Time',ownZone='Pacific Standard Time';
  const meeting=W.draft({...invitation,timeZone:meetingZone},owner);
  const own=W.personalDraft({...personal,timeZone:ownZone});
  assert.ok(W.create(folder,meeting,sig).includes(zone(meetingZone)));
  const ownXml=W.personal(folder,own,sig);
  assert.ok(ownXml.includes(zone(ownZone)));
  assert.ok(!ownXml.includes(meetingZone));
  assert.ok(W.personal(folder,W.personalDraft(personal),sig).includes(zone('UTC')));
});
test('Ответы, обновления, отмены и запросы чтения не пишут Id зоны',()=>{
  const {MeetingWire:W,OrganizerWire:O}=wire(),audience='SendToAllAndSaveCopy';
  const requests=[W.reply('accept','event','ck',undefined,'Комментарий'),W.reply('tentative','event','ck',{start,end}),
    W.occurrenceChange('master','ck',1,{start,end},audience),W.masterChange('master','ck',{subject:'Тема'},audience),
    O.changeXml('event','ck',{...personal,subject:'Прежде',location:''},{...personal,location:''},sig),
    W.cancelOccurrence('master','ck',1,audience),O.cancelXml('event','ck','Причина'),
    W.syncRequest(folder),W.seriesRequest('master'),W.occurrenceReadRequest('master','ck',1)];
  for(const xml of requests){
    assert.ok(xml.includes(utcContext));
    assert.doesNotMatch(xml,/<t:(?:Start|End|Meeting)TimeZone\b/);
  }
});
// Правка координатора после grid182 S1: находка закрыта — границы дня теперь пишутся как полночь UTC,
// а метка времени в черновике по-прежнему отклоняется. Проверка стала строже, а не мягче.
test('Находка закрыта в grid182 S1: границы дня идут полной полночью UTC, метка времени отклоняется',()=>{
  const {MeetingWire:W}=wire();
  const draft=W.draft({...invitation,allDay:true,start:'2026-03-29',end:'2026-03-30'},owner);
  const xml=W.create(folder,draft,sig);
  assert.ok(xml.includes(
    '<t:Start>2026-03-29T00:00:00.000Z</t:Start><t:End>2026-03-30T00:00:00.000Z</t:End><t:IsAllDayEvent>true</t:IsAllDayEvent>'));
  assert.doesNotMatch(xml,/<t:(?:Start|End)>2026-03-2\d<\/t:/);
  for(const start of ['2026-03-29T00:00:00.000Z','2026-03-29T10:00:00.000Z'])
    assert.throws(()=>W.draft({...invitation,allDay:true,start,end:'2026-03-30'},owner),{code:'InvalidAllDay'});
});
