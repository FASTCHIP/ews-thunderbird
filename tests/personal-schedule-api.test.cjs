'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {readFileSync}=require('node:fs'),vm=require('node:vm');
const source=readFileSync('xpi/api.js','utf8');
const functions=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(f=>f.namespace==='ewsReader').functions;
const name='personalScheduleCheck',args=['box','item+/=','Планы','Зал','2025-01-15T14:00:00Z','2025-01-15T15:00:00Z',
  'Eastern Standard Time','Итоги','','2025-07-15T09:15','2025-07-15T10:30','ab01'.repeat(16)];
class ExtensionError extends Error{}
const pair='personalSchedulePairCheck',pairStage='personalSchedulePairStage',pairDiscard='personalSchedulePairDiscard';
const pairConfirm='personalSchedulePairConfirm',pairReconcile='personalSchedulePairReconcile';
function setup(method=name){
  const trace=[],appinfo={version:'162.0'},ctx={Services:{appinfo,vc:{compare:(v,b)=>parseInt(v)-parseInt(b)},console:{logStringMessage:s=>trace.push(s)}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
  vm.runInNewContext(source,ctx);
  const reader=new ctx.ewsReader(),api=reader.getAPI({}).ewsReader,box={},view={ok:true};
  reader.bindings=new Map([['box',box]]);
  reader.ensure=async()=>{trace.push('ensure');};
  reader.meet={[method]:(...v)=>{trace.push(v);return view;}};
  return {reader,api,trace,appinfo,box,view};
}
test('После отзыва описания сверка и обзор расписания без записи, 12 обязательных строк',()=>{
  const {api}=setup();
  for(const keys of [Object.keys(api),functions.map(f=>f.name)]){
    a.deepEqual(keys.filter(k=>k.startsWith('personalSchedule')),[name,pair,pairStage,pairConfirm,pairDiscard,pairReconcile,'personalScheduleStage','personalScheduleConfirm','personalScheduleDiscard','personalScheduleReconcile']);
    a.equal(keys.indexOf(pair),keys.indexOf(name)+1);
    a.equal(keys.indexOf(pairStage),keys.indexOf(pair)+1);
    a.equal(keys.indexOf(pairConfirm),keys.indexOf(pairStage)+1);
    a.equal(keys.indexOf(pairDiscard),keys.indexOf(pairConfirm)+1);
    a.equal(keys.indexOf(pairReconcile),keys.indexOf(pairDiscard)+1);
    a.equal(keys.indexOf('personalScheduleStage'),keys.indexOf(pairReconcile)+1);
    a.ok(keys.indexOf('personalDescriptionDiscard')>=0);
    a.equal(keys.indexOf(name),keys.indexOf('personalDescriptionDiscard')+1);
  }
  a.equal(api[name].length,12);
  const fields='key id expectedSubject expectedLocation expectedStart expectedEnd zoneId newSubject newLocation newStart newEnd revision';
  a.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,parameters:fields.split(' ').map(name=>({name,type:'string'}))});
  a.equal(api[pair].length,12);
  a.deepEqual(functions.find(f=>f.name===pair),{...functions.find(f=>f.name===name),name:pair});
});
test('Другие методы пар и сверка с аргументами проверки отклоняются до ensure',async()=>{
  const {reader,trace}=setup();
  for(const suffix of ['StageExtra','Confirm','DiscardExtra','Take','Reconcile','CheckExtra'])
    await a.rejects(reader.meetCall('personalSchedulePair'+suffix,...args.with(7,args[2])),ExtensionError);
  a.deepEqual(trace,[]);
});
const both=args;
for(const [name,args] of [['personalScheduleCheck',both],[pair,both.with(7,both[2])],[pairStage,both.with(7,both[2])]])
for(const entry of ['getAPI','meetCall'])test(`${entry}: ${name} без записи`,async()=>{
  const {reader,api,trace,appinfo,box,view}=setup(name),call=reader.meetCall,ensure=reader.ensure;
  const invoke=(v=args)=>entry==='getAPI'?api[name](...v):reader.meetCall(name,...v);
  if(entry==='getAPI')reader.meetCall=async()=>{trace.push('обход');};
  const invalid=[args.slice(0,-1),[...args,undefined],[...args,''],args.with(7,args[2]).with(8,args[3]),
    args.with(4,'2025-01-15T15:00:00.000Z'),args.with(5,'2025-01-15T14:00:00.000Z'),
    args.with(4,args[5]).with(5,args[4]),args.with(10,args[9]),args.with(9,args[10]).with(10,args[9])];
  const bad=(indices,values)=>{for(const i of indices)for(const x of values)invalid.push(args.with(i,x));};
  const isPair=name===pair||name===pairStage;
  if(isPair){
    invalid.push(both);
    for(const x of [' а','а ','а\nб','а\u202e','а\ud800','а\uffff','x'.repeat(256),null,0])
      invalid.push(args.with(2,x).with(7,x),both.with(3,x).with(8,x));
    invalid.push(args.with(2,'').with(7,''));
    for(const i of [2,7])invalid.push(both.with(8,both[3]).with(i,''));
  }else invalid.push(args.with(7,args[2]),args.with(8,args[3]));
  for(const [i,v] of args.entries())bad([i],[undefined,null,0,[],new String(v)]);
  bad([0,1],['','а б','а\n','а\u202e','а\x85','x'.repeat(4097)]);
  bad([2,7],['']);bad([2,3,7,8],[' а','а ','а\nб','а\u202e','а\ud800','а\uffff','x'.repeat(256)]);
  bad([11],['','A'.repeat(64),'g'.repeat(64),'a'.repeat(63),'a'.repeat(65),args[11]+'\n']);
  bad([6],['',' UTC','UTC ','1UTC','UTC:00','UTC\n','UTC\u202e','a'.repeat(129)]);
  bad([4,5],['2025-02-29T14:00:00Z','2025-01-15T14:30','2025-01-15T24:00:00Z','2025-01-15T14:30:01Z',
    '2025-01-15T14:30:00.001Z','2025-01-15T14:30:00.00000000Z','2025-01-15T14:30:00+01:00']);
  bad([9,10],['2025-02-29T09:00','2025-07-15T09:60','2025-07-15T24:00','2025-07-15T10:00Z','2025-07-15T10:00:00','0999-01-01T10:00']);
  for(const v of invalid)await a.rejects(invoke(v),ExtensionError);
  a.deepEqual(trace,[]);
  appinfo.version='163.0';await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace,[]);
  reader.meetCall=call;appinfo.version='162.0';
  reader.ensure=async()=>{await ensure();appinfo.version='164.0';};
  await a.rejects(invoke(),{code:'BETA_READONLY'});a.deepEqual(trace.splice(0),['ensure']);
  reader.ensure=ensure;appinfo.version='162.0';
  for(const v of isPair?[args,both.with(3,''),args.with(3,'').with(8,'Зал')]:
    [args,args.with(3,'').with(8,'Зал').with(7,'я'.repeat(255)).with(6,'America/New_York')
    .with(4,'2025-01-15T14:00:00.0000000+00:00').with(5,'2025-01-15T15:00:00.000Z').with(9,'2024-02-29T09:00')]){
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
