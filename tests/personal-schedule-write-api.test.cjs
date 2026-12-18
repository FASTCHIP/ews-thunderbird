'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {readFileSync}=require('node:fs'),vm=require('node:vm');
const source=readFileSync('xpi/api.js','utf8');
const confirm='personalScheduleConfirm',reconcile='personalScheduleReconcile';
const pairConfirm='personalSchedulePairConfirm',pairReconcile='personalSchedulePairReconcile';
const token='personal-edit:12345678-1234-4234-8123-123456789abc:1',key='box',id='item+/=';
class ExtensionError extends Error{}
function setup(entry){
  const trace=[],appinfo={version:'162.0'},ctx={Services:{appinfo,vc:{compare:(v,b)=>parseInt(v)-parseInt(b)},console:{logStringMessage:s=>trace.push(s)}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
  vm.runInNewContext(source,ctx);
  const reader=new ctx.ewsReader(),api=reader.getAPI({}).ewsReader,box={},view={ok:true};
  reader.bindings=new Map([[key,box],[token,box]]);
  reader.ensure=async()=>{trace.push('ensure');};
  reader.meet=new Proxy({},{get:(_,name)=>(...v)=>{trace.push([name,...v]);return view;}});
  const invoke=(name,...v)=>entry==='getAPI'?api[name](...v):reader.meetCall(name,...v);
  return {reader,api,trace,appinfo,box,view,invoke};
}
test('Расписание: Take недоступен, подмена имени не обходит диспетчер',async()=>{
  const {reader,api,trace}=setup('meetCall');
  a.equal('personalScheduleTake' in api,false);
  a.equal('personalSchedulePairTake' in api,false);
  for(const name of ['personalSchedulePairTake',new String(pairConfirm),[pairConfirm],pairConfirm+'Extra'])
    await a.rejects(reader.meetCall(name,token),ExtensionError);
  for(const name of [new String(pairReconcile),[pairReconcile],'personalSchedulePairReconcileExtra'])
    await a.rejects(reader.meetCall(name,key,id),ExtensionError);
  for(const name of ['personalScheduleTake',new String(confirm),[reconcile]])
    await a.rejects(reader.meetCall(name,token),ExtensionError);
  a.deepEqual(trace,[]);
});
test('PairConfirm передаёт диспетчеру только имя и токен один раз',async()=>{
  const {reader,api,trace,view}=setup('getAPI');
  reader.meetCall=(...v)=>{trace.push(v);return view;};
  a.equal(await api[pairConfirm](token),view);
  a.deepEqual(trace,[[pairConfirm,token]]);
});
for(const entry of ['getAPI','meetCall'])for(const [name,args] of [[confirm,[token]],[pairConfirm,[token]],[reconcile,[key,id]],[pairReconcile,[key,id]]]){
  const write=name===confirm||name===pairConfirm;
  test(`${entry}: ${name} проверяет аргументы и запрет до ensure и запрет после`,async()=>{
    const {reader,invoke,trace,appinfo,view}=setup(entry),call=reader.meetCall,ensure=reader.ensure;
    if(entry==='getAPI')reader.meetCall=async()=>{trace.push('обход');};
    const invalid=[[],args.slice(0,-1),[...args,undefined],[...args,'лишний']];
    for(const [i,v] of args.entries())for(const x of [undefined,null,0,[],new String(v),'','а б','а\u202e',v+'\n','x'.repeat(4097)])invalid.push(args.with(i,x));
    if(write)invalid.push(['personal-edit:x:1'],[token.slice(0,-1)+'0'],[token.split(':')[1]]);
    for(const v of invalid)await a.rejects(invoke(name,...v),ExtensionError);
    appinfo.version='163.0';await a.rejects(invoke(name,...args),{code:'BETA_READONLY'});
    if(write)await a.rejects(invoke(name,null),{code:'BETA_READONLY'});
    a.deepEqual(trace,[]);
    reader.meetCall=call;appinfo.version='162.0';
    reader.ensure=async()=>{await ensure();appinfo.version='164.0';};
    await a.rejects(invoke(name,...args),{code:'BETA_READONLY'});a.deepEqual(trace.splice(0),['ensure']);
    reader.ensure=ensure;appinfo.version='162.0';
    a.equal(await invoke(name,...args),view);a.deepEqual(trace,['ensure',[name,...args]]);
  });
  test(`${entry}: ${name} скрывает ошибки без лога, backoff только для чтения`,async()=>{
    const {reader,invoke,trace,box}=setup(entry),marker='RawSyntheticError';
    const fail=()=>{throw Object.assign(Error(token),{name:marker,code:marker});};
    const safe=code=>a.rejects(invoke(name,...args),e=>e instanceof ExtensionError&&e.code===code&&
      ![token,marker,id].some(s=>(String(e)+JSON.stringify(e)).includes(s)));
    reader.ensure=fail;await safe();reader.ensure=async()=>{};reader.meet={[name]:fail};await safe();
    reader.meet[name]=async()=>{throw Error(token);};await safe();a.deepEqual(box,{});
    for(const code of ['HTTP429','HTTP503','ErrorServerBusy']){
      box.backoff=0;reader.meet[name]=()=>{throw Object.assign(Error(token),{code});};
      await safe(code==='ErrorServerBusy'?undefined:code);
      if(write)a.equal(box.backoff,0);else a.ok(box.backoff>Date.now());
    }
    a.deepEqual(trace,[]);
  });
}
