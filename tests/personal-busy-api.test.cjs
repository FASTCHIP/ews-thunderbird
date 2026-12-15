'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {readFileSync}=require('node:fs'),vm=require('node:vm');
const source=readFileSync('xpi/api.js','utf8');
const functions=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(f=>f.namespace==='ewsReader').functions;
const token='personal-edit:00112233-4455-4677-8899-aAbBcCdDeE01:1';
const args=['box','item+/=','Busy','Free','a'.repeat(64)],fields='key id expectedBusy newBusy revision';
const contract=[['personalBusyCheck',fields,args],['personalBusyStage',fields,args],['personalBusyConfirm','token',[token]],
 ['personalBusyDiscard','token',[token]],['personalBusyReconcile','key id',args.slice(0,2)]];
class ExtensionError extends Error{}
function setup(){
 const trace=[],appinfo={version:'162.0'},ctx={Services:{appinfo,vc:{compare:(v,b)=>parseInt(v)-parseInt(b)},console:{logStringMessage:s=>trace.push(s)}},
  ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
 vm.runInNewContext(source,ctx);
 const reader=new ctx.ewsReader(),api=reader.getAPI({}).ewsReader,box={};
 reader.bindings=new Map([['box',box],[token,box]]);reader.ensure=async()=>{trace.push('ensure');};reader.meet={};
 return {trace,appinfo,reader,api,box};
}
test('Занятость: порядок и обязательные строки в API и схеме',()=>{
 const {api}=setup(),names=contract.map(([name])=>name);
 for(const keys of [Object.keys(api),functions.map(f=>f.name)]){
  a.deepEqual(keys.filter(k=>k.startsWith('personalBusy')),names);
  const start=keys.indexOf(names[0]);a.deepEqual(keys.slice(start,start+names.length),names);
 }
 a.deepEqual(functions.filter(f=>names.includes(f.name)),contract.map(([name,params])=>({name,type:'function',async:true,
  parameters:params.split(' ').map(name=>({name,type:'string'}))})));
 for(const [name,,values] of contract)a.equal(api[name].length,values.length);
});
for(const entry of ['getAPI','meetCall'])for(const [method,params,values] of contract)test(`${entry}: ${method}`,async()=>{
 const {trace,appinfo,reader,api,box}=setup(),call=reader.meetCall.bind(reader),view={ok:true};
 const invoke=(v=values)=>entry==='getAPI'?api[method](...v):reader.meetCall(method,...v);
 if(entry==='getAPI')reader.meetCall=async()=>{trace.push('обход');};
 const discard=method==='personalBusyDiscard',confirm=method==='personalBusyConfirm';
 reader.meet[method]=(...v)=>{trace.push([method,...v]);return discard?true:view;};
 const invalid=[values.slice(0,-1),[...values,undefined],...values.flatMap((v,i)=>['',null,v+'\n'].map(x=>values.with(i,x)))];
 if(params==='token')invalid.push(['wrong'],[token.slice(0,-1)+'0']);
 else invalid.push(values.with(0,'box id'),values.with(1,'x\u202e'));
 if(params===fields)invalid.push(args.with(2,'Unknown'),args.with(3,'Busy'),args.with(3,'free'),args.with(4,'A'.repeat(64)));
 for(const v of invalid){
  if(discard)a.equal(await invoke(v),false);
  else await a.rejects(invoke(v),e=>e instanceof ExtensionError&&!String(e).includes(token));
 }
 a.deepEqual(trace,[]);appinfo.version='163.0';
 if(discard){
  a.equal(await invoke(),true);reader.meet[method]=async()=>{throw Error(token);};a.equal(await invoke(),false);
  reader.meet[method]=()=>1;a.equal(await invoke(),false);reader.meet=null;a.equal(await invoke(),false);
  a.deepEqual(trace,[[method,token]]);return;
 }
 await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace,[]);
 reader.meetCall=call;appinfo.version='162.0';const ensure=reader.ensure;
 reader.ensure=async()=>{await ensure();appinfo.version='164.0';};
 await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace,['ensure']);
 appinfo.version='162.0';reader.ensure=ensure;
 a.equal(await invoke(),view);a.deepEqual(trace,['ensure','ensure',[method,...values]]);trace.length=0;
 const fail=()=>{throw Object.assign(Error(token),{name:token,code:token});};
 const safe=()=>a.rejects(invoke(),e=>e instanceof ExtensionError&&!(String(e)+JSON.stringify(e)).includes(token));
 reader.ensure=fail;await safe();reader.ensure=async()=>{};reader.meet[method]=fail;await safe();
 reader.meet[method]=()=>{throw Error(token);};await safe();
 reader.meet[method]=()=>{throw {code:'HTTP503'};};await a.rejects(invoke(),{code:'HTTP503'});
 a.equal(box.backoff>Date.now(),!confirm);a.deepEqual(trace,[]);
});
