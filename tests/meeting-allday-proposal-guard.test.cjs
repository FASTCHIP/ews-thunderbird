'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const ctx=vm.createContext({});
for(const name of ['core.js','meeting-wire.js','meeting-controller.js']){
  const file='xpi/'+name;
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
}
const W=ctx.MeetingWire,owner='a@dept.invalid',organizer='boss@dept.invalid';
const calendar={kind:'calendar',id:'inv-1'},letter={kind:'request',internetId:'invite@dept.invalid'};
const P={start:'2030-02-01T14:00:00.000Z',end:'2030-02-01T15:00:00.000Z',comment:''};
const hash=s=>createHash('sha256').update(s).digest('hex');

function boot(allDay){
  const event={...calendar,ck:'ck1',folder:'cal-primary',uid:'UID-1',subject:'Совещание',
    start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',org:organizer,
    guests:[owner],isMeeting:true,itemType:'Single',mine:'NeedsAction',actions:['accept'],
    proposable:true,...(allDay===undefined?{}:{allDay})};
  const {allDay:ignored,...requestFields}=event;
  const request={...requestFields,id:'request-1',ck:'mail-ck',kind:'request',folder:'inbox-primary',
    link:event.id,processed:true,internetId:`<${letter.internetId}>`};
  const binding={key:owner,email:owner,hash:'HASH-A',ready:true,rows:[{id:event.id}],c:{getProperty:()=>false}};
  const count={CreateItem:0,UpdateItem:0,reads:0,saves:0},items=[],posted=[];
  let journal={},tokens=0;
  const ctl=new ctx.MeetingController({binding:k=>k===owner?binding:null,offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>null,hash,
    uuid:()=>`token-${++tokens}`,refresh:()=>{},
    readJournal:async()=>{count.reads++;return structuredClone(journal);},
    saveJournal:async(_b,entries)=>{count.saves++;journal=structuredClone(entries);},
    async call(_b,_auth,op,body){
      switch(op){
        case 'GetFolder':return body==='calendar'?event.folder:request.folder;
        case 'FindItem':return {id:request.id};
        case 'GetItem':{
          items.push(body.id);
          assert.ok(body.id===event.id||body.id===request.id);
          return body.id===event.id?event:request;
        }
        case 'CreateItem':count.CreateItem++;posted.push(body);return null;
        case 'UpdateItem':count.UpdateItem++;return null;
        default:assert.fail(`Неожиданный запрос: ${op}`);
      }
    }});
  // Предложение и XML ответа проверяет настоящий MeetingWire; чтение идёт через заглушки.
  ctl.W={...W,folderRequest:folder=>folder,parseFolder:(_p,result)=>result,
    detailsRequest:(id,kind)=>({id,kind}),details:(_p,result)=>result,
    find:()=>null,found:(_p,result)=>result,parseWrite:()=>null};
  return {ctl,event,count,items,posted,journal:()=>journal,
    seed:entries=>{journal=structuredClone(entries);},
    preview:(source=calendar,proposal=P)=>ctl.previewReply(owner,source,'accept',proposal)};
}

function noWrites(h){
  assert.equal(h.count.CreateItem,0);
  assert.equal(h.count.UpdateItem,0);
  assert.equal(h.count.saves,0);
}

for(const [name,source,items] of [
  ['из календаря',calendar,[calendar.id]],
  ['из письма через linked',letter,['request-1',calendar.id]],
]){
  test(`встреча на весь день ${name}: предложение отклонено до обращения к журналу`,async()=>{
    const h=boot(true);
    await assert.rejects(()=>h.preview(source),{code:'ProposeAllDay'});
    assert.deepEqual(h.items,items);
    assert.equal(h.count.reads,0);
    assert.deepEqual(h.journal(),{});
    noWrites(h);
  });
}

for(const [name,allDay] of [['встреча со временем',false],['флаг не указан',undefined]]){
  test(`${name}: то же предложение принимается и отправляется один раз`,async()=>{
    const h=boot(allDay),view=await h.preview();
    assert.deepEqual({...view.proposal},P);
    noWrites(h);
    assert.equal((await h.ctl.confirm(view.token)).accepted,true);
    assert.equal(h.count.CreateItem,1);
    assert.equal(h.count.UpdateItem,0);
    assert.ok(h.posted[0].includes(`<t:ProposedStart>${P.start}</t:ProposedStart>`));
    assert.ok(h.posted[0].includes(`<t:ProposedEnd>${P.end}</t:ProposedEnd>`));
  });
}

test('ответ без предложения для встречи на весь день по-прежнему отправляется',async()=>{
  const h=boot(true),view=await h.preview(calendar,null);
  assert.equal((await h.ctl.confirm(view.token)).accepted,true);
  assert.equal(h.count.CreateItem,1);
  assert.doesNotMatch(h.posted[0],/Proposed(?:Start|End)/);
});

for(const applied of [false,true]){
  test(`confirm сохраняет старый pending предложения без отправки (${applied?'ответ уже применён':'ответ не применён'})`,async()=>{
    const h=boot(false),view=await h.preview(),{uid,start,org,ck}=h.event;
    const alias=hash(JSON.stringify(['uncertain-rsvp',owner,uid,start,org,'accept']));
    const sig=hash(JSON.stringify(['rsvp',owner,uid,start,org,'accept',ck,P.start,P.end,P.comment]));
    const pending={at:Date.now(),state:'pending',ck,uid,org,start,sig,action:'accept'};
    const before={[alias]:pending,[sig]:pending};
    h.seed(before);
    // На подтверждении сервер уже определяет цель как встречу на весь день.
    h.event.allDay=true;
    if(applied){h.event.mine='Accepted';h.event.actions=[];}
    await assert.rejects(()=>h.ctl.confirm(view.token),{code:'ProposeAllDay'});
    assert.deepEqual(h.journal(),before);
    noWrites(h);
  });
}

test('для all-day без ProposeNewTime приоритет остаётся за NotProposable',async()=>{
  for(const proposable of [false,undefined]){
    const h=boot(true);
    h.event.proposable=proposable;
    await assert.rejects(()=>h.preview(),{code:'NotProposable'});
    assert.equal(h.count.reads,0);
    assert.deepEqual(h.journal(),{});
    noWrites(h);
  }
});
