'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync('xpi/meeting-controller.js','utf8');
const owner='me@example.invalid',before='Планы';
const order=['auth','folder:','GetFolder:primary','parse:primary',`folder:${owner}`,'GetFolder:selected','parse:selected','item:i','GetItem:item','parse:item'];
class Fault extends Error{constructor(code){super(code);this.code=code;}}
async function setup(t){
  const row={id:'i',ck:'v',title:'Кэш',itemType:'Single',cancelled:false,guests:[],dateOnly:false,a:'2030-01-02T10:00:00Z',b:'2030-01-02T11:00:00Z'};
  const s={b:{key:'k',gen:1,email:owner,ready:true,c:{getProperty:()=>false},rows:[row]},row,
    primary:'f',selected:'f',item:{id:'i',ck:'v',subject:before,folder:'f',organizer:owner,start:row.a,end:row.b,allDay:false}};
  const log=[],parser={},auth={};
  function step(label){log.push(label);if(s.stop===label)throw new Fault('Denied');if(s.at===label)s.change();}
  const W={folderRequest:()=>'',parseFolder:()=>'f',personalReadRequest:()=>'',personalRead:()=>s.item};
  const host={binding:key=>key==='k'?s.b:null,ownerStillMatches:()=>true,offline:()=>false,parser:()=>parser,
    hash:v=>crypto.createHash('sha256').update(v).digest('hex'),
    async credentials(b){a.equal(b,s.b);await Promise.resolve();step('auth');return auth;},
    async call(b,token,op,body){a.equal(b,s.b);a.equal(token,auth);await Promise.resolve();step(`${op}:${body}`);return body;}};
  const C=vm.runInNewContext(source+'\nMeetingController',{MeetingWire:W,Ews:{Fault,mail:x=>x}});
  const ctl=new C(host),{revision}=await ctl.personalInspect('k','i');log.length=0;
  ctl.W={
    personalModifyFolderRequest(email){step(`folder:${email}`);return email===''?'primary':'selected';},
    personalModifyFolder(p,xml){a.equal(p,parser);step(`parse:${xml}`);return s[xml];},
    personalModifyRequest(id){step(`item:${id}`);return 'item';},
    personalModifyRead(p,xml){a.equal(p,parser);step(`parse:${xml}`);return s.item;}
  };
  const effects=[];
  for(const name of ['uuid','readJournal','saveJournal','refresh'])host[name]=()=>{effects.push(name);a.fail(name);};
  t.after(()=>{
    a.deepEqual(effects,[]);a.equal(ctl.personalBindingSeq,1);
    for(const map of [ctl.previews,ctl.locks,ctl.journalQueues])a.equal(map.size,0);
  });
  s.run=(expected=before,next='  После  ',rev=revision)=>ctl.personalSubjectCheck('k','i',expected,next,rev);
  s.reject=async(code,n=order.length,...args)=>{await a.rejects(s.run(...args),{code});a.deepEqual(log,order.slice(0,n));};
  return Object.assign(s,{log,ctl});
}
test('Только строгие чтения в точном порядке, каждый раз заново, без записи',async t=>{
  const s=await setup(t),snapshot=structuredClone([s.row,s.item]);
  for(let i=0;i<2;i++){
    a.deepEqual(structuredClone(await s.run()),{owner,before,after:'После'});
    a.deepEqual(s.log.splice(0),order);a.deepEqual([s.row,s.item],snapshot);
  }
});
test('Отказ на любом шаге останавливает цепочку без обычного чтения',async t=>{
  for(const [i,label] of order.entries()){
    const s=await setup(t);s.stop=label;await s.reject('Denied',i+1);
  }
});
test('Смена привязки, поколения или локального ck во время каждого ожидания',async t=>{
  for(const i of [0,2,5,8])for(const field of ['binding','gen','ck']){
    const s=await setup(t);s.at=order[i];
    s.change=()=>{if(field==='binding')s.b={...s.b};else if(field==='gen')s.b.gen++;else s.row.ck='v2';};
    await s.reject(field==='ck'?'Stale':'PreviewExpired',i+1);
  }
});
test('Обе папки, родитель, организатор, версия, Id и время обязательны',async t=>{
  const other=await setup(t);other.selected='g';await other.reject('WrongPrincipal',7);
  for(const [patch,code] of [[{folder:'g'},'WrongFolder'],[{organizer:''},'WrongPrincipal'],
    [{organizer:'other@example.invalid'},'WrongPrincipal'],[{id:'j'},'InvalidResponse'],
    [{ck:'v2'},'Stale'],[{start:'2030-01-02T10:01:00Z'},'Stale'],[{allDay:true},'Stale'],[{subject:'Другое'},'Stale']]){
    const s=await setup(t);Object.assign(s.item,patch);await s.reject(code);
  }
});
test('Старая ревизия не подтверждает согласованную замену данных',async t=>{
  for(const change of [s=>s.row.ck=s.item.ck='v2',s=>s.primary=s.selected=s.item.folder='g',s=>s.b.gen++,s=>s.b={...s.b}]){
    const s=await setup(t);change(s);await s.reject('Stale');
  }
});
test('Проверки кандидата, темы и ревизии как в предпросмотре',async t=>{
  const s=await setup(t);await s.reject('InvalidDraft',0,before,'а\nб');await s.reject('InvalidDraft',0,before,'После','bad');
  s.b.rows.push({...s.row});await s.reject('RequestMissing',0);
  await (await setup(t)).reject('InvalidDraft',order.length,before,' '+before);
  await (await setup(t)).reject('Stale',order.length,'Кэш');
  await (await setup(t)).reject('Stale',order.length,before,'После','0'.repeat(64));
});
