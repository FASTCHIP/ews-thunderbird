'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const owner='owner@example.invalid',guest='guest@example.invalid',room='room@example.invalid';
const id='meeting',folder='calendar',ck='version-1',day='2030-07-01';
const time=hhmm=>`${day}T${hhmm}:00.000Z`;
const before={subject:'Встреча',location:'Переговорная',start:time('09:00'),end:time('09:30')};
const change={...before,start:time('11:00'),end:time('11:30')};
const guard={spec:{start:change.start,end:change.end,duration:30,includeOptional:false,
  required:[guest],optional:[],resources:[room],rooms:[room]},optionalConflicts:[]};
const confirmReads=['GetFolder','GetFolder','GetItem','GetUserAvailability'];
const expired={code:'PreviewExpired'},slotChanged={code:'SlotChanged'};
const sources=['zones','core','meeting-wire','planner-wire','organizer-wire','meeting-controller','organizer-controller']
  .map(name=>{const filename=`xpi/${name}.js`;return [readFileSync(filename,'utf8'),{filename}];});

const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
  children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
  getAttribute:name=>attrs[name]??null});
const S=node('http://schemas.xmlsoap.org/soap/envelope/');
const M=node('http://schemas.microsoft.com/exchange/services/2006/messages');
const T=node('http://schemas.microsoft.com/exchange/services/2006/types');
const doc=(op,...children)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',children)])])});
const success={ResponseClass:'Success'};
function reply(op,...children){
  return doc(op,M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),...children],success)]));
}
const mailbox=email=>T('Mailbox',[T('EmailAddress',email)]);
const attendee=email=>T('Attendee',[mailbox(email)]);
const itemId=version=>T('ItemId',[],{Id:id,ChangeKey:version});
const marker={PropertySetId:'93563771-67ae-4a2d-b1ef-9930fa28c864',PropertyName:'EwsTbOrganizerChange',PropertyType:'String'};

function setup(){
  const ctx=createContext({Date:class extends Date{static now(){return Date.parse('2030-07-01T08:00:00Z');}}});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const trace=[],responses=new Map(),values={...before};
  let version=ck,mark='',busy=false,journal={},issued=0;
  const b={key:owner,email:owner,hash:'mailbox',gen:0,ready:true,c:{getProperty:()=>false},
    rows:[{id,title:before.subject,a:before.start,organizer:{address:owner},guests:[{address:guest},{address:room}]}]};
  function exchange(op,xml){
    switch(op){
      case 'GetFolder':return reply(op,M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]));
      case 'GetItem':{
        assert.match(xml,/<m:ItemIds><t:ItemId Id="meeting"\/>/);
        const fields={Subject:values.subject,Location:values.location,Start:values.start,End:values.end,
          UID:'meeting-uid',CalendarItemType:'Single',IsMeeting:'true',IsCancelled:'false',IsRecurring:'false',
          IsAllDayEvent:'false',MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
        return reply(op,M('Items',[T('CalendarItem',[itemId(version),T('ParentFolderId',[],{Id:folder}),
          ...Object.entries(fields).map(([name,value])=>T(name,value)),T('Organizer',[mailbox(owner)]),
          T('RequiredAttendees',[attendee(guest)]),T('Resources',[attendee(room)]),
          T('EffectiveRights',[T('Modify','true')]),...(mark?[T('ExtendedProperty',[T('ExtendedFieldURI',[],marker),T('Value',mark)])]:[])])]));
      }
      case 'GetUserAvailability':{
        const data=(email,role)=>`<t:Address>${email}</t:Address></t:Email><t:AttendeeType>${role}</t:AttendeeType>`;
        for(const [email,role] of [[owner,'Organizer'],[guest,'Required'],[room,'Room']])assert.ok(xml.includes(data(email,role)));
        const row=slots=>M('FreeBusyResponse',[M('ResponseMessage',[M('ResponseCode','NoError')],success),
          M('FreeBusyView',[T('FreeBusyViewType','MergedOnly'),T('MergedFreeBusy',slots)])]);
        const free='0'.repeat(96),roomSlots=busy?'0'.repeat(44)+'22'+'0'.repeat(50):free;
        return doc(op,M('FreeBusyResponseArray',[row(free),row(free),row(roomSlots)]));
      }
      case 'UpdateItem':{
        assert.ok(xml.includes(`<t:ItemId Id="${id}" ChangeKey="${version}"/>`));
        assert.match(xml,/ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToAllAndSaveCopy"/);
        assert.deepEqual([...xml.matchAll(/<t:FieldURI FieldURI="([^"]+)"/g)].map(m=>m[1]).sort(),['calendar:End','calendar:Start']);
        assert.doesNotMatch(xml,/<t:(Subject|Location|RequiredAttendees|OptionalAttendees|Resources|Body|StartTimeZone|EndTimeZone)[ >]/);
        for(const name of ['Start','End'])values[name.toLowerCase()]=new RegExp(`<t:${name}>([^<]+)</t:${name}>`).exec(xml)[1];
        mark=/<t:Value>([a-f0-9]{64})<\/t:Value>/.exec(xml)[1];
        version='version-2';
        return reply(op,M('Items',[T('CalendarItem',[itemId(version)])]));
      }
      default:assert.fail('Неожиданный SOAP-вызов: '+op);
    }
  }
  const ctl=new ctx.OrganizerController({
    binding:key=>key===owner?b:null,offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
    uuid:()=>`token-${++issued}`,hash:value=>createHash('sha256').update(value).digest('hex'),refresh(){},
    readJournal:async()=>structuredClone(journal),
    saveJournal:async(_b,entries)=>{trace.push({op:'saveJournal'});journal=structuredClone(entries);},
    parser:()=>({parseFromString:key=>responses.get(key)}),
    async call(binding,_auth,op,xml){
      assert.equal(binding,b);const key=String(trace.push({op,xml}));
      responses.set(key,exchange(op,xml));return key;
    },
  });
  return {ctl,trace,values,setBusy:value=>{busy=value;},journal:()=>journal,
    async preview(){
      const {stamp}=await ctl.orgInspect(owner,id);
      return ctl.orgPreview(owner,id,stamp,'change',{...change},guard);
    }};
}

const ops=(h,from=0)=>h.trace.slice(from).map(({op})=>op);
test('Занятая после предпросмотра переговорная блокирует запись, не расходуя токен',async()=>{
  const h=setup(),{token}=await h.preview();
  assert.deepEqual(ops(h),['GetFolder','GetFolder','GetItem',...confirmReads]);
  const plannedRequest=h.trace.at(-1).xml;
  h.setBusy(true);
  for(let i=0;i<2;i++){
    const from=h.trace.length;
    await assert.rejects(h.ctl.confirm(token),slotChanged);
    assert.deepEqual(ops(h,from),confirmReads);
    assert.equal(h.trace.at(-1).xml,plannedRequest,'Повтор не должен отключать проверку или менять слот');
    assert.deepEqual(h.journal(),{});
    assert.deepEqual(h.values,before);
  }
  h.setBusy(false);
  const from=h.trace.length;
  assert.deepEqual({...await h.ctl.confirm(token)},{accepted:true,verified:true,duplicate:false});
  assert.deepEqual(ops(h,from),[...confirmReads,'saveJournal','UpdateItem','saveJournal','GetItem','saveJournal']);
  assert.equal(h.trace[from+confirmReads.length-1].xml,plannedRequest);
  assert.deepEqual(h.values,change);
  assert.equal(ops(h).filter(op=>op==='UpdateItem').length,1);
  const after=h.trace.length;
  await assert.rejects(h.ctl.confirm(token),expired);
  assert.deepEqual(ops(h,after),[]);
});

test('Отзыв сохранённого после SlotChanged токена не позволяет записать даже свободный слот',async()=>{
  const h=setup(),{token}=await h.preview();
  h.setBusy(true);
  await assert.rejects(h.ctl.confirm(token),slotChanged);
  assert.equal(h.ctl.revokePreviews(owner),1);
  h.setBusy(false);
  const from=h.trace.length;
  await assert.rejects(h.ctl.confirm(token),expired);
  assert.deepEqual(ops(h,from),[]);
  assert.deepEqual(h.journal(),{});
});
