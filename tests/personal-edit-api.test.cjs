'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync('xpi/api.js','utf8');
const schema=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(s=>s.namespace==='ewsReader');
const stage='personalSubjectStage',confirm='personalSubjectConfirm',discard='personalSubjectDiscard',reconcile='personalSubjectReconcile';
const uuid='00112233-4455-4677-8899-aAbBcCdDeE01';
const token=`personal-edit:${uuid}:1`,braced=`personal-edit:{${uuid}}:23`;
const args=['box-key','item+/=','',' Новая тема ','ab'.repeat(32)];
class ExtensionError extends Error{}
function setup(version='162.0',next=version){
  const trace=[],logs=[],result={},tokens=new Set([token,braced]);
  const appinfo={version};
  const env={ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
    Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},console:{logStringMessage:s=>logs.push(s)}}};
  runInNewContext(source,env,{filename:'xpi/api.js'});
  const api=new env.ewsReader(),dispatch=api.meetCall.bind(api);
  api.ensure=async()=>{trace.push(['ensure']);appinfo.version=next;};
  api.meetCall=(...call)=>{trace.push(['meetCall',...call]);return dispatch(...call);};
  api.meet={};
  for(const name of [stage,confirm,discard,reconcile,'confirm'])api.meet[name]=(...values)=>{
    trace.push([name,...values]);return name===discard?tokens.delete(values[0]):result;
  };
  return {api,reader:api.getAPI({}).ewsReader,trace,logs,result};
}

test('Без источника общие календари недоступны без обращения к Exchange',async()=>{
  const {reader,api,trace}=setup();
  api.call=()=>{trace.push(['call']);throw Error('Exchange');};
  for(const mode of ['single','compare']){
    assert.equal(await reader.sharedSelect('ews-reader://mailbox/'+'a'.repeat(64),mode),false);
    assert.equal(await reader.sharedList(),null);
    assert.equal(await reader.sharedLoad(1,1,'a',mode==='single'?'':'b','2024-01-01T00:00:00.000Z','2024-02-01T00:00:00.000Z'),null);
    assert.equal(await reader.sharedCancel(1,1),false);
    assert.equal(await reader.sharedClose(),undefined);
    assert.deepEqual(trace,[]);
  }
});

test('В схеме и API нет других новых методов',()=>{
  const {reader}=setup();
  const names=`start inspect clearCache localInventory forgetLocal forgetOrphan configure refresh signIn meetList meetInspect
    meetAttachment meetAttachmentMail meetMail meetProposalMail meetCreate personalList personalInspect personalSubjectPreview
    personalCreate meetReply meetConfirm meetContext directorySearch nativeDirectorySearch roomLists roomSearch availability
    plannedCreate orgList orgInspect orgMasterPreview orgMasterConfirm orgProposalPreview orgRecover orgPreview occPreview
    occCancelPreview occRecover occPending orgMasterRosterPreview ${stage} ${confirm} ${discard} ${reconcile} personalLocationPreview personalLocationStage personalLocationConfirm personalLocationDiscard personalLocationReconcile personalTimePreview personalTimeStage personalTimeConfirm personalTimeDiscard personalTimeReconcile personalDeleteCheck personalDeleteStage personalDeleteConfirm personalDeleteDiscard personalDeletePending personalDeleteReconcile personalDaysCheck personalDaysStage personalDaysConfirm personalDaysDiscard personalDaysReconcile personalEditPending personalItemPending personalBusyCheck personalBusyStage personalBusyConfirm personalBusyDiscard personalBusyReconcile personalReminderCheck personalReminderStage personalReminderConfirm personalReminderDiscard personalReminderReconcile personalSensitivityCheck personalSensitivityStage personalSensitivityConfirm personalSensitivityDiscard personalSensitivityReconcile personalCategoriesCheck personalCategoriesStage personalCategoriesConfirm personalCategoriesDiscard personalCategoriesReconcile personalDetailsCheck personalDetailsStage personalDetailsConfirm personalDetailsDiscard personalDetailsReconcile personalDescriptionCheck personalDescriptionStage personalDescriptionDiscard personalScheduleCheck personalSchedulePairCheck personalSchedulePairStage personalSchedulePairConfirm personalSchedulePairDiscard personalSchedulePairReconcile personalScheduleStage personalScheduleConfirm personalScheduleDiscard personalScheduleReconcile`.split(/\s+/).sort();
  const shared=['contentInspect','contentRead','contentStage','contentReconcile','seriesStage','seriesReconcile','changeCommit','changeDiscard','sharedSelect','sharedList','sharedLoad','sharedCancel','sharedClose'];
  assert.deepEqual(schema.functions.map(f=>f.name).sort(),[...names,...shared].sort());
  assert.deepEqual(Object.keys(reader).sort(),[...names,...shared,'onBindingsChanged'].sort());
  for(const name of [stage,confirm,discard,reconcile]){
    const fields=name===stage?['key','id','expectedSubject','newSubject','revision']:name===reconcile?['key','id']:['token'];
    assert.deepEqual(schema.functions.find(f=>f.name===name),{name,type:'function',async:true,parameters:fields.map(name=>({name,type:'string'}))});
    assert.equal(reader[name].length,fields.length);
  }
});
for(const [name,values] of [[stage,args],[stage,['k'.repeat(4096),'i'.repeat(4096),'я'.repeat(255),'a'.repeat(255),args[4]]],[confirm,[token]],[confirm,[braced]],
  [reconcile,args.slice(0,2)],[reconcile,['k'.repeat(4096),'i'.repeat(4096)]]]){
  test(`162: ${name}, точная передача через meetCall (${values[0].length})`,async()=>{
    const {reader,result,trace}=setup();
    assert.equal(await reader[name](...values),result);
    assert.deepEqual(trace,[['meetCall',name,...values],['ensure'],[name,...values]]);
  });
}
for(const [name,values] of [[stage,args],[confirm,[token]],[reconcile,args.slice(0,2)]]){
  test(`${name}: блокировка до и после ensure`,async()=>{
    for(const version of ['163.0','164.0']){
      const blocked={code:'BETA_READONLY'},early=setup(version),late=setup('162.0',version);
      await assert.rejects(early.reader[name](...values),blocked);
      assert.deepEqual(early.trace,[]);
      await assert.rejects(late.reader[name](...values),blocked);
      assert.deepEqual(late.trace,[['meetCall',name,...values],['ensure']]);
    }
  });
  test(`${name}: текст, имя и произвольный код ошибки не раскрываются`,async()=>{
    for(const code of [undefined,token,'Stale']){
      const {reader,api,logs}=setup();
      api.meet[name]=()=>{throw Object.assign(new Error(args.join(':')),{name:token,code});};
      await assert.rejects(reader[name](...values),e=>{
        assert.ok(e instanceof ExtensionError);
        assert.equal(e.code,code==='Stale'?code:undefined);
        const out=[e.stack,e.message,JSON.stringify(e),...logs].join('\n');
        for(const v of [token,...args.filter(Boolean)])assert.ok(!out.includes(v));
        return true;
      });
    }
  });
}
test('Только отмеченный отказ Confirm публикует PersonalEditOccupied',async()=>{
  const {reader,api,logs}=setup();
  const message='Другая операция с этим событием уже выполняется или ждёт сверки. Новая операция не отправлена. Обновите список и проверьте журнал.';
  const fault=code=>Object.assign(new Error(token),{code});
  const marked=fault('Uncertain'),checked=[];
  api.meet.isPersonalEditOccupied=e=>{checked.push(e);return e===marked;};
  const forged=fault('PersonalEditOccupied'),uncertain=fault('Uncertain');
  for(const [name,values,cause,code] of [[confirm,[token],marked,'PersonalEditOccupied'],
    [confirm,[token],forged,undefined],[confirm,[token],uncertain,'Uncertain'],[stage,args,marked,'Uncertain']]){
    api.meet[name]=()=>{throw cause;};
    await assert.rejects(reader[name](...values),e=>{
      assert.ok(e instanceof ExtensionError);
      assert.equal(e.code,code);
      if(code==='PersonalEditOccupied')assert.equal(e.message,message);
      else assert.notEqual(e.message,message);
      assert.ok(!e.message.includes(token));
      return true;
    });
  }
  assert.deepEqual(checked,[marked,forged,uncertain]);
  assert.deepEqual(logs,[]);
});
test('Stage: неверные строки и число аргументов отклоняются до ensure',async()=>{
  const {reader,trace,logs}=setup();
  const bad=[args.slice(0,4),[...args,undefined]];
  const unsafe=['\0','\n','\x7f','\x85','\u2028','\u2029','\ud800','\uffff'];
  const ids=['','a b','i'.repeat(4097)],subjects=['я'.repeat(256)];
  for(const [i,invalid] of [ids,ids,subjects,[...subjects,'','  '],['A'.repeat(64),'a'.repeat(63),'a'.repeat(65),'g'.repeat(64)]].entries()){
    for(const value of [null,1,[args[i]],Object(args[i]),...unsafe.map(c=>'x'+c),...invalid]){
      const copy=args.slice();copy[i]=value;bad.push(copy);
    }
  }
  for(const values of bad)await assert.rejects(reader[stage](...values),ExtensionError);
  assert.deepEqual([trace,logs],[[],[]]);
});
test('Reconcile: только два точных ID без преобразования до ensure',async()=>{
  const {reader,trace,logs}=setup();
  let converted=false;
  const bad=[[],[args[0]],[args[0],args[1],undefined]];
  for(const i of [0,1]){
    for(const value of [undefined,null,1,[args[i]],Object(args[i]),{toString(){converted=true;return args[i];}},
      '','a b','i'.repeat(4097),'x\0','x\n','x\x7f','x\x85','x\u2028','x\u2029','x\ud800','x\uffff']){
      const copy=args.slice(0,2);copy[i]=value;bad.push(copy);
    }
  }
  for(const values of bad)await assert.rejects(reader[reconcile](...values),ExtensionError);
  assert.equal(converted,false);
  assert.deepEqual([trace,logs],[[],[]]);
});
test('Confirm и Discard: только один точный токен без преобразования',async()=>{
  const {reader,trace,logs}=setup();
  let converted=false;
  const bad=[null,1,[token],{toString(){converted=true;return token;}},uuid,token+'\n',' '+token,token.toUpperCase(),
    ...['0','01','-1','+1','1.2','1:2',''].map(n=>`personal-edit:${uuid}:${n}`),
    ...['x',uuid.slice(1),'{'+uuid,uuid+'}','{{'+uuid+'}}'].map(id=>`personal-edit:${id}:1`)];
  for(const values of [[],[token,undefined],...bad.map(v=>[v])]){
    await assert.rejects(reader[confirm](...values),ExtensionError);
    assert.equal(await reader[discard](...values),false);
  }
  assert.equal(converted,false);
  assert.deepEqual([trace,logs],[[],[]]);
});
test('Discard: при блокировке только локальное удаление точного токена',async()=>{
  const {reader,api,trace}=setup('164.0');
  for(const t of [braced,token]){
    assert.equal(await reader[discard](t),true);
    assert.equal(await reader[discard](t),false);
  }
  delete api.meet;
  assert.equal(await reader[discard](token),false);
  assert.deepEqual(trace,[braced,braced,token,token].map(t=>[discard,t]));
});
