'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const schema=JSON.parse(readFileSync('xpi/schema.json','utf8'));
class ExtensionError extends Error{}

// Оба подтверждения потребляют токен и через submit/submitPersonal пишут в EWS.
const sends={meetConfirm:'confirm',orgMasterConfirm:'confirm'};
// Эти предпросмотры создают локальное намерение через remember(), но не отправляют его.
const publicAndDispatch={
  ...sends,occPreview:'occPreview',orgMasterPreview:'orgMasterPreview',orgPreview:'orgPreview',
};
// proposalMail вызывает orgProposalPreview и также может создать токен.
const dispatchGate={
  meetCreate:'previewCreate',meetProposalMail:'proposalMail',meetReply:'previewReply',
  occCancelPreview:'occCancelPreview',orgProposalPreview:'orgProposalPreview',
  personalCreate:'previewPersonal',plannedCreate:'previewPlanned',
};
// orgMasterPreviewState читает GetFolder/GetItem и журнал; remember кладёт
// masterRosterChange в память. UpdateItem выполняется позже, в orgMasterSubmit.
const rosterPreview='orgMasterRosterPreview';
// Вложения, календарь, планировщик и справочник читают EWS или снимок.
// Recover сверяет состояние EWS и может менять только локальный журнал; pending читает журнал.
const reads={
  personalList:'personalList',personalInspect:'personalInspect',
  availability:'availability',directorySearch:'directory',nativeDirectorySearch:'directory',
  meetAttachment:'attachment',meetAttachmentMail:'attachmentMail',meetInspect:'inspectInvitation',
  meetList:'list',meetMail:'mailSource',occPending:'occPending',occRecover:'occRecover',
  orgInspect:'orgInspect',orgList:'orgList',orgRecover:'orgRecover',roomLists:'roomLists',roomSearch:'rooms',
};
// Запуск, синхронизация, вход, настройки и локальные данные обходят meetCall.
const outside=['clearCache','configure','forgetLocal','forgetOrphan','inspect','localInventory',
  'meetContext','refresh','signIn','start'];
const key='synthetic-key',id='synthetic-item',stamp='synthetic-stamp';
const token='00112233-4455-4677-8899-aabbccddee01',audience='SendToNone';
const change={start:'2030-07-01T10:00:00.000Z',end:'2030-07-01T11:00:00.000Z'};
const inputs={
  personalList:[key],personalInspect:[key,id],
  meetAttachment:[key,id,'synthetic-attachment'],meetAttachmentMail:[key,'<item@example.invalid>','synthetic-attachment'],
  meetConfirm:[token],orgMasterConfirm:[token],orgMasterPreview:[key,id,stamp,{subject:'Тема',audience}],
  orgMasterRosterPreview:[key,id,stamp,{members:{required:['guest@example.invalid'],optional:[],resources:[]}}],
  orgPreview:[key,id,stamp,'change',{...change,subject:'Тема',location:''}],
  occPreview:[key,id,{date:'2030-07-01',change,audience}],nativeDirectorySearch:[key,'synthetic-book','query'],
};
const inputFor=name=>inputs[name]||[key,id];
const methodFor=(name,target)=>name==='orgMasterConfirm'?name:target;

function setup(version,apiSource=source){
  const env={ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
  })},Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}}};
  runInNewContext(apiSource,env,{filename:'xpi/api.js'});
  const api=new env.ewsReader(),trace=[],result={synthetic:true};
  const dispatch=api.meetCall.bind(api);
  api.meetCall=(method,...args)=>{trace.push(['meetCall',method]);return dispatch(method,...args);};
  api.ensure=async()=>{trace.push(['ensure']);};
  api.meet=new Proxy(Object.create(null),{get:(_obj,method)=>()=>{
    trace.push(['controller',method]);return result;
  }});
  api.bindings=new Map([[key,{}]]);
  api.nativeBookSelected=()=>true;
  api.uiContexts=new Map();
  for(const name of ['clearCache','configure','forgetLocal','forgetOrphan','inspectCalendars','localInventory','refresh'])api[name]=async()=>{};
  return {reader:api.getAPI({}).ewsReader,dispatch,trace,result};
}

const betaError={code:'BETA_READONLY',message:/^В Thunderbird 163 запись в Exchange отключена:/};
async function assertPublicRefusal(name,target,early,apiSource){
  const {reader,trace}=setup('163.0',apiSource);
  await assert.rejects(async()=>reader[name](...inputFor(name)),betaError);
  assert.deepEqual(trace,early?[]:[['meetCall',methodFor(name,target)],['ensure']],`${name}: публичный рубеж`);
}
async function assertDispatchRefusal(name,target,apiSource){
  const {dispatch,trace}=setup('163.0',apiSource);
  // Вызываем второй рубеж напрямую: ранний отказ не должен скрыть пробел в списке.
  await assert.rejects(dispatch(methodFor(name,target),...inputFor(name)),betaError,`${name}: второй рубеж`);
  assert.deepEqual(trace,[['ensure']],`${name}: второй рубеж не вызывает контроллер`);
}
async function assertForwarded(version,name,target,apiSource){
  const {reader,trace,result}=setup(version,apiSource);
  assert.strictEqual(await reader[name](...inputFor(name)),result);
  const prefix=name==='nativeDirectorySearch'?[['ensure']]:[];
  assert.deepEqual(trace,[...prefix,['meetCall',methodFor(name,target)],['ensure'],['controller',target]],`${name}: маршрут`);
}

test('schema.json и getAPI: все функции классифицированы ровно один раз',()=>{
  const {functions}=schema.find(entry=>entry.namespace==='ewsReader');
  const names=functions.map(fn=>fn.name).sort();
  const classified=[...Object.keys(publicAndDispatch),...Object.keys(dispatchGate),rosterPreview,...Object.keys(reads),...outside].sort();
  assert.deepEqual(names,classified);
  assert.equal(new Set(classified).size,classified.length);
  assert.deepEqual(Object.keys(setup('163.0').reader).filter(name=>name!=='onBindingsChanged').sort(),names);
});
for(const [group,early] of [[publicAndDispatch,true],[dispatchGate,false]]){
  for(const [name,target] of Object.entries(group))test(`${name}: контракт двух рубежей`,async()=>{
    await assertPublicRefusal(name,target,early);
    await assertDispatchRefusal(name,target);
    await assertForwarded('140.0',name,target);
  });
}
test('orgMasterRosterPreview: публичный отказ, внутренний предпросмотр без гейта',async()=>{
  await assertPublicRefusal(rosterPreview,rosterPreview,true);
  await assertForwarded('140.0',rosterPreview,rosterPreview);
  const {dispatch,trace,result}=setup('163.0');
  assert.strictEqual(await dispatch(rosterPreview,...inputFor(rosterPreview)),result);
  assert.deepEqual(trace,[['ensure'],['controller',rosterPreview]]);
});
for(const [name,target] of Object.entries(reads))test(`TB163.0 ${name}: чтение доступно`,()=>assertForwarded('163.0',name,target));
for(const name of outside)test(`TB163.0 ${name}: вне meetCall`,async()=>{
  const {reader,trace}=setup('163.0');
  await reader[name](...inputFor(name));
  assert.ok(trace.every(([step])=>step==='ensure'));
});

// Негативные копии существуют только в строках и отдельных VM, не на диске.
function without(fragment,replacement=''){
  assert.equal(source.split(fragment).length,2,'Мутация должна изменить ровно одно место');
  return source.replace(fragment,replacement);
}
test('Аудит ловит отсутствие orgMasterPreview во втором рубеже',async()=>{
  const name='orgMasterPreview';
  const mutant=without("'orgMasterPreview','orgProposalPreview'","'orgProposalPreview'");
  await assertPublicRefusal(name,name,true,mutant);
  await assert.rejects(assertDispatchRefusal(name,name,mutant),
    {code:'ERR_ASSERTION',message:/^Missing expected rejection: orgMasterPreview: второй рубеж/});
});
test('Аудит ловит отсутствие публичного барьера при сохранённом втором',async()=>{
  const name='orgMasterPreview';
  const next="return this.meetCall('orgMasterPreview',key,id,stamp,draft);";
  const mutant=without('if(writeRestricted())throw betaReadOnlyError();\n      '+next,next);
  await assertDispatchRefusal(name,name,mutant);
  await assert.rejects(assertPublicRefusal(name,name,true,mutant),
    {code:'ERR_ASSERTION',message:/^orgMasterPreview: публичный рубеж/});
});
test('Аудит ловит удаление переименования orgMasterConfirm → confirm',async()=>{
  const mutant=without("if(masterConfirm)method='confirm';");
  await assertPublicRefusal('orgMasterConfirm','confirm',true,mutant);
  await assert.rejects(assertDispatchRefusal('orgMasterConfirm','confirm',mutant),
    {code:'ERR_ASSERTION',message:/^Missing expected rejection: orgMasterConfirm: второй рубеж/});
  await assert.rejects(assertForwarded('140.0','orgMasterConfirm','confirm',mutant),
    {code:'ERR_ASSERTION',message:/^orgMasterConfirm: маршрут/});
});
