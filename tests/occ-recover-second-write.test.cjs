'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const date='2030-10-28',audience='SendToNone';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const stateReads=['GetFolder','GetFolder','мастер','экземпляр по индексу','экземпляр по Id'];
const previewReads=[...stateReads,...stateReads,'права организатора'];

async function restartAfterUncertainWrite(op,lostAck,{clockDelta=1,timeout=false}={}){
  const cancel=op==='DeleteItem';
  const box={key:'box',hash:'box',email:'owner@example.invalid',ready:true,c:{getProperty:()=>false}};
  const master={id:'master',ck:'master-old',folder:'calendar',itemType:'RecurringMaster',uid:'series',
    subject:'Серия',organizer:box.email,guests:[],startTz:'UTC',...old,
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:date}}};
  const occurrence={id:'occ',ck:'occ-old',folder:master.folder,itemType:'Occurrence',uid:master.uid,
    organizer:box.email,seriesId:master.id,recurrenceId:old.start,cancelled:false,...old};
  const target={...occurrence,...(cancel?{cancelled:true}:change),ck:'occ-new'};
  const trace=[],posts=[];
  const storageError=new Error('Квитанция не сохранена');
  let entries={},masterCk=master.ck,byIndex=occurrence,byId=occurrence,tokens=0,receiptFailed=false;
  let clock=Date.UTC(2030,9,28);
  const showTarget=()=>{masterCk='master-new';byIndex=byId=target;};
  const W={
    folderRequest:()=>({}),parseFolder:(_parser,response)=>response,
    seriesRequest:id=>({id}),series:(_parser,response)=>response,
    occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),occurrenceRead:(_parser,response)=>response,
    occurrenceChange:(id,ck,index,times,aud)=>({id,ck,index,times,aud}),
    cancelOccurrence:(id,ck,index,aud)=>({id,ck,index,aud}),
    occurrenceAck:(_parser,response)=>response,cancelOccurrenceAck:(_parser,response)=>response,
  };
  const OrganizerWire={detailXml:detail=>({detail}),detail:(_parser,response)=>response};
  const host={
    binding:key=>key===box.key?box:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,refresh:()=>{},uuid:()=>`token-${++tokens}`,
    hash:value=>createHash('sha256').update(value).digest('hex'),
    readJournal:async()=>structuredClone(entries),
    async saveJournal(_box,next){
      const [entry]=Object.values(next);
      trace.push(entry?.state??'очистка');
      if(!lostAck&&!receiptFailed&&entry?.state==='sent'){
        receiptFailed=true;
        throw storageError;
      }
      entries=structuredClone(next);
    },
    async call(_box,_auth,method,body){
      if(method==='GetFolder'){trace.push(method);return master.folder;}
      if(method==='GetItem'){
        if(body.detail!==undefined){
          assert.equal(body.detail,occurrence.id);
          trace.push('права организатора');
          return {...byId,org:box.email,type:byId.itemType,mine:'Organizer',allDay:false,
            meeting:true,sent:true,modify:true,remove:true};
        }
        if(body.index!==undefined){
          trace.push('экземпляр по индексу');
          assert.deepEqual(body,{id:master.id,ck:masterCk,index:1});
          return {...byIndex};
        }
        if(body.id===master.id){trace.push('мастер');return {...master,ck:masterCk};}
        assert.equal(body.id,occurrence.id);
        trace.push('экземпляр по Id');
        return {...byId};
      }
      trace.push(method);
      posts.push({method,body:structuredClone(body),journal:structuredClone(entries)});
      assert.equal(method,op);
      if(posts.length===1&&lostAck){
        const error=new Error('Ответ на POST потерян');
        if(timeout)error.code='ErrorTimeoutExpired';
        throw error;
      }
      if(posts.length>1)showTarget();
      return {id:occurrence.id,slotStatus:'verified'};
    },
  };
  function boot(){
    const ctx=createContext({Intl,Date:class extends Date{static now(){return clock;}},MeetingWire:W,OrganizerWire});
    for(const [source,options] of sources)runInContext(source,ctx,options);
    return new ctx.OccurrenceController(host);
  }
  const preview=ctl=>cancel?ctl.occCancelPreview(box.key,master.id,{date,audience}):
    ctl.occPreview(box.key,master.id,{date,audience,change});
  const first=boot(),initial=await preview(first);
  trace.length=0;
  await assert.rejects(first.confirm(initial.token),error=>{
    assert.equal(error.code,'OccurrenceUncertain');
    assert.equal(error.cause,lostAck?undefined:storageError);
    return true;
  });
  assert.deepEqual(trace,[...stateReads,'pending',op,...(lostAck?[]:['sent'])]);
  const alias=first.guard(box,master.id,initial.index),pending=structuredClone(entries);
  assert.deepEqual(Object.keys(pending),[alias]);
  const {sig}=pending[alias];
  assert.equal(pending[alias].state,'pending');
  assert.equal(Object.hasOwn(pending,sig),false);
  assert.equal(first.acked?.has(sig)??false,true);
  assert.equal(posts.length,1);
  assert.deepEqual(posts[0].journal,pending);

  // Как контроль: пока ACK ещё в памяти, даже согласованные прежние чтения не разрешают POST.
  if(!lostAck){
    const {token}=await preview(first);
    trace.length=0;
    await assert.rejects(first.confirm(token),{code:'OccurrenceUncertain'});
    assert.deepEqual(trace,stateReads);
    assert.deepEqual(entries,pending);
    assert.equal(posts.length,1);
  }

  clock+=clockDelta;
  const ctl=boot();
  assert.equal(ctl.acked?.size??0,0);
  await assert.rejects(ctl.confirm(initial.token),{code:'PreviewExpired'});
  trace.length=0;
  return {trace,posts,preview:()=>preview(ctl),confirm:token=>ctl.confirm(token),
    recover:()=>ctl.occRecover(box.key,master.id,initial.index,date),journal:()=>entries,
    samePreview:()=>preview(first),sameConfirm:token=>first.confirm(token),
    sameRecover:()=>first.occRecover(box.key,master.id,initial.index,date),
    pending,showTarget,splitReads:()=>{byId=target;},
    splitTargetReads(field,other){
      showTarget();
      // Чтение по индексу должно пройти проверку слота до сравнения с чтением по ItemId.
      byId={...target,[field]:other(target[field])};
      assert.deepEqual(Object.keys(byId).filter(key=>byId[key]!==byIndex[key]),[field]);
    },
    assertReceipt(){
      assert.deepEqual(Object.keys(entries),[sig]);
      assert.equal(entries[sig].state,'sent');
      assert.equal(entries[sig].verified,true);
    },
    assertSecondPost(){
      assert.equal(posts.length,2);
      assert.equal(posts[1].method,op);
      assert.deepEqual(posts[1].body,posts[0].body);
      assert.deepEqual(Object.keys(posts[1].journal),[alias]);
      assert.equal(posts[1].journal[alias].state,'pending');
      assert.equal(posts[1].journal[alias].sig,sig);
    },
  };
}

for(const op of ['UpdateItem','DeleteItem']){
  for(const timeout of [false,true]){
    const label=timeout?'ErrorTimeoutExpired':'исключение транспорта';
    test(`${op}, ${label}: потеря ответа до ACK блокирует повтор в обоих сеансах`,async()=>{
      const h=await restartAfterUncertainWrite(op,true,{clockDelta:0,timeout});
      const same=await h.samePreview(),restarted=await h.preview();
      h.trace.length=0;
      await assert.rejects(h.sameConfirm(same.token),{code:'OccurrenceUncertain'});
      assert.deepEqual(h.trace,stateReads);
      await assert.rejects(h.confirm(restarted.token),{code:'OccurrenceUncertain'});
      assert.deepEqual(h.trace,stateReads);
      assert.deepEqual(h.journal(),h.pending);
      assert.equal(h.posts.length,1);

      h.trace.length=0;
      assert.deepEqual({...await h.sameRecover()},{applied:false,retry:true});
      assert.deepEqual(h.trace,[...stateReads,'очистка']);
      assert.deepEqual(h.journal(),{});
      assert.equal(h.posts.length,1);
      const {token}=await h.samePreview();
      assert.deepEqual({...await h.sameConfirm(token)},{accepted:true,verified:true,duplicate:false});
      h.assertSecondPost();
      h.assertReceipt();
    });
  }

  test(`${op}: после потери ответа в текущем сеансе только occRecover подтверждает цель`,async()=>{
    const h=await restartAfterUncertainWrite(op,true);
    const {token}=await h.samePreview();
    h.showTarget();
    h.trace.length=0;
    await assert.rejects(h.sameConfirm(token),{code:'OccurrenceUncertain'});
    assert.deepEqual(h.trace,stateReads);
    assert.deepEqual(h.journal(),h.pending);
    assert.equal(h.posts.length,1);

    h.trace.length=0;
    assert.deepEqual({...await h.sameRecover()},{applied:true,verified:true});
    assert.deepEqual(h.trace,[...stateReads,'sent']);
    h.assertReceipt();
    assert.equal(h.posts.length,1);
  });

  for(const lostAck of [false,true]){
    const label=`${op}, ${lostAck?'потерянный ACK':'сбой записи квитанции'}`;
    test(`${label}: прежнее состояние, occRecover снимает блокировку без POST`,async()=>{
      const h=await restartAfterUncertainWrite(op,lostAck);
      assert.deepEqual({...await h.recover()},{applied:false,retry:true});
      assert.deepEqual(h.trace,[...stateReads,'очистка']);
      assert.deepEqual(h.journal(),{});
      assert.equal(h.posts.length,1);

      const {token}=await h.preview();
      assert.equal(h.posts.length,1,'предпросмотр не отправляет POST');
      assert.deepEqual({...await h.confirm(token)},{accepted:true,verified:true,duplicate:false});
      h.assertSecondPost();
      h.assertReceipt();
      await assert.rejects(h.confirm(token),{code:'PreviewExpired'});
      assert.equal(h.posts.length,2);
    });

    test(`${label}: целевое состояние, occRecover подтверждает без POST`,async()=>{
      const h=await restartAfterUncertainWrite(op,lostAck);
      assert.equal(h.posts.length,1);
      h.showTarget();
      assert.deepEqual({...await h.recover()},{applied:true,verified:true});
      assert.deepEqual(h.trace,[...stateReads,'sent']);
      h.assertReceipt();
      await assert.rejects(h.preview(),{code:op==='DeleteItem'?'OccurrenceDeleted':'NoChange'});
      assert.equal(h.posts.length,1);
    });

    test(`${label}: чтения по индексу и Id расходятся, блокировка остаётся`,async()=>{
      const h=await restartAfterUncertainWrite(op,lostAck);
      h.splitReads();
      await assert.rejects(h.recover(),{code:'OccurrenceUncertain'});
      assert.deepEqual(h.trace,stateReads);
      assert.deepEqual(h.journal(),h.pending);
      assert.equal(h.posts.length,1);
    });

    for(const [name,field,other] of [
      ['ChangeKey экземпляра','ck',()=> 'occ-old'],
      ['время начала','start',()=>`${date}T08:45:00.000Z`],
      ['время конца','end',()=>`${date}T10:45:00.000Z`],
      ['флаг отмены','cancelled',value=>!value],
      ['RecurrenceId','recurrenceId',()=> '2030-11-04T09:00:00.000Z'],
    ]){
      test(`${label}: расходится только ${name}, блокировку снимает явный occRecover`,async()=>{
        const h=await restartAfterUncertainWrite(op,lostAck);
        const {token}=await h.preview();
        h.splitTargetReads(field,other);
        h.trace.length=0;
        assert.equal(h.posts.length,1);
        await assert.rejects(h.recover(),{code:'OccurrenceUncertain'});
        assert.deepEqual(h.trace,stateReads);
        assert.deepEqual(h.journal(),h.pending);
        assert.equal(h.posts.length,1);

        h.showTarget();
        h.trace.length=0;
        await assert.rejects(h.confirm(token),{code:'OccurrenceUncertain'});
        assert.deepEqual(h.trace,[]);
        assert.deepEqual(h.journal(),h.pending);
        assert.equal(h.posts.length,1);

        assert.deepEqual({...await h.recover()},{applied:true,verified:true});
        assert.deepEqual(h.trace,[...stateReads,'sent']);
        h.assertReceipt();
        assert.equal(h.posts.length,1);
      });
    }

    test(`${label}: после перезапуска confirm не обходит pending без occRecover`,async()=>{
      const h=await restartAfterUncertainWrite(op,lostAck);
      const {token}=await h.preview();
      assert.deepEqual(h.trace,previewReads);
      assert.deepEqual(h.journal(),h.pending);
      assert.equal(h.posts.length,1);
      h.trace.length=0;
      await assert.rejects(h.confirm(token),{code:'OccurrenceUncertain'});
      assert.deepEqual(h.trace,[]);
      assert.deepEqual(h.journal(),h.pending);
      assert.equal(h.posts.length,1);
    });

    test(`${label}: после отказа confirm только occRecover подтверждает целевое состояние`,async()=>{
      const h=await restartAfterUncertainWrite(op,lostAck);
      const {token}=await h.preview(),targetPreview=await h.preview();
      h.trace.length=0;
      await assert.rejects(h.confirm(token),{code:'OccurrenceUncertain'});
      h.showTarget();
      await assert.rejects(h.confirm(targetPreview.token),{code:'OccurrenceUncertain'});
      assert.deepEqual(h.trace,[]);
      assert.deepEqual(h.journal(),h.pending);
      assert.equal(h.posts.length,1);
      assert.deepEqual({...await h.recover()},{applied:true,verified:true});
      assert.deepEqual(h.trace,[...stateReads,'sent']);
      h.assertReceipt();
      assert.equal(h.posts.length,1);
    });
  }
}
