'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {readFileSync}=require('node:fs'),vm=require('node:vm');
const source=readFileSync('xpi/api.js','utf8');
const functions=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(f=>f.namespace==='ewsReader').functions;
const levels=['Normal','Personal','Private','Confidential'];
const args=['box','item+/=','Normal','Private','ab01'.repeat(16)];
const fields='key id expectedSensitivity newSensitivity revision';
const token='personal-edit:00112233-4455-4677-8899-aAbBcCdDeE01:1';
const contract=[['personalSensitivityCheck',fields,args],['personalSensitivityStage',fields,args],
 ['personalSensitivityConfirm','token',[token]],['personalSensitivityDiscard','token',[token]],
 ['personalSensitivityReconcile','key id',args.slice(0,2)]];
class ExtensionError extends Error{}
function setup(){
 const trace=[],appinfo={version:'162.0'},ctx={Services:{appinfo,vc:{compare:(v,b)=>parseInt(v)-parseInt(b)},console:{logStringMessage:s=>trace.push(s)}},
  ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
 vm.runInNewContext(source,ctx);
 const reader=new ctx.ewsReader(),api=reader.getAPI({}).ewsReader,box={},view={ok:true};
 reader.bindings=new Map([['box',box],[token,box]]);reader.ensure=async()=>{trace.push('ensure');};
 reader.meet={};
 return {trace,appinfo,reader,api,box,view};
}
test('Конфиденциальность: порядок и обязательные строки в API и схеме',()=>{
 const {api}=setup(),names=contract.map(([name])=>name);
 for(const keys of [Object.keys(api),functions.map(f=>f.name)]){
  a.deepEqual(keys.filter(k=>k.startsWith('personalSensitivity')),names);
  const start=keys.indexOf('personalReminderReconcile')+1;
  a.ok(start>0);a.deepEqual(keys.slice(start,start+names.length),names);
 }
 for(const [name,params,values] of contract){
  a.equal(api[name].length,values.length);
  a.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,
   parameters:params.split(' ').map(name=>({name,type:'string'}))});
 }
});
for(const entry of ['getAPI','meetCall'])for(const [name,params,values] of contract)test(`${entry}: ${name}`,async()=>{
 const {trace,appinfo,reader,api,box,view}=setup(),call=reader.meetCall;
 const invoke=(v=values)=>entry==='getAPI'?api[name](...v):reader.meetCall(name,...v);
 const discard=name==='personalSensitivityDiscard',confirm=name==='personalSensitivityConfirm';
 reader.meet[name]=(...v)=>{trace.push(v);return discard?true:view;};
 if(entry==='getAPI')reader.meetCall=async()=>{trace.push('обход');};
 const invalid=[values.slice(0,-1),[...values,undefined],...values.flatMap((v,i)=>['',null,0,v+'\n',new String(v)].map(x=>values.with(i,x)))];
 if(params==='token')invalid.push(['wrong'],[token.slice(0,-1)+'0']);
 else for(const i of [0,1])for(const x of ['x y','x\u202e','x\x80','x'.repeat(4097)])invalid.push(values.with(i,x));
 if(params===fields){
  for(const i of [2,3])for(const x of ['Busy','private',' Personal','Unknown'])invalid.push(args.with(i,x));
  for(const x of ['A'.repeat(64),'a'.repeat(63),'a'.repeat(65),'g'.repeat(64)])invalid.push(args.with(4,x));
  for(const level of levels)invalid.push(args.with(2,level).with(3,level));
 }
 for(const v of invalid){
  if(discard)a.equal(await invoke(v),false);
  else await a.rejects(invoke(v),e=>e instanceof ExtensionError&&!String(e).includes(token));
 }
 a.deepEqual(trace,[]);
 if(discard){
  appinfo.version='163.0';a.equal(await invoke(),true);
  reader.meet[name]=async()=>{throw Error(token);};a.equal(await invoke(),false);
  reader.meet[name]=()=>1;a.equal(await invoke(),false);reader.meet=null;a.equal(await invoke(),false);
  a.deepEqual(trace,[[token]]);return;
 }
 appinfo.version='163.0';await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace,[]);
 reader.meetCall=call;appinfo.version='162.0';const ensure=reader.ensure;
 reader.ensure=async()=>{await ensure();appinfo.version='164.0';};
 await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace.splice(0),['ensure']);
 reader.ensure=ensure;appinfo.version='162.0';
 const valid=params===fields?[]:[values];
 if(params===fields)for(const before of levels)for(const after of levels)if(before!==after)valid.push(args.with(2,before).with(3,after));
 for(const v of valid){
  a.equal(await invoke(v),view);a.deepEqual(trace.splice(0),['ensure',v]);
 }
 const marker=confirm?token:'RawSyntheticError',fail=()=>{throw Object.assign(Error(marker),{name:marker,code:marker});};
 const safe=()=>a.rejects(invoke(),e=>e instanceof ExtensionError&&!(String(e)+JSON.stringify(e)).includes(marker));
 reader.ensure=fail;await safe();reader.ensure=async()=>{};reader.meet[name]=fail;await safe();
 reader.meet[name]=()=>{throw Error(marker);};await safe();
 for(const code of ['HTTP429','HTTP503','ErrorServerBusy']){
  box.backoff=0;reader.meet[name]=()=>{throw {code};};
  await a.rejects(invoke(),code==='ErrorServerBusy'?ExtensionError:{code});
  if(confirm)a.equal(box.backoff,0);else a.ok(box.backoff>Date.now());
 }
 a.deepEqual(trace,[]);
});
