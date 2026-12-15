'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {readFileSync}=require('node:fs'),vm=require('node:vm');
const source=readFileSync('xpi/api.js','utf8');
const functions=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(f=>f.namespace==='ewsReader').functions;
const check='personalDescriptionCheck',stage='personalDescriptionStage',discard='personalDescriptionDiscard';
const args=['box','item+/=',' Вчера\n\t','\tСегодня\n','ab01'.repeat(16)];
const token='personal-edit:12345678-1234-4234-8123-123456789abc:1';
class ExtensionError extends Error{}
function setup(){
  const trace=[],appinfo={version:'162.0'},ctx={Services:{appinfo,vc:{compare:(v,b)=>parseInt(v)-parseInt(b)},console:{logStringMessage:s=>trace.push(s)}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
  vm.runInNewContext(source,ctx);
  const reader=new ctx.ewsReader(),api=reader.getAPI({}).ewsReader,box={},view={token};
  reader.bindings=new Map([['box',box]]);
  reader.ensure=async()=>{trace.push('ensure');};
  reader.meet={
    [stage]:(...v)=>{trace.push([stage,...v]);return view;},
    [discard]:(...v)=>{trace.push([discard,...v]);return true;}
  };
  return {reader,api,trace,appinfo,box,view};
}
test('Описание: после Check только Stage и Discard, обязательные строки',()=>{
  const {api}=setup();
  for(const name of ['personalDescriptionTake','personalDescriptionConfirm']){
    a.equal(name in api,false);
    a.equal(functions.some(f=>f.name===name),false);
  }
  for(const keys of [Object.keys(api),functions.map(f=>f.name)]){
    a.deepEqual(keys.filter(k=>k.startsWith('personalDescription')),[check,stage,discard]);
    a.deepEqual(keys.slice(keys.indexOf(check),keys.indexOf(check)+3),[check,stage,discard]);
  }
  for(const [name,fields] of [[stage,['key','id','expectedDescription','newDescription','revision']],[discard,['token']]]){
    a.equal(api[name].length,fields.length);
    a.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,parameters:fields.map(name=>({name,type:'string'}))});
  }
});
for(const entry of ['getAPI','meetCall']){
  test(`${entry}: Stage проверяет параметры и версию до и после ensure`,async()=>{
    const {reader,api,trace,appinfo,view}=setup(),call=reader.meetCall,ensure=reader.ensure;
    const invoke=(v=args)=>entry==='getAPI'?api[stage](...v):reader.meetCall(stage,...v);
    if(entry==='getAPI')reader.meetCall=async()=>{trace.push('обход');};
    const max='😀'.repeat(8000),invalid=[args.slice(0,-1),[...args,undefined],args.with(3,args[2]),args.with(2,'').with(3,'')];
    for(const [i,v] of args.entries())for(const x of [undefined,null,0,[],new String(v)])invalid.push(args.with(i,x));
    for(const i of [0,1])for(const x of ['','а б','а\n','а\u202e','а\x85','x'.repeat(4097)])invalid.push(args.with(i,x));
    for(const x of ['','A'.repeat(64),'g'.repeat(64),'a'.repeat(63),'a'.repeat(65),args[4]+'\n'])invalid.push(args.with(4,x));
    for(const i of [2,3]){
      invalid.push(args.with(i,max+'а'));
      for(const c of '\0\x08\x0b\r\x1f\x7f\x85\x9f\u061c\u200e\u202e\u2069\u2028\u2029\ufffe\uffff\udfff\ud800')invalid.push(args.with(i,'а'+c+'б'));
    }
    for(const v of invalid)await a.rejects(invoke(v),ExtensionError);
    for(const version of ['163.0','164.0']){
      appinfo.version=version;await a.rejects(invoke(),{code:'BETA_READONLY'});
    }
    a.deepEqual(trace,[]);
    reader.meetCall=call;appinfo.version='162.0';
    reader.ensure=async()=>{await ensure();appinfo.version='163.0';};
    await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace.splice(0),['ensure']);
    reader.ensure=ensure;appinfo.version='162.0';
    for(const v of [args,args.with(2,max).with(3,''),args.with(2,'').with(3,max)]){
      a.equal(await invoke(v),view);a.deepEqual(trace.splice(0),['ensure',[stage,...v]]);
    }
  });
  test(`${entry}: Stage не раскрывает ошибки и учитывает backoff чтения`,async()=>{
    const {reader,api,trace,box}=setup();
    const invoke=()=>entry==='getAPI'?api[stage](...args):reader.meetCall(stage,...args);
    const marker='RawSyntheticError',fail=()=>{throw Object.assign(Error(marker),{name:marker,code:marker});};
    const safe=()=>a.rejects(invoke(),e=>e instanceof ExtensionError&&!(String(e)+JSON.stringify(e)).includes(marker));
    reader.ensure=fail;await safe();reader.ensure=async()=>{};reader.meet[stage]=fail;await safe();
    reader.meet[stage]=()=>{throw Error(marker);};await safe();
    for(const code of ['HTTP429','HTTP503','ErrorServerBusy']){
      box.backoff=0;reader.meet[stage]=()=>{throw {code};};
      await a.rejects(invoke(),code==='ErrorServerBusy'?ExtensionError:{code});
      a.ok(box.backoff>Date.now());
    }
    a.deepEqual(trace,[]);
  });
  test(`${entry}: Discard локален даже при блокировке, принимает только токен и возвращает строго boolean`,async()=>{
    const {reader,api,trace,appinfo}=setup();
    const invoke=(...v)=>entry==='getAPI'?api[discard](...v):reader.meetCall(discard,...v);
    if(entry==='getAPI')reader.meetCall=async()=>{trace.push('обход');};
    for(const version of ['162.0','163.0']){
      appinfo.version=version;
      for(const v of [[],[undefined],[null],[0],[new String(token)],[''],['personal-edit:x:1'],[token.slice(0,-1)+'0'],[token+'\n'],[token,undefined]])a.equal(await invoke(...v),false);
      a.deepEqual(trace,[]);
      a.equal(await invoke(token),true);a.deepEqual(trace.splice(0),[[discard,token]]);
    }
    for(const result of [false,1,'true',{},null,undefined]){
      reader.meet[discard]=async()=>result;a.equal(await invoke(token),false);
    }
    reader.meet[discard]=async()=>{throw Error(token);};a.equal(await invoke(token),false);
    reader.meet=null;a.equal(await invoke(token),false);a.deepEqual(trace,[]);
  });
}
