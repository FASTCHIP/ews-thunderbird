'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const read=file=>fs.readFileSync('xpi/'+file,'utf8');
const source=read('api.js'),controller=read('meeting-controller.js');
const {functions}=JSON.parse(read('schema.json')).find(s=>s.namespace==='ewsReader');
const name='personalDeleteConfirm',uuid='12345678-1234-4123-8123-123456789abc',token=`personal-edit:${uuid}:1`;
class ExtensionError extends Error{}
function setup(){
  const trace=[],appinfo={version:'162.0'};
  const env={ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
    Services:{appinfo,vc:{compare:(a,b)=>parseInt(a)-parseInt(b)},console:{logStringMessage:s=>trace.push(s)}}};
  vm.runInNewContext(source,env);
  const api=new env.ewsReader();
  api.ensure=async()=>{trace.push('ensure');};
  api.meet={[name](...args){trace.push(args);}};
  api.bindings={get:key=>trace.push(key)};
  return {api,reader:api.getAPI({}).ewsReader,trace,appinfo};
}
test('Только Confirm между Stage и Discard',()=>{
  const {reader}=setup();
  const names=['personalDeleteCheck','personalDeleteStage',name,'personalDeleteDiscard','personalDeletePending','personalDeleteReconcile'];
  for(const list of [functions.map(f=>f.name),Object.keys(reader)]){
    assert.deepEqual(list.filter(n=>n.startsWith('personalDelete')),names);
    const i=list.indexOf(names[0]);assert.deepEqual(list.slice(i,i+names.length),names);
  }
  assert.equal(reader[name].length,1);
  assert.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,parameters:[{name:'token',type:'string'}]});
});
for(const direct of [false,true])test(`${direct?'meetCall':'getAPI'}: один строгий токен, запрет до и после ensure`,async()=>{
  const {api,reader,trace,appinfo}=setup(),call=api.meetCall.bind(api);
  const invoke=(...args)=>direct?call(name,...args):reader[name](...args);
  if(!direct)api.meetCall=async()=>trace.push('meetCall');
  for(const args of [[],[undefined],[null],[Object(token)],[uuid],[token+'\n'],[token+' '.repeat(130)],
    [`personal-edit:${uuid}:01`],[`personal-edit:${uuid}:0`],[token+'1'.repeat(128)],[token,undefined],[token,token]])
    await assert.rejects(invoke(...args),ExtensionError);
  for(const version of ['163.0','164.0']){
    appinfo.version=version;await assert.rejects(invoke(token),{code:'BETA_READONLY'});
  }
  assert.deepEqual(trace,[]);
  api.meetCall=call;appinfo.version='162.0';api.ensure=async()=>{trace.push('ensure');appinfo.version='163.0';};
  await assert.rejects(invoke(token),{code:'BETA_READONLY'});assert.deepEqual(trace,['ensure']);
});
test('Ошибки ensure и обработчика: без исходных данных, логов и поиска токена для backoff',async()=>{
  for(const init of [false,true])for(const code of [undefined,token,'PrivateCode','__proto__','HTTP429','HTTP503','ErrorServerBusy','Stale']){
    const {api,reader,trace}=setup();
    const fail=async()=>{throw Object.assign(Error('raw:'+token),{name:token,code});};
    if(init)api.ensure=fail;else api.meet[name]=fail;
    await assert.rejects(reader[name](token),e=>{
      assert.ok(e instanceof ExtensionError);
      assert.doesNotMatch(String(e)+JSON.stringify(e),/raw:|personal-edit|PrivateCode|__proto__/);
      if(init||!['HTTP429','HTTP503','ErrorServerBusy','Stale'].includes(code))assert.equal(e.code,undefined);
      else if(code!=='ErrorServerBusy')assert.equal(e.code,code);
      return true;
    });
    assert.deepEqual(trace,init?[]:['ensure']);
  }
});
test('Через getAPI и настоящий контроллер: чужая правка, отзыв, подтверждение и повтор',async()=>{
  const {api,reader}=setup(),ops=[],owner='me@example.invalid',subject='Планы';
  const start='2030-01-02T10:00:00Z',end='2030-01-02T11:00:00Z';
  const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
  const item={id:'i',ck:'v',subject,folder:'f',organizer:owner,start,end,allDay:false,location:'Зал'};
  const b={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},
    rows:[{id:'i',ck:'v',title:subject,itemType:'Single',cancelled:false,guests:[],dateOnly:false,a:start,b:end}]};
  const wire={folderRequest:()=>'',parseFolder:()=>'f',personalReadRequest:()=>'',personalRead:()=>item,
    personalModifyFolderRequest:()=>'',personalModifyRequest:()=>'',personalModifyFolder:()=>'f',personalModifyRead:()=>item,
    personalDeleteFolder:()=>'f',personalDeleteRead:()=>item,personalDeleteRequest:()=>'',personalDeleteAck:()=>true};
  class Fault extends Error{constructor(code){super(code);this.code=code;}}
  const C=vm.runInNewContext(controller+'\nMeetingController',{MeetingWire:wire,Ews:{Fault,mail:x=>x,wrap:x=>x},writeRestricted:()=>false});
  api.meet=new C({hash,uuid:()=>uuid,binding:key=>key==='k'?b:null,ownerStillMatches:()=>true,offline:()=>false,
    parser:()=>({}),credentials:async()=>({}),call:async(box,auth,op)=>ops.push(op),readJournal:async()=>({}),saveJournal:async()=>ops.push('save')});
  const {revision}=await reader.personalInspect('k','i');
  const other=await reader.personalSubjectStage('k','i',subject,'Итоги',revision);
  const stage=()=>reader.personalDeleteStage('k','i',revision),revoked=await stage(),live=await stage();
  assert.equal(await reader.personalDeleteDiscard(revoked.token),true);
  ops.length=0;
  for(const p of [other,revoked])await assert.rejects(reader[name](p.token),{code:'PreviewExpired'});
  assert.deepEqual(ops,[]);
  assert.deepEqual({...await reader[name](live.token)},{owner,state:'acknowledged',verified:false});
  await assert.rejects(reader[name](live.token),{code:'PreviewExpired'});
  assert.deepEqual(ops,['GetFolder','GetFolder','GetItem','save','DeleteItem']);
});
