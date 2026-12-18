'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');

// Хост не экспортируется. Берём его в отдельной области видимости без повторной
// регистрации чужого набора. Сам хост читает helpers только при наличии маркера.
const filename='tests/personal-edit-card-runtime.test.cjs';
const load=compileFunction(readFileSync(filename,'utf8')+'\nreturn {boot,openPage,runtime};',['require'],{filename});
const host=load(name=>name==='node:test'?()=>{}:require(name));
const zone='Eastern Standard Time',owner='a@example.invalid';
const prepare='Подготовить изменения темы, места и времени';
const stage='personalScheduleStage',discard='personalScheduleDiscard';
const confirm='personalScheduleConfirm',reconcile='personalScheduleReconcile',save='Сохранить тему, место и время';
const reads=['GetFolder','GetFolder','GetItem'];
const creation={pSubject:'Черновик создания',pLocation:'Другое место',pBody:'Отдельный\nтекст',
  pStart:'2030-08-02T20:00',pEnd:'2030-08-02T21:00'};
const edits={pNewSubject:'Новая & тема',pNewLocation:'Офис & холл',pNewStart:'2030-07-04T05:15',pNewEnd:'2030-07-04T06:45'};

async function open(runtime=host,version='162.0'){
  const trace=[],calls=[],client=runtime.boot('обзор',trace,version,{event:{zone}});
  // Наблюдаем вызовы до привязки страницы, передаём исходные аргументы и обещания.
  const api=client.browser.ewsReader;
  for(const [name,run] of Object.entries(api))if(typeof run==='function'){
    api[name]=(...args)=>{
      const call={name,args};calls.push(call);
      return call.result=run(...args);
    };
  }
  const s=await runtime.openPage(client,trace,'a'),{e,controller}=s,box=e.pTimeDraft;
  const history=()=>calls.map(c=>[c.name,...c.args]);
  assert.deepEqual(history().slice(-2),[['personalList','a',true],['personalInspect','a','one']]);
  calls.length=0;
  const initial=s.snapshot(),seq=controller.personalEditSeq,io=s.io(),journals=s.journalReads();
  const args=['a','one','Старая','Зал','2030-03-04T10:00:00Z','2030-03-04T11:00:00Z',zone,
    edits.pNewSubject,edits.pNewLocation,edits.pNewStart,edits.pNewEnd,s.view().revision];
  for(const [name,value] of Object.entries(creation))e[name].value=value;
  for(const [name,value] of Object.entries(edits)){e[name].value=value;e[name].oninput();}
  const buttons=text=>box.children.filter(n=>!n.hidden&&n.tag==='button'&&n.textContent===text);
  function action(text){
    assert.ok(!box.hidden&&!box.disabled);assert.equal(buttons(text).length,1,text);
    const [b]=buttons(text);assert.equal(b.type,'button');assert.ok(!b.disabled,text);
    const status=box.children.find(n=>!n.hidden&&n.id&&n.id===b['aria-describedby']);
    assert.equal(status?.role,'status');return {run:b.onclick,status};
  }
  function unchanged(ck='v',review=false){
    assert.deepEqual(s.snapshot(),{bytes:initial.bytes,event:{...initial.event,ck}});
    assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);
    for(const [name,value] of Object.entries({...creation,...edits}))assert.equal(e[name].value,value,name);
    const controls=box.children.filter(n=>n.tag==='button'&&/сохранить|подтвердить/i.test(n.textContent));
    // В DOM хоста нет remove(): после Назад узел должен быть скрыт и лишён обработчика.
    for(const node of controls.filter(n=>n.hidden))assert.equal(node.onclick,null);
    assert.deepEqual(controls.filter(n=>!n.hidden).map(n=>n.textContent),review?[save]:[]);
  }
  function strictReads(){
    assert.deepEqual(s.requests,[...reads,...reads]);
    const W=controller.W,strict=s.wire.slice(reads.length);
    assert.deepEqual(strict.map(r=>r.xml),[W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalModifyRequest('one')]);
    for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
    for(const field of ['StartTimeZone','EndTimeZone'])assert.ok(strict[2].xml.includes(`calendar:${field}"`));
  }
  assert.deepEqual(history(),[]);assert.deepEqual(s.requests,reads);assert.deepEqual(s.io(),io);
  assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(controller.personalEditSeq,seq);unchanged();
  return {s,calls,history,buttons,action,unchanged,strictReads,args,seq,journals};
}

test('Отрицательный контроль: кэш и Exchange уже на v2, открытая карточка ещё на v',async()=>{
  const {s,calls,history,buttons,action,unchanged,strictReads,args,seq,journals}=await open();
  s.row.ck=s.event.ck='v2';
  const {run,status}=action(prepare);await run();
  assert.deepEqual(history(),[[stage,...args]]);await assert.rejects(calls[0].result,{code:'Stale'});
  strictReads();assert.equal(s.journalReads(),journals+1);
  assert.equal(status.textContent,'Не удалось подготовить изменения темы, места и времени. Ничего не сохранено.');
  assert.equal(buttons('Назад').length,0);assert.equal(s.controller.personalEditSeq,seq);
  assert.deepEqual(s.intentCounts(),[0,0]);unchanged('v2');
});

test('TB 163: подготовка недоступна, прямой вызов запрещён до чтений',async()=>{
  const {s,buttons,args,history,unchanged}=await open(host,'163.0'),io=s.io();
  assert.equal(buttons(prepare).length,0);assert.equal(buttons('Назад').length,0);
  await assert.rejects(s.api[stage](...args),{code:'BETA_READONLY'});
  assert.deepEqual(history(),[]);assert.deepEqual(s.io(),io);assert.deepEqual(s.intentCounts(),[0,0]);unchanged();
});

// Повторная загрузка из памяти: доступны лишь страница и уже собранный api.js.
function packed(){
  return load(name=>{
    if(name==='node:test')return ()=>{};
    if(name!=='node:fs')return require(name);
    return {readFileSync(path,encoding){
      if(path==='xpi/api.js')return host.runtime;
      assert.ok(['xpi/meetings.html','xpi/meetings.js'].includes(path),path);
      return readFileSync(path,encoding);
    }};
  });
}
for(const bundled of [false,true])test(`Карточка → getAPI → контроллер: обзор через DST и Назад (${bundled?'без отдельных helpers':'штатная загрузка'})`,async()=>{
  const {s,calls,history,buttons,action,unchanged,strictReads,args,seq,journals}=await open(bundled?packed():host);
  const {controller,api}=s;
  const schema=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(n=>n.namespace==='ewsReader');
  for(const names of [Object.getOwnPropertyNames(api),schema.functions.map(f=>f.name)])
    assert.deepEqual(names.filter(n=>n.startsWith('personalSchedule')),['personalScheduleCheck','personalSchedulePairCheck','personalSchedulePairStage','personalSchedulePairConfirm','personalSchedulePairDiscard','personalSchedulePairReconcile',stage,confirm,discard,reconcile]);
  for(const [name,params] of [['personalSchedulePairConfirm',['token']],[confirm,['token']],[reconcile,['key','id']]]){
    assert.equal(typeof api[name],'function');assert.equal(api[name].length,params.length);
    assert.deepEqual(schema.functions.find(f=>f.name===name),{name,type:'function',async:true,
      parameters:params.map(name=>({name,type:'string'}))});
  }
  for(const name of ['personalScheduleTake','personalScheduleUpdate'])assert.ok(!(name in api));
  const {run,status}=action(prepare);
  assert.equal(status.textContent,'');assert.equal(buttons('Назад').length,0);
  await Promise.all([run(),run()]);
  assert.deepEqual(history(),[[stage,...args]]);strictReads();assert.equal(s.journalReads(),journals+2);
  const issued=structuredClone(await calls[0].result),{token}=issued;
  assert.match(token,/^personal-edit:/);
  assert.deepEqual(issued,{owner,zoneId:zone,token,
    before:{subject:'Старая',location:'Зал',start:'2030-03-04T10:00:00.000Z',end:'2030-03-04T11:00:00.000Z'},
    after:{subject:'Новая & тема',location:'Офис & холл',start:'2030-07-04T09:15:00.000Z',end:'2030-07-04T10:45:00.000Z'}});
  assert.equal(controller.personalEditSeq,seq+1n);assert.deepEqual(s.intentCounts(),[0,1]);
  assert.equal(controller.personalEdits.get(token)?.field,'schedule');
  assert.equal(status.textContent,'Обзор изменений. Ящик: a@example.invalid.\n'+
    'Тема. Было: «Старая». Стало: «Новая & тема».\nМесто. Было: «Зал». Стало: «Офис & холл».\n'+
    'Часовой пояс события: Eastern Standard Time (America/New_York). '+
    'До: 2030-03-04 05:00 UTC-05:00 — 2030-03-04 06:00 UTC-05:00. '+
    'После: 2030-07-04 05:15 UTC-04:00 — 2030-07-04 06:45 UTC-04:00. Ничего не сохранено.');
  unchanged('v',true);
  assert.equal(status.id,'pScheduleReview');assert.equal(action(save).status,status);
  const back=action('Назад'),io=s.io();assert.equal(back.status,status);
  await Promise.all([back.run(),back.run()]);
  assert.deepEqual(history(),[[stage,...args],[discard,token]]);assert.equal(await calls[1].result,true);
  assert.equal(status.textContent,'');assert.equal(buttons('Назад').length,0);
  assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(await api.personalScheduleDiscard(token),false);
  await assert.rejects(controller.personalScheduleTake(token),{code:'PreviewExpired'});
  assert.deepEqual(s.io(),io);unchanged();
});
