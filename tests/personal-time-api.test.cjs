'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync('xpi/api.js','utf8');
const {functions}=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(s=>s.namespace==='ewsReader');
const stage='personalTimeStage',confirm='personalTimeConfirm',discard='personalTimeDiscard',reconcile='personalTimeReconcile';
const uuid='00112233-4455-4677-8899-aAbBcCdDeE01',token=`personal-edit:${uuid}:1`;
const args=['box-key','item+/=','2028-02-29T10:00:00+00:00','2028-02-29T11:00:00.0000000Z','Eastern Standard Time','2028-02-29T08:30','2028-02-29T09:30','ab'.repeat(32)];
const calls=[[stage,args],[confirm,[token]],[reconcile,args.slice(0,2)]];
class ExtensionError extends Error{}
function setup(version='162.0',next=version){
  const trace=[],logs=[],result={},appinfo={version};
  const env={ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
    Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},console:{logStringMessage:s=>logs.push(s)}}};
  runInNewContext(source,env,{filename:'xpi/api.js'});
  const api=new env.ewsReader();
  api.ensure=async()=>{trace.push(['ensure']);appinfo.version=next;};
  api.meet={};
  for(const name of [stage,confirm,discard,reconcile])api.meet[name]=(...values)=>{
    trace.push([name,...values]);return name===discard?true:result;
  };
  return {api,reader:api.getAPI({}).ewsReader,trace,logs,result};
}

test('После сверки времени ровно четыре метода с обязательными строками',()=>{
  const {reader}=setup(),names=['personalTimePreview',stage,confirm,discard,reconcile];
  for(const list of [functions.map(f=>f.name),Object.keys(reader)]){
    const pos=list.indexOf(names[0]);
    assert.deepEqual(list.slice(pos,pos+names.length),names);
    assert.deepEqual(list.filter(n=>n.startsWith('personalTime')),names);
  }
  for(const name of names.slice(1)){
    const fields=name===stage?['key','id','expectedStart','expectedEnd','zoneId','newStart','newEnd','revision']:name===reconcile?['key','id']:['token'];
    assert.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,parameters:fields.map(name=>({name,type:'string'}))});
    assert.equal(reader[name].length,fields.length);
  }
});

test('Передача без нормализации минут, зон и токена',async()=>{
  const zones=['UTC','America/New_York','Etc/GMT+5','W. Europe Standard Time','Pacific Standard Time (Mexico)','A-B','A'.repeat(128)];
  for(const [name,values] of [...calls,...zones.map(z=>[stage,args.with(4,z)]),
    [stage,args.with(2,'2028-02-29T10:00:00Z').with(3,'2028-02-29T11:00:00.0+00:00')],[confirm,[`personal-edit:{${uuid}}:23`]]]){
    const {reader,trace,result}=setup();
    assert.equal(await reader[name](...values),result);
    assert.deepEqual(trace,[['ensure'],[name,...values]]);
  }
});

test('Отказ до ensure: арность, идентификаторы, минуты, порядок, зона, ревизия, токен',async()=>{
  const {reader,trace}=setup();
  for(const [name,values] of calls){
    await assert.rejects(reader[name](...values,undefined),ExtensionError);
    await assert.rejects(reader[name](...values.slice(0,-1)),ExtensionError);
  }
  const ids=['a b','i'.repeat(4097),'a\x85','a\u202e','a\ud800'];
  const utc=['2028-02-29T10:00','2028-02-29T10:00:01Z','2028-02-29T10:00:00.00000001Z','2028-02-29T10:00:00.1Z','2028-02-29T10:00:00-00:00','2028-02-29T10:00:00+01:00'];
  const local=['2028-02-29T08:00Z','2028-02-29T08:00:00','2028-02-29T24:00','2028-02-29T08:60','2028-02-30T08:00'];
  const zones=[' UTC','UTC ','1UTC','A'.repeat(129),'A:B','A\u202e'];
  for(const [i,bad] of [ids,ids,[...utc,args[3]],[...utc,'2028-02-29T10:00:00Z'],zones,[...local,args[6]],[...local,args[5]],['A'.repeat(64),'a'.repeat(63),'a'.repeat(65)]].entries()){
    for(const v of ['',null,1,Object(args[i]),args[i]+'\n',...bad]){
      const values=args.with(i,v);
      await assert.rejects(reader[stage](...values),ExtensionError);
      if(i<2)await assert.rejects(reader[reconcile](...values.slice(0,2)),ExtensionError);
    }
  }
  for(const values of [[],[token,undefined],[uuid],[Object(token)],[token+'\n'],[token+':2'],[`personal-edit:${uuid}:01`]]){
    await assert.rejects(reader[confirm](...values),ExtensionError);
    assert.equal(await reader[discard](...values),false);
  }
  assert.deepEqual(trace,[]);
});

test('TB 163+: запрет до ensure и при смене версии внутри ensure',async()=>{
  for(const [name,values] of calls)for(const version of ['163.0','164.0']){
    const early=setup(version),late=setup('162.0',version);
    await assert.rejects(early.reader[name](...values),{code:'BETA_READONLY'});
    assert.deepEqual(early.trace,[]);
    await assert.rejects(late.reader[name](...values),{code:'BETA_READONLY'});
    assert.deepEqual(late.trace,[['ensure']]);
  }
});

test('Discard локален и доступен на TB 163 даже без запуска',async()=>{
  const {api,reader,trace,logs}=setup('163.0');
  assert.equal(await reader[discard](token),true);
  api.meet[discard]=async()=>{throw Error(token);};
  assert.equal(await reader[discard](token),false);
  api.meet=null;
  assert.equal(await reader[discard](token),false);
  assert.deepEqual(trace,[[discard,token]]);
  assert.deepEqual(logs,[]);
});

test('Только известные ошибки, без утечек, журналирования и поиска привязки по токену',async()=>{
  for(const [name,values] of calls)for(const code of [undefined,token,'PrivateCode','__proto__','Stale','HTTP429','HTTP503']){
    const {api,reader,logs}=setup(),keys=[],binding={};
    api.bindings={get:key=>{keys.push(key);return binding;}};
    api.meet[name]=async()=>{throw Object.assign(Error(args.join(':')),{name:token,code});};
    await assert.rejects(reader[name](...values),e=>{
      assert.ok(e instanceof ExtensionError);
      assert.equal(e.code,['Stale','HTTP429','HTTP503'].includes(code)?code:undefined);
      for(const v of [token,...args,'PrivateCode'])assert.ok(![e.message,e.stack,JSON.stringify(e)].join('\n').includes(v));
      return true;
    });
    assert.deepEqual(logs,[]);
    const delayed=name!==confirm&&['HTTP429','HTTP503'].includes(code);
    assert.deepEqual(keys,delayed?[args[0]]:[]);
    assert.equal(binding.backoff>Date.now(),delayed);
  }
});
