'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js','organizer-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const key='owner@example.invalid',guest='guest@example.invalid',folder='calendar';
const start='2030-10-25T10:00:00.000Z',end='2030-10-25T10:30:00.000Z';
const change={subject:'Встреча',location:'Кабинет',start:'2030-10-25T11:00:00.000Z',end:'2030-10-25T11:30:00.000Z'};
const guard={spec:{duration:30,people:[{email:guest,role:'Required'}]},optionalConflicts:[]};
const messageId='<proposal@example.invalid>';
const expired={code:'PreviewExpired'};
const readOps=new Set(['GetFolder','FindItem','GetItem','GetUserAvailability']);
const values=({subject,location,start,end})=>({subject,location,start,end});
const echo=(_parser,value)=>value;

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup({beforeMasterRead}={}){
  const item={id:'meeting',ck:'ck',uid:'meeting-uid',folder,org:key,mine:'Organizer',type:'Single',
    subject:'Встреча',location:'',start,end,complete:true,att:[{role:'Required',email:guest}],
    modify:true,remove:true,cancelAction:true,allDay:false,recurring:false,meeting:true,sent:true,cancelled:false};
  const master={...item,id:'master',ck:'master-ck',uid:'series-uid',type:'RecurringMaster',recurring:true};
  const occ={...master,id:'occurrence',ck:'occ-ck',type:'Occurrence',itemType:'Occurrence'};
  const binding={key,email:key,hash:'mailbox',gen:0,ready:true,c:{getProperty:()=>false},
    rows:[{id:item.id,title:item.subject,a:item.start,organizer:{address:key},guests:item.att}]};
  const c=createContext({MeetingWire:{
    folderRequest:kind=>kind,parseFolder:echo,messageId:value=>value,find:()=>messageId,found:echo,
  },OrganizerWire:{
    detailXml:id=>{if(id===master.id)beforeMasterRead?.();return id;},
    detail:echo,values,edit:values,eq:(a,b)=>JSON.stringify(values(a))===JSON.stringify(values(b)),
    proposalXml:id=>id,proposalMessage:echo,reason:value=>value,
    changeXml:(id,ck,_item,v,mark)=>({id,ck,v,mark}),cancelXml:(id,ck)=>({id,ck}),
    ack:echo,cancelAck:echo,
  },PlannerWire:{
    spec:(_owner,spec)=>spec,availabilityRequest:()=>null,availability:echo,suggestions:(_spec,rows)=>rows,
  }});
  for(const [source,options] of sources)runInContext(source,c,options);
  const calls=[];
  let tokens=0,journal={},gate;
  const ctl=new c.OrganizerController({
    binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    async credentials(){await pauseAt('credentials');return null;},
    parser:()=>null,uuid:()=>`token-${++tokens}`,hash:value=>value,refresh:()=>{},
    readJournal:async()=>structuredClone(journal),saveJournal:async(_b,entries)=>{journal=structuredClone(entries);},
    async call(b,_auth,op,body){
      assert.equal(b,binding);
      calls.push({op,body});
      await pauseAt(op,body);
      switch(op){
        case 'GetFolder':return body;
        case 'FindItem':assert.equal(body,messageId);return {id:'response'};
        case 'GetItem':
          if(body===item.id)return {...item};
          if(body===occ.id)return {...occ};
          if(body===master.id)return {...master};
          assert.equal(body,'response');
          return {id:body,link:{id:item.id},internetId:messageId,from:guest,responseType:'Accept',
            proposal:{start:change.start,end:change.end}};
        case 'GetUserAvailability':return [{start:change.start,end:change.end,optionalConflicts:[]}];
        case 'UpdateItem':
          assert.equal(body.id,item.id);
          assert.equal(body.ck,item.ck);
          Object.assign(item,body.v,{mark:body.mark,ck:'updated-ck'});
          return {};
        case 'CreateItem':
          assert.deepEqual({...body},{id:item.id,ck:item.ck});
          item.cancelled=true;
          return {identity:{id:item.id,ck:item.ck},slotStatus:'verified'};
        default:assert.fail('Неожиданный SOAP-вызов: '+op);
      }
    },
  });
  async function pauseAt(op,body){
    if(gate?.op!==op||gate.body!==body)return;
    const {started,release}=gate;
    gate=null;
    started.resolve();
    await release.promise;
  }
  // Состояние экземпляра обычно читает дочерний OccurrenceController. Здесь оставляем
  // реальные io, orgDetail и rememberOccurrenceSend, подставляя только результат occState.
  ctl.occState=async()=>({master,occ});
  return {ctl,calls,tokensIssued:()=>tokens,
    async preview(kind,planning){
      if(kind==='proposal')return ()=>ctl.orgProposalPreview(key,messageId);
      // Штамп получаем до установки паузы на GetItem предпросмотра.
      const {stamp}=await ctl.orgInspect(key,item.id);
      return ()=>ctl.orgPreview(key,item.id,stamp,kind,kind==='change'?change:{reason:''},planning);
    },
    occurrence(audience,...snapshots){
      const intent={key,binding,kind:'occurrence',audience,ck:master.ck,occCk:occ.ck,old:{start,end}};
      if(snapshots.length)intent.bindingGen=snapshots[0];
      return ctl.remember(intent,{kind:'occurrence',audience});
    },
    clearCache(){
      ++binding.gen;
      const revoked=ctl.revokePreviews(key);
      binding.rows=[];
      return revoked;
    },
    pause(op,body){
      const started=deferred(),release=deferred();
      gate={op,body,started,release};
      return {started:started.promise,resume:release.resolve};
    },
  };
}

async function previewPaused(h,op,body,preview,duringRead=()=>{}){
  const gate=h.pause(op,body),pending=preview();
  try{
    await Promise.race([gate.started,pending.then(()=>assert.fail('Предпросмотр не дождался чтения'))]);
    assert.equal(h.ctl.previews.size,0);
    duringRead();
  }finally{
    gate.resume();
  }
  return pending;
}

function soapWrites(h){return h.calls.map(({op})=>op).filter(op=>!readOps.has(op));}
function assertNoTokenOrWrite(h){
  assert.equal(h.tokensIssued(),0);
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(soapWrites(h),[]);
}

for(const {name,kind,body='meeting',op='GetItem',planning,write,confirm=true} of [
  {name:'orgPreview change (GetItem)',kind:'change',write:'UpdateItem'},
  {name:'orgPreview change (free/busy)',kind:'change',op:'GetUserAvailability',body:null,planning:guard,write:'UpdateItem'},
  {name:'orgPreview cancel',kind:'cancel',write:'CreateItem'},
  {name:'orgProposalPreview (встреча)',kind:'proposal',write:'UpdateItem'},
  {name:'orgProposalPreview (ответ участника)',kind:'proposal',body:'response',confirm:false},
]){
  const prepare=h=>h.preview(kind,planning);
  if(op==='GetItem'&&body==='meeting')test(`${name}: очистка во время credentials прерывает предпросмотр до SOAP`,{timeout:2000},async()=>{
    const h=setup(),preview=await prepare(h),before=h.calls.slice();
    await assert.rejects(previewPaused(h,'credentials',undefined,preview,()=>assert.equal(h.clearCache(),0)),expired);
    assert.deepEqual(h.calls,before);
    assertNoTokenOrWrite(h);
  });
  test(`${name}: очистка во время чтения не выдаёт токен`,{timeout:2000},async()=>{
    const h=setup(),preview=await prepare(h);
    await assert.rejects(previewPaused(h,op,body,preview,()=>assert.equal(h.clearCache(),0)),expired);
    assertNoTokenOrWrite(h);
  });
  if(!confirm)continue;
  test(`${name}: без очистки выданный токен подтверждается`,{timeout:2000},async()=>{
    const h=setup(),preview=await prepare(h);
    const {token}=await previewPaused(h,op,body,preview);
    assert.ok(token&&h.ctl.previews.has(token));
    assert.deepEqual(soapWrites(h),[]);
    const result=await h.ctl.confirm(token);
    assert.deepEqual({accepted:result.accepted,verified:result.verified,duplicate:result.duplicate},
      {accepted:true,verified:true,duplicate:false});
    assert.deepEqual(soapWrites(h),[write]);
  });
  test(`${name}: очистка отзывает выданный токен`,async()=>{
    const h=setup(),preview=await prepare(h),{token}=await preview();
    assert.ok(token&&h.ctl.previews.has(token));
    assert.equal(h.clearCache(),1);
    assert.equal(h.ctl.previews.size,0);
    const before=h.calls.length;
    await assert.rejects(h.ctl.confirm(token),expired);
    assert.equal(h.calls.length,before);
    assert.deepEqual(soapWrites(h),[]);
  });
}

const send='SendToAllAndSaveCopy';
test('rememberOccurrenceSend: очистка между чтениями экземпляра и мастера',async()=>{
  const h=setup({beforeMasterRead(){
    assert.deepEqual(h.calls,[{op:'GetItem',body:'occurrence'}]);
    assert.equal(h.clearCache(),0);
  }});
  await assert.rejects(h.occurrence(send),expired);
  assertNoTokenOrWrite(h);
});

test('rememberOccurrenceSend: очистка после чтения экземпляра, до получения состава мастера',
  {timeout:2000},async()=>{
    const h=setup();
    await assert.rejects(previewPaused(h,'GetItem','master',()=>h.occurrence(send),()=>{
      assert.deepEqual(h.calls,[{op:'GetItem',body:'occurrence'},{op:'GetItem',body:'master'}]);
      assert.equal(h.clearCache(),0);
    }),expired);
    assertNoTokenOrWrite(h);
  });

test('rememberOccurrenceSend: без рассылки очистка во время чтения экземпляра не выдаёт токен',
  {timeout:2000},async()=>{
    const h=setup();
    await assert.rejects(previewPaused(h,'GetItem','occurrence',()=>h.occurrence('SendToNone'),
      ()=>assert.equal(h.clearCache(),0)),expired);
    assert.deepEqual(h.calls,[{op:'GetItem',body:'occurrence'}]);
    assertNoTokenOrWrite(h);
  });

test('rememberOccurrenceSend: устаревший внешний bindingGen отклоняется',async()=>{
  // Координаторский контракт строже варианта «своё io важнее»: очистка между внешним
  // предпросмотром и этими чтениями не должна выдавать токен, которого отзыв не касался.
  const h=setup();
  assert.equal(h.clearCache(),0);
  await assert.rejects(h.occurrence(send,0),expired);
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(soapWrites(h),[]);
});

test('rememberOccurrenceSend: свежий внешний bindingGen выдаёт токен, очистка его отзывает',async()=>{
  const h=setup();
  assert.equal(h.clearCache(),0);
  const view=await h.occurrence(send,1);
  assert.ok(view.token&&h.ctl.previews.has(view.token));
  assert.deepEqual([...view.recipients],[guest]);
  assert.deepEqual([...view.masterRoster.addresses],[guest]);
  assert.equal(h.clearCache(),1);
  await assert.rejects(h.ctl.confirm(view.token),expired);
  assert.deepEqual(soapWrites(h),[]);
});

test('rememberOccurrenceSend: внешний bindingGen со значением undefined не подменяется текущим',async()=>{
  const h=setup();
  await assert.rejects(h.occurrence(send,undefined),expired);
  assert.deepEqual(h.calls,[]);
  assertNoTokenOrWrite(h);
});
