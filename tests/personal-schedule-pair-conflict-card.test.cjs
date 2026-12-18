'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');

// Берём только стенд до тестов переключения. Загрузку api.js (в том числе
// без маркера вставки) и отключение тестов вложенного хоста оставляем ему.
const filename='tests/personal-schedule-save-card.test.cjs';
const parts=readFileSync(filename,'utf8').split('const blank=');
assert.equal(parts.length,2,'Изменилась граница стенда карточки');
const {open,host,combined,subject,draft,edits,prepare,retained,owner,zone,start,end}=compileFunction(
  parts[0]+'\nreturn {open,host,combined,subject,draft,edits,prepare,retained,owner,zone,start,end};',
  ['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));

const lookup='Проверить журнал события',compare='Сверить попытку из журнала без повтора';
const unknown=`Результат сохранения неизвестен. Не повторяйте сохранение. Проверьте событие в Exchange. Нажмите «${lookup}».`;
const unavailable='Сверка этого изменения недоступна. Изменение не подтверждено. Не повторяйте сохранение.';
const changed='Исходное событие изменилось. Изменение не подтверждено. Повторной записи не было.';
for(const variant of ['тема','очистка места','тема и место'])
for(const mode of ['до записи','после ACK: общий список','после ACK: карточка','после ACK: другой field','после ACK: другой ID'])
test(`Перенос и ${variant}: конфликт ${mode}`,async()=>{
  const ack=mode!=='до записи',full=variant==='тема и место',topic=variant==='тема';
  const field=full?'schedule':'schedulePair',method=full?'personalSchedule':'personalSchedulePair';
  const confirm=method+'Confirm',reconcile=method+'Reconcile';
  const title=full||topic?subject:'Старая',place=full?edits.pNewLocation:topic?'Зал':'';
  const fields={...edits,pNewSubject:title,pNewLocation:place};
  const race={calls:[],writes:[]};
  const {s,calls,history,buttons,action,strict,initial,args}=await open('успех','162.0',race,draft,fields);
  const {e,wire,trace}=s,bytes=race.bytes(),mark=wire.length;
  if(!full&&!topic){
    const clear=e.pClearLocation;
    assert.ok(!clear.hidden&&!clear.disabled);clear.checked=true;await clear.onchange();
    assert.ok(e.pNewLocation.disabled);
  }
  const save=full?'Сохранить тему, место и время':topic?'Сохранить время и тему':'Сохранить время и место';
  const expected=[[method+'Stage',...args]];
  await action(prepare)();
  assert.deepEqual(history(),expected);assert.deepEqual(wire.slice(mark),strict);
  const {token}=await calls[0].result;
  assert.match(token,/^personal-edit:/);assert.deepEqual([...s.controller.personalEdits.keys()],[token]);
  assert.equal(s.controller.personalEdits.get(token).field,field);
  assert.deepEqual(s.snapshot(),initial);assert.deepEqual(race.writes,[]);assert.deepEqual(s.posts,[]);
  retained(e,{...draft,...fields});

  // Наблюдатель транспорта срабатывает на входе в GetItem, до формирования
  // ответа. Фиксируем версию и порядок вне перехватываемых ошибок транспорта.
  const conflict=topic?{location:'Другой зал'}:{subject:'Другая тема'};
  const target={ck:'v2',subject:title,location:place,zone,start,end};
  const seen=[],requests=race.calls;
  race.calls={push(request){
    requests.push(request);
    if(request.op==='GetItem'){
      seen.push({event:{...s.event},trace:[...trace]});
      if(seen.length===(ack?2:1))Object.assign(s.event,conflict);
    }
  }};
  const click=action(save);
  await Promise.all([click(),click()]);await click();
  expected.push([confirm,token]);assert.deepEqual(history(),expected);
  const prefix=['резерв','UpdateItem','разбор UpdateItem'];
  assert.deepEqual(seen,[{event:initial.event,trace:[]},...(ack?[{event:target,trace:prefix}]:[])]);
  assert.deepEqual(s.event,{...(ack?target:initial.event),...conflict});
  assert.deepEqual(s.intentCounts(),[0,0]);
  const route=[...strict,...strict],posts=[],writes=[];
  const steps=ack?[...prefix,'GetItem','разбор GetItem','неизвестно']:[];
  if(ack){
    const xml=combined(full?s.detailsPost(place).xml:topic?s.expected.xml:s.locationPost('').xml,s.timePost.xml);
    assert.match(xml,/<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">/);
    if(!full)assert.doesNotMatch(xml,topic?/calendar:Location/:/item:Subject/);
    if(!full&&!topic)assert.match(xml,/<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"\/><\/t:DeleteItemField>/);
    const log={version:1,owner:host.hash('a'),entries:{...host.other,[host.alias]:{
      state:'pending',at:host.now,personalOp:field,item:'one',ck:'v',
      target:host.hash(JSON.stringify([title,place,zone,start,end]))}}};
    const update={op:'UpdateItem',xml};
    route.push(update,strict[2]);posts.push({...update,log});writes.push({path:race.paths[0],log});
    assert.deepEqual(JSON.parse(s.snapshot().bytes),log);
  }
  function check(){
    assert.deepEqual(history(),expected);assert.deepEqual(wire.slice(mark),route);
    assert.deepEqual(requests,wire.map(r=>({key:'a',...r})));
    assert.deepEqual(s.posts,posts);assert.deepEqual(trace,steps);assert.deepEqual(race.writes,writes);
    assert.deepEqual(race.bytes()[1],bytes[1]);retained(e);
  }
  await assert.rejects(calls[1].result,{code:ack?'Uncertain':'Stale'});
  const hint=e.pBrowseStatus.textContent;
  if(!ack)assert.equal(hint,'Данные события устарели. Изменения не отправлены. Обновите список и откройте событие заново.');
  check();
  assert.doesNotMatch(e.pBrowseStatus.textContent,/сохранены|проверены/i);
  assert.equal(buttons(save).length,0);
  const io=s.io();await assert.rejects(s.api[confirm](token),{code:'PreviewExpired'});
  assert.deepEqual(s.io(),io);check();

  const {pEditPendingList:list,pEditPendingChoice:choice,pEditPendingCheck:verify,pEditPendingStatus:status}=e;
  const saved=s.snapshot();
  const direct=label=>e.pBrowse.children.filter(n=>!n.hidden&&n.textContent===label);
  function handler(label){
    const nodes=direct(label);assert.equal(nodes.length,1,label);
    const [b]=nodes;assert.equal(b.tag,'button');assert.equal(b.type,'button');
    assert.ok(!b.disabled&&!e.pBrowse.hidden);assert.equal(typeof b.onclick,'function');return b.onclick;
  }
  const pending={owner,items:ack?[{id:'one',at:host.now,field}]:[]};
  if(!ack){assert.deepEqual(direct(lookup),[]);assert.deepEqual(direct(compare),[]);}
  if(ack&&mode!=='после ACK: общий список'){
    assert.equal(hint,unknown);assert.deepEqual(direct(compare),[]);
    // Меняем только выдачу журнала на границе страницы, не запись и не хеш цели.
    const wrongField=mode==='после ACK: другой field',wrongId=mode==='после ACK: другой ID';
    if(wrongField||wrongId){
      const api=s.browser.ewsReader,read=api.personalItemPending;
      api.personalItemPending=async(...args)=>{
        const result=await read(...args);
        return {...result,...(wrongField?{field:full?'schedulePair':'schedule'}:{id:'ONE'})};
      };
    }
    const load=handler(lookup);await Promise.all([load(),load()]);await load();expected.push(['personalItemPending','a','one']);check();
    assert.deepEqual(structuredClone(await calls.at(-1).result),{owner,id:'one',field});
    assert.deepEqual(s.snapshot(),saved);
    if(wrongField||wrongId){
      assert.deepEqual(direct(compare),[]);assert.equal(e.pBrowseStatus.textContent,unavailable);
      await click();check();return;
    }
    assert.equal(e.pBrowseStatus.textContent,`В журнале есть попытка такого изменения. Она могла быть сделана в другой карточке. Изменение не подтверждено. Не повторяйте сохранение. Нажмите «${compare}».`);
    const run=handler(compare);await Promise.all([run(),run()]);await run();await click();
    expected.push([reconcile,'a','one']);route.push(...strict);
    steps.push(...strict.flatMap(({op})=>[op,'разбор '+op]));
    check();assert.deepEqual(s.snapshot(),saved);
    assert.deepEqual(structuredClone(await calls.at(-1).result),{owner,state:'changed',verified:false});
    assert.equal(e.pBrowseStatus.textContent,'Сверена попытка из журнала, не текущий черновик. '+changed);return;
  }
  assert.ok(!e.pEditRecovery.hidden&&!list.hidden&&!list.disabled);
  await list.onclick();expected.push(['personalEditPending','a']);check();
  assert.deepEqual(structuredClone(await calls.at(-1).result),pending);
  assert.ok(verify.disabled);
  if(!ack){
    assert.deepEqual(choice.children,[]);assert.deepEqual(race.bytes(),bytes);return;
  }
  assert.equal(choice.children.length,2);assert.ok(!choice.disabled&&!choice.hidden);
  choice.value=choice.children[1].value;await choice.onchange();check();
  assert.ok(!verify.disabled&&!verify.hidden);await verify.onclick();
  expected.push([reconcile,'a','one']);route.push(...strict);
  steps.push(...strict.flatMap(({op})=>[op,'разбор '+op]));
  await click();check();assert.deepEqual(s.snapshot(),saved);
  assert.deepEqual(structuredClone(await calls.at(-1).result),{owner,state:'changed',verified:false});
  assert.equal(status.hidden,false);
  assert.equal(status.textContent,changed);
  assert.equal(hint,unknown);
});
