const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const filename='xpi/api.js';
const source=readFileSync(filename,'utf8');
class ExtensionError extends Error{}

function confirmWithError(code){
  const ctx={
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{}}})},
    Services:{appinfo:{version:'140.0'},vc:{compare:()=>-1}},
  };
  runInNewContext(source,ctx,{filename});
  const api=new ctx.ewsReader();
  api.ensure=async()=>{};
  api.meet={async confirm(){throw Object.assign(new Error('Ошибка контроллера'),{code});}};
  return api.meetCall('confirm');
}

test('JournalWrite: сообщение подходит для сбоя чтения, разбора или записи',async()=>{
  await assert.rejects(confirmWithError('JournalWrite'),error=>{
    assert.ok(error instanceof ExtensionError);
    assert.equal(error.message,'Сбой при работе с журналом отправки. Отправка не выполнялась; повторите операцию.');
    assert.doesNotMatch(error.message,/освободите место/iu);
    return true;
  });
});

for(const [code,message] of [
  ['UnknownCode','Не удалось выполнить операцию EWS: UnknownCode'],
  ['JournalFull','Локальный журнал заполнен. Отправка заблокирована.'],
  ['JournalInvalid','Локальный журнал повреждён. Отправка заблокирована.'],
]){
  test(`${code}: текст сообщения не изменился`,async()=>{
    await assert.rejects(confirmWithError(code),{message});
  });
}
