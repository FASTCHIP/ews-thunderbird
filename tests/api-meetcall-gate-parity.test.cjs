'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const warning='В Thunderbird 163 запись в Exchange отключена: при сетевом сбое клиент может повторить запрос. Календарь, адресная книга и планирование доступны. Для отправки используйте стабильный Thunderbird.';
class ExtensionError extends Error{}

// Изменение в EWS отправляет только confirm. Перечень второго рубежа также
// содержит исторически закрытые предпросмотры; proposalMail делегирует orgProposalPreview.
const blocked=[
  'confirm','occCancelPreview','occPreview','orgMasterPreview',
  'orgPreview','orgProposalPreview','previewCreate','previewPersonal','previewPlanned',
  'previewReply','proposalMail',
];
// Recover может поправить локальный журнал, но не отправляет команду записи в EWS.
const reads=[
  'attachment','attachmentMail','availability','directory','inspectInvitation','list','mailSource',
  'occPending','occRecover','orgInspect','orgList','orgRecover','roomLists','rooms',
];
// Предпросмотр состава читает данные и выдаёт локальный токен, но не пишет в EWS.
// Его закрывает публичный вход, а не meetCall.
const rosterPreview='orgMasterRosterPreview';
const restricted=[...blocked,'orgMasterConfirm'];
const target=method=>method==='orgMasterConfirm'?'confirm':method;

function setup(version){
  const env={ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{}},
  })},Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}}};
  runInNewContext(source,env,{filename:'xpi/api.js'});
  const api=new env.ewsReader(),calls=[],result={synthetic:true};
  api.ensure=async()=>{};
  api.meet=new Proxy(Object.create(null),{get:(_obj,method)=>(...args)=>{
    calls.push([method,...args]);return result;
  }});
  return {api,calls,result};
}

const args=['synthetic-id',{synthetic:true}];
async function assertForwarded(version,method){
  const {api,calls,result}=setup(version);
  assert.strictEqual(await api.meetCall(method,...args),result);
  assert.deepEqual(calls,[[target(method),...args]]);
}

test('meetCall: точный перечень второго рубежа',()=>{
  const {api}=setup('163.0');
  const list=/writeRestricted\(\)\s*&&\s*\[([^\]]*)\]\s*\.includes\(method\)/.exec(api.meetCall.toString());
  assert.ok(list,'Список должен проверяться по имени метода в meetCall');
  assert.deepEqual(list[1].split(',').map(entry=>entry.trim().replace(/^'(\w+)'$/,'$1')).sort(),blocked);
});

for(const version of ['163.0','164.0']){
  for(const method of restricted)test(`TB${version} meetCall: ${method} закрыт`,async()=>{
    const {api,calls}=setup(version);
    await assert.rejects(api.meetCall(method,...args),{name:'Error',code:'BETA_READONLY',message:warning});
    assert.deepEqual(calls,[]);
  });
  for(const method of [...reads,rosterPreview])test(`TB${version} meetCall: ${method} доступен`,()=>assertForwarded(version,method));
}
for(const method of [...restricted,rosterPreview])test(`TB140.0 meetCall: ${method} доступен`,()=>assertForwarded('140.0',method));
