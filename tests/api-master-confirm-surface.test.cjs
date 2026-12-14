'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const token='12345678-1234-4123-8123-123456789abc';
class ExtensionError extends Error{}

function setup(version,confirm){
  const calls=[],soap=[],fetches=[],journalWrites=[];
  let ensures=0;
  const window={fetch:(...args)=>{fetches.push(args);throw new Error('Неожиданный fetch');}};
  const env=createContext({ChromeUtils:{importESModule:()=>({
    ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}
  })},Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    console:{logStringMessage(){}},wm:{getMostRecentWindow:()=>window}}});
  runInContext(source,env,{filename:'xpi/api.js'});
  const api=Object.assign(new env.ewsReader(),{
    ensure:async()=>{ensures++;},
    meet:{confirm(...args){calls.push(args);return confirm(...args);}},
    call(...args){soap.push(args);throw new Error('Неожиданный SOAP');},
    saveJournal(...args){journalWrites.push(args);throw new Error('Неожиданная запись журнала');}
  });
  return {reader:api.getAPI({}).ewsReader,calls,soap,fetches,journalWrites,ensures:()=>ensures};
}

test('TB163: orgMasterConfirm закрыт до контроллера и не выполняет отправку',async()=>{
  const h=setup('163.0',()=>{throw new Error('Неожиданный вызов контроллера');});
  await assert.rejects(h.reader.orgMasterConfirm(token),error=>error instanceof ExtensionError&&
    error.message.startsWith('В Thunderbird 163 запись в Exchange отключена:'));
  assert.equal(h.calls.length,0);
  assert.deepEqual(h.soap,[]);
  assert.deepEqual(h.fetches,[]);
  assert.deepEqual(h.journalWrites,[]);
});

test('TB140: orgMasterConfirm передаёт токен один раз и возвращает результат контроллера',async()=>{
  const result={accepted:true,verified:true,duplicate:false};
  const h=setup('140.0',async()=>result);
  assert.strictEqual(await h.reader.orgMasterConfirm(token),result);
  assert.deepEqual(h.calls,[[token]]);
});

test('TB140: orgMasterConfirm отдаёт понятное сообщение на ошибку контроллера',async()=>{
  const fault=Object.assign(new Error('Просрочен токен'),{code:'PreviewExpired'});
  const h=setup('140.0',async()=>{throw fault;});
  await assert.rejects(h.reader.orgMasterConfirm(token),error=>error instanceof ExtensionError&&
    error.message==='Подтверждение уже использовано или истекло. Откройте предпросмотр заново.');
  assert.deepEqual(h.calls,[[token]]);
});

test('orgMasterConfirm проверяет аргументы до запуска API и вызова контроллера',async()=>{
  const h=setup('140.0',()=>{throw new Error('Неожиданный вызов контроллера');});
  for(const args of [[],[42],[''],[token,undefined],[token.slice(1)],[token+'x'],
    ['\u0000'+token.slice(1)],['\u007f'+token.slice(1)],['\u0085'+token.slice(1)],
    ['\ud800'+token.slice(1)],['\udc00'+token.slice(1)],['😀'+token.slice(2)]]){
    await assert.rejects(async()=>h.reader.orgMasterConfirm(...args),ExtensionError);
  }
  assert.equal(h.ensures(),0);
  assert.equal(h.calls.length,0);
});

test('Схема объявляет orgMasterConfirm с одним обязательным строковым токеном',()=>{
  const schema=JSON.parse(readFileSync('xpi/schema.json','utf8'));
  const {functions}=schema.find(entry=>entry.namespace==='ewsReader');
  const index=functions.findIndex(entry=>entry.name==='orgMasterPreview');
  assert.ok(index>=0);
  const confirm=functions[index+1];
  assert.equal(confirm?.name,'orgMasterConfirm');
  assert.equal(confirm.type,'function');
  assert.equal(confirm.async,true);
  assert.equal(confirm.parameters.length,1);
  const [param]=confirm.parameters;
  assert.equal(param.name,'token');
  assert.equal(param.type,'string');
  assert.ok(!param.optional);
});
