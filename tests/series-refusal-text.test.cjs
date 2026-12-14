'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
class ExtensionError extends Error{}

function fixture(code){
  const inspections=[],soapCalls=[];
  const {ewsReader:Api}=vm.runInNewContext(source+'\n;this',{
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){return {};}}}})},
    Services:{appinfo:{version:'158.0'},vc:{compare:()=>-1}}
  },{filename:'xpi/api.js'});
  const instance=new Api();
  instance.ensure=async()=>{};
  instance.call=async(_binding,_auth,op)=>{soapCalls.push(op);};
  instance.meet={async orgInspect(...args){
    inspections.push(args);
    throw Object.assign(new Error(code),{code});
  }};
  return {api:instance.getAPI({}).ewsReader,inspections,soapCalls};
}

for(const [code,text] of [
  ['NotSeries','Мастер серии не найден или не является мастером. Просмотр невозможен, ничего не отправлено.'],
  ['SeriesCancelled','Серия отменена организатором. Просмотр и изменения недоступны.'],
  ['OrganizerSeries','Это серия или отдельное вхождение серии. Изменения не отправлены.'],
  ['OrganizerAllDay','Изменения встреч на весь день пока не поддерживаются.']
])test(`orgInspect: русский текст для ${code}`,async()=>{
  const {api,inspections,soapCalls}=fixture(code);
  const key='binding-key',id='series-master';
  await assert.rejects(api.orgInspect(key,id),error=>{
    assert.ok(error instanceof ExtensionError);
    assert.equal(error.message,text,`Точный русский текст для ${code}`);
    assert.ok(!error.message.includes(code),'Служебного кода нет в сообщении');
    return true;
  });
  assert.deepEqual(inspections,[[key,id]]);
  assert.deepEqual(soapCalls,[],'Нет SOAP-записей');
});
