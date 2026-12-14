'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const date='2030-10-25',email='owner@example.invalid',guest='guest@example.invalid';
const quiet='SendToNone',all='SendToAllAndSaveCopy';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const changed={accepted:true,verified:true,duplicate:false};

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup(){
  const a={key:'mailbox',hash:'mailbox',email,auth:'basic',ready:true,dead:false,
    c:{getProperty:()=>false},rows:[{id:'single',a:old.start,organizer:{address:email},guests:[{address:guest}]}]};
  let current=a,nextToken=0,journal={},gate;
  const calls=[],reads=[],saves=[];
  const single={id:'single',ck:'single-key',uid:'single-uid',folder:'calendar',type:'Single',
    org:email,mine:'Organizer',att:[{email:guest,role:'Required'}],subject:'Встреча',location:'',
    allDay:false,recurring:false,meeting:true,sent:true,cancelled:false,complete:true,
    modify:true,remove:true,cancelAction:true,...old};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:single.folder,itemType:'RecurringMaster',
    organizer:email,guests:[guest],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,recurrenceId:old.start};
  const values=({subject,location,start,end})=>({subject,location,start,end});
  const ctx=createContext({MeetingWire:{
    folderRequest:()=>null,parseFolder:(_parser,response)=>response,
    seriesRequest:id=>({id}),occurrenceReadRequest:()=>({id:occ.id}),
    series:(_parser,response)=>response,occurrenceRead:(_parser,response)=>response,
    occurrenceChange:(_id,_ck,_index,values)=>({id:occ.id,values}),
    cancelOccurrence:()=>({id:occ.id}),occurrenceAck:()=>({id:occ.id}),deleteAck:()=>true,
  },OrganizerWire:{
    values,edit:values,eq:(a,b)=>JSON.stringify(values(a))===JSON.stringify(values(b)),
    reason:reason=>reason,detailXml:id=>({id,detail:true}),detail:(_parser,response)=>response,
    changeXml:(id,_ck,_old,values,mark)=>({id,values,mark}),ack:()=>{},
    cancelXml:id=>({id}),cancelAck:()=>({identity:{id:single.id}}),
  }});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===a.key?current:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async box=>box.auth,parser:()=>null,uuid:()=>String(++nextToken),
    hash:value=>value,refresh:()=>{},
    async readJournal(box){reads.push(box);return structuredClone(journal);},
    async saveJournal(box,entries){saves.push({box,entries:structuredClone(entries)});journal=structuredClone(entries);},
    async call(box,auth,op,body){
      calls.push({box,auth,op});
      if(op==='GetFolder'){
        if(gate){
          const {started,release}=gate;
          gate=null;
          started.resolve();
          await release.promise;
        }
        return single.folder;
      }
      if(op==='GetItem'){
        if(body.id===single.id)return {...single};
        const item=body.id===master.id?master:occ;
        assert.equal(body.id,item.id);
        return body.detail?{...single,id:item.id,ck:item.ck,uid:item.uid,type:item.itemType,cancelled:false}:{...item};
      }
      if(op==='UpdateItem'){
        const item=body.id===single.id?single:occ;
        assert.equal(body.id,item.id);
        Object.assign(item,body.values);
        if(body.mark)item.mark=body.mark;
        return {};
      }
      if(op==='CreateItem'&&body.id===single.id){single.cancelled=true;return {};}
      if(op==='DeleteItem'&&body.id===occ.id){occ.cancelled=true;return {};}
      assert.fail('Неожиданный SOAP-вызов: '+op);
    },
  });
  ctl.slot=()=>({index:1,start:old.start});
  ctl.orgProposalSource=async()=>({id:'proposal',internetId:'proposal@example.invalid',link:{id:single.id},proposal:change});
  return {ctl,a,calls,reads,saves,journal:()=>journal,
    async org(kind='change'){
      const {stamp}=await ctl.orgInspect(a.key,single.id);
      const input=kind==='change'?{...values(single),...change}:{reason:'Перенос'};
      return (await ctl.orgPreview(a.key,single.id,stamp,kind,input)).token;
    },
    proposal:async()=>(await ctl.orgProposalPreview(a.key,'proposal@example.invalid')).token,
    async occurrence(cancel=false,audience=quiet){
      const view=cancel?await ctl.occCancelPreview(a.key,master.id,{date,audience}):
        await ctl.occPreview(a.key,master.id,{date,audience,change});
      return view.token;
    },
    replace(){current={...a,auth:'oauth2'};return current;},
    remove(){current=null;},
    pauseNextFolder(){
      const started=deferred(),release=deferred();
      gate={started,release};
      return {started:started.promise,resume:release.resolve};
    },
  };
}

async function assertNoEffects(h,pending,code,before){
  await assert.rejects(pending,{code});
  assert.equal(h.calls.length,before.calls);
  assert.equal(h.reads.length,before.reads);
  assert.deepEqual(h.saves,[]);
  assert.deepEqual(h.journal(),{});
}

function counts(h){return {calls:h.calls.length,reads:h.reads.length};}

async function assertChanged(h,token,box,op='UpdateItem'){
  const before=counts(h);
  assert.deepEqual({...await h.ctl.confirm(token)},changed);
  const sends=h.calls.slice(before.calls).filter(call=>!['GetItem','GetFolder'].includes(call.op));
  assert.deepEqual(sends.map(call=>call.op),[op]);
  assert.equal(sends[0].box,box);
  assert.equal(sends[0].auth,box.auth);
  assert.ok(h.saves.length>0&&h.saves.every(save=>save.box===box));
  const entries=Object.values(h.journal());
  assert.equal(entries.length,1);
  assert.deepEqual(entries[0],{at:entries[0].at,state:'sent',verified:true});
}

test('неизменная привязка: одна команда и одна итоговая запись для встречи и экземпляра',async()=>{
  for(const [preview,op] of [[h=>h.org(),'UpdateItem'],[h=>h.occurrence(),'UpdateItem'],
    [h=>h.occurrence(true,all),'DeleteItem']]){
    const h=setup();
    await assertChanged(h,await preview(h),h.a,op);
  }
});

test('подмена привязки организатора требует нового предпросмотра изменения, отмены и предложения',async()=>{
  for(const preview of [h=>h.org(),h=>h.org('cancel'),h=>h.proposal()]){
    const h=setup(),token=await preview(h),before=counts(h);
    h.replace();
    await assertNoEffects(h,h.ctl.confirm(token),'PreviewExpired',before);
  }
});

test('подмена привязки экземпляра требует нового предпросмотра изменения и отмены',async()=>{
  for(const audience of [quiet,all])for(const cancel of [false,true]){
    const h=setup(),token=await h.occurrence(cancel,audience),before=counts(h);
    h.replace();
    await assertNoEffects(h,h.ctl.confirm(token),'PreviewExpired',before);
  }
});

test('подмена в очереди отклоняет второе подтверждение после ожидания',{timeout:2000},async()=>{
  const h=setup(),first=await h.org(),second=await h.occurrence(true,all),gate=h.pauseNextFolder();
  const active=h.ctl.confirm(first);
  const activeRejected=assert.rejects(active,{code:'IdentityChanged'});
  activeRejected.catch(()=>{});
  let rejected;
  try{
    await Promise.race([gate.started,active.then(()=>assert.fail('Первое подтверждение не ждало ответа'))]);
    const lock=h.ctl.locks.get(h.a.key),before=counts(h);
    assert.ok(lock);
    const waiting=h.ctl.confirm(second);
    rejected=assertNoEffects(h,waiting,'PreviewExpired',before);
    rejected.catch(()=>{});
    assert.notEqual(h.ctl.locks.get(h.a.key),lock);
    assert.equal(h.ctl.revokePreviews(h.a.key),0);
    h.replace();
  }finally{
    gate.resume();
  }
  await Promise.all([activeRejected,rejected]);
});

test('исчезнувшая привязка при действующем токене даёт Unavailable',async()=>{
  for(const preview of [h=>h.org(),h=>h.occurrence(true)]){
    const h=setup(),token=await preview(h),before=counts(h);
    assert.ok(h.ctl.previews.get(token).expires>Date.now());
    h.remove();
    await assertNoEffects(h,h.ctl.confirm(token),'Unavailable',before);
  }
});

test('старая запись без binding подтверждается на текущей привязке',async()=>{
  const h=setup(),token=await h.org();
  delete h.ctl.previews.get(token).binding;
  await assertChanged(h,token,h.replace());
});
