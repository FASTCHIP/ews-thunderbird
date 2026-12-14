'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const key='ews-reader://mailbox/'+'a'.repeat(64), itemId='item+/=', attachmentId='attachment+/=';
const result={name:'отчёт.txt',type:'text/plain',size:5,base64:'aGVsbG8='};
class ExtensionError extends Error{}

function boot(beta=false){
  const logs=[],calls=[];
  const ctx=vm.createContext({ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){return {};}}}})},
  Services:{appinfo:{version:beta?'163.0':'158.0'},vc:{compare:()=>beta?0:-1},
    console:{logStringMessage:s=>logs.push(s)}}});
  for(const file of ['xpi/api.js','xpi/core.js','xpi/meeting-wire.js','xpi/meeting-controller.js'])
    vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
  const instance=new ctx.ewsReader();
  instance.ensure=async()=>{calls.push(['ensure']);};
  instance.meet={attachment:async(...args)=>{calls.push(['attachment',...args]);return result;},
    previewCreate:async()=>assert.fail('Запись через previewCreate'),
    confirm:async()=>assert.fail('Запись через confirm')};
  return {api:instance.getAPI({}).ewsReader,instance,ctx,calls,logs};
}

for(const beta of [false,true]){
  test(`Experiment возвращает результат чтения вложения в Thunderbird ${beta?'163':'158'}`,async()=>{
    const {api,calls,logs}=boot(beta);
    assert.deepEqual(await api.meetAttachment(key,itemId,attachmentId),result);
    if(beta){
      await assert.rejects(()=>api.meetCreate(key,{}),{message:/В Thunderbird 163 запись/});
      await assert.rejects(()=>api.meetConfirm('token'),{message:/В Thunderbird 163 запись/});
    }
    // meetAttachment и meetCreate идут через диспетчер (ensure), meetConfirm на 163 отказывает до ensure.
    assert.deepEqual(calls,[['ensure'],['attachment',key,itemId,attachmentId],...(beta?[['ensure']]:[])]);
    assert.deepEqual(logs,[]);
  });
}

test('Experiment отклоняет неверные параметры до обращения к контроллеру',async()=>{
  const {api,calls,logs}=boot();
  const valid=[key,itemId,attachmentId];
  for(let i=0;i<valid.length;i++){
    for(const bad of [undefined,null,42,{},'','   ','bad\u0000id','bad\nid','bad\ud800id','bad\ufffeid','x'.repeat(4097)]){
      const args=[...valid];args[i]=bad;
      await assert.rejects(()=>api.meetAttachment(...args),ExtensionError);
    }
  }
  await assert.rejects(()=>api.meetAttachment(...valid,'folder'),ExtensionError);
  assert.deepEqual(calls,[]);
  assert.deepEqual(logs,[]);
});

test('Experiment не обходит проверки владельца и принадлежности события',async()=>{
  const {api,instance,ctx,logs}=boot();
  const b={key,ready:true,rows:[],c:{getProperty:()=>false}};
  let ownerMatches=false;
  instance.meet=new ctx.MeetingController({binding:k=>k===key?b:undefined,offline:()=>false,
    ownerStillMatches:()=>ownerMatches,credentials:async()=>null,parser:()=>null,
    call:()=>assert.fail('Запрос без проверки владельца и события')});
  await assert.rejects(()=>api.meetAttachment(key,itemId,attachmentId),{message:/Изменилась почтовая учётная запись/});
  ownerMatches=true;
  await assert.rejects(()=>api.meetAttachment(key,itemId,attachmentId),{message:/Приглашение не на/});
  assert.deepEqual(logs,[]);
});

test('Схема объявляет только три обязательных строковых параметра чтения вложения',()=>{
  const schema=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(s=>s.namespace==='ewsReader');
  const matches=schema.functions.filter(f=>f.name==='meetAttachment');
  assert.equal(matches.length,1);
  const [entry]=matches;
  assert.equal(entry.type,'function');
  assert.equal(entry.async,true);
  assert.deepEqual(entry.parameters.map(p=>[p.name,p.type,p.optional??false]),
    [['key','string',false],['itemId','string',false],['attachmentId','string',false]]);
});
