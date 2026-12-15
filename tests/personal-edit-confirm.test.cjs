'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync('xpi/meeting-controller.js','utf8');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const owner='me@example.invalid',before='Планы',after='Итоги',id='item',ck='old';
const expired={code:'PreviewExpired'},uncertain={code:'Uncertain'};
class Fault extends Error{constructor(code){super(code);this.code=code;}}
async function setup(){
  const row={id,ck,title:before,itemType:'Single',cancelled:false,guests:[],dateOnly:false,a:'2030-01-02T10:00:00Z',b:'2030-01-02T11:00:00Z'};
  const b={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',b.hash,id]));
  const item={id,ck,subject:before,folder:'f',organizer:owner,start:row.a,end:row.b,location:'Зал',categories:['А','Б'],reminderSet:true,reminderMinutes:5};
  const s={b,alias,item,log:[],entries:{other:{state:'sent',at:1}},writes:0};
  const step=async name=>{s.log.push(name);await s.hook?.(name);};
  const host={hash,uuid:()=>'token',binding:()=>s.b,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({}),
    credentials:async()=>{await step('auth');return {calls:[]};},
    readJournal:async()=>{await step('journal');return structuredClone(s.entries);},
    saveJournal:async(_,entries)=>{await step(entries[alias]?'reserve':'clear');s.entries=entries;},
    call:async(binding,auth,op,body)=>{
      if(op==='UpdateItem')s.writes++;
      a.equal(binding,b);auth.calls.push(op);await step(op);
      if(op==='UpdateItem'){
        a.deepEqual(auth.calls,['GetFolder','GetFolder','GetItem','UpdateItem']);s.writer=auth;
        a.deepEqual(body,[id,ck,after]);a.equal(s.entries[alias].target,hash(after));return 'answer';
      }
      if(op==='GetFolder')return 'f';
      a.equal(op,'GetItem');a.equal(body,id);
      if(s.writes)a.equal(auth,s.writer);
      return {auth,data:structuredClone(s.writes?{...item,ck:'new',subject:after,...s.diff}:item)};
    }};
  const W={folderRequest:()=>'',parseFolder:()=>'f',personalReadRequest:x=>x,personalRead:(_,x)=>x.data};
  const C=vm.runInNewContext(source+'\nMeetingController',{MeetingWire:W,Ews:{Fault,mail:x=>x},writeRestricted:()=>!!s.block});
  const ctl=s.ctl=new C(host),{revision}=await ctl.personalInspect('k',id);
  ctl.W={personalModifyFolderRequest:x=>x,personalModifyFolder:(_,x)=>x,personalModifyRequest:x=>x,
    personalModifyRead:(parser,{auth,data})=>{if(s.writes)a.equal(parser,auth.parser);else auth.parser=parser;return data;},
    personalSubjectUpdate:(...args)=>args,personalSubjectAck:(parser,...args)=>{
      a.equal(parser,s.writer.parser);a.deepEqual(args,['answer',id,ck]);s.log.push('ack');if(s.badAck)throw Error();return 'new';}};
  s.stage=async()=>(await ctl.personalSubjectStage('k',id,before,` ${after} `,revision)).token;
  s.token=await s.stage();s.confirm=(token=s.token)=>ctl.personalSubjectConfirm(token);s.log.length=0;return s;
}
test('Только Stage, поглощение до ожидания, одна авторизация и точный результат',async()=>{
  const s=await setup(),common=s.ctl.remember({key:'k'},{});
  await a.rejects(s.confirm(common.token),expired);a.ok(s.ctl.previews.has(common.token));
  s.item.location='Другой зал';
  const first=s.confirm();await a.rejects(s.confirm(),expired);await a.rejects(s.ctl.personalSubjectTake(s.token),expired);
  a.deepEqual({...await first},{owner,before,after,verified:true});
  a.deepEqual(s.log,['journal','auth','GetFolder','GetFolder','GetItem','journal','reserve','UpdateItem','ack','GetItem','journal','clear']);
  a.deepEqual(structuredClone(s.entries),{other:{state:'sent',at:1}});
});
test('Два токена одной записи не дают двух отправок',async()=>{
  const s=await setup(),other=await s.stage();
  const results=await Promise.allSettled([s.confirm(),s.confirm(other)]);
  a.equal(results.filter(r=>r.value?.verified).length,1);a.equal(results.find(r=>r.reason).reason.code,'Uncertain');a.equal(s.writes,1);
});
test('Поздний GetItem одного подтверждения не даёт повторить запись после очистки другим',async()=>{
  const s=await setup(),other=await s.stage(),entered=Promise.withResolvers(),release=Promise.withResolvers();
  const send=s.ctl.h.call;let pause=true,attempts=0;
  // Привязываем парсер к своей авторизации: у каждого запроса свой снимок.
  s.ctl.W.personalModifyRead=(parser,{auth,data})=>{
    if(auth.parser)a.equal(auth.parser,parser);else auth.parser=parser;
    return data;
  };
  s.ctl.h.call=async(b,auth,op,body)=>{
    if(op==='UpdateItem'&&++attempts>1)throw Error('NeverOverwrite: stale CK');
    const data=await send(b,auth,op,body);
    if(pause&&op==='GetItem'){pause=false;entered.resolve();await release.promise;}
    return data;
  };
  const slow=s.confirm();await entered.promise;
  const fast=await s.confirm(other).then(v=>v,e=>e.code);
  release.resolve();const late=await slow.then(v=>v,e=>e.code);
  a.equal(attempts,1);a.equal(s.writes,1);a.equal(fast,'Uncertain');a.equal(late.verified,true);
  a.deepEqual(structuredClone(s.entries),{other:{state:'sent',at:1}});
  await a.rejects(s.confirm(other),expired);a.equal(attempts,1);
});
test('Занятость и отказ, смена привязки, запрет или отзыв при сохранении исключают отправку',async()=>{
  for(const change of [()=>{throw Error('disk');},s=>{s.b={...s.b};},s=>s.ctl.revokePreviews('k'),s=>{s.block=true;}]){
    const s=await setup();s.hook=name=>{if(name==='reserve')change(s);};
    await a.rejects(s.confirm());a.ok(s.log.includes('reserve'));a.equal(s.writes,0);await a.rejects(s.confirm(),expired);
  }
  const s=await setup();s.entries[s.alias]={state:'pending'};await a.rejects(s.confirm(),uncertain);a.deepEqual(s.log,['journal']);
});
test('Потеря ответа, ошибка ACK, чтения, очистки или отзыв после отправки: pending без повтора',async()=>{
  for(const phase of ['UpdateItem','ack','GetItem','clear','revoke']){
    const s=await setup();s.badAck=phase==='ack';s.hook=name=>{
      if(s.writes&&name===phase)throw Error('lost');
      if(phase==='revoke'&&name==='UpdateItem')s.ctl.revokePreviews('k');
    };
    await a.rejects(s.confirm(),uncertain);await a.rejects(s.confirm(),expired);
    a.equal(s.writes,1);a.equal(s.entries[s.alias].state,'pending');
    a.equal(s.log.filter(x=>x==='GetItem').length,['GetItem','clear'].includes(phase)?2:1);
  }
});
test('Полная сверка строгого чтения, включая порядок категорий и дополнительные поля',async()=>{
  for(const diff of [{id:'other'},{ck:'third'},{subject:before},{folder:'x'},{location:''},{categories:['Б','А']},{reminderMinutes:0},{extra:true}]){
    const s=await setup();s.diff=diff;await a.rejects(s.confirm(),uncertain);a.equal(s.writes,1);a.ok(s.entries[s.alias]);
  }
});
test('Отзыв или ошибка после фиксации очистки оставляют исходный резерв',async()=>{
  for(const revoke of [true,false]){
    const s=await setup(),save=s.ctl.h.saveJournal;let snapshot;
    s.ctl.h.saveJournal=async(b,entries)=>{
      await save(b,entries);
      if(entries[s.alias])snapshot??=structuredClone(entries);
      else if(revoke)s.ctl.revokePreviews('k');else throw Error('disk');
    };
    await a.rejects(s.confirm(),uncertain);a.equal(s.writes,1);a.ok(snapshot);
    a.deepEqual(structuredClone(s.entries),snapshot);
  }
});
test('Не удаляем подменённую запись даже при изменении только at',async()=>{
  for(const field of ['at','target','ck','item','state','personalOp']){
    const s=await setup();s.hook=name=>{if(name==='UpdateItem')s.entries[s.alias][field]=field==='at'?1:'other';};
    await a.rejects(s.confirm(),uncertain);a.ok(s.entries[s.alias]);a.ok(!s.log.includes('clear'));a.equal(s.writes,1);
  }
});
