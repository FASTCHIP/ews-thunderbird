'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const key='ews-reader://mailbox/'+'a'.repeat(64), internetId='<request@example.invalid>', attachmentId='attachment+/=';
const result={name:'приглашение.txt',type:'text/plain',size:5,base64:'aGVsbG8='};
class ExtensionError extends Error{}

function boot({beta=false,fail=false}={}){
  const calls=[];
  const ctx=vm.createContext({ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){return {};}}}})},
  Services:{appinfo:{version:beta?'163.0':'158.0'},vc:{compare:()=>beta?0:-1},
    console:{logStringMessage:s=>assert.fail(s)}}});
  vm.runInContext(source,ctx,{filename:'xpi/api.js'});
  vm.runInContext(readFileSync('xpi/core.js','utf8'),ctx,{filename:'xpi/core.js'});
  const instance=new ctx.ewsReader();
  instance.ensure=async()=>{calls.push(['ensure']);};
  instance.meet={attachmentMail:async(...args)=>{
    calls.push(['attachmentMail',...args]);
    if(fail)throw new ctx.Ews.Fault('PreviewExpired');
    return result;
  },attachment:async(...args)=>{calls.push(['attachment',...args]);return result;},
  confirm:async()=>assert.fail('Запись через confirm')};
  return {api:instance.getAPI({}).ewsReader,calls};
}

for(const beta of [false,true]){
  test(`Experiment возвращает вложение письма в Thunderbird ${beta?'163':'158'}`,async()=>{
    const {api,calls}=boot({beta});
    assert.strictEqual(await api.meetAttachmentMail(key,internetId,attachmentId),result);
    assert.deepEqual(calls,[['ensure'],['attachmentMail',key,internetId,attachmentId]]);
    if(beta)await assert.rejects(()=>api.meetConfirm('token'),err=>{
      assert.ok(err instanceof ExtensionError);
      assert.match(err.message,/В Thunderbird 163 запись/);
      return true;
    });
  });
}

test('Experiment отклоняет неверные параметры вложения письма до обращения к контроллеру',async()=>{
  const {api,calls}=boot();
  const valid=[key,internetId,attachmentId];
  async function reject(args){
    await assert.rejects(()=>api.meetAttachmentMail(...args),err=>{
      assert.ok(err instanceof ExtensionError);
      assert.match(err.message,/Недопустимые параметры чтения вложения/);
      return true;
    });
  }
  await reject([...valid,'folder']);
  for(let i=0;i<valid.length;i++){
    for(const bad of ['', '   ', 42, 'x'.repeat(4097), 'bad\u0001id', 'bad\ud800id', 'bad\ufffeid', 'bad\uffffid']){
      const args=[...valid];args[i]=bad;
      await reject(args);
    }
  }
  assert.deepEqual(calls,[]);
});

test('Ошибка контроллера преобразуется в ExtensionError с русским сообщением',async()=>{
  const {api,calls}=boot({fail:true});
  await assert.rejects(()=>api.meetAttachmentMail(key,internetId,attachmentId),err=>{
    assert.ok(err instanceof ExtensionError);
    assert.equal(err.message,'Подтверждение уже использовано или истекло. Откройте предпросмотр заново.');
    return true;
  });
  assert.deepEqual(calls,[['ensure'],['attachmentMail',key,internetId,attachmentId]]);
});

test('Схема сохраняет параметры обоих методов чтения вложений',()=>{
  const {functions}=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(s=>s.namespace==='ewsReader');
  for(const [name,id] of [['meetAttachmentMail','internetId'],['meetAttachment','itemId']]){
    assert.deepEqual(functions.filter(f=>f.name===name),[{
      name,type:'function',async:true,
      parameters:['key',id,'attachmentId'].map(name=>({name,type:'string'}))
    }]);
  }
});

test('Experiment по-прежнему читает вложение события по itemId',async()=>{
  const {api,calls}=boot();
  const itemId='item+/=';
  assert.strictEqual(await api.meetAttachment(key,itemId,attachmentId),result);
  assert.deepEqual(calls,[['ensure'],['attachment',key,itemId,attachmentId]]);
});

test('Ограничение записи и список операций чтения EWS не изменились',()=>{
  assert.match(source,/function writeRestricted\(\)\{return Services\.vc\.compare\(Services\.appinfo\.version,'163\.0'\)>=0;\}/);
  const readGate=source.match(/async call\(b,auth,op,body\)\{(?:\s*\/\/[^\n]*\n)*\s*this\.E\?\?=makeEwsRuntime\(\)\.Ews;\s*if\(writeRestricted\(\)&&!\[([^\]]+)\]\.includes\(op\)\)throw new this\.E\.Fault\('Unavailable'\);/);
  assert.ok(readGate,'Не найдено ограничение записи перед запросом EWS');
  assert.deepEqual(JSON.parse(`[${readGate[1].replaceAll("'",'"')}]`),
    ['GetFolder','FindItem','GetItem','GetAttachment','ResolveNames','GetRoomLists','GetRooms','GetUserAvailability']);
});
