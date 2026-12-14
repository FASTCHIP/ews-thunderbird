'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const now=1919149200000;
class Fault extends Error{constructor(code){super(code);this.code=code;}}

function boot(crypto){
  const ctx=createContext({Ews:{Fault},MeetingWire:{folderRequest:()=>''},
    Date:class extends Date{static now(){return now;}}});
  if(crypto)ctx.crypto=crypto;
  // Одинаковый Math.random в независимых контекстах делает старую коллизию воспроизводимой.
  runInContext('Math.random=()=>0.5;',ctx);
  for(const [source,options] of sources)runInContext(source,ctx,options);
  return ctx.OccurrenceController;
}

function fakeCrypto(byte,sizes=[]){
  return {getRandomValues(bytes){
    sizes.push(bytes.byteLength);
    bytes.fill(byte);
    return bytes;
  }};
}

const noTokens={uuid:()=>assert.fail('Сеанс не должен расходовать токены предпросмотра')};

// Мутации для отдельной копии occurrence-controller.js:
// 1. Вернуть прежний Math.random().toString(36).slice(2,10) без модульной соли:
//    notEqual(first.session,restarted.session) упадёт при заново начатом счётчике.
// 2. Игнорировать host.session(): equal(ctl.session,'host-session') упадёт.
test('при одинаковом времени экземпляры и независимые загрузки различаются',()=>{
  const sizes=[],Controller=boot(fakeCrypto(17,sizes));
  const first=new Controller(noTokens),second=new Controller(noTokens);
  const Restarted=boot(fakeCrypto(34)),restarted=new Restarted(noTokens);
  assert.equal(first.startedAt,now);
  assert.equal(second.startedAt,now);
  assert.equal(restarted.startedAt,now);
  assert.notEqual(first.session,second.session);
  assert.notEqual(first.session,restarted.session);
  assert.equal(sizes.length,1,'соль берётся один раз на загрузку');
  assert.ok(sizes[0]>=16,'для соли запрошено не менее 16 байт');
});

test('host.session имеет приоритет над автоматически созданным сеансом',()=>{
  const Controller=boot(fakeCrypto(17));
  const ctl=new Controller({...noTokens,session:()=>'host-session'});
  assert.equal(ctl.session,'host-session');
});

test('без crypto запасная соль не короче 16 символов, а сеансы различаются',()=>{
  const Controller=boot();
  const first=new Controller(noTokens),second=new Controller(noTokens);
  for(const ctl of [first,second]){
    assert.equal(typeof ctl.session,'string');
    assert.ok(ctl.session.split('.')[1]?.length>=16);
  }
  assert.notEqual(first.session,second.session);
});

test('чужой pending блокируется до SOAP, свой доходит до чтения',async()=>{
  const Previous=boot(fakeCrypto(17)),Current=boot(fakeCrypto(34));
  const b={key:'a',hash:'a',ready:true,c:{getProperty:()=>false}};
  const calls=[],stop=new Error('Дошли до первого чтения SOAP');
  let entries={};
  const ctl=new Current({...noTokens,binding:key=>key===b.key?b:null,
    offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>null,
    hash:value=>value,readJournal:async()=>structuredClone(entries),
    saveJournal:async(_box,value)=>{entries=structuredClone(value);},
    async call(_box,_auth,op){calls.push(op);throw stop;}});
  // Как в occ-alias-queue: команда и alias совпадают во всём, кроме признака сеанса.
  const p={key:b.key,binding:b,kind:'occurrence',id:'master',ck:'mk',index:1,folder:'calendar',
    occId:'occ',occCk:'ok',recurrenceId:'2030-10-25T09:00:00.000Z',audience:'SendToNone',
    change:{start:'2030-10-25T10:00:00.000Z',end:'2030-10-25T10:30:00.000Z'}};
  const alias=ctl.guard(b,p.id,p.index),sig=ctl.sig(b,p.id,p.ck,p.index,p.change,p.audience);
  const pending={state:'pending',sig,occId:p.occId,occCk:p.occCk,
    recurrenceId:p.recurrenceId,folder:p.folder,session:new Previous(noTokens).session};
  await ctl.h.saveJournal(b,{[alias]:pending});
  await assert.rejects(ctl.occSubmit(p),{code:'OccurrenceUncertain'});
  assert.deepEqual(calls,[]);
  await ctl.h.saveJournal(b,{[alias]:{...pending,session:ctl.session}});
  await assert.rejects(ctl.occSubmit(p),error=>error===stop);
  assert.deepEqual(calls,['GetFolder']);
});
