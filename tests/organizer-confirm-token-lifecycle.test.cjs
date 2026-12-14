'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const owner='owner@example.invalid',guest='guest@example.invalid',id='meeting',folder='calendar';
const day='2030-07-01',time=hhmm=>`${day}T${hhmm}:00.000Z`;
const before={subject:'Встреча',location:'Кабинет',start:time('09:00'),end:time('09:30')};
const moved={...before,start:time('11:00'),end:time('11:30')};
const guard={spec:{start:moved.start,end:moved.end,duration:30,includeOptional:false,
  required:[guest],optional:[],resources:[],rooms:[]},optionalConflicts:[]};
const expired={code:'PreviewExpired'},slotChanged={code:'SlotChanged'};
const accepted={accepted:true,verified:true,duplicate:false};
const reads=['GetFolder','GetFolder','GetItem'],plannedReads=[...reads,'GetUserAvailability'];
const writes=op=>['saveJournal',op,'saveJournal','GetItem','saveJournal'];
const sources=['zones','core','meeting-wire','planner-wire','organizer-wire','meeting-controller','organizer-controller']
  .map(name=>{const filename=`xpi/${name}.js`;return [readFileSync(filename,'utf8'),{filename}];});

const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
  children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
  getAttribute:name=>attrs[name]??null});
const S=node('http://schemas.xmlsoap.org/soap/envelope/');
const M=node('http://schemas.microsoft.com/exchange/services/2006/messages');
const T=node('http://schemas.microsoft.com/exchange/services/2006/types');
const success={ResponseClass:'Success'};
const doc=(op,...children)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',children)])])});
const reply=(op,...children)=>doc(op,M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),...children],success)]));
const mailbox=email=>T('Mailbox',[T('EmailAddress',email)]);
const marker={PropertySetId:'93563771-67ae-4a2d-b1ef-9930fa28c864',PropertyName:'EwsTbOrganizerChange',PropertyType:'String'};
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};

function setup({master=false}={}){
  let now=Date.parse(time('08:00')),version='version-1',mark='',busy=false,cancelled=false;
  let journal={},issued=0,gate;
  const values={...before},trace=[],responses=new Map();
  const c=createContext({Date:class extends Date{static now(){return now;}}});
  for(const [source,options] of sources)runInContext(source,c,options);
  const binding={key:owner,email:owner,hash:'mailbox',gen:0,ready:true,c:{getProperty:()=>false},
    rows:[{id,title:before.subject,a:before.start,organizer:{address:owner},guests:[{address:guest}]}]};
  const itemId=()=>T('ItemId',[],{Id:id,ChangeKey:version});
  const items=(...children)=>M('Items',[T('CalendarItem',[itemId(),...children])]);
  function exchange(op,xml){
    switch(op){
      case 'GetFolder':return reply(op,M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]));
      case 'GetItem':{
        assert.match(xml,/<m:ItemIds><t:ItemId Id="meeting"\/>/);
        const fields={Subject:values.subject,Location:values.location,Start:values.start,End:values.end,
          UID:'meeting-uid',CalendarItemType:master?'RecurringMaster':'Single',IsMeeting:'true',
          IsCancelled:String(cancelled),IsRecurring:String(master),IsAllDayEvent:'false',
          MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
        return reply(op,items(T('ParentFolderId',[],{Id:folder}),...Object.entries(fields).map(([name,value])=>T(name,value)),
          T('Organizer',[mailbox(owner)]),T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),
          T('EffectiveRights',[T('Modify','true'),T('Delete','true')]),T('ResponseObjects',[T('CancelCalendarItem')]),
          ...(mark?[T('ExtendedProperty',[T('ExtendedFieldURI',[],marker),T('Value',mark)])]:[])));
      }
      case 'GetUserAvailability':{
        for(const [email,role] of [[owner,'Organizer'],[guest,'Required']])
          assert.ok(xml.includes(`<t:Address>${email}</t:Address></t:Email><t:AttendeeType>${role}</t:AttendeeType>`));
        const row=slots=>M('FreeBusyResponse',[M('ResponseMessage',[M('ResponseCode','NoError')],success),
          M('FreeBusyView',[T('FreeBusyViewType','MergedOnly'),T('MergedFreeBusy',slots)])]);
        const free='0'.repeat(96),guestSlots=busy?'0'.repeat(44)+'22'+'0'.repeat(50):free;
        return doc(op,M('FreeBusyResponseArray',[row(free),row(guestSlots)]));
      }
      case 'UpdateItem':{
        assert.ok(xml.includes(`<t:ItemId Id="${id}" ChangeKey="${version}"/>`));
        assert.ok(xml.includes(`SendMeetingInvitationsOrCancellations="${master?'SendToNone':'SendToAllAndSaveCopy'}"`));
        for(const name of master?['Subject']:['Start','End']){
          const field=name.toLowerCase();
          values[field]=new RegExp(`<t:${name}>([^<]+)</t:${name}>`).exec(xml)[1];
          assert.equal(values[field],master?'Новая тема':moved[field]);
        }
        if(!master)mark=/<t:Value>([a-f0-9]{64})<\/t:Value>/.exec(xml)[1];
        version='version-2';
        return reply(op,items(),...(master?[M('ConflictResults',[T('Count','0')])]:[]));
      }
      case 'CreateItem':
        assert.match(xml,/<t:CancelCalendarItem><t:ReferenceItemId Id="meeting" ChangeKey="version-1"\/>/);
        cancelled=true;
        return reply(op,M('Items',[T('CancelCalendarItem',[itemId()])]));
      default:assert.fail('Неожиданный SOAP-вызов: '+op);
    }
  }
  async function pauseAt(op){
    if(gate?.op!==op)return;
    const {started,release}=gate;
    gate=null;
    started.resolve();
    await release.promise;
  }
  const ctl=new c.OrganizerController({
    binding:key=>key===owner?binding:null,offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
    uuid:()=>`token-${++issued}`,hash:value=>createHash('sha256').update(value).digest('hex'),refresh(){},
    readJournal:async()=>structuredClone(journal),
    async saveJournal(_binding,entries){journal=structuredClone(entries);trace.push('saveJournal');await pauseAt('saveJournal');},
    parser:()=>({parseFromString:key=>responses.get(key)}),
    async call(b,_auth,op,xml){
      assert.equal(b,binding);
      const key=String(trace.push(op));
      await pauseAt(op);
      responses.set(key,exchange(op,xml));
      return key;
    },
  });
  return {ctl,trace,journal:()=>journal,setBusy:value=>{busy=value;},at:value=>{now=value;},
    pause(op){
      const started=deferred(),release=deferred();
      gate={op,started,release};
      return {started:started.promise,resume:release.resolve};
    },
    async preview(kind='change',planned=true){
      const {stamp}=master?{stamp:ctl.versionStamp(binding,await ctl.orgDetail(await ctl.io(owner),id))}:
        await ctl.orgInspect(owner,id);
      const view=master?await ctl.orgMasterPreview(owner,id,stamp,{subject:'Новая тема',audience:'SendToNone'}):
        await ctl.orgPreview(owner,id,stamp,kind,kind==='cancel'?{reason:''}:moved,planned?guard:undefined);
      trace.length=0;
      return view.token;
    },
  };
}

const journalStates=h=>Object.values(h.journal()).map(e=>e.state);
const assertIdle=h=>{assert.equal(h.ctl.previews.size,0);assert.equal(h.ctl.locks.size,0);};
async function waitForPause(gate,confirmation){
  await Promise.race([gate.started,confirmation.then(()=>assert.fail('Подтверждение завершилось до контрольной паузы'))]);
}

test('Одновременные confirm одного токена делают ровно одну запись',async()=>{
  const h=setup(),token=await h.preview(),gate=h.pause('UpdateItem');
  const first=h.ctl.confirm(token),second=assert.rejects(h.ctl.confirm(token),expired);
  try{
    await waitForPause(gate,first);
    await second;
    assert.deepEqual(h.trace,[...plannedReads,'saveJournal','UpdateItem']);
    assert.deepEqual(journalStates(h),['pending']);
    assert.ok(h.ctl.previews.has(token));
  }finally{gate.resume();}
  assert.deepEqual({...await first},accepted);
  assert.deepEqual(h.trace,[...plannedReads,...writes('UpdateItem')]);
  assert.deepEqual(journalStates(h),['sent']);
  assertIdle(h);
});

test('Повтор после успешной записи возвращает PreviewExpired без SOAP и записи журнала',async()=>{
  const h=setup(),token=await h.preview();
  assert.deepEqual({...await h.ctl.confirm(token)},accepted);
  assert.deepEqual(h.trace,[...plannedReads,...writes('UpdateItem')]);
  const from=h.trace.length;
  await assert.rejects(h.ctl.confirm(token),expired);
  assert.deepEqual(h.trace.slice(from),[]);
  assert.deepEqual(journalStates(h),['sent']);
  assertIdle(h);
});

test('Отзыв после сохранения pending, но до SOAP-записи, откатывает журнал',async()=>{
  const h=setup(),token=await h.preview(),gate=h.pause('saveJournal');
  const confirmation=h.ctl.confirm(token),rejected=assert.rejects(confirmation,expired);
  try{
    await waitForPause(gate,confirmation);
    assert.deepEqual(journalStates(h),['pending']);
    assert.equal(h.ctl.revokePreviews(owner),1);
  }finally{gate.resume();}
  await rejected;
  assert.deepEqual(h.trace,[...plannedReads,'saveJournal','saveJournal']);
  assert.deepEqual(h.journal(),{});
  assertIdle(h);
});

test('Отозванный во время проверки слот не возвращает токен даже при SlotChanged',async()=>{
  const h=setup(),token=await h.preview(),gate=h.pause('GetUserAvailability');
  h.setBusy(true);
  const confirmation=h.ctl.confirm(token),rejected=assert.rejects(confirmation,slotChanged);
  try{
    await waitForPause(gate,confirmation);
    assert.equal(h.ctl.revokePreviews(owner),1);
  }finally{gate.resume();}
  await rejected;
  await assert.rejects(h.ctl.confirm(token),expired);
  assert.deepEqual(h.trace,plannedReads);
  assert.deepEqual(h.journal(),{});
  assertIdle(h);
});

function observeConsumption(h,token){
  const submit=h.ctl.submit;
  let calls=0;
  h.ctl.submit=function(p){
    calls++;
    assert.equal(this.previews.has(token),false,'Токен должен быть израсходован до submit');
    return submit.call(this,p);
  };
  return ()=>assert.equal(calls,1);
}

test('SlotChanged сохраняет только токен с планом; ручной режим расходует новый токен до submit',async()=>{
  const h=setup(),token=await h.preview(),intent=h.ctl.previews.get(token);
  h.setBusy(true);
  await assert.rejects(h.ctl.confirm(token),slotChanged);
  assert.deepEqual(h.trace,plannedReads);
  assert.deepEqual(h.journal(),{});
  assert.strictEqual(h.ctl.previews.get(token),intent);
  assert.ok(intent.plan);
  assert.equal(h.ctl.locks.size,0);
  const manual=await h.preview('change',false),called=observeConsumption(h,manual);
  assert.notEqual(manual,token);
  assert.ok(!h.ctl.previews.get(manual).plan);
  assert.deepEqual({...await h.ctl.confirm(manual)},accepted);
  called();
  assert.deepEqual(h.trace,[...reads,...writes('UpdateItem')]);
  assert.deepEqual(journalStates(h),['sent']);
  assert.strictEqual(h.ctl.previews.get(token),intent);
  assert.equal(h.ctl.revokePreviews(owner),1);
  assertIdle(h);
});

test('Запланированный токен при expires === now истекает без SOAP',async()=>{
  const h=setup(),token=await h.preview();
  h.at(h.ctl.previews.get(token).expires);
  await assert.rejects(h.ctl.confirm(token),expired);
  assert.deepEqual(h.trace,[]);
  assert.deepEqual(h.journal(),{});
  assertIdle(h);
});

for(const [kind,op] of [['masterChange','UpdateItem'],['cancel','CreateItem'],['change','UpdateItem']]){
  test(`${kind} без плана сохраняет расход токена и запись по базовому пути`,async()=>{
    const h=setup({master:kind==='masterChange'}),token=await h.preview(kind,false),called=observeConsumption(h,token);
    assert.ok(!h.ctl.previews.get(token).plan);
    const confirmation=h.ctl.confirm(token);
    assert.equal(h.ctl.previews.has(token),false);
    await assert.rejects(h.ctl.confirm(token),expired);
    assert.deepEqual({...await confirmation},kind==='cancel'?{...accepted,slotStatus:'verified'}:accepted);
    called();
    assert.deepEqual(h.trace,[...reads,...writes(op)]);
    assert.deepEqual(journalStates(h),['sent']);
    assertIdle(h);
  });
}
