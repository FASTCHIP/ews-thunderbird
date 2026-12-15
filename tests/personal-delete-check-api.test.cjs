'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync('xpi/api.js','utf8');
const {functions}=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(s=>s.namespace==='ewsReader');
const name='personalDeleteCheck',args=['box-key','item+/=','09af'.repeat(16)];
class ExtensionError extends Error{}
function setup(version='162.0',next=version){
  const trace=[],result={},appinfo={version};
  const env={ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
    Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},console:{logStringMessage:s=>trace.push(['log',s])}}};
  runInNewContext(source,env,{filename:'xpi/api.js'});
  const api=new env.ewsReader();
  api.ensure=async()=>{trace.push(['ensure']);appinfo.version=next;};
  api.meet={[name]:(...values)=>{trace.push([name,...values]);return result;}};
  return {api,reader:api.getAPI({}).ewsReader,trace,result};
}

test('Сразу после personalTimeReconcile — проверка с тремя обязательными строками, подготовка, подтверждение, отзыв, список и сверка',()=>{
  const {reader}=setup();
  for(const list of [functions.map(f=>f.name),Object.keys(reader)]){
    assert.deepEqual(list.filter(n=>n.startsWith('personalDelete')),[name,'personalDeleteStage','personalDeleteConfirm','personalDeleteDiscard','personalDeletePending','personalDeleteReconcile']);
    assert.equal(list[list.indexOf(name)-1],'personalTimeReconcile');
  }
  assert.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,
    parameters:['key','id','revision'].map(name=>({name,type:'string'}))});
  assert.equal(reader[name].length,3);
});

test('Один вызов контроллера через meetCall без изменения аргументов и результата',async()=>{
  const {api,reader,trace,result}=setup(),call=api.meetCall.bind(api);
  api.meetCall=(...values)=>{trace.push(['meetCall',...values]);return call(...values);};
  assert.equal(await reader[name](...args),result);
  assert.deepEqual(trace,[['meetCall',name,...args],['ensure'],[name,...args]]);
});

for(const direct of [true,false]){
  const entry=direct?'meetCall':'getAPI';
  const invoke=({api,reader},values)=>direct?api.meetCall(name,...values):reader[name](...values);
  function guard(ctx){
    if(!direct)ctx.api.meetCall=async()=>{ctx.trace.push(['meetCall']);};
  }
  test(`${entry}: отказ до чтений при неверной арности, идентификаторах и ревизии`,async()=>{
    const ctx=setup();
    guard(ctx);
    const bad=[[],args.slice(0,1),args.slice(0,2),[...args,undefined],[...args,'extra']];
    for(const [i,value] of args.entries()){
      const invalid=i===2?['A'.repeat(64),'g'.repeat(64),'a'.repeat(63),'a'.repeat(65)]:['a b','a\u202e','a\ud800','a'.repeat(4097)];
      for(const v of ['',null,undefined,1,Object(value),value+'\n',...invalid])bad.push(args.with(i,v));
    }
    for(const values of bad)await assert.rejects(invoke(ctx,values),ExtensionError);
    assert.deepEqual(ctx.trace,[]);
  });
  test(`${entry}: TB 163+ до ensure и при смене версии внутри ensure`,async()=>{
    for(const version of ['163.0','164.0']){
      const early=setup(version),late=setup('162.0',version);
      guard(early);
      await assert.rejects(invoke(early,args),{code:'BETA_READONLY'});
      assert.deepEqual(early.trace,[]);
      await assert.rejects(invoke(late,args),{code:'BETA_READONLY'});
      assert.deepEqual(late.trace,[['ensure']]);
    }
  });
}
