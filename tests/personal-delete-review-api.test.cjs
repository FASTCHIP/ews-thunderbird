'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('xpi/api.js','utf8');
const {functions}=JSON.parse(fs.readFileSync('xpi/schema.json','utf8')).find(s=>s.namespace==='ewsReader');
const stage='personalDeleteStage',discard='personalDeleteDiscard',args=['box','item+/=','09af'.repeat(16)];
const token='personal-edit:12345678-1234-4123-8123-123456789abc:1';
class ExtensionError extends Error{}
function setup(){
 const trace=[],appinfo={version:'162.0'},result={token};
 const env={ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
  Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},console:{logStringMessage:s=>trace.push(s)}}};
 vm.runInNewContext(source,env);
 const api=new env.ewsReader();
 api.ensure=async()=>{trace.push('ensure');};
 api.meet={[stage](...a){trace.push([stage,...a]);return result;},[discard](...a){trace.push([discard,...a]);return true;}};
 return {api,reader:api.getAPI({}).ewsReader,trace,appinfo,result};
}
test('В схеме и API за проверкой подготовка, подтверждение, отзыв, список и сверка',()=>{
 const {reader}=setup(),names=['personalDeleteCheck',stage,'personalDeleteConfirm',discard,'personalDeletePending','personalDeleteReconcile'];
 for(const list of [functions.map(f=>f.name),Object.keys(reader)]){
  assert.deepEqual(list.filter(n=>n.startsWith('personalDelete')),names);
  const i=list.indexOf(names[0]);assert.deepEqual(list.slice(i,i+6),names);
 }
 for(const [name,keys] of [[stage,['key','id','revision']],['personalDeleteConfirm',['token']],[discard,['token']]]){
  assert.equal(reader[name].length,keys.length);
  assert.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,parameters:keys.map(name=>({name,type:'string'}))});
 }
});
for(const direct of [false,true])test(`${direct?'meetCall':'getAPI'}: строгий вход и запрет до и после ensure`,async()=>{
 const {api,reader,trace,appinfo}=setup(),call=api.meetCall.bind(api);
 const invoke=(...a)=>direct?call(stage,...a):reader[stage](...a);
 if(!direct)api.meetCall=async()=>trace.push('meetCall');
 const bad=[[],args.slice(0,1),args.slice(0,2),[...args,undefined],[...args,'extra']];
 for(const [i,v] of args.entries()){
  const invalid=i===2?['A'.repeat(64),'g'.repeat(64),'a'.repeat(63),'a'.repeat(65)]:['a b','a\u202e','a\ud800','a'.repeat(4097)];
  for(const x of ['',null,undefined,1,Object(v),v+'\n',...invalid])bad.push(args.with(i,x));
 }
 for(const a of bad)await assert.rejects(invoke(...a),ExtensionError);
 for(const version of ['163.0','164.0']){
  appinfo.version=version;await assert.rejects(invoke(...args),{code:'BETA_READONLY'});
 }
 assert.deepEqual(trace,[]);
 api.meetCall=call;appinfo.version='162.0';api.ensure=async()=>{trace.push('ensure');appinfo.version='163.0';};
 await assert.rejects(invoke(...args),{code:'BETA_READONLY'});assert.deepEqual(trace,['ensure']);
});
test('Stage передаёт исходные аргументы и результат, не раскрывает ошибки',async()=>{
 const {api,reader,trace,result}=setup();
 assert.equal(await reader[stage](...args),result);assert.deepEqual(trace.splice(0),['ensure',[stage,...args]]);
 const fail=async()=>{throw Object.assign(new Error(token),{name:token,code:'PrivateCode'});};
 api.meet[stage]=fail;
 for(const init of [false,true]){
  if(init)api.ensure=fail;
  await assert.rejects(reader[stage](...args),e=>e instanceof ExtensionError&&!/personal-edit|PrivateCode/.test(String(e)+e.code));
 }
 assert.deepEqual(trace,['ensure']);
});
test('Отзыв локален даже после запрета, принимает только один токен и возвращает строго boolean',async()=>{
 const {api,reader,trace,appinfo}=setup();
 await reader[stage](...args);trace.length=0;appinfo.version='163.0';
 api.meetCall=async()=>trace.push('meetCall');
 for(const a of [[],[null],[Object(token)],['bad'],[token+' '],[token,undefined],[token,'extra']])assert.equal(await reader[discard](...a),false);
 assert.deepEqual(trace,[]);assert.equal(await reader[discard](token),true);
 api.meet[discard]=async()=>1;assert.equal(await reader[discard](token),false);
 api.meet[discard]=async()=>{throw Error(token);};assert.equal(await reader[discard](token),false);
 api.meet=null;assert.equal(await reader[discard](token),false);
 assert.deepEqual(trace,[[discard,token]]);
});
