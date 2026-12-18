'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');
const filename='tests/personal-edit-card-runtime.test.cjs';
const {boot,openPage,visibleAction,key,owner,id,before,after,inspection,alias,hash}=compileFunction(
  readFileSync(filename,'utf8')+'\nreturn {boot,openPage,visibleAction,key,owner,id,before,after,inspection,alias,hash};',
  ['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));

const find='Найти попытку для этого события',compare='Сверить предыдущую попытку без повтора';
for(const move of [false,true])test(`Из карточки к сверке после устаревшего отрицания: ${move?'перемещение':'тема'}`,async()=>{
  const trace=[],race={calls:[],writes:[],enter(){},reply:Promise.resolve()};
  const s=boot(move?'проверка удаления':'разрыв после применения',trace,'162.0',null,race);
  const a=await openPage(s,trace,key),b=await openPage(s.client(),trace,key),{e}=b;
  const list=move?e.pPendingList:e.pEditPendingList,choice=move?e.pPendingChoice:e.pEditPendingChoice;
  const action=label=>visibleAction(e.pBrowse,label);
  const start=race.calls.length,initial=race.bytes(),expected=[['personalItemPending',key,id]];
  const result=async()=>structuredClone(await b.recovery.at(-1).result);
  function requests(){
    assert.deepEqual(b.recovery.map(c=>[c.name,...c.args]),expected);assert.deepEqual(a.recovery,[]);
    assert.deepEqual(b.stages,[]);assert.deepEqual(b.deleteStages,[]);
    assert.deepEqual(b.confirms,[]);assert.deepEqual(b.deleteConfirms,[]);
  }
  const old=action(find);
  await old();requests();assert.deepEqual(await result(),{owner,id,field:null});
  const negative='Для этого события в журнале нет незавершённых попыток.';
  assert.equal(e.pBrowseStatus.textContent,negative);
  assert.deepEqual(race.calls.slice(start),[]);assert.deepEqual(race.bytes(),initial);assert.deepEqual(race.writes,[]);

  if(move){
    a.e.pNewSubject.value=before;a.e.pNewSubject.oninput();
    await visibleAction(a.e.pBrowse,'Предпросмотр перемещения в «Удалённые»')();
  }else await a.button('Подготовить сохранение')();
  const strict=race.calls.slice(start);
  assert.deepEqual(strict.map(r=>r.op),inspection);
  if(move)await visibleAction(a.e.pBrowse,'Переместить в «Удалённые»')();
  else await a.button('Сохранить')();
  assert.match(a.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
  const {op,xml}=move?{op:'DeleteItem',xml:race.xml('v')}:s.expected;
  const soap=[...strict,...strict,{key,op,xml}],saved=race.bytes(),log=structuredClone(s.expected.log);
  if(move)Object.assign(log.entries[alias],{personalOp:'delete',target:hash('MoveToDeletedItems')});
  assert.deepEqual(JSON.parse(s.snapshot().bytes),log);
  function intact(){
    requests();assert.deepEqual(race.calls.slice(start),soap);
    assert.deepEqual(move?a.deleteConfirms:a.confirms,[[move?a.deleteTokens[0]:a.tokens[0]]]);
    assert.deepEqual(s.posts,[{op,xml,log}]);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.deepEqual(race.writes,[{path:race.paths[0],log}]);assert.deepEqual(race.bytes(),saved);
    assert.equal(s.event.subject,move?before:after);assert.equal(!!s.event.moved,move);
    assert.ok(!e.pDetail.hidden&&!e.pSubjectDraft.hidden);assert.equal(e.pCandidate.value,id);
    assert.equal(e.pSubject.value,'Черновик создания');assert.equal(e.pNewSubject.value,' '+after+' ');
  }
  intact();assert.equal(e.pBrowseStatus.textContent,negative);
  assert.ok(!list.hidden&&!list.disabled);await list.onclick();
  expected.push([move?'personalDeletePending':'personalEditPending',key]);intact();
  assert.deepEqual((await result()).items.map(item=>item.id),[id]);
  assert.equal(choice.children.length,2);assert.ok(!choice.disabled);
  const row=choice.children[1],value=row.value;
  assert.ok(value);choice.value=value;choice.onchange();
  function check(text){
    intact();assert.equal(choice.children.length,2);assert.strictEqual(choice.children[1],row);
    assert.equal(choice.value,value);assert.equal(row.value,value);
    assert.ok(!e.pBrowseStatus.hidden);assert.equal(e.pBrowseStatus.textContent,text);
  }
  async function replay(text,...handlers){
    check(text);
    for(const handler of handlers){await handler();check(text);}
  }
  await replay('Список содержит попытку для этого события. Нажмите «Найти попытку для этого события».',old);
  const lookup=action(find);assert.notEqual(lookup,old);
  await lookup();expected.push(['personalItemPending',key,id]);
  assert.deepEqual(await result(),{owner,id,field:move?'delete':'subject'});
  const name=move?'Перемещение в «Удалённые»':'Тема';
  await replay(`Предыдущая попытка: ${name}. Нажмите «${compare}».`,old,lookup);
  const reconcile=action(compare);
  await reconcile();expected.push([move?'personalDeleteReconcile':'personalSubjectReconcile',key,id]);
  soap.push(...strict);
  assert.deepEqual(await result(),{owner,state:move?'source-missing':'target-present',verified:false});
  await replay(move?'Исходное событие не найдено. Перенос не подтверждён. Перенос не повторялся.':
    'Значение поля совпадает с запрошенным. Изменение не подтверждено. Повторной записи не было.',old,lookup,reconcile);
});
