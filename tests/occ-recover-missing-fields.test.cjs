/* Независимые отказы восстановления: реальный контроллер и SOAP, журнал в памяти. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['zones.js','core.js','recurrence.js','meeting-wire.js','organizer-wire.js',
  'meeting-controller.js','organizer-controller.js','occurrence-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const soap='http://schemas.xmlsoap.org/soap/envelope/';
const messages='http://schemas.microsoft.com/exchange/services/2006/messages';
const types='http://schemas.microsoft.com/exchange/services/2006/types';
const owner='owner@example.invalid',folder='calendar',masterId='master',masterCk='mk',occId='occ',occCk='ok';
const first='2026-12-07',date='2026-12-14',index=2,audience='SendToNone',session='сеанс теста';
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const expected={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const hash=value=>createHash('sha256').update(value).digest('hex');
const alias=hash(JSON.stringify(['occ-lock-v1',owner,masterId,index]));

// Транспортная фикстура отдаёт готовое DOM-дерево вместо DOMParser Thunderbird.
function node(namespaceURI,localName,content=[],attrs={}){
  return {namespaceURI,localName,children:Array.isArray(content)?content:[],
    textContent:typeof content==='string'?content:'',getAttribute:key=>attrs[key]??null};
}
const t=(...args)=>node(types,...args);
const m=(...args)=>node(messages,...args);
function reply(op,container,item){
  const message=m(op+'ResponseMessage',[m('ResponseCode','NoError'),m(container,[item])],{ResponseClass:'Success'});
  return {documentElement:node(soap,'Envelope',[node(soap,'Body',[
    m(op+'Response',[m('ResponseMessages',[message])])
  ])])};
}
function calendarItem(master,times,cancelled){
  return t('CalendarItem',[
    t('ItemId',[],{Id:master?masterId:occId,ChangeKey:master?masterCk:occCk}),
    t('ParentFolderId',[],{Id:folder}),t('CalendarItemType',master?'RecurringMaster':'Occurrence'),
    t('UID','series'),t('Subject','Планёрка'),t('Start',times.start),t('End',times.end),
    t('Organizer',[t('Mailbox',[t('EmailAddress',owner)])]),t('IsMeeting','true'),
    t('IsAllDayEvent','false'),t('IsCancelled',String(cancelled)),t('StartTimeZone',[],{Id:'UTC'}),
    t('MyResponseType','Organizer'),t('MeetingRequestWasSent','true'),
    t('EffectiveRights',[t('Modify','true'),t('Delete','true')]),
    ...(master?[t('Recurrence',[
      t('WeeklyRecurrence',[t('Interval','1'),t('DaysOfWeek','Monday'),t('FirstDayOfWeek','Monday')]),
      t('NoEndRecurrence',[t('StartDate',first)])
    ])]:[t('SeriesId',[],{Id:masterId}),t('RecurrenceId',old.start)])
  ]);
}

function boot(orgOp,{field,value,applied=true}={}){
  const cancel=orgOp==='occCancel',at=Date.now();
  const sig=hash(JSON.stringify(cancel?['occ-cancel-v1',owner,masterId,masterCk,index,audience]:
    ['occ-command-v1',owner,masterId,masterCk,index,expected.start,expected.end,audience]));
  const pending={state:'pending',at,orgOp,item:masterId,ck:masterCk,folder,
    occId,occCk,recurrenceId:old.start,index,date,old,expected:cancel?null:expected,sig,audience,session};
  if(field){
    if(value===undefined)delete pending[field];
    else pending[field]=value;
  }
  const box={key:owner,email:owner,hash:'mailbox',ready:true,c:{getProperty:()=>false}};
  const calls=[],writes=[];
  let times=applied&&!cancel?expected:old;
  let bytes=Buffer.from(JSON.stringify({[alias]:pending},null,2)+'\n');
  const entries=()=>JSON.parse(bytes);
  const ctx=createContext({Intl,URL});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.OccurrenceController({
    binding:key=>key===owner?box:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>({parseFromString:doc=>doc}),uuid:()=>'token',
    session:()=>session,hash,refresh:()=>{},readJournal:async()=>entries(),
    async saveJournal(_,next){bytes=Buffer.from(JSON.stringify(next));writes.push(bytes);},
    async call(_,__,op,body){
      calls.push(op);
      if(op==='GetFolder')return reply(op,'Folders',t('CalendarFolder',[t('FolderId',[],{Id:folder})]));
      assert.equal(op,'GetItem','неожиданная команда SOAP');
      if(body.includes(`<t:ItemId Id="${masterId}"/>`)){
        return reply(op,'Items',calendarItem(true,{start:`${first}T09:00:00.000Z`,end:`${first}T09:30:00.000Z`},false));
      }
      assert.ok(body.includes(`<t:ItemId Id="${occId}"/>`)||
        body.includes(`<t:OccurrenceItemId RecurringMasterId="${masterId}" ChangeKey="${masterCk}" InstanceIndex="${index}"/>`),body);
      return reply(op,'Items',calendarItem(false,times,applied&&cancel));
    }
  });
  return {calls,writes,sig,entries,bytes:()=>Buffer.from(bytes),
    recover:()=>ctl.occRecover(owner,masterId,index,date),
    preview:()=>cancel?ctl.occCancelPreview(owner,masterId,{date,audience}):
      ctl.occPreview(owner,masterId,{date,audience,change:expected}),
    confirm:token=>ctl.confirm(token),
    shiftStart:()=>{times={...times,start:`${date}T09:15:00.000Z`};}};
}

function noSoapWrites(h){
  assert.deepEqual(h.calls.filter(op=>['UpdateItem','DeleteItem','CreateItem'].includes(op)),[]);
}
function unchanged(h,before){
  noSoapWrites(h);
  assert.equal(h.writes.length,0,'без сохранений журнала');
  assert.equal(Object.keys(h.entries()).length,Object.keys(JSON.parse(before)).length);
  assert.deepEqual(h.bytes(),before,'байты журнала не изменились');
}

for(const op of ['occChange','occCancel']){
  for(const field of ['date','sig']){
    for(const [label,value] of [['отсутствует',undefined],['пустая строка',''],['null',null],['число',42]]){
      test(`${op}: ${field} — ${label}, восстановление оставляет pending`,async()=>{
        // Сервер уже в целевом состоянии: отказ не должен маскироваться расхождением чтений.
        const h=boot(op,{field,value}),before=h.bytes();
        await assert.rejects(h.recover(),{code:'OccurrenceUncertain'});
        unchanged(h,before);
      });
    }
  }
  test(`${op}: полная запись заменяется одной проверенной квитанцией под sig`,async()=>{
    const h=boot(op);
    assert.deepEqual({...await h.recover()},{applied:true,verified:true});
    noSoapWrites(h);
    assert.equal(h.writes.length,1);
    const entries=h.entries();
    assert.deepEqual(Object.keys(entries),[h.sig]);
    assert.equal(entries[h.sig].state,'sent');
    assert.equal(entries[h.sig].verified,true);
  });
  test(`${op}: совпадающая date и сдвиг начала после предпросмотра дают Stale при confirm`,async()=>{
    const h=boot(op,{applied:false}),before=h.bytes();
    const preview=await h.preview();
    assert.equal(h.entries()[alias].date,preview.date);
    h.calls.length=0;
    h.shiftStart();
    // Оба чтения видят одинаковый сдвиг, слотовый RecurrenceId и ChangeKey не меняются.
    await assert.rejects(h.confirm(preview.token),{code:'Stale'});
    assert.deepEqual(h.calls,['GetFolder','GetFolder','GetItem','GetItem','GetItem']);
    unchanged(h,before);
  });
}
