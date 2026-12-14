'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const scripts=['zones.js','core.js','recurrence.js','meeting-wire.js','meeting-controller.js',
  'organizer-controller.js','occurrence-controller.js','api.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const ns={s:'http://schemas.xmlsoap.org/soap/envelope/',
  m:'http://schemas.microsoft.com/exchange/services/2006/messages',
  t:'http://schemas.microsoft.com/exchange/services/2006/types'};
const owner='owner@example.invalid',folder='calendar-id',masterId='master',occId='occ';
const ck='mk',occCk='ok',first='2026-12-07',date='2026-12-14',index=2,audience='SendToNone';
const slot=(day,hour)=>({start:`${day}T${hour}:00:00.000Z`,end:`${day}T${hour}:30:00.000Z`});
const old=slot(date,'09'),change=slot(date,'10'),other=slot(date,'11');
const copy=value=>JSON.parse(JSON.stringify(value));
const hash=value=>createHash('sha256').update(value).digest('hex');

// Вместо DOMParser Gecko — дерево того же синтетического SOAP, который проходит через fetch.
function element(prefix,localName,content=[],attrs={}){
  const children=Array.isArray(content)?content:[],text=typeof content==='string'?content:'';
  const tag=`${prefix}:${localName}`;
  const attributes=Object.entries(attrs).map(([k,v])=>` ${k}="${v}"`).join('');
  const descendants=()=>children.flatMap(child=>[child,...child.descendants()]);
  return {namespaceURI:ns[prefix],localName,children,textContent:text,descendants,
    getAttribute:key=>attrs[key]??null,
    getElementsByTagNameNS:(uri,name)=>descendants().filter(n=>n.namespaceURI===uri&&n.localName===name),
    xml:`<${tag}${attributes}>${text}${children.map(n=>n.xml).join('')}</${tag}>`};
}
const m=(...args)=>element('m',...args),t=(...args)=>element('t',...args);
function reply(op,payload,code='NoError'){
  const message=m(op+'ResponseMessage',[m('ResponseCode',code),...(payload?[payload]:[])],
    {ResponseClass:code==='NoError'?'Success':'Error'});
  return element('s','Envelope',[element('s','Body',[m(op+'Response',[m('ResponseMessages',[message])])])],
    Object.fromEntries(Object.entries(ns).map(([k,v])=>['xmlns:'+k,v])));
}
function calendarItem(master,times,key){
  return t('CalendarItem',[
    t('ItemId',[],{Id:master?masterId:occId,ChangeKey:key}),t('ParentFolderId',[],{Id:folder}),
    t('CalendarItemType',master?'RecurringMaster':'Occurrence'),t('UID','series'),t('Subject','Планёрка'),
    t('Start',times.start),t('End',times.end),t('IsMeeting','true'),t('IsAllDayEvent','false'),
    t('IsCancelled','false'),t('Organizer',[t('Mailbox',[t('EmailAddress',owner)])]),
    ...(master?[t('StartTimeZone',[],{Id:'UTC'}),t('Recurrence',[
      t('WeeklyRecurrence',[t('Interval','1'),t('DaysOfWeek','Monday'),t('FirstDayOfWeek','Monday')]),
      t('NoEndRecurrence',[t('StartDate',first)])
    ])]:[t('SeriesId',[],{Id:masterId}),t('RecurrenceId',old.start)])
  ]);
}

function setup(version,state,{pending=true,serverOccCk=occCk}={}){
  const calls=[],fetches=[],documents=new Map(),journalSaves=[];
  const folderReply=reply('GetFolder',m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:folder})])]));
  const itemReply=item=>reply('GetItem',m('Items',[item]));
  const masterReply=itemReply(calendarItem(true,slot(first,'09'),ck));
  const occReply=itemReply(calendarItem(false,state==='applied'?change:state==='uncertain'?other:old,serverOccCk));
  const missingReply=reply('GetItem',null,'ErrorItemNotFound');
  const window={AbortController,TextDecoder,fetch:async(_url,{headers,body})=>{
    const action=headers.SOAPAction;
    fetches.push({action,body});
    const op=action.slice(action.lastIndexOf('/')+1,-1);
    let root;
    if(op==='GetFolder')root=folderReply;
    else if(op==='GetItem'&&body.includes(`<t:ItemId Id="${masterId}"/>`))root=masterReply;
    else if(op==='GetItem'&&body.includes(`<t:OccurrenceItemId RecurringMasterId="${masterId}" ChangeKey="${ck}" InstanceIndex="${index}"/>`))root=occReply;
    else if(op==='GetItem'&&body.includes(`<t:ItemId Id="${occId}"/>`))root=state==='missing'?missingReply:occReply;
    else throw new Error('Неожиданный SOAPAction или адрес элемента: '+action);
    documents.set(root.xml,{documentElement:root});
    let done=false;
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
      if(done)return {done:true};
      done=true;
      return {done:false,value:Buffer.from(root.xml,'utf8')};
    }})}};
  }};
  const ctx=vm.createContext({URL,Intl,
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}},setTimeout,clearTimeout})},
    Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
      wm:{getMostRecentWindow:()=>window}}
  });
  for(const [source,options] of scripts)vm.runInContext(source,ctx,options);
  const {Ews:E,ewsReader:Api}=ctx;
  const api=Object.assign(Object.create(Api.prototype),{E,closed:false,ensure:async()=>{}});
  const binding={key:owner,email:owner,hash:'mailbox',ready:true,c:{getProperty:()=>false},
    url:'https://ews.example.invalid/'};
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===owner?binding:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>({parseFromString:xml=>documents.get(xml)}),hash,refresh:()=>{},
    readJournal:async()=>copy(entries),saveJournal:async(_b,next)=>{entries=copy(next);journalSaves.push(entries);},
    call(b,auth,op,body){calls.push({op,body});return api.call(b,auth,op,body);}
  });
  api.meet=ctl;
  const alias=ctl.guard(binding,masterId,index),sig=ctl.sig(binding,masterId,ck,index,change,audience);
  const record={state:'pending',at:Date.now(),session:'предыдущий сеанс',orgOp:'occChange',item:masterId,
    ck,folder,occId,occCk,recurrenceId:old.start,index,date,title:'Планёрка',old,expected:change,sig,audience};
  let entries=pending?copy({[alias]:record}):{};
  const draft={kind:'occurrence',key:owner,id:masterId,ck,folder,occId,occCk,recurrenceId:old.start,
    index,date,old,change,audience};
  return {calls,fetches,journalSaves,sig,draft,ctl,entries:()=>copy(entries),
    fault:code=>error=>error instanceof E.Fault&&error.code===code,
    action:op=>`"${E.m}/${op}"`,recover:()=>ctl.occRecover(owner,masterId,index,date),
    recoverViaApi:()=>api.meetCall('occRecover',owner,masterId,index,date)};
}

const readOps=['GetFolder','FindItem','GetItem']; // Календарные чтения из allowlist в api.js.
const recoveryOps=['GetFolder','GetFolder','GetItem','GetItem','GetItem'];
function assertReadOnly(h){
  // Замена чтения записью ломает проверку вызовов даже при блокировке до fetch на 163.
  // Подмена только тела при прежнем SOAPAction ломает проверку XML.
  assert.deepEqual(h.calls.filter(({op})=>!readOps.includes(op)),[],'запись не вызвана');
  for(const {body} of [...h.calls,...h.fetches])assert.doesNotMatch(body,/<(?:[\w.-]+:)?(?:UpdateItem|DeleteItem)\b/);
  assert.deepEqual(h.calls.map(({op})=>op),recoveryOps);
  assert.deepEqual(h.fetches.map(({action})=>action),recoveryOps.map(h.action));
}

for(const version of ['163.0','140.15.0']){
  test(`${version}: применённое изменение подтверждается чтением, pending заменяется квитанцией`,async()=>{
    const h=setup(version,'applied');
    assert.deepEqual({...await h.recoverViaApi()},{applied:true,verified:true});
    assertReadOnly(h);
    assert.equal(h.journalSaves.length,1);
    const entries=h.entries();
    assert.deepEqual(Object.keys(entries),[h.sig]);
    assert.equal(entries[h.sig].state,'sent');
    assert.equal(entries[h.sig].verified,true);
  });

  test(`${version}: исходное состояние снимает pending без автоповтора; старый черновик даёт Stale`,async()=>{
    const h=setup(version,'original',{serverOccCk:'new-ok'});
    // occRecover сообщает retry, а не Stale. Stale получает явный повтор со старым ChangeKey.
    assert.deepEqual({...await h.recoverViaApi()},{applied:false,retry:true});
    assertReadOnly(h);
    assert.deepEqual(h.entries(),{});
    h.calls.length=0;
    h.fetches.length=0;
    await assert.rejects(h.ctl.occSubmit(h.draft),h.fault('Stale'));
    assertReadOnly(h);
    assert.deepEqual(h.entries(),{});
  });

  for(const [state,label] of [['missing','элемент исчез по ItemId'],['uncertain','время не совпало ни с исходным, ни с целевым']]){
    test(`${version}: ${label} — OccurrenceUncertain, pending сохраняется`,async()=>{
      const h=setup(version,state),before=h.entries();
      await assert.rejects(h.recover(),h.fault('OccurrenceUncertain'));
      assertReadOnly(h);
      assert.equal(h.journalSaves.length,0);
      assert.deepEqual(h.entries(),before);
    });
  }
}

for(const [kind,op] of [['occurrence','UpdateItem'],['occCancel','DeleteItem']]){
  test(`163.0: прямой occSubmit блокирует ${op} до fetch`,async()=>{
    const h=setup('163.0','original',{pending:false}),draft={...h.draft,kind};
    const state=await h.ctl.occState(await h.ctl.io(owner),draft);
    assertReadOnly(h);
    // Предварительные чтения штатно доходят до fetch. Передаём уже прочитанное состояние,
    // чтобы отдельно проверить прямой вызов occSubmit и ноль SOAP-запросов на этапе записи.
    h.ctl.occState=async()=>state;
    h.calls.length=0;
    h.fetches.length=0;
    // Без проверки версии в транспорте нарушаются и Unavailable, и ноль вызовов fetch.
    const rejected=assert.rejects(h.ctl.occSubmit(draft),h.fault('Unavailable'));
    await rejected.finally(()=>{
      assert.deepEqual(h.calls.map(call=>call.op),[op]);
      assert.deepEqual(h.fetches,[]);
    });
    assert.deepEqual(h.entries(),{});
  });
}
