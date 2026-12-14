'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const wirePath='xpi/meeting-wire.js';
const wireSource=readFileSync(wirePath,'utf8');
const zoneExpr="Object.hasOwn(v,'timeZone')?esc(invitationTimeZone(v.timeZone)):'UTC'";
const owner='owner@example.invalid',key='mailbox',folder='calendar-id';
const input={subject:'Встреча',body:'',location:'Зал',required:['guest@example.invalid'],optional:[],
  start:'2026-03-29T10:00:00.000Z',end:'2026-03-29T11:00:00.000Z'};
const zone='FLE Standard Time', otherZone='Pacific Standard Time';
const rawZone='A<&>"\'B', escapedZone='A&lt;&amp;&gt;&quot;&apos;B';
const hash=value=>createHash('sha256').update(value,'utf8').digest('hex');
const signature=draft=>hash(JSON.stringify(['new',key,draft]));
const utcContext='<t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext>';
const pair=id=>`<t:StartTimeZone Id="${id}"/><t:EndTimeZone Id="${id}"/>`;

function setup(source=wireSource){
  const ctx=createContext({});
  const load=filename=>runInContext(readFileSync(filename,'utf8'),ctx,{filename});
  load('xpi/core.js');
  runInContext(source,ctx,{filename:wirePath});
  load('xpi/meeting-controller.js');
  load('xpi/organizer-wire.js');
  return ctx;
}

function createWithZone(W,timeZone){
  const draft=W.draft({...input,timeZone},owner);
  return W.create(folder,draft,signature(draft));
}

function assertZone(xml,id){
  const tags=[...xml.matchAll(/<t:(?:Start|End)TimeZone\b[^\n]*?\/>/g)].map(match=>match[0]);
  assert.equal(tags.join(''),pair(id),'Оба Id зоны должны совпасть с ожидаемыми байтами');
}

function checkZone(W){assertZone(createWithZone(W,zone),zone);}
function checkEscaping(W){assertZone(createWithZone(W,rawZone),escapedZone);}

function occurrences(source,anchor){return source.split(anchor).length-1;}
// После grid181 S3 выражение зоны встречается дважды: в create() и в personal().
// Контроль требует ровно два вхождения и заменяет оба: прежний «жёсткий UTC» теперь общий для обоих сборщиков.
function replaceExactly(source,anchor,replacement,expected){
  const count=occurrences(source,anchor);
  assert.equal(count,expected,'Якорь мутации зоны должен встретиться ровно '+expected+' раз(а)');
  return source.replaceAll(anchor,()=>replacement);
}
function buildersOwningZone(source){
  const createStart=source.indexOf('function create(folder,v,signature)');
  const personalStart=source.indexOf('function personal(folder,v,signature)');
  assert.ok(createStart>=0&&personalStart>createStart,'Оба сборщика зоны должны присутствовать по порядку');
  return {create:source.slice(createStart,personalStart),personal:source.slice(personalStart)};
}

function assertRejectsZone(check,W,actual,expected){
  assert.throws(()=>check(W),{code:'ERR_ASSERTION',actual:pair(actual),expected:pair(expected)});
}

test('Тот же черновик и подпись дают тот же XML; правка зоны меняет только два Id при прежней подписи',()=>{
  const {MeetingWire:W}=setup();
  const draft=W.draft({...input,timeZone:zone},owner),sig=signature(draft);
  const first=W.create(folder,draft,sig);
  assert.equal(W.create(folder,draft,sig),first);
  assertZone(first,zone);
  assert.ok(first.includes(`<t:Value>${sig}</t:Value>`));
  assert.ok(first.includes(utcContext));
  draft.timeZone=otherZone;
  assert.notEqual(signature(draft),sig);
  const changed=W.create(folder,draft,sig);
  assert.notEqual(changed,first);
  assertZone(changed,otherZone);
  assert.equal(changed,first.replace(pair(zone),pair(otherZone)));
});

for(const initialZone of [zone,undefined]){
  test(`Подтверждение использует сохранённый черновик: ${initialZone ?? 'зона отсутствует'}`,async()=>{
    const {MeetingController,MeetingWire:W}=setup();
    const binding={key,email:owner,hash:'synthetic',ready:true,gen:0,c:{getProperty:()=>false}};
    const calls=[];
    let journal={};
    const ctl=new MeetingController({binding:()=>binding,offline:()=>false,ownerStillMatches:()=>true,
      credentials:async()=>null,parser:()=>null,uuid:()=> 'synthetic-token',hash,
      readJournal:async()=>structuredClone(journal),saveJournal:async(_b,entries)=>{journal=structuredClone(entries);},
      call:async(_b,_auth,op,xml)=>{calls.push({op,xml});return null;},refresh:()=>{}});
    // Границы ввода-вывода: проверяем отправляемый XML, а не ответы сервера.
    ctl.owned=async()=>folder;
    W.parseWrite=()=>({id:'synthetic-event'});
    ctl.detail=async()=>{throw new Error('Серверное чтение не моделируется');};
    const original={...input,...(initialZone===undefined?{}:{timeZone:initialZone})};
    const {token}=await ctl.previewCreate(key,original);
    assert.equal(calls.length,0);
    const saved=ctl.previews.get(token).draft;
    assert.notEqual(saved,original);
    assert.equal(Object.hasOwn(saved,'timeZone'),initialZone!==undefined);
    assert.equal(saved.timeZone,initialZone);
    const expected=W.create(folder,saved,signature(saved));
    original.timeZone=otherZone;
    const result=await ctl.confirm(token,original); // Лишний ввод не читается контроллером; API его отклоняет.
    assert.equal(result.accepted,true);
    assert.equal(ctl.previews.has(token),false);
    assert.deepEqual(calls,[{op:'CreateItem',xml:expected}]);
    assertZone(calls[0].xml,initialZone ?? 'UTC');
  });
}

test('Зона с пробелами по краям сохраняется в черновике и обоих Id; только пробелы недопустимы',()=>{
  const {MeetingWire:W}=setup();
  const draft=W.draft({...input,timeZone:' A '},owner);
  assert.equal(draft.timeZone,' A ');
  assertZone(W.create(folder,draft,signature(draft)),' A ');
  assert.throws(()=>W.draft({...input,timeZone:'   '},owner),{code:'InvalidTimeZone'});
});

test('Зона и экранирование: неизменённый исходник проходит обе проверки',()=>{
  const {MeetingWire:W}=setup();
  checkZone(W);
  checkEscaping(W);
});

test('Якорь отрицательных контролей: по одному вхождению в create и personal; ноль и одно совпадение отвергаются',()=>{
  const parts=buildersOwningZone(wireSource);
  assert.equal(occurrences(parts.create,zoneExpr),1,'В create() должно быть ровно одно выражение зоны');
  assert.equal(occurrences(parts.personal,zoneExpr),1,'В personal() должно быть ровно одно выражение зоны');
  for(const [source,actual] of [['',0],[zoneExpr,1]]){
    assert.throws(()=>replaceExactly(source,zoneExpr,"'UTC'",2),{code:'ERR_ASSERTION',actual,expected:2});
  }
});

test('Отрицательный контроль: жёсткий UTC ломает те же проверки зоны и экранирования',()=>{
  const {MeetingWire:W}=setup(replaceExactly(wireSource,zoneExpr,"'UTC'",2));
  assertRejectsZone(checkZone,W,'UTC',zone);
  assertRejectsZone(checkEscaping,W,'UTC',escapedZone);
});

test('Отрицательный контроль: тождественное экранирование пропускает обычную зону, но ломает экранирование',()=>{
  const identity=zoneExpr.replace('esc(', '((value)=>value)(');
  const {MeetingWire:W}=setup(replaceExactly(wireSource,zoneExpr,identity,2));
  checkZone(W);
  assertRejectsZone(checkEscaping,W,rawZone,escapedZone);
});

test('Ответ, обновление и отмена не пишут Id зоны; личное событие пишет зону только из своего черновика',()=>{
  const {MeetingWire:W,OrganizerWire:O}=setup();
  const {start,end}=input;
  const sig=signature(input),audience='SendToAllAndSaveCopy';
  const requests=[
    ...['accept','tentative','decline'].flatMap(action=>[
      [`${action}: без комментария`,W.reply(action,'event','ck')],
      [`${action}: с комментарием`,W.reply(action,'event','ck',undefined,'Комментарий')],
      [`${action}: другое время`,W.reply(action,'event','ck',{start,end})],
    ]),
    ['перенос экземпляра',W.occurrenceChange('master','ck',1,{start,end},audience)],
    ['обновление серии',W.masterChange('master','ck',{subject:'Новая тема'},audience)],
    ['обновление одиночной встречи',O.changeXml('event','ck',{subject:input.subject,location:input.location,
      start:'2026-03-28T10:00:00.000Z',end:'2026-03-28T11:00:00.000Z'},
    {subject:input.subject,location:input.location,start,end},sig)],
    ['отмена экземпляра',W.cancelOccurrence('master','ck',1,audience)],
    ['отмена встречи',O.cancelXml('event','ck','Причина')],
  ];
  for(const [name,xml] of requests){
    assert.ok(xml.includes(utcContext),name);
    assert.doesNotMatch(xml,/StartTimeZone|EndTimeZone/,name);
    if(name.endsWith('другое время')){
      assert.ok(xml.includes(`<t:ProposedStart>${start}</t:ProposedStart>`),name);
      assert.ok(xml.includes(`<t:ProposedEnd>${end}</t:ProposedEnd>`),name);
    }
    if(name.startsWith('перенос')||name==='обновление одиночной встречи'){
      assert.ok(xml.includes(`<t:Start>${start}</t:Start>`),name);
      assert.ok(xml.includes(`<t:End>${end}</t:End>`),name);
    }
  }
  const personal={subject:input.subject,start,end};
  const plain=W.personalDraft(personal);
  assert.equal(Object.hasOwn(plain,'timeZone'),false);
  const xml=W.personal(folder,plain,sig);
  assert.ok(xml.includes(utcContext));
  assertZone(xml,'UTC');
  // После grid181 S3 личное событие берёт зону только из собственного черновика и по умолчанию пишет UTC.
  const zoned=W.personalDraft({...personal,timeZone:zone});
  assert.equal(zoned.timeZone,zone);
  assertZone(W.personal(folder,zoned,sig),zone);
  assert.throws(()=>W.personalDraft({...personal,timeZone:'   '}),{code:'InvalidTimeZone'});
});

test('SyncFolderItems и GetItem серии/экземпляра запрашивают имена полей, а не записывают Id зон',()=>{
  const {MeetingWire:W}=setup();
  for(const xml of [W.syncRequest(folder),W.seriesRequest('master'),W.occurrenceReadRequest('master','ck',1)]){
    assert.ok(xml.includes(utcContext));
    for(const tag of ['StartTimeZone','EndTimeZone']){
      assert.ok(xml.includes(`<t:FieldURI FieldURI="calendar:${tag}"/>`));
    }
    assert.doesNotMatch(xml,/<t:(?:Start|End)TimeZone\b/);
  }
});
