'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');

// Только стенд карточки с настоящей страницей и getAPI, без регистрации вложенных тестов.
const filename='tests/personal-schedule-save-card.test.cjs';
const parts=readFileSync(filename,'utf8').split('const blank=');
assert.equal(parts.length,2,'Изменилась граница стенда карточки');
const {open,host,draft,edits,prepare,retained,zone,start,end,owner}=compileFunction(
  parts[0]+'\nreturn {open,host,draft,edits,prepare,retained,zone,start,end,owner};',
  ['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));

const occupied='Другая операция с этим событием уже выполняется или ждёт сверки. Новая операция не отправлена. Обновите список и проверьте журнал.';
const lookup='Проверить журнал события',compare='Сверить попытку из журнала без повтора';
const unknown=`Результат сохранения неизвестен. Не повторяйте сохранение. Проверьте событие в Exchange. Нажмите «${lookup}».`;
for(const field of ['schedule','schedulePair'])
for(const mode of ['чужой резерв после Stage','чужой резерв во время GetItem в Confirm','отзыв при сохранении своего резерва'])
test(`${field}: ${mode}`,async()=>{
  const full=field==='schedule',own=mode.startsWith('отзыв'),early=mode.endsWith('Stage');
  const method=full?'personalSchedule':'personalSchedulePair',confirm=method+'Confirm';
  const save=full?'Сохранить тему, место и время':'Сохранить время и тему';
  const fields={...edits,pNewLocation:full?edits.pNewLocation:'Зал'};
  const race={calls:[],writes:[]};
  const {s,calls,history,buttons,action,strict,initial,args}=await open('успех','162.0',race,draft,fields);
  const {e,wire,trace}=s,mark=wire.length,before=race.bytes();
  await action(prepare)();
  const expected=[[method+'Stage',...args]];
  assert.deepEqual(history(),expected);assert.deepEqual(wire.slice(mark),strict);
  const {token}=await calls[0].result;
  assert.match(token,/^personal-edit:/);assert.deepEqual([...s.controller.personalEdits.keys()],[token]);
  assert.equal(s.controller.personalEdits.get(token).field,field);
  assert.deepEqual(s.snapshot(),initial);assert.deepEqual(race.writes,[]);assert.deepEqual(s.posts,[]);
  retained(e,{...draft,...fields});

  // У конкурента тот же вид изменения, событие и версия, но другая новая тема.
  const target=title=>host.hash(JSON.stringify([title,fields.pNewLocation,zone,start,end]));
  const ours=target(fields.pNewSubject),theirs=target('Совещание отдела');
  assert.notEqual(ours,theirs);
  const log={version:1,owner:host.hash('a'),entries:{...host.other,[host.alias]:{
    state:'pending',at:host.now,personalOp:field,item:'one',ck:'v',target:own?ours:theirs}}};
  const bytes=Buffer.from(JSON.stringify(log)),requests=race.calls,seen=[];
  const click=action(save);
  if(own)race.afterWrite=()=>{trace.push('отзыв');s.controller.revokePreviews('a');};
  else if(early)race.restoreJournal(bytes);
  else race.calls={push(request){
    requests.push(request);
    if(request.op==='GetItem'){
      // Транспорт добавит текущий GetItem в wire после вызова наблюдателя.
      seen.push({bytes:race.bytes(),route:[...wire.slice(mark),{op:request.op,xml:request.xml}],writes:[...race.writes]});
      race.restoreJournal(bytes);
    }
  }};
  await click();
  expected.push([confirm,token]);assert.deepEqual(history(),expected);
  const route=early?strict:[...strict,...strict];
  assert.deepEqual(seen,own||early?[]:[{bytes:before,route,writes:[]}]);
  function unchanged(){
    assert.deepEqual(wire.slice(mark),route);
    assert.deepEqual(requests,wire.map(r=>({key:'a',...r})));
    assert.deepEqual(s.posts,[]);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.deepEqual(race.writes,own?[{path:race.paths[0],log}]:[]);
    assert.deepEqual(race.bytes(),[bytes,before[1]]);
    assert.deepEqual(s.snapshot(),{...initial,bytes});retained(e);
  }
  unchanged();assert.equal(buttons(save).length,0);
  const io=s.io();await assert.rejects(s.api[confirm](token),{code:'PreviewExpired'});
  assert.deepEqual(s.io(),io);unchanged();
  assert.ok(!e.pBrowse.hidden&&!e.pBrowseStatus.hidden);
  const visible=label=>e.pBrowse.children.filter(n=>!n.hidden&&n.textContent===label);
  let code;
  await assert.rejects(calls[1].result,error=>{code=error.code;return true;});
  assert.deepEqual({code,status:e.pBrowseStatus.textContent,lookup:visible(lookup).length,compare:visible(compare).length},
    own?{code:'PreviewExpired',status:unknown,lookup:1,compare:0}:
        {code:'PersonalEditOccupied',status:occupied,lookup:0,compare:0});
  if(own){
    assert.deepEqual(trace,['резерв','отзыв','неизвестно']);
    const [load]=visible(lookup);assert.ok(!load.disabled);await load.onclick();
    assert.deepEqual(history(),[...expected,['personalItemPending','a','one']]);
    assert.deepEqual(structuredClone(await calls[2].result),{owner,id:'one',field});
    assert.equal(visible(compare).length,1);assert.ok(!visible(compare)[0].disabled);unchanged();
    assert.equal(e.pBrowseStatus.textContent,`В журнале есть попытка такого изменения. Она могла быть сделана в другой карточке. Изменение не подтверждено. Не повторяйте сохранение. Нажмите «${compare}».`);
    const run=visible(compare)[0].onclick;
    await Promise.all([run(),run()]);await run();
    assert.deepEqual(history(),[...expected,['personalItemPending','a','one'],[method+'Reconcile','a','one']]);
    assert.deepEqual(structuredClone(await calls[3].result),{owner,state:'unchanged',verified:false});
    route.push(...strict);unchanged();
    assert.deepEqual(trace,['резерв','отзыв','неизвестно']);
    assert.equal(e.pBrowseStatus.textContent,'Сверена попытка из журнала, не текущий черновик. Исходное событие не изменилось. Изменение не подтверждено. Повторной записи не было.');
    assert.deepEqual(visible(lookup),[]);assert.deepEqual(visible(compare),[]);
  }
});
