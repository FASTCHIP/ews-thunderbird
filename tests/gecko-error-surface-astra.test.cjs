'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const key='synthetic-binding';
const token='deadbeef-0123-4567-89ab-0123456789ab';
class ExtensionError extends DOMException{}

function setup(version='140.0'){
  const calls=[],logs=[];
  const env=createContext({ChromeUtils:{importESModule:()=>({
    ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){return {};}}},
  })},Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    console:{logStringMessage:line=>logs.push(line)}}});
  runInContext(source,env,{filename:'xpi/api.js'});
  const api=new env.ewsReader();
  api.ensure=async()=>{calls.push('ensure');};
  api.meet={
    async orgInspect(){
      calls.push('orgInspect');
      throw Object.assign(new Error('Ошибка контроллера'),{code:'OrganizerAllDay'});
    },
    async confirm(value){
      calls.push(['confirm',value]);
      throw Object.assign(new Error(`Ошибка: ${value}`),{name:value,code:value});
    },
    async availability(...args){calls.push(args);return [];},
  };
  return {reader:api.getAPI({}).ewsReader,env,calls,logs};
}

function coded(code,message){
  return error=>{
    assert.ok(error instanceof ExtensionError);
    assert.equal(error.message,message);
    assert.ok(Object.hasOwn(error,'code'));
    assert.equal(error.code,code);
    return true;
  };
}

test('Gecko: известная ошибка сохраняет текст и строковый код поверх DOMException.code',async()=>{
  const {reader,calls}=setup();
  await assert.rejects(reader.orgInspect(key,'item'),coded('OrganizerAllDay',
    'Изменения встреч на весь день пока не поддерживаются.'));
  assert.deepEqual(calls,['ensure','orgInspect']);
});

test('Gecko TB163: отказ BETA_READONLY до инициализации и подтверждения',async()=>{
  const {reader,calls}=setup('163.0');
  const refused=coded('BETA_READONLY','В Thunderbird 163 запись в Exchange отключена: при сетевом сбое клиент может повторить запрос. Календарь, адресная книга и планирование доступны. Для отправки используйте стабильный Thunderbird.');
  await assert.rejects(reader.meetConfirm(token),refused);
  await assert.rejects(reader.orgMasterConfirm(token),refused);
  assert.deepEqual(calls,[]);
});

test('Gecko: неизвестная ошибка orgMasterConfirm не раскрывает токен',async()=>{
  const {reader,calls,logs}=setup();
  await assert.rejects(reader.orgMasterConfirm(token),error=>{
    assert.ok(error instanceof ExtensionError);
    assert.equal(error.message,'Не удалось выполнить операцию EWS: неизвестная ошибка');
    assert.equal(Object.hasOwn(error,'code'),false);
    assert.equal(error.code,new DOMException().code);
    assert.equal(error.cause,undefined);
    for(const text of [error.name,error.stack,String(error),JSON.stringify(error),...logs]){
      assert.equal(String(text).includes(token),false);
    }
    return true;
  });
  assert.deepEqual(calls,['ensure',['confirm',token]]);
});

test('Gecko: схема подставляет false для пропущенного includeWorkingHours',async()=>{
  const schema=JSON.parse(readFileSync('xpi/schema.json','utf8'));
  const {functions}=schema.find(s=>s.namespace==='ewsReader');
  const {parameters}=functions.find(f=>f.name==='availability');
  const flag=parameters[2];
  assert.equal(flag.name,'includeWorkingHours');
  assert.equal(flag.type,'boolean');
  assert.equal(flag.optional,true);
  assert.equal(flag.default,false);
  const {reader,calls}=setup(),spec={};
  // Моделируем границу Gecko: без default пропущенный optional стал бы null.
  const invoke=(...args)=>reader.availability(...parameters.map((p,i)=>i<args.length?args[i]:p.default??null));
  await invoke(key,spec);
  await invoke(key,spec,true);
  assert.deepEqual(calls,['ensure',[key,spec],'ensure',[key,spec,true]]);
});

test('Обратная мутация в VM: присваивание code ломает orgInspect',async t=>{
  const {reader,env,calls}=setup();
  runInContext(`'use strict'; setEwsErrorCode=function(error,code){error.code=code;};`,env);
  await assert.rejects(reader.orgInspect(key,'item'),error=>{
    assert.equal(error.name,'TypeError');
    assert.match(error.message,/code.*(?:getter|read.only)/i);
    assert.match(error.stack,/setEwsErrorCode/);
    t.diagnostic(String(error));
    return true;
  });
  assert.deepEqual(calls,['ensure','orgInspect']);
});
