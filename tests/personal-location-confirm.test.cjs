'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync('xpi/meeting-controller.js','utf8');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const owner='me@example.invalid',id='item',ck='old',before=' Зал ',subject='Планы';
const expired={code:'PreviewExpired'},uncertain={code:'Uncertain'};
class Fault extends Error{constructor(code){super(code);this.code=code;}}
async function setup(){
  const row={id,ck,title:subject,itemType:'Single',cancelled:false,guests:[],dateOnly:false,a:'2030-01-02T10:00:00Z',b:'2030-01-02T11:00:00Z'};
  const b={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',b.hash,id]));
  const item={id,ck,subject,folder:'f',organizer:owner,start:row.a,end:row.b,location:before,categories:['А','Б']};
  const s={b,alias,item,entries:{},log:[],writes:[],saves:0};
  const host={hash,uuid:()=>'same',binding:()=>b,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({}),
    credentials:async()=>s.log.push('auth'),readJournal:async()=>structuredClone(s.entries),
    saveJournal:async(_,entries)=>{s.saves++;s.entries=structuredClone(entries);s.onSave?.();},
    call:async(_,auth,op,body)=>{
      s.log.push(op);
      if(op==='GetFolder')return 'f';
      if(op==='GetItem')return structuredClone(item);
      a.equal(op,'UpdateItem');s.writes.push(body);s.pending=structuredClone(s.entries[alias]);
      Object.assign(item,{ck:'new',[body.field]:body.value},s.diff);
      if(s.lost)throw Error('lost');return 'ack';
    }};
  const read=(_,x)=>x,request=x=>x;
  const W={folderRequest:request,parseFolder:read,personalReadRequest:request,personalRead:read};
  const C=vm.runInNewContext(source+'\nMeetingController',{MeetingWire:W,Ews:{Fault,mail:x=>x},writeRestricted:()=>!!s.block});
  const ctl=s.ctl=new C(host),{revision}=await ctl.personalInspect('k',id);
  const strict=(_,x)=>{if(s.denied)throw new Fault('InvalidResponse');return x;};
  ctl.W={personalModifyFolderRequest:request,personalModifyFolder:strict,personalModifyRequest:request,personalModifyRead:strict,
    personalLocationUpdate:(id,ck,value)=>({field:'location',id,ck,value}),personalSubjectUpdate:(id,ck,value)=>({field:'subject',id,ck,value}),
    personalSubjectAck:(_, ...args)=>{a.deepEqual(args,['ack',id,ck]);s.log.push('ack');return s.badAck?ck:'new';}};
  s.log.length=0;s.args=['k',id,before,' Офис ',revision];
  s.stage=()=>ctl.personalLocationStage(...s.args);s.subject=()=>ctl.personalSubjectStage('k',id,subject,'Итоги',revision);
  s.confirm=token=>ctl.personalLocationConfirm(token);return s;
}
test('Установка и явная очистка: две строгие проверки, один UpdateItem, ACK и сверка',async()=>{
  for(const after of ['Офис','']){
    const s=await setup();if(!after)s.args[3]='';
    const p=await s.stage(),{token}=p;a.match(token,/^personal-edit:same:\d+$/);
    a.deepEqual({...p},{owner,before,after,token});
    a.deepEqual({...await s.confirm(token)},{owner,before,after,verified:true});await a.rejects(s.confirm(token),expired);
    const reads=['auth','GetFolder','GetFolder','GetItem'];
    a.deepEqual(s.log,[...reads,...reads,'UpdateItem','ack','GetItem']);
    a.deepEqual(s.writes,[{field:'location',id,ck,value:after}]);
    a.deepEqual(s.pending,{state:'pending',at:s.pending.at,personalOp:'location',item:id,ck,target:hash(after)});a.deepEqual(s.entries,{});
  }
});
test('Чужие Confirm и Take поглощают токен без записи, Discard различает поля',async()=>{
  const s=await setup(),c=s.ctl;
  for(const method of ['personalSubjectTake','personalSubjectConfirm']){
    const {token}=await s.stage();await a.rejects(c[method](token),expired);await a.rejects(s.confirm(token),expired);
  }
  const {token}=await s.subject();a.equal(c.personalLocationDiscard(token),false);
  await a.rejects(s.confirm(token),expired);await a.rejects(c.personalSubjectConfirm(token),expired);
  const p=await s.stage();a.equal(c.personalSubjectDiscard(p.token),false);a.equal(c.personalLocationDiscard(p.token),true);
  a.equal(c.personalLocationDiscard(p.token),false);await a.rejects(s.confirm(p.token),expired);a.equal(s.saves,0);a.deepEqual(s.writes,[]);
});
test('Общий захват до чтений для разных полей',async()=>{
  for(const reverse of [false,true]){
    const s=await setup(),p=await s.stage(),q=await s.subject();s.log.length=0;
    const calls=[()=>s.confirm(p.token),()=>s.ctl.personalSubjectConfirm(q.token)];if(reverse)calls.reverse();
    const first=calls[0]();await a.rejects(calls[1](),uncertain);a.equal((await first).verified,true);
    a.equal(s.log.filter(x=>x==='auth').length,1);a.equal(s.writes.length,1);await a.rejects(calls[1](),expired);
  }
});
test('Недопустимый ввод, устаревшие данные, права и запрет во время резервирования',async()=>{
  const s=await setup();
  for(const v of [undefined,null,'  ','\tЯ','Я\u202e','Я'.repeat(256),'Зал'])await a.rejects(s.ctl.personalLocationStage(...s.args.with(3,v)),{code:'InvalidDraft'});
  await a.rejects(s.ctl.personalLocationStage(...s.args,0),{code:'InvalidDraft'});
  await a.rejects(s.ctl.personalLocationStage(...s.args.with(4,hash('other'))),{code:'Stale'});
  for(const [change,code] of [[x=>x.item.location='Зал','Stale'],[x=>x.item.subject='Иное','Stale'],[x=>x.item.organizer='','WrongPrincipal'],
    [x=>x.denied=true,'InvalidResponse'],[x=>x.block=true,'BETA_READONLY']]){
    const x=await setup(),p=await x.stage();change(x);await a.rejects(x.stage(),{code});await a.rejects(x.confirm(p.token),{code});
    await a.rejects(x.confirm(p.token),expired);a.equal(x.saves,0);a.deepEqual(x.writes,[]);
  }
  const p=await s.stage();s.onSave=()=>s.block=true;await a.rejects(s.confirm(p.token),{code:'BETA_READONLY'});a.deepEqual(s.writes,[]);
});
test('Неизвестный результат сохраняет общий резерв; восстановление только читает своё поле',async()=>{
  for(const fault of [{lost:true},{badAck:true},{diff:{subject:'Иное'}},{diff:{categories:['Б','А']}},{diff:{location:before}},{diff:{ck:'third'}}]){
    const s=await setup();s.args[3]='';const p=await s.stage();Object.assign(s,fault);
    await a.rejects(s.confirm(p.token),uncertain);await a.rejects(s.subject(),uncertain);await a.rejects(s.stage(),uncertain);
    s.b.rows=[];s.log.length=0;await a.rejects(s.ctl.personalSubjectReconcile('k',id));a.deepEqual(s.log,[]);
    for(const [version,location,state] of [['new','','target-present'],['new','Зал','changed'],[ck,before,'unchanged']]){
      Object.assign(s.item,{ck:version,location});a.deepEqual({...await s.ctl.personalLocationReconcile('k',id)},{owner,state,verified:false});
    }
    a.equal(s.writes.length,1);a.equal(s.saves,1);a.deepEqual(s.entries[s.alias],s.pending);
    s.entries[s.alias].personalOp='subject';s.log.length=0;await a.rejects(s.ctl.personalLocationReconcile('k',id));a.deepEqual(s.log,[]);
  }
});
