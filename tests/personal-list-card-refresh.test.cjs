'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');
const filename='tests/personal-edit-card-runtime.test.cjs';
const {boot,openPage,visibleAction,key,owner,id,before,after}=compileFunction(
  readFileSync(filename,'utf8')+'\nreturn {boot,openPage,visibleAction,key,owner,id,before,after};',
  ['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));

const label='Найти попытку для этого события';
for(const move of [false,true])for(const delayed of [false,true])for(const background of [false,true])
test(`Список обновляет карточку: ${move?'перемещение':'тема'}, пустой ответ ${delayed?'после':'до'} списка, ${background?'в фоне':'на экране'}`,async()=>{
  const hint=background?`Чтобы проверить журнал, нажмите «${label}».`:`Список содержит попытку для этого события. Нажмите «${label}».`;
  const trace=[],race={calls:[],writes:[],enter(){},reply:Promise.resolve()};
  const s=boot(move?'проверка удаления':'разрыв после применения',trace,'162.0',null,race);
  const a=await openPage(s,trace,key),client=s.client();
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const api=client.browser.ewsReader,read=api.personalItemPending;
  if(delayed)api.personalItemPending=(...args)=>read(...args).then(async result=>{await gate;return result;});
  const b=await openPage(client,trace,key),{e}=b;
  const old=visibleAction(e.pBrowse,label),lookup=old();
  assert.deepEqual(structuredClone(await b.recovery[0].result),{owner,id,field:null});
  if(!delayed){
    await lookup;
    assert.equal(e.pBrowseStatus.textContent,'Для этого события в журнале нет незавершённых попыток.');
  }
  if(move){
    a.e.pNewSubject.value=before;a.e.pNewSubject.oninput();
    await visibleAction(a.e.pBrowse,'Предпросмотр перемещения в «Удалённые»')();
    await visibleAction(a.e.pBrowse,'Переместить в «Удалённые»')();
  }else{
    await a.button('Подготовить сохранение')();await a.button('Сохранить')();
  }
  assert.match(a.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
  const saved=race.bytes(),calls=race.calls.length;
  const loading=(move?e.pPendingList:e.pEditPendingList).onclick();
  b.document.hidden=background;await loading;
  assert.deepEqual(Array.from((await b.recovery[1].result).items,row=>row.id),[id]);
  const choice=move?e.pPendingChoice:e.pEditPendingChoice;
  assert.equal(choice.children.length,2);assert.equal(choice.value,'');
  const published=e.pBrowseStatus.textContent;
  if(background){await old();await visibleAction(e.pBrowse,label)();b.document.hidden=false;}
  release();await lookup;await old();
  assert.equal(published,hint);assert.equal(e.pBrowseStatus.textContent,hint);
  const retry=visibleAction(e.pBrowse,label);assert.notEqual(retry,old);
  assert.deepEqual(b.recovery.map(c=>[c.name,...c.args]),[['personalItemPending',key,id],
    [move?'personalDeletePending':'personalEditPending',key]]);
  assert.equal(e.pCandidate.value,id);assert.equal(e.pNewSubject.value,' '+after+' ');
  assert.equal(e.pSubject.value,'Черновик создания');assert.equal(e.pDetail.hidden,false);
  await retry();
  assert.deepEqual(structuredClone(await b.recovery[2].result),{owner,id,field:move?'delete':'subject'});
  visibleAction(e.pBrowse,'Сверить предыдущую попытку без повтора');
  assert.equal(race.calls.length,calls);assert.deepEqual(race.bytes(),saved);
});
