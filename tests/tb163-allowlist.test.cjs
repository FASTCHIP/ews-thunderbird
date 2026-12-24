'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

function setup(version){
  let fetchCount=0,lastAction;
  const window={AbortController,TextDecoder,fetch:async(_url,{headers})=>{
    fetchCount++;
    lastAction=headers.SOAPAction;
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>({done:true})})}};
  }};
  const ctx=vm.createContext({
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},setTimeout,clearTimeout})},
    Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
      wm:{getMostRecentWindow:()=>window}}
  });
  for(const file of ['xpi/core.js','xpi/meeting-wire.js','xpi/api.js'])
    vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
  const {Ews:E,MeetingWire,ewsReader:Api}=ctx;
  const api=Object.assign(Object.create(Api.prototype),{E,closed:false});
  const binding={url:'https://ews.example.invalid/'};
  // Проверяем допуск транспорта, а не формат SOAP; для курсора используем штатный запрос.
  return {
    call:(op,body='')=>api.call(binding,null,op,body),
    sync:()=>api.call(binding,null,'SyncFolderItems',MeetingWire.syncRequest('calendar')),
    fetchCount:()=>fetchCount,
    lastAction:()=>lastAction,
    action:op=>`"${E.m}/${op}"`,
    unavailable:error=>error instanceof E.Fault&&error.code==='Unavailable'
  };
}

// В TB163 остаются доступны чтение календаря и вложений, адресная книга и планирование (README).
// Операции взяты из вызовов в core.js, meeting-controller.js, organizer-controller.js
// и occurrence-controller.js. В item-actions.js доступны ещё две операции, только до TB163.
for(const op of ['CreateAttachment','DeleteAttachment'])test(`TB163: ${op} отклоняется до fetch`,async()=>{
 const io=setup('163.0');await assert.rejects(io.call(op),io.unavailable);assert.equal(io.fetchCount(),0);
});
for(const [feature,ops] of [
  ['чтение календаря',['GetFolder','FindItem','GetItem']],
  ['чтение вложений',['GetAttachment']],
  ['адресная книга',['ResolveNames']],
  ['планирование',['GetUserAvailability','GetRoomLists','GetRooms']]
]){
  for(const op of ops){
    test(`TB163: ${feature} — ${op} доходит до fetch`,async()=>{
      const io=setup('163.0');
      await io.call(op);
      assert.equal(io.fetchCount(),1);
      assert.equal(io.lastAction(),io.action(op));
    });
  }
}

// Запись в Exchange отключена независимо от того, каким методом контроллер вызывает транспорт.
test('TB163: CreateItem отклоняется до fetch',async()=>{
  const io=setup('163.0');
  await assert.rejects(io.call('CreateItem'),io.unavailable);
  assert.equal(io.fetchCount(),0);
});

test('TB163: UpdateItem отклоняется до fetch',async()=>{
  const io=setup('163.0');
  await assert.rejects(io.call('UpdateItem'),io.unavailable);
  assert.equal(io.fetchCount(),0);
});

test('TB163: DeleteItem отклоняется до fetch',async()=>{
  const io=setup('163.0');
  await assert.rejects(io.call('DeleteItem'),io.unavailable);
  assert.equal(io.fetchCount(),0);
});

// Курсорный путь core.js не допускается в TB163; для чтения остаётся FindItem.
test('TB163: SyncFolderItems отклоняется до fetch',async()=>{
  const io=setup('163.0');
  await assert.rejects(io.sync(),io.unavailable);
  assert.equal(io.fetchCount(),0);
});

test('TB140.15.0: тот же SyncFolderItems доходит до fetch',async()=>{
  const io=setup('140.15.0');
  await io.sync();
  assert.equal(io.fetchCount(),1);
  assert.equal(io.lastAction(),io.action('SyncFolderItems'));
});
