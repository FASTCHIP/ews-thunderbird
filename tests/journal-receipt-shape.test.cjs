/* Форма квитанции экземпляра: настоящий readJournal и журнал в памяти. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const owner='a'.repeat(64),alias='b'.repeat(64),sig='c'.repeat(64),legacySig='d'.repeat(64),meetingSig='e'.repeat(64);
const at=1,date='2026-12-14';
const lock={item:'m1',ck:'mk1',folder:'cal-primary',occId:'o2',occCk:'ok2',recurrenceId:date+'T09:00:00.000Z',
  index:2,date,expected:{start:date+'T10:00:00.000Z',end:date+'T10:30:00.000Z'},
  old:{start:date+'T09:00:00.000Z',end:date+'T09:30:00.000Z'},sig};
const pending={...lock,state:'pending',at,orgOp:'occChange',audience:'SendToAllAndSaveCopy',session:'sess-1'};
const pendingCancel={...pending,orgOp:'occCancel',expected:null};
const receipt={state:'sent',at,verified:true};
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function boot(entries){
  const b={hash:owner},writes=[];
  const initial=JSON.stringify({version:1,owner,entries});
  let text=initial;
  const ctx={ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}}})},
    Services:{wm:{getMostRecentWindow:()=>({TextEncoder})}},PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{exists:async()=>true,stat:async()=>({size:Buffer.byteLength(text)}),readJSON:async()=>JSON.parse(text),
      async write(path,data){writes.push(path);text=Buffer.from(data).toString('utf8');}}};
  runInNewContext(source,ctx,{filename:'xpi/api.js'});
  const api=new ctx.ewsReader();
  Object.assign(api,{cacheDir:'profile',E:{Fault}});
  return {read:()=>api.readJournal(b),state:()=>api.journalState(b),unchanged(){
    assert.deepEqual(writes,[],'без записи журнала');
    assert.equal(text,initial,'содержимое журнала не изменилось');
  }};
}

test('читаются квитанции с verified и без него, блокировка экземпляра и pending встречи под её sig',async()=>{
  const entries={[alias]:pending,[sig]:receipt,[legacySig]:{state:'sent',at},
    [meetingSig]:{state:'pending',at,sig:meetingSig}};
  const h=boot(entries);
  assert.deepEqual(await h.read(),entries);
  const state=await h.state();
  assert.deepEqual([state.journalError,state.journalErrorKind,state.pending,state.unverified],[false,undefined,2,1]);
  h.unchanged();
});

test('читаются pending-блокировка occCancel под alias и квитанция под её sig',async()=>{
  const entries={[alias]:pendingCancel,[sig]:receipt};
  const h=boot(entries);
  assert.deepEqual(await h.read(),entries);
  const state=await h.state();
  assert.deepEqual([state.journalError,state.journalErrorKind,state.pending,state.unverified],[false,undefined,1,0]);
  h.unchanged();
});

async function invalid(entries){
  const h=boot(entries);
  await assert.rejects(h.read(),{code:'JournalInvalid'},'readJournal отклоняет неверную форму квитанции');
  const state=await h.state();
  assert.deepEqual([state.journalError,state.journalErrorKind],[true,'content']);
  h.unchanged();
}

test('квитанция с оставшимися полями блокировки читается по прежнему контракту',async()=>{
  // Историческая форма: квитанция писалась поверх записи ожидания и сохранила его поля.
  // Ни один путь не читает их у sent, поэтому отказ сделал бы отправку невозможной до удаления данных.
  const entries={[sig]:{...receipt,...lock}};
  const h=boot(entries);
  assert.deepEqual(await h.read(),entries);
  const state=await h.state();
  assert.deepEqual([state.journalError,state.journalErrorKind,state.pending,state.unverified],[false,undefined,0,0]);
  h.unchanged();
});

test('квитанция с не булевым verified',()=>invalid({[sig]:{...receipt,verified:'false'}}));
test('квитанция с нечисловым at',()=>invalid({[sig]:{...receipt,at:'1'}}));
test('квитанция с verified и состоянием pending',()=>invalid({[sig]:{...receipt,state:'pending'}}));
for(const entry of [pending,pendingCancel]){
  test(`pending под sig, указанной в блокировке ${entry.orgOp}`,()=>invalid({[sig]:{state:'pending',at},[alias]:entry}));
  test(`блокировка ${entry.orgOp} под собственным sig вместо alias`,()=>invalid({[sig]:entry}));
}
