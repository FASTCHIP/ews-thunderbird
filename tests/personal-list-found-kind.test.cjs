'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');
const filename='tests/personal-edit-card-runtime.test.cjs';
const {boot,openPage,placeClick,key,owner,id,before,after,inspection,alias,hash}=compileFunction(
  readFileSync(filename,'utf8')+'\nreturn {boot,openPage,placeClick,key,owner,id,before,after,inspection,alias,hash};',
  ['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));

function pending(e,move){
  const noun=move?'перемещений':'изменений';
  const note=move?' Перенос не подтверждён. Перенос не повторялся.':' Изменение не подтверждено. Повторной записи не было.';
  return {list:move?e.pPendingList:e.pEditPendingList,status:move?e.pPendingStatus:e.pEditPendingStatus,
    choice:move?e.pPendingChoice:e.pEditPendingChoice,method:move?'personalDeletePending':'personalEditPending',
    empty:`Неподтверждённых ${noun} в списке нет.`+note,one:`Неподтверждённых ${noun}: 1.`+note,
    stale:move?'Список мог измениться. Нажмите „Показать неподтверждённые перемещения“.':
      'Список мог измениться. Нажмите „Показать неподтверждённые изменения“.'};
}
async function prepare(page,move){
  if(move){
    page.e.pNewSubject.value=before;page.e.pNewSubject.oninput();
    await placeClick(page.e.pBrowse,'Предпросмотр перемещения в «Удалённые»')();
  }else await page.button('Подготовить сохранение')();
}

for(const move of [false,true,null])for(const direct of move===null?[true]:[true,false])
test(`Один getAPI: ${direct?'прямой поиск':'Stage другого вида'} — ${move===null?'нет попытки':move?'перемещение':'тема'}`,async()=>{
  const trace=[],race={calls:[],writes:[],enter(){},reply:Promise.resolve()};
  const s=boot(move?'проверка удаления':'разрыв после применения',trace,'162.0',null,race);
  const a=await openPage(s,trace,key),b=await openPage(s.client(),trace,key),{e}=b;
  const found=pending(e,move),other=pending(e,!move),start=race.calls.length,initial=race.bytes();
  const expected=[],reads=()=>b.recovery.map(c=>[c.name,...c.args]);
  for(const p of [found,other]){
    await p.list.onclick();expected.push([p.method,key]);
    assert.deepEqual(reads(),expected);assert.equal(p.status.textContent,p.empty);
    assert.deepEqual(Array.from((await b.recovery.at(-1).result).items),[]);
  }
  const soap=[],writes=[];
  if(move!==null){
    await prepare(a,move);
    const strict=race.calls.slice(start);
    assert.deepEqual(strict.map(r=>r.op),inspection);
    if(move)await placeClick(a.e.pBrowse,'Переместить в «Удалённые»')();
    else await a.button('Сохранить')();
    assert.match(a.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
    assert.deepEqual(move?a.deleteConfirms:a.confirms,[[move?a.deleteTokens[0]:a.tokens[0]]]);
    const {op,xml}=move?{op:'DeleteItem',xml:race.xml('v')}:s.expected;
    soap.push(...strict,...strict,{key,op,xml});
    const log=structuredClone(s.expected.log);
    if(move)Object.assign(log.entries[alias],{personalOp:'delete',target:hash('MoveToDeletedItems')});
    assert.deepEqual(JSON.parse(s.snapshot().bytes),log);
    writes.push({path:race.paths[0],log});
  }
  const saved=move===null?initial:race.bytes(),revision=b.view().revision;
  if(!direct){
    await prepare(b,!move);
    assert.match(e.pBrowseStatus.textContent,/Новая операция не отправлена\./);
  }
  assert.deepEqual(b.stages,!direct&&move?[[key,id,before,after,revision]]:[]);
  assert.deepEqual(b.deleteStages,!direct&&!move?[[key,id,revision]]:[]);
  assert.equal(found.status.textContent,found.empty);
  await placeClick(e.pBrowse,direct?'Найти попытку для этого события':'Проверить предыдущую попытку')();
  expected.push(['personalItemPending',key,id]);assert.deepEqual(reads(),expected);
  const field=move===null?null:move?'delete':'subject';
  assert.deepEqual(structuredClone(await b.recovery.at(-1).result),{owner,id,field});
  function check(){
    assert.deepEqual(reads(),expected);assert.deepEqual(a.recovery,[]);
    assert.deepEqual(race.calls.slice(start),soap);assert.deepEqual(race.writes,writes);
    assert.deepEqual(race.bytes(),saved);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.equal(s.event.subject,move===false?after:before);assert.equal(!!s.event.moved,move===true);
    assert.equal(e.pSubject.value,'Черновик создания');assert.equal(e.pDetail.hidden,false);
    assert.equal(e.pNewSubject.value,!direct&&!move?before:' '+after+' ');
    assert.equal(other.status.textContent,other.empty);
  }
  check();
  if(move===null){
    assert.equal(e.pBrowseStatus.textContent,'Для этого события в журнале нет незавершённых попыток.');
    assert.equal(found.status.textContent,found.empty);return;
  }
  const compare='Сверить предыдущую попытку без повтора',name=move?'Перемещение в «Удалённые»':'Тема';
  assert.equal(e.pBrowseStatus.textContent,(direct?'':'Новая операция не отправлена. ')+
    `Предыдущая попытка: ${name}. Нажмите «${compare}».`);
  placeClick(e.pBrowse,compare);
  // Сохраняем статус до обновления, чтобы проверить и ручную загрузку при регрессии.
  const status=found.status.textContent;
  assert.equal(found.list.disabled,false);await found.list.onclick();expected.push([found.method,key]);
  check();assert.deepEqual(Array.from((await b.recovery.at(-1).result).items,item=>item.id),[id]);
  assert.equal(found.status.textContent,found.one);assert.equal(found.choice.children.length,2);
  assert.equal(found.choice.value,'');assert.equal(status,found.stale);
});
