'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const source=['core','meeting-wire','meeting-controller','api'].map(n=>readFileSync(`xpi/${n}.js`,'utf8')).join('\n;\n');
const {functions}=JSON.parse(readFileSync('xpi/schema.json','utf8')).find(s=>s.namespace==='ewsReader');
const pending='personalDeletePending',reconcile='personalDeleteReconcile',key='box-private',id='item-private+/=';
const hash=s=>createHash('sha256').update(s).digest('hex');
class ExtensionError extends Error{}
function setup(){
  const trace=[],appinfo={version:'162.0'};
  const env={URL,ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
    Services:{appinfo,vc:{compare:(a,b)=>parseInt(a)-parseInt(b)},console:{logStringMessage:s=>trace.push(['log',s])}}};
  vm.runInNewContext(source,env);
  const api=new env.ewsReader(),box={key,email:'private@example.invalid',hash:hash(key),gen:1,ready:true,c:{getProperty:()=>false}};
  const s={api,trace,appinfo,box,reader:api.getAPI({}).ewsReader};
  api.ensure=async()=>{trace.push('ensure');};
  api.meet=new env.MeetingController({hash,binding:k=>k===key?s.box:null,offline:()=>false,ownerStillMatches:()=>true,
    readJournal:async b=>{
      trace.push(['journal',b.key]);
      if(s.swap)s.box={...box,hash:hash('other')};
      const alias=hash(JSON.stringify(['personal-edit-lock-v1',s.foreign?hash('other'):box.hash,id]));
      return Object.freeze({[alias]:Object.freeze({state:'pending',at:1,personalOp:'delete',item:id,ck:'private',target:hash('MoveToDeletedItems')})});
    },
    credentials:async()=>{trace.push('credentials');throw Object.assign(Error(id),{name:key,code:s.code});},
    writeJournal:()=>trace.push('write'),call:()=>trace.push('call')});
  return s;
}
function safe(e){
  assert.ok(e instanceof ExtensionError);
  assert.doesNotMatch(String(e)+e.code+JSON.stringify(e),/private/i);
  return true;
}
test('После отзыва доступны только список и сверка удаления',()=>{
  const {reader}=setup(),names=['personalDeleteDiscard',pending,reconcile];
  for(const list of [Object.keys(reader),functions.map(f=>f.name)]){
    const i=list.indexOf(names[0]);
    assert.deepEqual(list.slice(i,i+3),names);
    assert.deepEqual(list.filter(n=>n.startsWith('personalDelete')),['personalDeleteCheck','personalDeleteStage','personalDeleteConfirm',...names]);
  }
  for(const [name,keys] of [[pending,['key']],[reconcile,['key','id']]]){
    assert.equal(reader[name].length,keys.length);
    assert.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,parameters:keys.map(name=>({name,type:'string'}))});
  }
});
for(const [name,args] of [[pending,[key]],[reconcile,[key,id]]]){
  for(const direct of [false,true])test(`${name}: ${direct?'meetCall':'getAPI'} проверяет вход и версию`,async()=>{
    const {api,reader,trace,appinfo}=setup(),call=api.meetCall.bind(api);
    const invoke=(...a)=>direct?call(name,...a):reader[name](...a);
    if(!direct)api.meetCall=async()=>trace.push('meetCall');
    const bad=[[],args.slice(0,-1),[...args,undefined],[...args,'extra']];
    for(const [i,v] of args.entries())for(const x of ['',null,undefined,1,Object(v),'a b','a\n','a\x7f','a\u202e','a\ud800','a'.repeat(4097)])bad.push(args.with(i,x));
    for(const a of bad)await assert.rejects(invoke(...a),safe);
    for(const version of ['163.0','170.0']){
      appinfo.version=version;await assert.rejects(invoke(...args),{code:'BETA_READONLY'});
    }
    assert.deepEqual(trace,[]);
    api.meetCall=call;appinfo.version='162.0';api.ensure=async()=>{trace.push('ensure');appinfo.version='163.0';};
    await assert.rejects(invoke(...args),{code:'BETA_READONLY'});
    assert.deepEqual(trace,['ensure']);
  });
  test(`${name}: ошибка ensure не раскрывает данные`,async()=>{
    const {api,reader,trace}=setup();
    api.ensure=async()=>{trace.push('ensure');throw Object.assign(Error(id),{name:key,code:'PrivateCode'});};
    await assert.rejects(reader[name](...args),safe);assert.deepEqual(trace,['ensure']);
  });
}
test('Сверка сохраняет ограничение частоты при HTTP503 без логирования',async()=>{
  const s=setup();s.code='HTTP503';s.api.bindings=new Map([[key,s.box]]);
  const before=Date.now();await assert.rejects(s.reader[reconcile](key,id),safe);
  assert.ok(s.box.backoff>=before+15000);assert.deepEqual(s.trace,['ensure',['journal',key],'credentials']);
});

test('Pending передаёт результат без изменения через meetCall',async()=>{
  const {api,reader,trace}=setup(),call=api.meetCall.bind(api),result=[{id}];
  api.meetCall=(...a)=>{trace.push(['meetCall',...a]);return call(...a);};
  api.meet[pending]=(...a)=>{trace.push([pending,...a]);return result;};
  assert.equal(await reader[pending](key),result);
  assert.deepEqual(trace,[['meetCall',pending,key],'ensure',[pending,key]]);
});
test('Reconcile: подмена ящика и чужой alias останавливают контроллер до credentials',async()=>{
  for(const scenario of [{swap:true},{foreign:true},{},{code:'PrivateCode'}]){
    const {api,reader,trace}=Object.assign(setup(),scenario),call=api.meetCall.bind(api);
    api.meetCall=(...a)=>{trace.push(['meetCall',...a]);return call(...a);};
    await assert.rejects(reader[reconcile](key,id),safe);
    const expected=[['meetCall',reconcile,key,id],'ensure',['journal',key]];
    if(!scenario.swap&&!scenario.foreign)expected.push('credentials');
    assert.deepEqual(trace,expected);
  }
});
