'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync('xpi/meeting-controller.js','utf8');
const owner='me@example.invalid',subject='Планы';
const order=['auth','folder:','GetFolder:primary','parse:primary',`folder:${owner}`,'GetFolder:selected','parse:selected','item:i','GetItem:item','parse:item'];
class Fault extends Error{constructor(code){super(code);this.code=code;}}
async function setup(t,allDay=false){
  const row={id:'i',ck:'v',title:'Кэш',itemType:'Single',cancelled:false,guests:[],dateOnly:allDay,startTz:'UTC',
    a:allDay?'2030-01-02':'2030-01-02T10:00:00Z',b:allDay?'2030-01-03':'2030-01-02T11:00:00Z'};
  const s={b:{key:'k',gen:1,email:owner,ready:true,c:{getProperty:()=>false},rows:[row]},row,restricted:false,
    primary:'f',selected:'f',item:{id:'i',ck:'v',subject,folder:'f',organizer:owner,start:row.a,end:row.b,allDay,location:'Зал'}};
  const log=[],parser={},auth={},effects=[];
  function step(label){log.push(label);if(s.stop===label)throw new Fault('Denied');if(s.at===label)s.change();}
  const W={folderRequest:()=>'',parseFolder:()=>'f',personalReadRequest:()=>'',personalRead:()=>s.item};
  const host={binding:key=>key==='k'?s.b:null,ownerStillMatches:()=>true,offline:()=>false,parser:()=>parser,
    hash:v=>crypto.createHash('sha256').update(v).digest('hex'),
    async credentials(b){a.equal(b,s.b);await Promise.resolve();step('auth');return auth;},
    async call(b,token,op,body){a.equal(b,s.b);a.equal(token,auth);await Promise.resolve();step(`${op}:${body}`);return body;}};
  const C=vm.runInNewContext(source+'\nMeetingController',{MeetingWire:W,Ews:{Fault,mail:x=>x},writeRestricted:()=>s.restricted});
  const ctl=new C(host),{revision}=await ctl.personalInspect('k','i');log.length=0;
  ctl.W={
    personalModifyFolderRequest(email){step(`folder:${email}`);return email===''?'primary':'selected';},
    personalDeleteFolder(p,xml){a.equal(arguments.length,2);a.equal(p,parser);step(`parse:${xml}`);return s[xml];},
    personalModifyRequest(id){step(`item:${id}`);return 'item';},
    personalDeleteRead(p,xml){a.equal(arguments.length,2);a.equal(p,parser);step(`parse:${xml}`);return s.item;}
  };
  for(const name of ['uuid','readJournal','saveJournal','refresh'])host[name]=()=>{effects.push(name);a.fail(name);};
  t.after(()=>{
    a.deepEqual(effects,[]);a.equal(ctl.personalBindingSeq,1);a.equal(ctl.personalEditSeq,0n);
    for(const map of [ctl.previews,ctl.personalEdits,ctl.activePersonalEdits,ctl.locks,ctl.journalQueues])a.equal(map.size,0);
  });
  s.run=()=>ctl.personalDeleteCheck('k','i',revision);
  s.reject=async(code,n=order.length)=>{await a.rejects(s.run(),{code});a.deepEqual(log,order.slice(0,n));};
  return Object.assign(s,{log,ctl,revision});
}
test('Только три чтения заново и пять полей, включая явный allDay',async t=>{
  for(const allDay of [false,true]){
    const s=await setup(t,allDay),snapshot=structuredClone([s.row,s.item]);
    for(let i=0;i<2;i++){
      a.deepEqual(structuredClone(await s.run()),{owner,subject,start:s.row.a,end:s.row.b,allDay});
      a.deepEqual(s.log.splice(0),order);a.deepEqual([s.row,s.item],snapshot);
    }
  }
});
test('Ровно три строки, корректная ревизия и одиночное личное событие до сети',async t=>{
  const s=await setup(t),r=s.revision;
  for(const args of [['k','i'],['k','i',r,undefined],[{},'i',r],['k',1,r],['k','i',[r]],['k','i','bad']])
    await a.rejects(s.ctl.personalDeleteCheck(...args),{code:'InvalidDraft'});
  s.row.itemType='Occurrence';await s.reject('RequestMissing',0);
});
test('Отказ на любом шаге немедленно останавливает проверку',async t=>{
  for(const [i,label] of order.entries()){
    const s=await setup(t);s.stop=label;await s.reject('Denied',i+1);
  }
});
test('TB163+ до чтений; запрет, замена привязки и смена версии после каждого ожидания',async t=>{
  const blocked=await setup(t);blocked.restricted=true;await blocked.reject('BETA_READONLY',0);
  for(const i of [0,2,5,8])for(const [code,change] of [['BETA_READONLY',s=>s.restricted=true],
    ['PreviewExpired',s=>s.b={...s.b}],['Stale',s=>s.row.ck='v2']]){
    const s=await setup(t);s.at=order[i];s.change=()=>change(s);await s.reject(code,i+1);
  }
});
test('Сверяются обе папки, родитель, владелец, Id, версия и обе границы',async t=>{
  const other=await setup(t);other.selected='g';await other.reject('WrongPrincipal',7);
  for(const [patch,code] of [[{folder:'g'},'WrongFolder'],[{organizer:''},'WrongPrincipal'],
    [{organizer:'other@example.invalid'},'WrongPrincipal'],[{id:'j'},'InvalidResponse'],
    [{ck:'v2'},'Stale'],[{start:'2030-01-02T10:01:00Z'},'Stale'],[{end:'2030-01-02T11:01:00Z'},'Stale'],[{allDay:true},'Stale']]){
    const s=await setup(t);Object.assign(s.item,patch);await s.reject(code);
  }
});
test('Старая ревизия не подтверждает согласованную замену данных или привязки',async t=>{
  for(const change of [s=>s.row.ck=s.item.ck='v2',s=>s.primary=s.selected=s.item.folder='g',
    s=>s.item.subject='Другое',s=>s.b.gen++,s=>s.b={...s.b}]){
    const s=await setup(t);change(s);await s.reject('Stale');
  }
});
