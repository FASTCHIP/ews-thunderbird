'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs');
const source=readFileSync('xpi/api.js','utf8'),name='personalItemPending';
class ExtensionError extends Error{}
function setup(){
  const log=[],appinfo={version:'162.0'},Services={appinfo,vc:{compare:(x,y)=>parseInt(x)-parseInt(y)},console:{logStringMessage:x=>log.push(x)}};
  const env={Services,ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
  vm.runInNewContext(source,env);
  const api=new env.ewsReader(),s={api,appinfo,log,field:null};
  api.ensure=async()=>{log.push('ensure');s.ensure?.();};
  api.meet={[name]:async(...args)=>{log.push(['read',...args]);s.read?.();return {owner:'b@example.invalid',id:args[1],field:s.field};}};
  s.reader=api.getAPI({}).ewsReader;s.direct=api.meetCall.bind(api,name);return s;
}
test('Сразу после personalEditPending: один маршрут с обязательными строками key и id',()=>{
  const {functions}=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(s=>s.namespace==='ewsReader');
  const {reader}=setup();
  for(const list of [functions.map(f=>f.name),Object.keys(reader)]){
    const i=list.indexOf('personalEditPending');a.ok(i>=0);a.equal(list[i+1],name);a.equal(list.filter(x=>x===name).length,1);
  }
  a.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,parameters:[{name:'key',type:'string'},{name:'id',type:'string'}]});
  a.equal(reader[name].length,2);
});
for(const entry of ['getAPI','meetCall']){
  const call=s=>entry==='getAPI'?s.reader[name]:s.direct;
  test(`${entry}: арность, оба идентификатора и TB163+ до передачи управления`,async()=>{
    const s=setup(),run=call(s);s.api.meetCall=()=>s.log.push('dispatch');
    const bad=[[],['b'],['b','id',undefined],['b','id','extra']];
    for(const v of [undefined,null,1,false,{},['id'],'','a b','a\x00','a\x7f','a\x90','a\u202e','\ud800','\uffff','x'.repeat(4097)])bad.push([v,'id'],['b',v]);
    for(const args of bad)await a.rejects(run(...args),e=>e instanceof ExtensionError&&!e.code&&!/удалени/i.test(e.message));
    for(const version of ['163.0','164.0']){
      s.appinfo.version=version;await a.rejects(run('b','id'),e=>e instanceof ExtensionError&&e.code==='BETA_READONLY');
    }
    a.deepEqual(s.log,[]);
  });
  test(`${entry}: один вызов контроллера после ensure, без второго снимка`,async()=>{
    for(const field of [null,'subject','schedulePair']){
      const s=setup(),key='k'.repeat(4096),id='i'.repeat(4096);s.field=field;
      a.deepEqual(await call(s)(key,id),{owner:'b@example.invalid',id,field});
      a.deepEqual(s.log,['ensure',['read',key,id]]);
    }
  });
  test(`${entry}: смена версии при ensure блокирует чтение`,async()=>{
    const s=setup();s.ensure=()=>s.appinfo.version='163.0';
    await a.rejects(call(s)('b','id'),e=>e instanceof ExtensionError&&e.code==='BETA_READONLY');a.deepEqual(s.log,['ensure']);
  });
  test(`${entry}: ошибки подготовки и чтения без внутренних данных и журнала`,async()=>{
    for(const phase of ['ensure','read'])for(const code of [undefined,'PrivateCode']){
      const s=setup();s[phase]=()=>{throw Object.assign(Error('PrivateMessage'),{name:'PrivateName',code});};
      await a.rejects(call(s)('b','id'),e=>e instanceof ExtensionError&&!e.code&&!String(e).includes('Private'));
      a.deepEqual(s.log,phase==='ensure'?['ensure']:['ensure',['read','b','id']]);
    }
  });
}
