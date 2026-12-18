'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {readFileSync}=require('node:fs'),vm=require('node:vm');
const source=readFileSync('xpi/api.js','utf8');
const functions=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(f=>f.namespace==='ewsReader').functions;
const check='personalScheduleCheck',stage='personalScheduleStage',discard='personalScheduleDiscard';
const args=['box','item+/=','Планы','Зал','2025-01-15T14:00:00Z','2025-01-15T15:00:00Z',
  'Eastern Standard Time','Итоги','','2025-07-15T09:15','2025-07-15T10:30','ab01'.repeat(16)];
const token='personal-edit:12345678-1234-4234-8123-123456789abc:1';
const pairStage='personalSchedulePairStage',pairDiscard='personalSchedulePairDiscard';
const pairConfirm='personalSchedulePairConfirm',pairReconcile='personalSchedulePairReconcile';
class ExtensionError extends Error{}
function setup(entry){
  const trace=[],appinfo={version:'162.0'},ctx={Services:{appinfo,vc:{compare:(v,b)=>parseInt(v)-parseInt(b)},console:{logStringMessage:s=>trace.push(s)}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
  vm.runInNewContext(source,ctx);
  const reader=new ctx.ewsReader(),api=reader.getAPI({}).ewsReader,box={},view={token};
  reader.bindings=new Map([['box',box]]);
  reader.ensure=async()=>{trace.push('ensure');};
  reader.meet={
    [stage]:(...v)=>{trace.push([stage,...v]);return view;},
    [discard]:(...v)=>{trace.push([discard,...v]);return true;},
    [pairDiscard]:(...v)=>{trace.push([pairDiscard,...v]);return true;},
    personalScheduleTake:()=>trace.push('Take'),personalScheduleConfirm:()=>trace.push('Confirm')
  };
  const invoke=(name,...v)=>entry==='getAPI'?api[name](...v):reader.meetCall(name,...v);
  return {reader,api,trace,appinfo,box,view,invoke};
}
test('Расписание: точный порядок методов и обязательные строки',()=>{
  const {api}=setup();
  const confirm='personalScheduleConfirm',reconcile='personalScheduleReconcile',order=[check,'personalSchedulePairCheck',pairStage,pairConfirm,pairDiscard,pairReconcile,stage,confirm,discard,reconcile];
  a.equal('personalScheduleTake' in api,false);
  for(const keys of [Object.keys(api),functions.map(f=>f.name)]){
    a.deepEqual(keys.filter(k=>k.startsWith('personalSchedule')),order);
    a.deepEqual(keys.slice(keys.indexOf(check),keys.indexOf(check)+order.length),order);
  }
  const fields='key id expectedSubject expectedLocation expectedStart expectedEnd zoneId newSubject newLocation newStart newEnd revision'.split(' ');
  for(const [name,names] of [[check,fields],['personalSchedulePairCheck',fields],[pairStage,fields],[pairConfirm,['token']],[pairDiscard,['token']],[pairReconcile,['key','id']],[stage,fields],[confirm,['token']],[discard,['token']],[reconcile,['key','id']]]){
    a.equal(api[name].length,names.length);
    a.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,parameters:names.map(name=>({name,type:'string'}))});
  }
});
for(const entry of ['getAPI','meetCall']){
  test(`${entry}: Stage проверяет данные до ensure и запрет редактирования по обе стороны ensure`,async()=>{
    const {reader,invoke,trace,appinfo,view,box}=setup(entry),call=reader.meetCall,ensure=reader.ensure;
    if(entry==='getAPI')reader.meetCall=async()=>{trace.push('обход');};
    const invalid=[args.slice(0,-1),[...args,undefined],args.with(0,''),args.with(1,'а б'),args.with(2,' а'),
      args.with(3,'а\u202e'),args.with(7,args[2]),args.with(8,args[3]),args.with(11,'A'.repeat(64)),
      args.with(4,args[5]),args.with(5,'2025-01-15T15:00'),args.with(6,'UTC '),
      args.with(9,'2025-02-29T09:15'),args.with(10,args[9]),args.with(10,'2025-07-15T10:30Z')];
    for(const [i,v] of args.entries())for(const x of [undefined,null,0,[],new String(v)])invalid.push(args.with(i,x));
    for(const v of invalid)await a.rejects(invoke(stage,...v),ExtensionError);
    appinfo.version='163.0';await a.rejects(invoke(stage,...args),{code:'BETA_READONLY'});
    a.deepEqual(trace,[]);
    reader.meetCall=call;appinfo.version='162.0';
    reader.ensure=async()=>{await ensure();appinfo.version='164.0';};
    await a.rejects(invoke(stage,...args),{code:'BETA_READONLY'});a.deepEqual(trace.splice(0),['ensure']);
    reader.ensure=ensure;appinfo.version='162.0';
    a.equal(await invoke(stage,...args),view);a.deepEqual(trace,['ensure',[stage,...args]]);a.deepEqual(box,{});
  });
  test(`${entry}: Stage скрывает исходные ошибки и учитывает backoff чтения`,async()=>{
    const {reader,invoke,trace,box}=setup(entry);
    const marker='RawSyntheticError',fail=()=>{throw Object.assign(Error(token),{name:marker,code:marker});};
    const safe=code=>a.rejects(invoke(stage,...args),e=>e instanceof ExtensionError&&e.code===code&&
      ![token,marker].some(s=>(String(e)+JSON.stringify(e)).includes(s)));
    reader.ensure=fail;await safe();reader.ensure=async()=>{};reader.meet[stage]=fail;await safe();
    reader.meet[stage]=()=>{throw Error(token);};await safe();a.deepEqual(box,{});
    for(const code of ['HTTP429','HTTP503','ErrorServerBusy']){
      box.backoff=0;reader.meet[stage]=()=>{throw Object.assign(Error(token),{code});};
      await safe(code==='ErrorServerBusy'?undefined:code);a.ok(box.backoff>Date.now());
    }
    a.deepEqual(trace,[]);
  });
  for(const method of [discard,pairDiscard])test(`${entry}: ${method} локален даже при запрете редактирования и возвращает строго boolean`,async()=>{
    const {reader,invoke,trace,appinfo,box}=setup(entry);
    reader.ensure=async()=>{trace.push('ensure');throw Error('offline');};
    if(entry==='getAPI')reader.meetCall=async()=>{trace.push('обход');};
    for(const version of ['162.0','163.0']){
      appinfo.version=version;
      for(const v of [[],[null],[new String(token)],['personal-edit:x:1'],[token.slice(0,-1)+'0'],[token+'\n'],[token,undefined]])
        a.equal(await invoke(method,...v),false);
      a.deepEqual(trace,[]);
      a.equal(await invoke(method,token),true);a.deepEqual(trace.splice(0),[[method,token]]);
    }
    for(const result of [false,1,'true',{},null,undefined]){
      reader.meet[method]=async()=>result;a.equal(await invoke(method,token),false);
    }
    reader.meet[method]=async()=>{throw Error(token);};a.equal(await invoke(method,token),false);
    reader.meet=null;a.equal(await invoke(method,token),false);a.deepEqual(trace,[]);a.deepEqual(box,{});
  });
}
