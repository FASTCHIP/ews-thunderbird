'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const schema=JSON.parse(readFileSync('xpi/schema.json','utf8'));
const name='personalSubjectPreview';
const args=['synthetic-key','synthetic-id','  СтараяТема  ',' НоваяТема ','Revision007'];
class ExtensionError extends Error{}

function setup(version,preview){
  const trace=[],logs=[];
  const env={ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
    Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
      console:{logStringMessage:text=>logs.push(text)}}};
  runInNewContext(source,env,{filename:'xpi/api.js'});
  const api=new env.ewsReader();
  api.ensure=async()=>trace.push(['ensure']);
  const dispatch=api.meetCall.bind(api);
  api.meetCall=(...call)=>{trace.push(['meetCall',...call]);return dispatch(...call);};
  api.meet=new Proxy({}, {get:(_,method)=>(...values)=>{
    trace.push(['controller',method,...values]);
    assert.equal(method,name);
    return preview(...values);
  }});
  return {reader:api.getAPI({}).ewsReader,trace,logs};
}

test('Сразу после personalInspect: один предпросмотр с пятью обязательными строками',()=>{
  const {functions}=schema.find(entry=>entry.namespace==='ewsReader');
  assert.deepEqual(functions.filter(fn=>fn.name===name),[{
    name,type:'function',async:true,
    parameters:['key','id','expectedSubject','newSubject','revision'].map(name=>({name,type:'string'})),
  }]);
  const {reader}=setup('140.0');
  for(const names of [functions.map(fn=>fn.name),Object.keys(reader)]){
    assert.equal(names.indexOf(name),names.indexOf('personalInspect')+1);
  }
  assert.equal(reader[name].length,5);
});

const route=[['meetCall',name,...args],['ensure'],['controller',name,...args]];
for(const version of ['140.0','163.0','164.0'])test(`TB ${version}: точная передача аргументов и результата`,async()=>{
  const result=Object.freeze({owner:'synthetic-owner',before:args[2],after:args[3].trim()});
  const {reader,trace}=setup(version,async()=>result);
  assert.strictEqual(await reader[name](...args),result);
  assert.deepEqual(trace,route);
  if(version!=='140.0'){
    const blocked={code:'BETA_READONLY'};
    await assert.rejects(reader.personalCreate(args[0],{subject:args[3]}),blocked);
    await assert.rejects(reader.meetConfirm('00112233-4455-4677-8899-aabbccddee01'),blocked);
    assert.deepEqual(trace,[...route,['meetCall','previewPersonal',args[0],{subject:args[3]}],['ensure']]);
  }
});

for(const code of ['Stale','InvalidDraft',undefined])test(`Отказ ${code}: темы и ревизия не попадают в ошибку и журнал`,async()=>{
  const {reader,trace,logs}=setup('163.0',async()=>{
    throw Object.assign(new Error(args.slice(2).join(':')),{code});
  });
  await assert.rejects(reader[name](...args),error=>{
    assert.ok(error instanceof ExtensionError);
    assert.equal(error.code,code);
    const output=[error.message,error.stack,JSON.stringify(error),...logs].join('\n');
    for(const value of args.slice(2))assert.ok(!output.includes(value.trim()));
    return true;
  });
  assert.deepEqual(trace,route);
});
