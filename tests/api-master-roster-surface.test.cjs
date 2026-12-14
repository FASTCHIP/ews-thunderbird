'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const method='orgMasterRosterPreview';
const input={members:{required:['guest@example.invalid'],optional:[],resources:[]},notifyAll:true};
const args=['binding','item','a'.repeat(64),input];
const token='12345678-1234-4123-8123-123456789abc';
const view={kind:'masterRosterChange',series:true,after:input.members,token};
class ExtensionError extends Error{}

function setup(version,preview){
  const calls=[],writes=[];
  const unexpected=name=>(...args)=>{writes.push([name,...args]);assert.fail(`Неожиданный вызов: ${name}`);};
  const env=createContext({ChromeUtils:{importESModule:()=>({
    ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}
  })},Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    console:{logStringMessage(){}}}});
  runInContext(source,env,{filename:'xpi/api.js'});
  const api=Object.assign(new env.ewsReader(),{
    ensure:async()=>{},bindings:new Map(),
    meet:{orgMasterRosterPreview(...params){calls.push(params);return preview(...params);},
      confirm:unexpected('confirm')},
    call:unexpected('SOAP'),saveJournal:unexpected('saveJournal')
  });
  return {reader:api.getAPI({}).ewsReader,calls,writes};
}

function refusal(code,message){
  return error=>{
    assert.ok(error instanceof ExtensionError);
    assert.equal(error.code,code);
    assert.match(error.message,message);
    assert.ok(!('token' in error));
    assert.ok(!('view' in error));
    assert.ok(!error.message.includes(token));
    return true;
  };
}

test('TB140: предпросмотр состава передаёт исходные аргументы и возвращает тот же view с токеном',async()=>{
  const h=setup('140.0',async()=>view);
  const result=await h.reader[method](...args);
  assert.deepEqual(h.calls,[args]);
  assert.strictEqual(h.calls[0][3],input);
  assert.strictEqual(result,view);
  assert.equal(result.token,token);
  assert.deepEqual(h.writes,[]);
});

test('TB163: предпросмотр состава отклоняется до вызова контроллера и без токена',async()=>{
  const h=setup('163.0',async()=>view);
  await assert.rejects(h.reader[method](...args),refusal('BETA_READONLY',/^В Thunderbird 163 запись в Exchange отключена:/));
  assert.deepEqual(h.calls,[]);
  assert.deepEqual(h.writes,[]);
});

test('Отказ контроллера сохраняет код, но не раскрывает токен или view',async()=>{
  const h=setup('140.0',async()=>{
    throw Object.assign(new Error(token),{code:'RosterInvalid',token,view});
  });
  await assert.rejects(h.reader[method](...args),refusal('RosterInvalid',/^Не удалось однозначно определить состав/));
  assert.deepEqual(h.calls,[args]);
  assert.deepEqual(h.writes,[]);
});

test('Предпросмотр состава не добавляет операцию записи или маршрут подтверждения',()=>{
  const h=setup('140.0',async()=>view);
  assert.equal(h.reader.orgMasterRosterConfirm,undefined);
  for(const name of ['method','op']){
    const gate=new RegExp(`writeRestricted\\(\\)\\s*&&\\s*!?(\\[[^\\]]*\\])\\.includes\\(${name}\\)`);
    const match=source.match(gate);
    assert.ok(match,`Не найден список операций для ${name}`);
    assert.ok(!JSON.parse(match[1].replaceAll("'",'"')).includes(method));
  }
});
