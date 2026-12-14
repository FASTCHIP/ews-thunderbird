'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js','api.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const date='2030-10-25',email='owner@example.invalid',audience='SendToNone';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const other={start:`${date}T11:00:00.000Z`,end:`${date}T11:30:00.000Z`};
const reads=['GetFolder','GetFolder','GetItem:master','GetItem:index','GetItem:occ'];
const passthrough=(_parser,response)=>response;
class ExtensionError extends Error{}

function setup(op,serverCode,{target=false}={}){
  const cancel=op==='DeleteItem';
  const box={key:'box',hash:'box',email,ready:true,c:{getProperty:()=>false}};
  const master={id:'master',ck:'master-key',uid:'series-uid',folder:'calendar',itemType:'RecurringMaster',
    organizer:email,guests:[],subject:'Серия',recurrence:{type:'Daily',interval:1},...old};
  const occ={...master,id:'occ',ck:'occ-key',itemType:'Occurrence',seriesId:master.id,
    recurrenceId:old.start,cancelled:false};
  const changed={...occ,ck:'occ-new-key',...(target?(cancel?{cancelled:true}:change):other)};
  const initial={unrelated:{state:'sent',at:Date.now(),verified:true}};
  let serverOccurrence=occ;
  const ctx=createContext({
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{
      ExtensionAPI:class{},EventManager:class{api(){return {};}},
    }})},
    Services:{appinfo:{version:'140.0'},vc:{compare:()=>-1}},
    MeetingWire:{
      folderRequest:()=>null,parseFolder:passthrough,seriesRequest:id=>({id}),
      occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),series:passthrough,occurrenceRead:passthrough,
      occurrenceChange:()=>null,cancelOccurrence:()=>null,
      occurrenceAck:passthrough,cancelOccurrenceAck:passthrough,
    },
    OrganizerWire:{
      detailXml:id=>({id}),detail:(_parser,item)=>({...item,type:item.itemType,org:item.organizer,
        mine:'Organizer',allDay:false,meeting:true,sent:true,cancelled:false,modify:true,remove:true}),
    },
  });
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const Fault=runInContext('Ews.Fault',ctx);
  const statusText=runInContext('statusText',ctx);

  function client(seed){
    let entries=structuredClone(seed);
    const journal=()=>structuredClone(entries);
    const calls=[],posts=[],refreshes=[],saves=[],seen=[];
    const ctl=new ctx.OccurrenceController({
      binding:key=>key===box.key?box:null,offline:()=>false,ownerStillMatches:()=>true,
      credentials:async()=>null,parser:()=>null,uuid:()=>'token',hash:value=>value,
      readJournal:async()=>journal(),async saveJournal(_box,next){
        entries=structuredClone(next);
        saves.push(journal());
      },
      refresh:key=>refreshes.push({key,journal:journal()}),
      async call(_box,_auth,method,body){
        calls.push(method==='GetItem'?(body?.index!==undefined?'GetItem:index':'GetItem:'+body?.id):method);
        if(method==='GetFolder')return master.folder;
        if(method==='UpdateItem'||method==='DeleteItem'){
          posts.push(journal());
          assert.equal(method,op);
          // Между последним чтением и отказом серверное состояние уже другое.
          // Фикстура не связывает эту перемену с результатом отклонённой команды.
          serverOccurrence=changed;
          throw new Fault(serverCode);
        }
        assert.equal(method,'GetItem');
        if(body.index!==undefined){
          assert.deepEqual(body,{id:master.id,ck:master.ck,index:1});
        }else{
          assert.ok(body.id===master.id||body.id===occ.id);
          if(body.id===master.id)return {...master};
        }
        const snapshot={...serverOccurrence};
        seen.push(snapshot);
        return snapshot;
      },
    });
    ctl.slot=()=>({index:1,start:old.start});
    const extension=new ctx.ewsReader();
    extension.ensure=async()=>{};
    extension.meet=ctl;
    const api=extension.getAPI({}).ewsReader;
    return {api,calls,posts,refreshes,saves,seen,journal,alias:ctl.guard(box,master.id,1),
      async preview(){
        const result=cancel?await api.occCancelPreview(box.key,master.id,{date,audience}):
          await api.occPreview(box.key,master.id,{date,change,audience});
        calls.length=0;seen.length=0;
        return result.token;
      },
      confirm:token=>ctl.confirm(token),recover:()=>ctl.occRecover(box.key,master.id,1,date),
    };
  }
  return {h:client(initial),client,initial,occ,changed,statusText,key:box.key};
}

function assertPost(h,op,initial,occ){
  assert.deepEqual(h.calls,[...reads,op],'после POST нет контрольного чтения или повторной записи');
  assert.deepEqual(h.seen,[occ,occ],'снимки последнего чтения не переписываются');
  const pending=h.saves[0],record=pending[h.alias];
  assert.equal(record.state,'pending');
  assert.equal(record.occCk,occ.ck);
  assert.deepEqual(record.old,old);
  assert.deepEqual(pending,{...initial,[h.alias]:record});
  assert.deepEqual(h.posts,[pending],'один POST после фиксации pending');
  return pending;
}

/* Мутации, которые ломают проверки (без изменения исходников):
   - Прочитать экземпляр, повторить POST или запросить refresh после распознанного отказа.
   - Дописать в statusText или публичную ошибку обещание об откате, неизменности или неотправке.
   - Оставить pending после распознанного отказа, удалить прежнюю запись или выдать квитанцию.
   - При occRecover вернуть успех без чтения либо принять постороннее время за цель/старое время.
   - Очистить pending при неизвестном отказе или пропустить/удвоить его refresh. */
const cases=[
  ['Authentication','Authentication','Нужен вход в EWS','Сначала войдите в EWS через настройки дополнения.'],
  ['Unavailable','Unavailable','Ошибка: Unavailable','Календарь недоступен или Thunderbird работает без сети.'],
  ['ErrorStaleObject','Stale','Ошибка: Stale','Организатор или Exchange изменил встречу. Откройте её заново.'],
];
const claims=/не\s+изменил(?:ось|ась|ся|ись)|отменен[оаы]?|не\s+отправлен[оаы]?/iu;

for(const op of ['UpdateItem','DeleteItem']){
  for(const [serverCode,code,status,message] of cases){
    test(`${op}: ${serverCode} — нейтральный отказ без контрольного чтения и refresh`,async()=>{
      const {h,client,initial,occ,changed,statusText}=setup(op,serverCode);
      const token=await h.preview();
      await assert.rejects(h.api.meetConfirm(token),error=>{
        assert.ok(error instanceof ExtensionError);
        assert.doesNotMatch(error.message,claims);
        assert.equal(error.message,message,'API сообщает отказ, не добавляя вывод о результате команды');
        return true;
      });
      for(const [statusCode,expected] of [[code,status],...(serverCode===code?[]:[[serverCode,'Ошибка: ErrorStaleObject']])]){
        const text=statusText({code:statusCode});
        assert.doesNotMatch(text,claims);
        assert.equal(text,expected);
      }
      const pending=assertPost(h,op,initial,occ);
      assert.deepEqual(h.saves,[pending,initial]);
      assert.deepEqual(h.journal(),initial);
      assert.deepEqual(h.refreshes,[]);

      // В очищенном журнале восстанавливать нечего: occRecover требует pending.
      await assert.rejects(h.recover(),{code:'NothingPending'});
      assert.deepEqual(h.calls,[...reads,op]);
      assert.deepEqual(h.saves,[pending,initial]);
      assert.deepEqual(h.refreshes,[]);

      // Отдельный клиент с копией снимка до очистки проверяет тот же слот явно.
      // Основной журнал не восстанавливаем из копии и не делаем выводов из самого отказа.
      const saved=client(pending);
      await assert.rejects(saved.recover(),{code:'OccurrenceUncertain'});
      assert.deepEqual(saved.calls,reads);
      assert.deepEqual(saved.seen,[changed,changed]);
      assert.deepEqual(saved.journal(),pending);
      assert.deepEqual(saved.saves,[]);
      assert.deepEqual(saved.refreshes,[]);
      assert.deepEqual(h.journal(),initial);
    });
  }

  test(`${op}: неизвестный отказ оставляет pending и запрашивает один refresh`,async()=>{
    const {h,initial,occ,changed,key}=setup(op,'ErrorSyntheticUnknown',{target:true});
    const token=await h.preview();
    await assert.rejects(h.confirm(token),{code:'OccurrenceUncertain'});
    const pending=assertPost(h,op,initial,occ);
    assert.deepEqual(h.journal(),pending);
    assert.deepEqual(h.saves,[pending]);
    assert.deepEqual(h.refreshes,[{key,journal:pending}]);

    // Только явное чтение может подтвердить совпадение с целью, не происхождение перемены.
    assert.deepEqual({...await h.recover()},{applied:true,verified:true});
    assert.deepEqual(h.calls,[...reads,op,...reads]);
    assert.deepEqual(h.seen,[occ,occ,changed,changed]);
    assert.deepEqual(h.posts,[pending]);
    const sig=pending[h.alias].sig,receipt=h.journal()[sig];
    assert.ok(Number.isFinite(receipt?.at));
    const final={...initial,[sig]:{state:'sent',at:receipt.at,verified:true}};
    assert.deepEqual(h.journal(),final);
    assert.deepEqual(h.saves,[pending,final]);
    assert.deepEqual(h.refreshes,[{key,journal:pending},{key,journal:final}]);
  });
}
