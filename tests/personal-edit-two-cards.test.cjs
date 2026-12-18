'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');
const filename='tests/personal-edit-card-runtime.test.cjs';
const {boot,openPage,key,id,after,alias,hash}=compileFunction(
  readFileSync(filename,'utf8')+'\nreturn {boot,openPage,key,id,after,alias,hash};',
  ['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));

const oldCheck='Проверить журнал этого изменения',oldCompare='Сверить это изменение без повтора';
const check='Проверить журнал события',compare='Сверить попытку из журнала без повтора';
const blocked='Другая операция с этим событием уже выполняется или ждёт сверки. Новая операция не отправлена. Обновите список и проверьте журнал.';
const pending='В журнале есть попытка такого изменения. Она могла быть сделана в другой карточке. Изменение не подтверждено. Не повторяйте сохранение. Нажмите «Сверить попытку из журнала без повтора».';
const matched='Сверена попытка из журнала, не текущий черновик. Значение поля совпадает с записью в журнале. Изменение не подтверждено. Повторной записи не было.';
const buttons=page=>page.e.pBrowse.children.filter(n=>!n.hidden&&n.tag==='button'&&[check,compare,oldCheck,oldCompare].includes(n.textContent));
async function click(page,label){
  const found=buttons(page);assert.deepEqual(found.map(n=>n.textContent),[label]);
  assert.ok(!found[0].disabled);assert.equal(found[0].type,'button');await found[0].onclick();
}

for(const timing of ['последовательно','одновременно','отзыв B до подготовки A','отзыв B после сохранения A'])
test(`Две карточки сохраняют разные темы: ${timing}`,async t=>{
  const revoked=timing.startsWith('отзыв'),early=timing==='отзыв B до подготовки A';
  const trace=[],race={calls:[],writes:[]};
  const s=boot('разрыв после применения',trace,'162.0',null,race);
  const a=await openPage(s,trace,key),b=await openPage(s.client(),trace,key);
  const other='Моя другая тема';
  b.e.pNewSubject.value=other;b.e.pNewSubject.oninput();
  const start=race.calls.length;
  function revokeB(){
    assert.deepEqual(s.intentCounts(),[0,1]);
    assert.equal(s.controller.revokePreviews(key),1);
    assert.deepEqual(s.intentCounts(),[0,0]);
  }
  const stages=[[a,after],[b,other]];
  for(const [page,subject] of revoked?stages.reverse():stages){
    await page.button('Подготовить сохранение')();
    assert.deepEqual(page.stages,[[key,id,'Старая',subject,page.view().revision]]);
    assert.equal(page.tokens.length,1);assert.match(page.tokens[0],/^personal-edit:/);
    if(early&&page===b)revokeB();
  }
  assert.notEqual(a.tokens[0],b.tokens[0]);assert.deepEqual(s.intentCounts(),[0,early?1:2]);
  assert.deepEqual(s.posts,[]);assert.deepEqual(race.writes,[]);
  const strict=race.calls.slice(start,start+3);
  assert.deepEqual(strict.map(r=>r.op),['GetFolder','GetFolder','GetItem']);
  for(const r of strict){assert.equal(r.key,key);assert.match(r.xml,/:EffectiveRights"/);}
  assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);
  assert.ok(strict[1].xml.includes('<t:EmailAddress>a@example.invalid</t:EmailAddress>'));
  assert.ok(strict[2].xml.includes(`<t:ItemId Id="${id}"`));
  assert.deepEqual(race.calls.slice(start),[...strict,...strict]);

  const saveA=a.button('Сохранить'),saveB=b.button('Сохранить'),mark=race.calls.length;
  if(timing==='одновременно')await Promise.all([saveA(),saveB()]);
  else{
    await saveA();
    const snapshot=s.snapshot(),calls=race.calls.length;
    assert.deepEqual(s.posts,[s.expected]);
    if(revoked&&!early)revokeB();
    await saveB();
    assert.equal(race.calls.length,calls);assert.deepEqual(s.snapshot(),snapshot);
  }
  const {op,xml,log}=s.expected,saved=s.snapshot();
  assert.deepEqual(race.calls.slice(mark),[...strict,{key,op,xml}]);
  assert.equal(saved.event.subject,after);assert.equal(log.entries[alias].target,hash(after));
  assert.notEqual(log.entries[alias].target,hash(other));assert.deepEqual(JSON.parse(saved.bytes),log);
  function unchanged(){
    assert.deepEqual(s.posts,[s.expected]);assert.deepEqual(s.snapshot(),saved);
    assert.deepEqual(race.writes,[{path:race.paths[0],log}]);assert.deepEqual(s.intentCounts(),[0,0]);
    for(const page of [a,b])assert.deepEqual(page.confirms,[[page.tokens[0]]]);
  }
  unchanged();
  const io=s.io();await saveB();await saveA();
  for(const page of [a,b])await assert.rejects(s.api.personalSubjectConfirm(page.tokens[0]),{code:'PreviewExpired'});
  assert.deepEqual(s.io(),io);unchanged();
  assert.deepEqual(a.recovery,[]);assert.deepEqual(b.recovery,[]);
  assert.match(a.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
  const status=b.e.pBrowseStatus.textContent,actions=buttons(b).map(n=>n.textContent);
  if(revoked&&actions.includes(oldCheck)){
    await click(b,oldCheck);await click(b,oldCompare);
    t.diagnostic(`Вторая карточка (${other}), в журнале «${after}»: ${b.e.pBrowseStatus.textContent}`);
    unchanged();
    assert.deepEqual(actions,[check]);
  }
  if(!revoked){
    assert.equal(status,blocked);assert.deepEqual(actions,[]);
  }else assert.match(status,/неизвестен.*Не повторяйте/);
  const n=race.calls.length;
  for(const page of revoked?[a,b]:[a]){
    const mark=race.calls.length,reads=s.journalReads();
    const calls=()=>page.recovery.map(c=>[c.name,...c.args]);
    assert.deepEqual(calls(),[]);
    for(const value of [after,other,hash(after),hash(other),a.tokens[0],b.tokens[0]])
      assert.ok(!page.e.pBrowseStatus.textContent.includes(value));
    await click(page,check);
    assert.equal(s.journalReads(),reads+1);assert.equal(race.calls.length,mark);unchanged();
    assert.deepEqual(calls(),[['personalItemPending',key,id]]);
    assert.deepEqual(structuredClone(await page.recovery[0].result),{owner:'a@example.invalid',id,field:'subject'});
    assert.equal(page.e.pBrowseStatus.textContent,pending);
    await click(page,compare);
    assert.deepEqual(calls(),[['personalItemPending',key,id],['personalSubjectReconcile',key,id]]);
    assert.deepEqual(structuredClone(await page.recovery[1].result),{owner:'a@example.invalid',state:'target-present',verified:false});
    assert.deepEqual(race.calls.slice(mark),strict);assert.equal(page.e.pBrowseStatus.textContent,matched);
    assert.deepEqual(buttons(page),[]);unchanged();
  }
  if(!revoked){
    assert.equal(b.e.pBrowseStatus.textContent,blocked);assert.deepEqual(buttons(b),[]);
    assert.deepEqual(b.recovery,[]);assert.deepEqual(race.calls.slice(n),strict);
  }
});
