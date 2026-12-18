'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compileFunction}=require('node:vm'),{readFileSync}=require('node:fs');
const filename='tests/personal-edit-card-runtime.test.cjs';
const {boot,openPage,placeClick,key,owner,id,before,inspection,now}=compileFunction(
  readFileSync(filename,'utf8')+'\nreturn {boot,openPage,placeClick,key,owner,id,before,inspection,now};',
  ['require'],{filename})(name=>name==='node:test'?()=>{}:require(name));

const find='Найти попытку для этого события',compare='Сверить предыдущую попытку без повтора';
const negative='Для этого события в журнале нет незавершённых попыток.';
const invitation='Список содержит попытку для этого события. Нажмите «Найти попытку для этого события».';

for(const move of [false,true])for(const found of [false,true])
test(`${move?'Перемещение':'Тема'}: список в B ${found?'сохраняет найденную попытку':'уточняет отрицательный ответ только по свежему совпадению'}`,async()=>{
  const trace=[],race={calls:[],writes:[],enter(){},reply:Promise.resolve()};
  const s=boot(move?'проверка удаления':'разрыв после применения',trace,'162.0',null,race);
  const a=await openPage(s,trace,key),b=await openPage(s.client(),trace,key),{e}=b;
  const prefix=move?'pPending':'pEditPending',method=move?'personalDeletePending':'personalEditPending';
  const list=e[prefix+'List'],clear=e[prefix+'Clear'],status=e[prefix+'Status'],choice=e[prefix+'Choice'];
  const previous=`Предыдущая попытка: ${move?'Перемещение в «Удалённые»':'Тема'}. Нажмите «${compare}».`;
  const expected=[['personalItemPending',key,id]],start=race.calls.length;
  function card(text){
    assert.equal(e.pBrowseStatus.hidden,false);assert.equal(e.pBrowseStatus.textContent,text);
    const buttons=e.pBrowse.children.filter(n=>!n.hidden&&!n.disabled&&[compare,find].includes(n.textContent));
    if(text===negative)assert.ok(buttons.every(n=>n.textContent===find));
    else placeClick({children:buttons},found?compare:find);
  }
  async function lookup(){
    assert.deepEqual(b.recovery,[]);
    await placeClick(e.pBrowse,find)();
    assert.deepEqual(structuredClone(await b.recovery[0].result),{owner,id,field:found?(move?'delete':'subject'):null});
    card(found?previous:negative);
  }
  if(!found)await lookup();
  if(move){
    a.e.pNewSubject.value=before;a.e.pNewSubject.oninput();
    await placeClick(a.e.pBrowse,'Предпросмотр перемещения в «Удалённые»')();
    await placeClick(a.e.pBrowse,'Переместить в «Удалённые»')();
  }else{
    await a.button('Подготовить сохранение')();await a.button('Сохранить')();
  }
  assert.match(a.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
  const saved=race.bytes(),op=move?'DeleteItem':'UpdateItem';
  if(found)await lookup();
  let reads=s.journalReads();
  function unchanged(){
    assert.deepEqual(b.recovery.map(c=>[c.name,...c.args]),expected);assert.deepEqual(a.recovery,[]);
    assert.equal(s.journalReads(),reads);assert.deepEqual(b.editCalls,[]);
    assert.deepEqual(a.editCalls,[move?['personalDeleteConfirm',a.deleteTokens[0]]:['personalSubjectConfirm',a.tokens[0]]]);
    assert.deepEqual(race.calls.slice(start).map(c=>c.op),[...inspection,...inspection,op]);
    assert.equal(s.posts.length,1);assert.equal(race.writes.length,1);assert.deepEqual(race.bytes(),saved);
    assert.deepEqual(s.intentCounts(),[0,0]);
  }
  unchanged();
  // Меняем только доставку списка в B. Хост сохраняет исходный ответ журнала в recovery.
  const api=b.browser.ewsReader,run=api[method];
  let deliver;
  api[method]=async(...args)=>deliver(await run(...args));
  function load(transform){
    assert.equal(list.disabled,false);deliver=transform;expected.push([method,key]);reads++;
    return list.onclick();
  }
  async function checkList(message,rows){
    unchanged();
    assert.deepEqual(structuredClone(await b.recovery.at(-1).result),{owner,items:[move?{id,at:now}:{id,at:now,field:'subject'}]});
    assert.match(status.textContent,message);assert.equal(choice.children.length,rows);assert.equal(list.disabled,false);
  }
  const one=move?/^Неподтверждённых перемещений: 1\./:/^Неподтверждённых изменений: 1\./;
  const failed=/^Не удалось получить список\./;
  if(!found){
    await load(r=>({...r,items:[{...r.items[0],id:'two'}]}));
    await checkList(one,2);card(negative);
    await load(r=>({...r,owner:'b@example.invalid'}));
    await checkList(failed,0);card(negative);
    await load(r=>({...r,items:[...r.items,{...r.items[0]}]}));
    await checkList(failed,0);card(negative);
    await load(r=>({...r,items:[]}));
    await checkList(/^Неподтверждённых .* в списке нет\./,0);card(negative);

    let enter,release;
    const ready=new Promise(resolve=>{enter=resolve;}),gate=new Promise(resolve=>{release=resolve;});
    const loading=load(async r=>{enter();await gate;return r;});
    try{
      await Promise.race([ready,loading.then(()=>assert.fail('Ответ списка не задержан'))]);
      assert.equal(clear.disabled,false);clear.onclick();card(negative);unchanged();
      assert.equal(status.textContent,'');assert.equal(list.disabled,false);
    }finally{release();await loading;}
    await checkList(/^$/,0);card(negative);
  }
  await load(r=>r);await checkList(one,2);
  assert.equal(choice.value,'');card(found?previous:invitation);
});
