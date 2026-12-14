'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const controllerFile='xpi/meeting-controller.js';
const controller=readFileSync(controllerFile,'utf8');
const modules=['xpi/core.js','xpi/meeting-wire.js'].map(file=>new vm.Script(readFileSync(file,'utf8'),{filename:file}));
const owner='a@dept.invalid',org='boss@dept.invalid';
const calendar={kind:'calendar',id:'inv-1'},letter={kind:'request',internetId:'invite@dept.invalid'};
const P={start:'2030-02-01T14:00:00.000Z',end:'2030-02-01T15:00:00.000Z',comment:''};
const hash=s=>createHash('sha256').update(s).digest('hex');

const calendarFolder=[['GetFolder','calendar',''],['GetFolder','calendar',owner]];
const linkedRead=['GetItem',calendar.id,'calendar',true];
const letterReads=[...calendarFolder,['GetFolder','inbox',''],['GetFolder','inbox',owner],
  ['FindItem','inbox-primary','internet',`<${letter.internetId}>`],['GetItem','request-1','request',undefined]];
const linkedLetterReads=[...letterReads,linkedRead];

function boot({allDay,processed=false,linked=true,code=controller}={}){
  const ctx=vm.createContext({});
  for(const script of modules)script.runInContext(ctx);
  vm.runInContext(code,ctx,{filename:controllerFile});
  const event={...calendar,ck:'cal-ck',folder:'cal-primary',uid:'UID-1',subject:'Совещание',
    start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',org,guests:[owner],
    isMeeting:true,itemType:'Single',mine:'NeedsAction',actions:['accept'],proposable:true};
  const request={...event,id:'request-1',ck:'mail-ck',kind:'request',folder:'inbox-primary',
    link:linked?event.id:'',processed,internetId:`<${letter.internetId}>`};
  if(allDay!==undefined)event.allDay=allDay;
  const binding={key:owner,email:owner,hash:'HASH-A',ready:true,rows:[{id:event.id}],c:{getProperty:()=>false}};
  const calls=[],posted=[];
  let journal={},tokens=0;
  const ctl=new ctx.MeetingController({binding:k=>k===owner?binding:null,offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>null,hash,
    uuid:()=>`token-${++tokens}`,refresh:()=>calls.push(['refresh']),
    readJournal:async()=>{calls.push(['readJournal']);return structuredClone(journal);},
    saveJournal:async(_b,entries)=>{calls.push(['saveJournal']);journal=structuredClone(entries);},
    async call(_b,_auth,op,body){
      switch(op){
        case 'GetFolder':calls.push([op,body.folder,body.owner]);return body.folder==='calendar'?event.folder:request.folder;
        case 'FindItem':calls.push([op,body.folder,body.by,body.value]);return {id:request.id};
        case 'GetItem':{
          calls.push([op,body.id,body.kind,body.checkAllDay]);
          if(body.id===request.id)return {...request};
          assert.equal(body.id,event.id);
          const {allDay,...item}=event;
          return body.checkAllDay&&allDay!==undefined?{...item,allDay}:item;
        }
        case 'CreateItem':calls.push([op]);posted.push(body);return null;
        default:calls.push([op]);assert.fail(`Неожиданный запрос: ${op}`);
      }
    }});
  // Чтение имитирует EWS; валидация предложения и XML ответа — настоящие.
  ctl.W={...ctx.MeetingWire,folderRequest:(folder,owner)=>({folder,owner}),parseFolder:(_p,result)=>result,
    detailsRequest:(id,kind,checkAllDay)=>({id,kind,checkAllDay}),details:(_p,result)=>result,
    find:(folder,by,value)=>({folder,by,value}),found:(_p,result)=>result,parseWrite:()=>null};
  return {ctl,event,request,calls,posted,journal:()=>journal,seed:entries=>{journal=structuredClone(entries);},
    inspect:source=>ctl.inspectInvitation(owner,source),
    preview:(source=letter,proposal=P,action='accept',comment)=>ctl.previewReply(owner,source,action,proposal,comment)};
}

async function rejectsAllDay(h,source,reads){
  assert.equal((await h.inspect(source)).allDay,true);
  assert.deepEqual(h.calls.splice(0),reads);
  await assert.rejects(()=>h.preview(source),{code:'ProposeAllDay'});
  assert.deepEqual(h.calls,reads);
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(h.journal(),{});
}

test('необработанное письмо: карточка и preview учитывают all-day на linked',async()=>{
  await rejectsAllDay(boot({allDay:true}),letter,linkedLetterReads);
});

test('confirm необработанного письма с прежним pending предложения не меняет журнал и не пишет на сервер',async()=>{
  const h=boot({allDay:false}),view=await h.preview(),{uid,start,org,ck}=h.event;
  assert.deepEqual(h.calls.splice(0),linkedLetterReads);
  const alias=hash(JSON.stringify(['uncertain-rsvp',owner,uid,start,org,'accept']));
  const sig=hash(JSON.stringify(['rsvp',owner,uid,start,org,'accept',ck,P.start,P.end,P.comment]));
  const pending={at:Date.now(),state:'pending',ck:h.request.ck,uid,org,start,sig,action:'accept'};
  const before={[alias]:pending,[sig]:pending};
  h.seed(before);
  // Тот же linked при подтверждении уже прочитан как встреча на весь день.
  h.event.allDay=true;
  await assert.rejects(()=>h.ctl.confirm(view.token),{code:'ProposeAllDay'});
  assert.deepEqual(h.calls,[...linkedLetterReads,['readJournal']]);
  assert.deepEqual(h.journal(),before);
});

for(const [name,source,processed,reads] of [
  ['обработанное письмо',letter,true,linkedLetterReads],
  ['календарная строка',calendar,false,[...calendarFolder,linkedRead]],
]){
  test(`${name}: all-day по-прежнему запрещает предложение`,async()=>{
    await rejectsAllDay(boot({allDay:true,processed}),source,reads);
  });
}

for(const [name,options,reads] of [
  ['письмо без linked',{linked:false},letterReads],
  ['встреча со временем',{allDay:false},linkedLetterReads],
  ['linked без флага allDay',{},linkedLetterReads],
]){
  test(`${name}: предложение отправляется с исходной ссылкой на письмо`,async()=>{
    const h=boot(options),view=await h.preview();
    assert.equal(Object.hasOwn(view,'allDay'),false);
    assert.deepEqual({...view.proposal},P);
    assert.deepEqual(h.calls.splice(0),reads);
    assert.equal((await h.ctl.confirm(view.token)).accepted,true);
    assert.deepEqual(h.calls,[...reads,['readJournal'],['readJournal'],['readJournal'],
      ['readJournal'],['saveJournal'],['CreateItem'],['readJournal'],['saveJournal'],
      ...(options.linked===false?[]:[['GetItem',calendar.id,'calendar',undefined]]),['refresh']]);
    assert.ok(h.posted[0].includes('<t:ReferenceItemId Id="request-1" ChangeKey="mail-ck"/>'));
    assert.ok(h.posted[0].includes(`<t:ProposedStart>${P.start}</t:ProposedStart>`));
    assert.ok(h.posted[0].includes(`<t:ProposedEnd>${P.end}</t:ProposedEnd>`));
  });
}

test('прежние отказы preview имеют приоритет над ProposeAllDay',async()=>{
  const h=boot({allDay:true});
  h.request.proposable=false;
  await assert.rejects(()=>h.preview(letter,{},'invalid','Комментарий'),{code:'InvalidAction'});
  await assert.rejects(()=>h.preview(letter,{},'accept','Комментарий'),{code:'InvalidProposal'});
  await assert.rejects(()=>h.preview(letter,P,'accept','Комментарий'),{code:'CommentConflict'});
  assert.deepEqual(h.calls,[]);
  await assert.rejects(()=>h.preview(),{code:'NotProposable'});
  assert.deepEqual(h.calls,linkedLetterReads);
});

test('негативный контроль: проверка одного reference в памяти ломает сценарий необработанного письма',async()=>{
  const guard="if(proposal&&(v.linked??v.reference).allDay===true)this.fail('ProposeAllDay');";
  assert.equal(controller.split(guard).length,2);
  const code=controller.replace(guard,guard.replace('(v.linked??v.reference)','v.reference'));
  const h=boot({allDay:true,code});
  await assert.rejects(()=>rejectsAllDay(h,letter,linkedLetterReads),{
    code:'ERR_ASSERTION',message:/Missing expected rejection/,
  });
  assert.equal(h.ctl.previews.size,1);
  assert.deepEqual(h.calls,linkedLetterReads);
});
