'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync('xpi/api.js','utf8');
const {functions}=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(s=>s.namespace==='ewsReader');
const stage='personalLocationStage',confirm='personalLocationConfirm',discard='personalLocationDiscard',reconcile='personalLocationReconcile';
const uuid='00112233-4455-4677-8899-aAbBcCdDeE01',token=`personal-edit:${uuid}:1`;
const args=['box-key','item+/=',' Старый зал ',' Новый зал ','ab'.repeat(32)];
const calls=[[stage,args],[confirm,[token]],[reconcile,args.slice(0,2)]];
class ExtensionError extends Error{}
function setup(version='162.0',next=version){
  const trace=[],logs=[],result={},appinfo={version};
  const env={ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
    Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},console:{logStringMessage:s=>logs.push(s)}}};
  runInNewContext(source,env,{filename:'xpi/api.js'});
  const api=new env.ewsReader(),dispatch=api.meetCall.bind(api);
  api.ensure=async()=>{trace.push(['ensure']);appinfo.version=next;};
  api.meetCall=(...call)=>{trace.push(['meetCall',...call]);return dispatch(...call);};
  api.meet={};
  for(const name of [stage,confirm,discard,reconcile])api.meet[name]=(...values)=>{
    trace.push([name,...values]);return name===discard?true:result;
  };
  return {api,reader:api.getAPI({}).ewsReader,trace,logs,result};
}

test('После предпросмотра места — четыре метода с обязательными строками',()=>{
  const {reader}=setup(),names=[stage,confirm,discard,reconcile];
  for(const list of [functions.map(f=>f.name),Object.keys(reader)]){
    const pos=list.indexOf('personalLocationPreview');
    assert.ok(pos>=0);
    assert.deepEqual(list.slice(pos+1,pos+5),names);
    assert.deepEqual(list.filter(n=>n.startsWith('personalLocation')),['personalLocationPreview',...names]);
  }
  for(const name of names){
    const fields=name===stage?['key','id','expectedLocation','newLocation','revision']:name===reconcile?['key','id']:['token'];
    assert.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,parameters:fields.map(name=>({name,type:'string'}))});
    assert.equal(reader[name].length,fields.length);
  }
});

test('Точная передача, включая очистку, пустое старое место и границу UTF-16',async()=>{
  const limit='😀'.repeat(127)+'я';
  for(const [name,values] of [...calls,[stage,args.with(3,'')],[stage,args.with(2,'')],
    [stage,['k'.repeat(4096),'i'.repeat(4096),limit,limit,args[4]]],[confirm,[`personal-edit:{${uuid}}:23`]]]){
    const {reader,result,trace}=setup();
    assert.equal(await reader[name](...values),result);
    assert.deepEqual(trace,[['meetCall',name,...values],['ensure'],[name,...values]]);
  }
});

test('TB 163+: запрет до вызова и при смене версии внутри ensure',async()=>{
  for(const [name,values] of calls)for(const version of ['163.0','164.0']){
    const early=setup(version),late=setup('162.0',version);
    await assert.rejects(early.reader[name](...values),{code:'BETA_READONLY'});
    assert.deepEqual(early.trace,[]);
    await assert.rejects(late.reader[name](...values),{code:'BETA_READONLY'});
    assert.deepEqual(late.trace,[['meetCall',name,...values],['ensure']]);
  }
});

test('Discard локален и доступен даже на TB 163; ошибки не выдаются',async()=>{
  const {api,reader,trace,logs}=setup('163.0');
  assert.equal(await reader[discard](token),true);
  api.meet[discard]=()=>{throw Error(token);};
  assert.equal(await reader[discard](token),false);
  api.meet=null;
  assert.equal(await reader[discard](token),false);
  assert.deepEqual(trace,[[discard,token]]);
  assert.deepEqual(logs,[]);
});

test('Проверка строк, токена и числа аргументов до ensure',async()=>{
  const {reader,trace,logs}=setup();
  for(const [name,values] of calls){
    await assert.rejects(reader[name](...values,undefined),ExtensionError);
    await assert.rejects(reader[name](...values.slice(0,-1)),ExtensionError);
  }
  const unsafe=['\0','\n','\x7f','\x85','\u2028','\u2029','\ud800','\uffff','\u061c','\u200f','\u202e','\u2069'].map(c=>'x'+c);
  const ids=['','a b','i'.repeat(4097)],places=['😀'.repeat(128)];
  for(const [i,bad] of [ids,ids,places,[...places,'  ','\u00a0'],['','A'.repeat(64),'a'.repeat(63),'a'.repeat(65)]].entries()){
    for(const v of [null,1,[args[i]],Object(args[i]),...unsafe,...bad]){
      const values=args.with(i,v);
      await assert.rejects(reader[stage](...values),ExtensionError);
      if(i<2)await assert.rejects(reader[reconcile](...values.slice(0,2)),ExtensionError);
    }
  }
  for(const values of [[],[token,undefined],[uuid],[Object(token)],[token+'\n'],[token+':2'],[`personal-edit:${uuid}:01`]]){
    await assert.rejects(reader[confirm](...values),ExtensionError);
    assert.equal(await reader[discard](...values),false);
  }
  assert.deepEqual([trace,logs],[[],[]]);
});

test('Только известные ошибки, без журналирования и поиска привязки по токену',async()=>{
  for(const [name,values] of calls)for(const code of [undefined,token,'__proto__','Stale','HTTP429']){
    const {api,reader,logs}=setup(),keys=[],binding={};
    api.bindings={get:key=>{keys.push(key);return binding;}};
    api.meet[name]=async()=>{throw Object.assign(Error(args.join(':')),{name:token,code});};
    await assert.rejects(reader[name](...values),e=>{
      assert.ok(e instanceof ExtensionError);
      assert.equal(e.code,['Stale','HTTP429'].includes(code)?code:undefined);
      for(const v of [token,...args])assert.ok(![e.message,e.stack,JSON.stringify(e)].join('\n').includes(v.trim()));
      return true;
    });
    assert.deepEqual(logs,[]);
    const delayed=name!==confirm&&code==='HTTP429';
    assert.deepEqual(keys,delayed?[args[0]]:[]);
    assert.equal(binding.backoff>Date.now(),delayed);
  }
});
