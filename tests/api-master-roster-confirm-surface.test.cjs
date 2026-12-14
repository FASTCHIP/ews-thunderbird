'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const token='12345678-1234-4123-8123-123456789abc';
const invalidToken='Недопустимый токен подтверждения.';
class ExtensionError extends Error{}

function setup(version,confirm,apiSource=source){
  const calls=[],transport=[],logs=[];
  const log=(...args)=>logs.push(args);
  const env=createContext({ChromeUtils:{importESModule:()=>({
    ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}
  })},Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    console:{logStringMessage:log}},console:{log,error:log,warn:log}});
  runInContext(apiSource,env,{filename:'xpi/api.js'});
  const api=new env.ewsReader();
  const meetCall=api.meetCall.bind(api);
  Object.assign(api,{
    ensure:async()=>{transport.push('ensure');},
    meetCall:(...args)=>{transport.push('meetCall');return meetCall(...args);},
    bindings:new Map(),meet:{confirm(...args){calls.push(args);return confirm(...args);}}
  });
  return {reader:api.getAPI({}).ewsReader,calls,transport,logs};
}

function refusal(code,message,secret){
  return error=>{
    assert.ok(error instanceof ExtensionError);
    assert.ok(!('token' in error));
    if(secret){
      assert.ok(!error.message.includes(secret),'Токен раскрыт в error.message');
      assert.ok(!error.code?.includes(secret),'Токен раскрыт в error.code');
    }
    assert.equal(error.code,code);
    if(typeof message==='string')assert.equal(error.message,message);
    else assert.match(error.message,message);
    return true;
  };
}

test('Некорректный токен отклоняется до транспорта и не отражается в ошибке',async()=>{
  const h=setup('140.0',()=>assert.fail('Неожиданный вызов контроллера'));
  const bad=['', ' '.repeat(36), 42, 'x'.repeat(35), 'x'.repeat(36), 'x'.repeat(37), 'x'.repeat(4097),
    '😀'+token.slice(2), token.slice(0,-1), token+'a', 'a'.repeat(36),
    String.fromCharCode(0)+token.slice(1), token.slice(1)+String.fromCharCode(0x1f),
    String.fromCharCode(0x7f)+token.slice(1), token.slice(1)+String.fromCharCode(0x9f),
    String.fromCharCode(0xd800)+token.slice(1), token.slice(1)+String.fromCharCode(0xdc00)];
  for(const value of bad){
      await assert.rejects(h.reader.orgMasterConfirm(value),
        refusal(undefined,invalidToken,typeof value==='string'&&value));
  }
  assert.deepEqual(h.transport,[]);
  assert.deepEqual(h.calls,[]);
  assert.deepEqual(h.logs,[]);
});

async function checkExtraArguments(apiSource){
  const h=setup('140.0',()=>({accepted:true,verified:true,duplicate:false}),apiSource);
  for(const extra of [[undefined],[token],[null,token]]){
    await assert.rejects(h.reader.orgMasterConfirm(token,...extra),
      refusal(undefined,invalidToken,token),'Лишний позиционный аргумент');
  }
  assert.deepEqual(h.transport,[]);
  assert.deepEqual(h.calls,[]);
  assert.deepEqual(h.logs,[]);
}

test('TB140: orgMasterConfirm отклоняет лишние позиционные аргументы до meetCall',()=>checkExtraArguments());

test('Отдельный маршрут orgMasterRosterConfirm не опубликован',()=>{
  for(const version of ['140.0','163.0','164.0']){
    const h=setup(version,()=>assert.fail('Неожиданный вызов контроллера'));
    assert.equal('orgMasterRosterConfirm' in h.reader,false);
  }
});

test('TB163 и новее: ошибка формы токена предшествует BETA_READONLY и meetCall',async()=>{
  const badToken='x'.repeat(36);
  for(const version of ['163.0','164.0']){
    const h=setup(version,()=>assert.fail('Неожиданный вызов контроллера'));
    await assert.rejects(h.reader.orgMasterConfirm(badToken),refusal(undefined,invalidToken,badToken));
    assert.deepEqual(h.transport,[]);
    assert.deepEqual(h.calls,[]);
    assert.deepEqual(h.logs,[]);
  }
});

test('TB 163 и новее: BETA_READONLY возвращается до meetCall',async()=>{
  for(const version of ['163.0','164.0']){
    const h=setup(version,()=>assert.fail('Неожиданный вызов контроллера'));
    await assert.rejects(h.reader.orgMasterConfirm(token),
      refusal('BETA_READONLY',/^В Thunderbird 163 запись в Exchange отключена:/,token));
    assert.deepEqual(h.transport,[]);
    assert.deepEqual(h.calls,[]);
    assert.deepEqual(h.logs,[]);
  }
});

test('Токен из ошибки контроллера не попадает в сообщение, код или журнал',async()=>{
  const secret='55555555-5555-4555-8555-555555555555';
  for(const code of [undefined,secret,'OrganizerUncertain']){
    const h=setup('140.0',async()=>{
      throw Object.assign(new Error(secret),{name:secret,code,token:secret});
    });
    const known=code==='OrganizerUncertain';
    await assert.rejects(h.reader.orgMasterConfirm(secret),refusal(known?code:undefined,
      known?'Результат операции пока не подтверждён. Повторной рассылки не будет. Используйте «Проверить без повторной отправки» и сверьтесь с календарём и отправленными сообщениями в Exchange.'
        :'Не удалось выполнить операцию EWS: неизвестная ошибка',secret));
    assert.deepEqual(h.calls,[[secret]]);
    assert.deepEqual(h.logs,[]);
  }
});

test('Допустимый токен передаётся без изменений ровно один раз; форма ответа сохраняется',async()=>{
  for(const [value,result] of [
    [token,{accepted:true,verified:true,duplicate:false}],
    ['00000000-0000-4000-8000-000000000000',{accepted:true,verified:true,duplicate:true}],
    ['ffffffff-ffff-4fff-8fff-ffffffffffff',{accepted:true,verified:false,duplicate:true}]
  ]){
    const h=setup('140.0',async()=>result);
    assert.deepEqual(await h.reader.orgMasterConfirm(value),result);
    assert.deepEqual(h.calls,[[value]]);
    assert.deepEqual(h.logs,[]);
  }
});

test('Схема описывает токен и три поля результата подтверждения',()=>{
  const schema=JSON.parse(readFileSync('xpi/schema.json','utf8'));
  const confirm=schema.find(entry=>entry.namespace==='ewsReader').functions.find(fn=>fn.name==='orgMasterConfirm');
  assert.match(confirm.description,/состава всей серии/);
  assert.equal(confirm.parameters.length,1);
  const [{description,...parameter}]=confirm.parameters;
  assert.ok(description.trim());
  assert.deepEqual(parameter,{name:'token',type:'string',minLength:36,maxLength:36});
  assert.equal(confirm.returns.type,'object');
  const properties=confirm.returns.properties;
  assert.deepEqual(Object.keys(properties).sort(),['accepted','duplicate','verified']);
  for(const property of Object.values(properties)){
    assert.equal(property.type,'boolean');
    assert.ok(property.description.trim());
  }
  assert.match(confirm.returns.description,/OrganizerUncertain/);
});

test('Негативный контроль: без проверки extra тест обнаруживает принятый лишний аргумент',async t=>{
  // Мутируем строковую копию только в памяти; рабочее дерево не меняется.
  const guard="if(extra.length||typeof t!=='string'||!UUID_TOKEN.test(t))";
  assert.equal(source.split(guard).length,2);
  const mutant=source.replace(guard,"if(typeof t!=='string'||!UUID_TOKEN.test(t))");
  await assert.rejects(checkExtraArguments(mutant),error=>{
    assert.equal(error.code,'ERR_ASSERTION');
    assert.equal(error.message,'Missing expected rejection: Лишний позиционный аргумент');
    t.diagnostic(error.message);
    return true;
  });
});
