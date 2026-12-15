'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {readFileSync}=require('node:fs'),vm=require('node:vm');
const name='personalDaysCheck',args=['box','item+/=','2024-02-28','2024-03-01','Eastern Standard Time','2025-03-09','2025-03-09','a'.repeat(64)];
const stage='personalDaysStage',confirm='personalDaysConfirm',discard='personalDaysDiscard',reconcile='personalDaysReconcile';
const token='personal-edit:00112233-4455-4677-8899-aAbBcCdDeE01:1';
const code=readFileSync('xpi/api.js','utf8');
const functions=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(f=>f.namespace==='ewsReader').functions;
class ExtensionError extends Error{}
function setup(){
 const trace=[],appinfo={version:'162.0'},ctx={Services:{appinfo,vc:{compare:(v,b)=>parseInt(v)-parseInt(b)},console:{logStringMessage:s=>trace.push(s)}},
  ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
 vm.runInNewContext(code,ctx);
 const reader=new ctx.ewsReader(),api=reader.getAPI({}).ewsReader,box={},view={ok:true};
 reader.bindings=new Map([[args[0],box]]);reader.ensure=async()=>{trace.push('ensure');};
 reader.meet={[name](...values){trace.push([name,...values]);return view;}};
 return {trace,appinfo,reader,api,box,view};
}
test('Сверка дат: только восемь обязательных строк и один вызов, без токена',async()=>{
 const {trace,api,view}=setup();
 const dates='key id expectedStart expectedEnd zoneId newFirst newLast revision';
 const contract=[[name,dates],[stage,dates],[confirm,'token'],[discard,'token'],[reconcile,'key id']];
 a.deepEqual(functions.filter(f=>f.name.startsWith('personalDays')),contract.map(([name,params])=>({name,type:'function',async:true,
  parameters:params.split(' ').map(name=>({name,type:'string'}))})));
 for(const keys of [Object.keys(api),functions.map(f=>f.name)]){
  const names=contract.map(([k])=>k);
  a.deepEqual(keys.filter(k=>k.startsWith('personalDays')),names);
  a.deepEqual(keys.slice(keys.indexOf(name),keys.indexOf(name)+names.length),names);
 }
 for(const [k,params] of contract)a.equal(api[k].length,params.split(' ').length);
 a.equal(await api[name](...args),view);a.deepEqual(trace,['ensure',[name,...args]]);
});
for(const direct of [false,true])test(`Границы сверки дат: ${direct?'meetCall':'getAPI'}`,async()=>{
 const {trace,appinfo,reader,api}=setup(),invoke=values=>direct?reader.meetCall(name,...values):api[name](...values);
 const call=reader.meetCall.bind(reader);if(!direct)reader.meetCall=async()=>{trace.push('bypass');};
 for(const values of [args.slice(0,-1),[...args,null],...args.flatMap((v,i)=>[args.with(i,''),args.with(i,null),args.with(i,v+'\n')]),
  args.with(0,'box id'),args.with(1,'x\u202e'),args.with(2,'2025-02-29'),args.with(3,args[2]),args.with(4,'?'),args.with(5,'2025-03-10'),args.with(6,'9999-12-31'),args.with(7,'x'.repeat(64))])
   await a.rejects(invoke(values),ExtensionError);
 appinfo.version='163.0';await a.rejects(invoke(args),{code:'BETA_READONLY'});a.deepEqual(trace,[]);
 reader.meetCall=call;appinfo.version='162.0';reader.ensure=async()=>{trace.push('ensure');appinfo.version='163.0';};
 await a.rejects(invoke(args),{code:'BETA_READONLY'});a.deepEqual(trace,['ensure']);
});
test('Нет необработанных ошибок в UI или логе; HTTP503 сохраняет паузу',async()=>{
 const {trace,reader,api,box}=setup();const reject=()=>{throw Object.assign(Error('private'),{name:'private'});};
 async function check(){await a.rejects(api[name](...args),e=>e instanceof ExtensionError&&!/private/.test(String(e)+JSON.stringify(e)));}
 reader.ensure=reject;await check();reader.ensure=async()=>{};reader.meet[name]=reject;await check();
 reader.meet[name]=()=>{throw {code:'HTTP503'};};await check();a.ok(box.backoff>Date.now());a.deepEqual(trace,[]);
});
for(const direct of [false,true]){
 const entry=direct?'meetCall':'getAPI';
 for(const [method,values] of [[stage,args],[confirm,[token]],[reconcile,args.slice(0,2)]])test(`${entry}: ${method}`,async()=>{
  const {trace,reader,api,appinfo,view,box}=setup(),invoke=(v=values)=>direct?reader.meetCall(method,...v):api[method](...v);
  reader.meet[method]=(...v)=>{trace.push([method,...v]);return view;};
  const call=reader.meetCall.bind(reader);if(!direct)reader.meetCall=async()=>{trace.push('bypass');};
  const invalid=[values.slice(0,-1),[...values,null],...values.flatMap((v,i)=>['',null,v+'\n'].map(x=>values.with(i,x)))];
  if(method===stage)invalid.push(args.with(2,'2025-02-29'),args.with(3,args[2]),args.with(4,'?'),args.with(5,'2025-03-10'),args.with(6,'9999-12-31'),args.with(7,'x'.repeat(64)));
  if(method===confirm)invalid.push(['wrong'],[token.slice(0,-1)+'0']);
  else invalid.push(values.with(0,'box id'),values.with(1,'x\u202e'));
  for(const v of invalid)await a.rejects(invoke(v),ExtensionError);
  appinfo.version='163.0';await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace,[]);
  reader.meetCall=call;appinfo.version='162.0';const ensure=reader.ensure;
  reader.ensure=async()=>{await ensure();appinfo.version='164.0';};
  await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace,['ensure']);
  appinfo.version='162.0';reader.ensure=ensure;
  a.equal(await invoke(),view);a.deepEqual(trace,['ensure','ensure',[method,...values]]);trace.length=0;
  const reject=()=>{throw Object.assign(Error(token),{name:token,code:token});};
  const safe=()=>a.rejects(invoke(),e=>e instanceof ExtensionError&&!(String(e)+JSON.stringify(e)).includes(token));
  reader.ensure=reject;await safe();reader.ensure=async()=>{};reader.meet[method]=reject;await safe();
  reader.meet[method]=()=>{throw Error(token);};await safe();
  reader.meet[method]=()=>{throw {code:'HTTP503'};};if(method===confirm)reader.bindings.set(token,box);
  await a.rejects(invoke(),{code:'HTTP503'});a.equal(box.backoff>Date.now(),method!==confirm);a.deepEqual(trace,[]);
 });
 test(`${entry}: локальный отказ от изменения дат даже в TB163`,async()=>{
  const {trace,reader,api,appinfo}=setup(),invoke=(...v)=>direct?reader.meetCall(discard,...v):api[discard](...v);
  if(!direct)reader.meetCall=async()=>{trace.push('bypass');};
  reader.meet[discard]=(...v)=>{trace.push(v);return true;};
  for(const v of [[],[null],['wrong'],[token+'\n'],[token,null]])a.equal(await invoke(...v),false);
  appinfo.version='163.0';a.equal(await invoke(token),true);
  reader.meet[discard]=async()=>{throw Error(token);};a.equal(await invoke(token),false);
  reader.meet[discard]=()=>1;a.equal(await invoke(token),false);
  reader.meet=null;a.equal(await invoke(token),false);a.deepEqual(trace,[[token]]);
 });
}
