'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const warning='В Thunderbird 163 запись в Exchange отключена: при сетевом сбое клиент может повторить запрос. Календарь, адресная книга и планирование доступны. Для отправки используйте стабильный Thunderbird.';
const key='synthetic-binding';
class ExtensionError extends Error{}

function setup({version='140.0',failure}={}){
  const env={ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){return {};}}},
  })},Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    console:{logStringMessage(){}}}};
  runInNewContext(source,env,{filename:'xpi/api.js'});
  const api=new env.ewsReader(),calls=[];
  api.ensure=async()=>{calls.push('ensure');};
  api.meet=new Proxy(Object.create(null),{get:(_obj,method)=>async()=>{
    calls.push(method);
    throw failure;
  }});
  return {reader:api.getAPI({}).ewsReader,calls};
}

function refusal(message,code){
  return error=>{
    assert.ok(error instanceof ExtensionError);
    assert.equal(error.message,message);
    if(code===undefined)assert.equal('code' in error,false);
    else{
      assert.ok(Object.hasOwn(error,'code'));
      assert.equal(error.code,code);
    }
    return true;
  };
}

function fault(code){return Object.assign(new Error('Ошибка контроллера'),{code});}

const proposalMessage='Для встречи на весь день предложить другое время нельзя. Отправьте ответ без предложения.';
const reply=(reader,binding=key)=>reader.meetReply(binding,{kind:'calendar',id:'item'},'Accept');
for(const [code,message,invoke,method] of [
  ['ProposeAllDay',proposalMessage,reply,'previewReply'],
  ['NotProposable','Exchange не разрешает предлагать другое время для этой встречи (нет возможности ProposeNewTime). Ответ не отправлен.',reply,'previewReply'],
  ['AllDayUnsupported','Изменение экземпляра встречи на весь день недоступно. Отмена этого экземпляра по-прежнему возможна.',
    reader=>reader.occPreview(key,'item',{date:'2026-12-14',change:{start:'2026-12-14T09:00:00Z',end:'2026-12-14T10:00:00Z'},audience:'SendToNone'}),'occPreview'],
  ['OrganizerAllDay','Изменения встреч на весь день пока не поддерживаются.',
    reader=>reader.orgInspect(key,'item'),'orgInspect'],
  ['SlotChanged','Занятость изменилась. Выберите другое время в планировщике: приглашение не отправлено.',
    reader=>reader.plannedCreate(key,{}),'previewPlanned'],
])test(`${code}: публичный вызов сохраняет точный текст и код`,async()=>{
  const {reader,calls}=setup({failure:fault(code)});
  await assert.rejects(invoke(reader),refusal(message,code));
  assert.deepEqual(calls,['ensure',method]);
});

test('Код, совпадающий с ключом, не переносится в ExtensionError',async()=>{
  const {reader}=setup({failure:fault('ProposeAllDay')});
  await assert.rejects(reply(reader,'ProposeAllDay'),refusal(proposalMessage));
});

for(const code of ['UnknownCode','toString'])test(`${code}: общий текст без поля code`,async()=>{
  const {reader}=setup({failure:fault(code)});
  await assert.rejects(reply(reader),refusal(`Не удалось выполнить операцию EWS: ${code}`));
});

test('Ошибка транспорта без кода не приобретает поле code',async()=>{
  const {reader,calls}=setup({failure:new Error('Сбой транспорта')});
  await assert.rejects(reader.meetList(key),refusal('Не удалось выполнить операцию EWS: неизвестная ошибка'));
  assert.deepEqual(calls,['ensure','list']);
});

for(const version of ['163.0','164.0'])test(`TB${version}: BETA_READONLY до чтений`,async()=>{
  const {reader,calls}=setup({version});
  await assert.rejects(reader.orgMasterRosterPreview(key,'item','stamp',{}),refusal(warning,'BETA_READONLY'));
  await assert.rejects(reader.meetConfirm('token'),refusal(warning,'BETA_READONLY'));
  assert.deepEqual(calls,[]);
});

test('Набор публичных методов и событий совпадает со схемой',()=>{
  const {reader}=setup();
  const {functions,events}=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(s=>s.namespace==='ewsReader');
  const names=Object.keys(reader);
  assert.deepEqual(names.filter(name=>typeof reader[name]==='function').sort(),functions.map(({name})=>name).sort());
  assert.deepEqual(names.filter(name=>typeof reader[name]!=='function').sort(),events.map(({name})=>name).sort());
});
