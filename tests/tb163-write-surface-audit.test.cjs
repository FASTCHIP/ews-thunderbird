'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const schema=JSON.parse(readFileSync('xpi/schema.json','utf8'));
class ExtensionError extends Error{}

// Изменение личной темы потребляет отдельный токен, не через общий confirm.
const sends={meetConfirm:'confirm',orgMasterConfirm:'confirm',personalSubjectConfirm:'personalSubjectConfirm',personalLocationConfirm:'personalLocationConfirm',personalTimeConfirm:'personalTimeConfirm',personalDeleteConfirm:'personalDeleteConfirm',personalDaysConfirm:'personalDaysConfirm',personalBusyConfirm:'personalBusyConfirm',personalReminderConfirm:'personalReminderConfirm',personalSensitivityConfirm:'personalSensitivityConfirm',personalCategoriesConfirm:'personalCategoriesConfirm',personalDetailsConfirm:'personalDetailsConfirm',personalScheduleConfirm:'personalScheduleConfirm',personalSchedulePairConfirm:'personalSchedulePairConfirm'};
// Эти предпросмотры создают локальное намерение через remember(), но не отправляют его.
const publicAndDispatch={
  // Сверка pending только читает, но доступна лишь на каналах с поддержкой изменения темы.
  personalSubjectReconcile:'personalSubjectReconcile',personalLocationReconcile:'personalLocationReconcile',
  personalLocationStage:'personalLocationStage',personalTimeStage:'personalTimeStage',personalTimeReconcile:'personalTimeReconcile',
  // Проверка Read/Delete, отменяемый предпросмотр, список и сверка; оба входа отказывают до ensure.
  personalDaysCheck:'personalDaysCheck',personalDaysStage:'personalDaysStage',personalDaysReconcile:'personalDaysReconcile',
  personalDeleteCheck:'personalDeleteCheck',personalDeleteStage:'personalDeleteStage',
  personalBusyCheck:'personalBusyCheck',personalBusyStage:'personalBusyStage',personalBusyReconcile:'personalBusyReconcile',personalReminderCheck:'personalReminderCheck',personalReminderStage:'personalReminderStage',personalReminderReconcile:'personalReminderReconcile',personalSensitivityCheck:'personalSensitivityCheck',personalSensitivityStage:'personalSensitivityStage',personalSensitivityReconcile:'personalSensitivityReconcile',personalCategoriesCheck:'personalCategoriesCheck',personalCategoriesStage:'personalCategoriesStage',personalCategoriesReconcile:'personalCategoriesReconcile',personalDetailsCheck:'personalDetailsCheck',personalDetailsStage:'personalDetailsStage',personalDetailsReconcile:'personalDetailsReconcile',personalDescriptionCheck:'personalDescriptionCheck',personalDescriptionStage:'personalDescriptionStage',personalScheduleCheck:'personalScheduleCheck',personalScheduleStage:'personalScheduleStage',personalEditPending:'personalEditPending',personalItemPending:'personalItemPending',personalDeletePending:'personalDeletePending',personalDeleteReconcile:'personalDeleteReconcile',
  personalSchedulePairCheck:'personalSchedulePairCheck',personalSchedulePairStage:'personalSchedulePairStage',personalSchedulePairReconcile:'personalSchedulePairReconcile',personalScheduleReconcile:'personalScheduleReconcile',
  ...sends,personalSubjectStage:'personalSubjectStage',occPreview:'occPreview',orgMasterPreview:'orgMasterPreview',orgPreview:'orgPreview',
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
  personalList:'personalList',personalInspect:'personalInspect',personalSubjectPreview:'personalSubjectPreview',personalLocationPreview:'personalLocationPreview',personalTimePreview:'personalTimePreview',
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
  personalSchedulePairStage:[key,id,'План','Зал',change.start,change.end,'UTC','Итоги','Зал','2030-07-01T10:15','2030-07-01T11:15','a'.repeat(64)],
  personalSchedulePairCheck:[key,id,'План','Зал',change.start,change.end,'UTC','Итоги','Зал','2030-07-01T10:15','2030-07-01T11:15','a'.repeat(64)],
  personalScheduleConfirm:[`personal-edit:${token}:11`],personalSchedulePairConfirm:[`personal-edit:${token}:12`],personalScheduleReconcile:[key,id],personalSchedulePairReconcile:[key,id],
  personalSubjectStage:[key,id,'Тема','Новая тема','a'.repeat(64)],personalSubjectConfirm:[`personal-edit:${token}:1`],
  personalList:[key],personalInspect:[key,id],personalSubjectPreview:[key,id,'Тема','Новая тема','synthetic-revision'],
  personalLocationStage:[key,id,'Зал','','a'.repeat(64)],personalLocationConfirm:[`personal-edit:${token}:2`],
  personalDaysStage:[key,id,'2030-07-01','2030-07-02','UTC','2030-07-03','2030-07-03','a'.repeat(64)],
  personalDaysConfirm:[`personal-edit:${token}:5`],personalDaysReconcile:[key,id],
  personalDaysCheck:[key,id,'2030-07-01','2030-07-02','UTC','2030-07-03','2030-07-03','a'.repeat(64)],
  personalDeleteCheck:[key,id,'a'.repeat(64)],personalDeleteStage:[key,id,'a'.repeat(64)],
  personalDeleteConfirm:[`personal-edit:${token}:4`],personalBusyCheck:[key,id,'Busy','Free','a'.repeat(64)],personalBusyStage:[key,id,'Busy','Free','a'.repeat(64)],personalBusyConfirm:[`personal-edit:${token}:6`],personalBusyReconcile:[key,id],personalReminderCheck:[key,id,'off','0','a'.repeat(64)],personalReminderStage:[key,id,'off','0','a'.repeat(64)],personalReminderConfirm:[`personal-edit:${token}:7`],personalReminderReconcile:[key,id],personalSensitivityCheck:[key,id,'Normal','Private','a'.repeat(64)],personalSensitivityStage:[key,id,'Normal','Private','a'.repeat(64)],personalSensitivityConfirm:[`personal-edit:${token}:8`],personalSensitivityReconcile:[key,id],personalCategoriesCheck:[key,id,'[]','["План"]','a'.repeat(64)],personalCategoriesStage:[key,id,'[]','["План"]','a'.repeat(64)],personalCategoriesConfirm:[`personal-edit:${token}:9`],personalCategoriesReconcile:[key,id],personalDetailsCheck:[key,id,'План','Зал','Итоги','','a'.repeat(64)],personalDetailsStage:[key,id,'План','Зал','Итоги','','a'.repeat(64)],personalDetailsConfirm:[`personal-edit:${token}:10`],personalDetailsReconcile:[key,id],personalDescriptionCheck:[key,id,'План','Итоги','a'.repeat(64)],personalDescriptionStage:[key,id,'План','Итоги','a'.repeat(64)],personalScheduleCheck:[key,id,'План','Зал',change.start,change.end,'UTC','Итоги','','2030-07-01T10:15','2030-07-01T11:15','a'.repeat(64)],personalScheduleStage:[key,id,'План','Зал',change.start,change.end,'UTC','Итоги','','2030-07-01T10:15','2030-07-01T11:15','a'.repeat(64)],personalEditPending:[key],personalItemPending:[key,id],personalDeletePending:[key],personalDeleteReconcile:[key,id],
  personalTimeStage:[key,id,change.start,change.end,'UTC','2030-07-01T10:15','2030-07-01T11:15','a'.repeat(64)],personalTimeConfirm:[`personal-edit:${token}:3`],
  personalTimePreview:[key,id,change.start,change.end,'UTC','2030-07-01T10:15','2030-07-01T11:15','a'.repeat(64)],
  personalLocationPreview:[key,id,'Зал','','a'.repeat(64)],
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
  assert.deepEqual(trace,['personalDaysCheck','personalDaysStage','personalDaysConfirm','personalDaysReconcile','personalEditPending','personalItemPending','personalBusyCheck','personalBusyStage','personalBusyConfirm','personalBusyReconcile','personalReminderCheck','personalReminderStage','personalReminderConfirm','personalReminderReconcile','personalSensitivityCheck','personalSensitivityStage','personalSensitivityConfirm','personalSensitivityReconcile','personalCategoriesCheck','personalCategoriesStage','personalCategoriesConfirm','personalCategoriesReconcile','personalDetailsCheck','personalDetailsStage','personalDetailsConfirm','personalDetailsReconcile','personalDescriptionCheck','personalDescriptionStage','personalScheduleCheck','personalSchedulePairCheck','personalSchedulePairStage','personalSchedulePairConfirm','personalSchedulePairReconcile','personalScheduleStage','personalScheduleConfirm','personalScheduleReconcile','personalDeleteCheck','personalDeleteStage','personalDeleteConfirm','personalDeletePending','personalDeleteReconcile'].includes(name)?[]:[['ensure']],`${name}: второй рубеж не вызывает контроллер`);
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
  const classified=['contentInspect','contentRead','contentStage','contentReconcile','seriesStage','seriesReconcile','changeCommit','changeDiscard','sharedSelect','sharedList','sharedLoad','sharedCancel','sharedClose',...Object.keys(publicAndDispatch),...Object.keys(dispatchGate),rosterPreview,...Object.keys(reads),...outside,'personalSubjectDiscard','personalLocationDiscard','personalTimeDiscard','personalDeleteDiscard','personalDaysDiscard','personalBusyDiscard','personalReminderDiscard','personalSensitivityDiscard','personalCategoriesDiscard','personalDetailsDiscard','personalDescriptionDiscard','personalScheduleDiscard','personalSchedulePairDiscard'].sort();
  assert.deepEqual(names,classified);
  assert.equal(new Set(classified).size,classified.length);
  assert.deepEqual(Object.keys(setup('163.0').reader).filter(name=>name!=='onBindingsChanged').sort(),names);
});
for(const name of ['personalSubjectDiscard','personalLocationDiscard','personalTimeDiscard','personalDeleteDiscard','personalDaysDiscard','personalBusyDiscard','personalReminderDiscard','personalSensitivityDiscard','personalCategoriesDiscard','personalDetailsDiscard','personalDescriptionDiscard','personalScheduleDiscard','personalSchedulePairDiscard'])test(`TB163.0 ${name}: только адресный локальный отзыв без ensure`,async()=>{
  const {reader,trace}=setup('163.0');
  await reader[name](`personal-edit:${token}:1`);
  assert.deepEqual(trace,[['controller',name]]);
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
