'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {readFileSync}=require('node:fs'),vm=require('node:vm');
const source=readFileSync('xpi/api.js','utf8');
const functions=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(f=>f.namespace==='ewsReader').functions;
const name='personalDescriptionCheck',args=['box','item+/=',' Вчера\n\t','\tСегодня\n','ab01'.repeat(16)];
class ExtensionError extends Error{}
function setup(){
  const trace=[],appinfo={version:'162.0'},ctx={Services:{appinfo,vc:{compare:(v,b)=>parseInt(v)-parseInt(b)},console:{logStringMessage:s=>trace.push(s)}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
  vm.runInNewContext(source,ctx);
  const reader=new ctx.ewsReader(),api=reader.getAPI({}).ewsReader,box={},view={ok:true};
  reader.bindings=new Map([['box',box]]);
  reader.ensure=async()=>{trace.push('ensure');};
  reader.meet={[name]:(...v)=>{trace.push(v);return view;}};
  return {reader,api,trace,appinfo,box,view};
}
test('Описание: сверка перед обзором и отзывом после personalDetailsReconcile, пять обязательных строк',()=>{
  const {api}=setup();
  for(const keys of [Object.keys(api),functions.map(f=>f.name)]){
    a.deepEqual(keys.filter(k=>k.startsWith('personalDescription')),[name,'personalDescriptionStage','personalDescriptionDiscard']);
    a.ok(keys.indexOf('personalDetailsReconcile')>=0);
    a.equal(keys.indexOf(name),keys.indexOf('personalDetailsReconcile')+1);
  }
  a.equal(api[name].length,5);
  a.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,
    parameters:'key id expectedDescription newDescription revision'.split(' ').map(name=>({name,type:'string'}))});
});
for(const entry of ['getAPI','meetCall'])test(`${entry}: сверка описания без записи`,async()=>{
  const {reader,api,trace,appinfo,box,view}=setup(),call=reader.meetCall,ensure=reader.ensure;
  const invoke=(v=args)=>entry==='getAPI'?api[name](...v):reader.meetCall(name,...v);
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
  a.deepEqual(trace,[]);
  appinfo.version='163.0';await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace,[]);
  reader.meetCall=call;appinfo.version='162.0';
  reader.ensure=async()=>{await ensure();appinfo.version='164.0';};
  await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace.splice(0),['ensure']);
  reader.ensure=ensure;appinfo.version='162.0';
  for(const v of [args,args.with(2,max).with(3,''),args.with(2,'').with(3,max)]){
    a.equal(await invoke(v),view);a.deepEqual(trace.splice(0),['ensure',v]);
  }
  const marker='RawSyntheticError',fail=()=>{throw Object.assign(Error(marker),{name:marker,code:marker});};
  const safe=()=>a.rejects(invoke(),e=>e instanceof ExtensionError&&!(String(e)+JSON.stringify(e)).includes(marker));
  reader.ensure=fail;await safe();reader.ensure=async()=>{};reader.meet[name]=fail;await safe();
  reader.meet[name]=()=>{throw Error(marker);};await safe();
  for(const code of ['HTTP429','HTTP503','ErrorServerBusy']){
    box.backoff=0;reader.meet[name]=()=>{throw {code};};
    await a.rejects(invoke(),code==='ErrorServerBusy'?ExtensionError:{code});
    a.ok(box.backoff>Date.now());
  }
  a.deepEqual(trace,[]);
});
