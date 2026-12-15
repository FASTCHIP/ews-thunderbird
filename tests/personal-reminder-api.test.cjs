'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {readFileSync}=require('node:fs'),vm=require('node:vm');
const source=readFileSync('xpi/api.js','utf8');
const functions=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(f=>f.namespace==='ewsReader').functions;
const args=['box','item+/=','off','0','a'.repeat(64)],fields='key id expectedReminder newReminder revision';
const token='personal-edit:00112233-4455-4677-8899-aAbBcCdDeE01:1';
const contract=[['personalReminderCheck',fields,args],['personalReminderStage',fields,args],
 ['personalReminderConfirm','token',[token]],['personalReminderDiscard','token',[token]],['personalReminderReconcile','key id',args.slice(0,2)]];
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
test('Напоминание: порядок после personalBusyReconcile и обязательные строки в API и схеме',()=>{
 const {api}=setup(),names=contract.map(([name])=>name);
 for(const keys of [Object.keys(api),functions.map(f=>f.name)]){
  a.deepEqual(keys.filter(k=>k.startsWith('personalReminder')),names);
  const start=keys.indexOf('personalBusyReconcile')+1;a.ok(start>0);a.deepEqual(keys.slice(start,start+names.length),names);
 }
 for(const [name,params,values] of contract){
  a.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,
   parameters:params.split(' ').map(name=>({name,type:'string'}))});
  a.equal(api[name].length,values.length);
 }
});
for(const entry of ['getAPI','meetCall'])for(const [method,params,values] of contract)test(`${entry}: ${method}`,async()=>{
 const {trace,appinfo,reader,api,box,view}=setup(),call=reader.meetCall;
 const invoke=(v=values)=>entry==='getAPI'?api[method](...v):reader.meetCall(method,...v);
 const discard=method==='personalReminderDiscard',confirm=method==='personalReminderConfirm';
 reader.meet[method]=(...v)=>{trace.push(v);return discard?true:view;};
 if(entry==='getAPI')reader.meetCall=async()=>{trace.push('обход');};
 const invalid=[values.slice(0,-1),[...values,undefined]];
 for(const [i,v] of values.entries())for(const x of ['',null,0,v+'\n'])invalid.push(values.with(i,x));
 if(params==='token')invalid.push(['wrong'],[token.slice(0,-1)+'0']);
 else for(const i of [0,1])for(const x of ['box id','x\u202e','x'.repeat(4097)])invalid.push(values.with(i,x));
 if(params===fields){
  invalid.push(args.with(2,'0'),args.with(3,'off'),args.with(4,'A'.repeat(64)),args.with(4,'a'.repeat(63)));
  for(const i of [2,3])for(const x of ['OFF','00','01','-1','+1','1.0','1e2',' 1','1 ','20101','99999','100000',1,['1']])invalid.push(args.with(i,x));
 }
 for(const v of invalid){
  if(discard)a.equal(await invoke(v),false);
  else await a.rejects(invoke(v),e=>e instanceof ExtensionError&&!String(e).includes(token));
 }
 a.deepEqual(trace,[]);
 if(discard){
  appinfo.version='163.0';a.equal(await invoke(),true);
  reader.meet[method]=async()=>{throw Error(token);};a.equal(await invoke(),false);
  reader.meet[method]=()=>1;a.equal(await invoke(),false);reader.meet=null;a.equal(await invoke(),false);
  a.deepEqual(trace,[[token]]);return;
 }
 appinfo.version='163.0';await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace,[]);
 reader.meetCall=call;appinfo.version='162.0';const ensure=reader.ensure;
 reader.ensure=async()=>{await ensure();appinfo.version='164.0';};
 await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace,['ensure']);trace.length=0;
 reader.ensure=ensure;appinfo.version='162.0';
 const valid=params===fields?[['off','0'],['0','off'],['0','20100'],['20100','off'],['15','20099']].map(([before,after])=>args.with(2,before).with(3,after)):[values];
 for(const v of valid){
  a.equal(await invoke(v),view);a.deepEqual(trace,['ensure',v]);trace.length=0;
 }
 const marker=confirm?token:args[1],fail=()=>{throw Object.assign(Error(marker),{name:marker,code:marker});};
 const safe=()=>a.rejects(invoke(),e=>e instanceof ExtensionError&&!(String(e)+JSON.stringify(e)).includes(marker));
 reader.ensure=fail;await safe();reader.ensure=async()=>{};reader.meet[method]=fail;await safe();
 reader.meet[method]=()=>{throw Error(marker);};await safe();
 for(const code of ['HTTP429','HTTP503','ErrorServerBusy']){
  box.backoff=0;reader.meet[method]=()=>{throw {code};};await a.rejects(invoke(),ExtensionError);
  if(confirm)a.equal(box.backoff,0);else a.ok(box.backoff>Date.now());
 }
 a.deepEqual(trace,[]);
});
