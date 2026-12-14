'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const betaVersions=['163.0','164.0'];
const betaCode='BETA_READONLY';
class ExtensionError extends Error{}

const lateGate={};
const movedPaths=['orgPreview','occPreview','orgMasterPreview','meetConfirm'];

const paths={
  orgPreview:({key,id,stamp,subject,start,end})=>[key,id,stamp,'change',{subject,location:'Зал',start,end},{}],
  occPreview:({key,id,date,start,end})=>[key,id,{scope:'occurrence',date,change:{start,end},audience:'SendToNone'}],
  orgMasterPreview:({key,id,stamp,subject})=>[key,id,stamp,{subject,audience:'SendToNone'}],
  orgMasterRosterPreview:({key,id,stamp})=>[key,id,stamp,{
    members:{required:['guest@example.invalid'],optional:[],resources:[]},notifyAll:true,
  }],
  orgMasterConfirm:({token})=>[token],
  meetConfirm:({token})=>[token],
};
const callName=path=>path==='meetConfirm'?'confirm':path;
const controllerName=path=>path==='orgMasterConfirm'?'confirm':callName(path);

function fixture(attempt){
  const date='2030-07-01';
  return {key:`synthetic-calendar-${attempt}`,id:`synthetic-item-${attempt}`,
    stamp:(attempt===1?'a1':'b2').repeat(32),token:`00112233-4455-4677-8899-aabbccddee0${attempt}`,
    subject:'Новая тема',date,start:`${date}T13:00:00.000Z`,end:`${date}T14:00:00.000Z`};
}

function setup(version,apiSource=source){
  const log={meetCall:[],ensure:[],controller:[],transport:[]};
  const result={synthetic:true};
  const unexpected=name=>(...args)=>{log.transport.push([name,...args]);assert.fail(`Неожиданный вызов: ${name}`);};
  const window={fetch:unexpected('fetch')};
  const cal={getUUID:unexpected('cal.getUUID')};
  const env=createContext({ChromeUtils:{importESModule:()=>({cal,
    ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
  })},Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    wm:{getMostRecentWindow:()=>window},console:{logStringMessage:unexpected('Services.console')}}});
  runInContext(apiSource,env,{filename:'xpi/api.js'});
  const api=new env.ewsReader();
  const realMeetCall=api.meetCall;
  api.meetCall=function(...args){log.meetCall.push(args);return Reflect.apply(realMeetCall,this,args);};
  api.ensure=async(...args)=>{log.ensure.push(args);};
  api.meet=Object.fromEntries([...new Set(Object.keys(paths).map(controllerName))].map(name=>[name,(...args)=>{
    log.controller.push([name,...args]);return result;
  }]));
  api.call=unexpected('SOAP');
  api.saveJournal=unexpected('saveJournal');
  return {reader:api.getAPI({}).ewsReader,log,result};
}

function assertOnce(calls,name,args,path){
  assert.equal(calls.length,1);
  const [method,...forwarded]=calls[0];
  assert.equal(method,name);
  // API создаёт копию draft в VM; сравниваем данные, а не прототип другого realm.
  if(path==='orgMasterPreview')forwarded[3]=structuredClone(forwarded[3]);
  assert.deepEqual(forwarded,args);
}

async function checkRefusal(version,path,apiSource){
  const {reader,log}=setup(version,apiSource);
  const label=`TB${version} ${path}`;
  const codes=[];
  for(const attempt of [1,2]){
    const data=fixture(attempt);
    await assert.rejects(async()=>reader[path](...paths[path](data)),error=>{
      assert.ok(error instanceof ExtensionError);
      assert.equal(error.code,betaCode);
      assert.match(error.message,/^В Thunderbird 163 запись в Exchange отключена:/);
      for(const field of ['key','id','stamp','token']){
        assert.ok(!error.message.includes(data[field]),`${label}: в сообщении раскрыт ${field}`);
      }
      codes.push(error.code);
      return true;
    },`${label}: ожидается отказ ${betaCode}`);
  }
  assert.deepEqual(codes,[betaCode,betaCode],`${label}: стабильный машинный код`);
  assert.deepEqual(log.controller,[],`${label}: вызов контроллера`);
  assert.deepEqual(log.transport,[],`${label}: вызов транспорта`);
  return log;
}

function assertEarly(log){
  assert.deepEqual(log.meetCall,[],'Отказ должен предшествовать meetCall');
  assert.deepEqual(log.ensure,[],'Отказ должен предшествовать ensure');
}

async function checkEarly(path,apiSource){
  for(const version of betaVersions)assertEarly(await checkRefusal(version,path,apiSource));
}

for(const [path,argsFor] of Object.entries(paths)){
  test(`TB140.0 ${path}: один вызов с исходными аргументами`,async()=>{
    const {reader,log,result}=setup('140.0');
    const args=argsFor(fixture(1));
    assert.strictEqual(await reader[path](...args),result);
    assertOnce(log.meetCall,callName(path),args,path);
    assertOnce(log.controller,controllerName(path),args,path);
    assert.deepEqual(log.ensure,[[]]);
    assert.deepEqual(log.transport,[]);
  });
  for(const version of betaVersions){
    test(`TB${version} ${path}: стабильный ${betaCode} без контроллера и транспорта`,async()=>{
      const log=await checkRefusal(version,path);
      if(!movedPaths.includes(path))assertEarly(log);
    });
  }
  if(movedPaths.includes(path)){
    test(`TB163/164 ${path}: отказ до meetCall и ensure`,async()=>{
      assert.ok(!Object.hasOwn(lateGate,path));
      await checkEarly(path);
    });
  }
}

test('TB163/164: новые входы отказывают до разбора параметров',async()=>{
  // Политика только чтения срабатывает раньше проверки формы входа и не вызывает геттеры аргументов.
  const data=fixture(1);
  // Серия (orgMasterPreview) сохраняет прежний контракт точных кодов Fault: аргументы проверяются
  // раньше барьера (tests/api-master-preview-surface.test.cjs, кейс 163.0 с реальным Ews). Здесь
  // хелперы Ews не подставлены, поэтому для неё проверяется только порядок: отказ до meetCall/ensure
  // и без чтения формы, а не конкретный код.
  const policyFirst=movedPaths.filter(path=>path!=='orgMasterPreview');
  for(const version of betaVersions)for(const path of policyFirst){
    const {reader,log}=setup(version);
    let getter=false;
    const trap=path==='orgPreview'?{subject:'Тема',audience:'SendToNone',get location(){getter=true;return 'Зал';}}
      :path==='occPreview'?{get date(){getter=true;return data.date;}}
      :{toString(){getter=true;return data.token;}};
    const args=path==='orgPreview'?[data.key,data.id,data.stamp,'change',trap]
      :path==='occPreview'?[data.key,data.id,trap]
      :['bad token'];
    await assert.rejects(reader[path](...args),error=>{
      assert.equal(error.code,betaCode,`TB${version} ${path}: ожидается ${betaCode}`);
      assert.match(error.message,/^В Thunderbird 163 запись в Exchange отключена:/);
      return true;
    });
    assert.equal(getter,false,`TB${version} ${path}: аргументы не должны разбираться`);
    assertEarly(log);
    assert.deepEqual(log.controller,[],`TB${version} ${path}: вызов контроллера`);
    assert.deepEqual(log.transport,[],`TB${version} ${path}: вызов транспорта`);
  }
  // Геттер формы серии не вызывается и при отказе по форме: проверка идёт по дескриптору свойства.
  for(const version of betaVersions){
    const {reader,log}=setup(version);
    let getter=false;
    const draft={audience:'SendToNone',get subject(){getter=true;return data.subject;}};
    await assert.rejects(reader.orgMasterPreview(data.key,data.id,data.stamp,draft),error=>{
      assert.notEqual(error.code,betaCode,`TB${version} orgMasterPreview: код формы, а не политика`);
      return true;
    });
    assert.equal(getter,false,`TB${version} orgMasterPreview: геттер формы не должен вызываться`);
    assertEarly(log);
    assert.deepEqual(log.controller,[],`TB${version} orgMasterPreview: вызов контроллера`);
    assert.deepEqual(log.transport,[],`TB${version} orgMasterPreview: вызов транспорта`);
  }
});

test('TB140: новые входы проверяют параметры до контроллера и транспорта',async()=>{
  const data=fixture(1);
  const badText=[1,'',' ','a\0','\ud800'];
  for(const path of ['orgPreview','occPreview','meetConfirm']){
    const {reader,log}=setup('140.0');
    const args=paths[path](data);
    const invalid=[[...args,undefined]];
    const badAt=(index,values)=>{
      for(const value of values){const bad=[...args];bad[index]=value;invalid.push(bad);}
    };
    badAt(0,[...badText,'a'.repeat(path==='meetConfirm'?37:4097)]);
    if(path!=='meetConfirm')badAt(1,[...badText,'a'.repeat(4097)]);
    if(path==='orgPreview'){
      badAt(2,[...badText,'a'.repeat(65)]);
      badAt(3,[...badText,'unknown']);
      badAt(4,[null,[],...[...badText,'я'.repeat(256)].map(subject=>({...args[4],subject})),
        {...args[4],get location(){assert.fail('API не должен вызывать геттер формы');}}]);
      badAt(5,[null,[],{spec:{},optionalConflicts:['\ud800']}]);
    }
    if(path==='occPreview')badAt(2,[null,[],...[...badText,'a'.repeat(11)].map(date=>({...args[2],date})),
      {...args[2],change:{...args[2].change,end:'a'.repeat(25)}}]);
    for(const bad of invalid)await assert.rejects(reader[path](...bad),error=>{
      assert.ok(error instanceof ExtensionError);
      assert.notEqual(error.code,betaCode);
      for(const field of ['key','id','stamp','token'])assert.ok(!error.message.includes(data[field]));
      return true;
    });
    assertEarly(log);
    assert.deepEqual(log.controller,[]);
    assert.deepEqual(log.transport,[]);
  }
});

test('Негативный контроль TB163/164: удаление входного барьера ломает только occPreview',async t=>{
  assert.deepEqual(lateGate,{});
  // Копия живёт только в памяти отдельной VM, вне рабочего дерева.
  const next="if(extra.length||!previewRef(key,4096)||!previewRef(id,4096)||!previewFields(draft,{";
  const gate=`if(writeRestricted())throw betaReadOnlyError();\n      ${next}`;
  const original=source.replaceAll('\r\n','\n');
  assert.equal(original.split(gate).length,2,'Мутация должна затронуть ровно один барьер');
  const mutant=original.replace(gate,next);
  for(const path of Object.keys(paths)){
    if(path==='occPreview')await assert.rejects(checkEarly(path,mutant),error=>{
      assert.equal(error.code,'ERR_ASSERTION');
      assert.match(error.message,/^Отказ должен предшествовать meetCall(?:\n|$)/);
      assert.deepEqual(error.expected,[]);
      assert.deepEqual(error.actual, [1,2].map(attempt=>[path,...paths[path](fixture(attempt))]));
      t.diagnostic(`${path}: ${error.code}: Отказ должен предшествовать meetCall`);
      return true;
    });
    else await checkEarly(path,mutant);
  }
});

test('Негативный контроль TB163: без барьера orgMasterRosterPreview проверка отказа падает',async t=>{
  // Мутируем только строковую копию для отдельной VM, а не xpi/api.js.
  const entry='orgMasterRosterPreview:async(key,id,stamp,input)=>{\n      ';
  const gate=entry+'if(writeRestricted()){';
  const original=source.replaceAll('\r\n','\n');
  assert.equal(original.split(gate).length,2,'Мутация должна затронуть ровно один барьер');
  const mutant=original.replace(gate,entry+'if(false){');
  await assert.rejects(checkRefusal('163.0','orgMasterRosterPreview',mutant),error=>{
    assert.equal(error.code,'ERR_ASSERTION');
    assert.equal(error.message,'Missing expected rejection: TB163.0 orgMasterRosterPreview: ожидается отказ BETA_READONLY');
    t.diagnostic(`${error.code}: ${error.message}`);
    return true;
  });
});
