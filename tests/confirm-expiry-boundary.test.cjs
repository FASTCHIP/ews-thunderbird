'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const owner='owner@example.invalid',guest='guest@example.invalid',id='meeting',folder='calendar';
const time=hhmm=>`2030-07-01T${hhmm}:00.000Z`;
const issuedAt=Date.parse(time('08:00')),ttl=5*60*1000;
const initial={subject:'Встреча',location:'Кабинет',start:time('09:00'),end:time('09:30')};
const moved={...initial,start:time('11:00'),end:time('11:30')};
const guard={spec:{start:moved.start,end:moved.end,duration:30,includeOptional:false,
  required:[guest],optional:[],resources:[],rooms:[]},optionalConflicts:[]};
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

function setup(kind,planned){
  const master=kind==='masterChange',create=kind==='meetingCreate';
  let now=issuedAt,version='version-1',cancelled=false,mark='',journal={};
  const values={...initial},soap=[],saves=[],responses=new Map();
  const ctx=createContext({Date:class extends Date{static now(){return now;}}});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const binding={key:owner,email:owner,hash:'mailbox',gen:0,ready:true,c:{getProperty:()=>false},
    rows:[{id,title:initial.subject,a:initial.start,organizer:{address:owner},guests:[{address:guest}]}]};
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
        const free=()=>M('FreeBusyResponse',[M('ResponseMessage',[M('ResponseCode','NoError')],success),
          M('FreeBusyView',[T('FreeBusyViewType','MergedOnly'),T('MergedFreeBusy','0'.repeat(96))])]);
        return doc(op,M('FreeBusyResponseArray',[free(),free()]));
      }
      case 'UpdateItem':
        assert.ok(xml.includes(`<t:ItemId Id="${id}" ChangeKey="${version}"/>`));
        for(const name of master?['Subject']:['Start','End']){
          const field=name.toLowerCase();
          values[field]=new RegExp(`<t:${name}>([^<]+)</t:${name}>`).exec(xml)[1];
          assert.equal(values[field],master?'Новая тема':moved[field]);
        }
        if(!master)mark=/<t:Value>([a-f0-9]{64})<\/t:Value>/.exec(xml)[1];
        version='version-2';
        return reply(op,items(),...(master?[M('ConflictResults',[T('Count','0')])]:[]));
      case 'CreateItem':
        if(create){assert.match(xml,/<m:Items><t:CalendarItem>/);return reply(op,items());}
        assert.match(xml,/<t:CancelCalendarItem><t:ReferenceItemId Id="meeting" ChangeKey="version-1"\/>/);
        cancelled=true;
        return reply(op,M('Items',[T('CancelCalendarItem',[itemId()])]));
      default:assert.fail('Неожиданный SOAP-вызов: '+op);
    }
  }
  const ctl=new ctx.OrganizerController({
    binding:key=>key===owner?binding:null,offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
    uuid:()=>'token-1',hash:value=>createHash('sha256').update(value).digest('hex'),refresh(){},
    readJournal:async()=>structuredClone(journal),
    async saveJournal(_binding,entries){journal=structuredClone(entries);saves.push(journal);},
    parser:()=>({parseFromString:key=>responses.get(key)}),
    async call(b,_auth,op,xml){
      assert.equal(b,binding);
      const key=String(soap.push(op));
      responses.set(key,exchange(op,xml));
      return key;
    },
  });
  async function preview(){
    if(create)return ctl.previewCreate(owner,{...initial,body:'',required:[guest],optional:[]});
    if(master){
      const stamp=ctl.versionStamp(binding,await ctl.orgDetail(await ctl.io(owner),id));
      return ctl.orgMasterPreview(owner,id,stamp,{subject:'Новая тема',audience:'SendToNone'});
    }
    const {stamp}=await ctl.orgInspect(owner,id);
    return ctl.orgPreview(owner,id,stamp,kind,kind==='cancel'?{reason:''}:moved,planned?guard:undefined);
  }
  return {ctl,preview,soap,saves,journal:()=>journal,at:value=>{now=value;}};
}

for(const [kind,planned,write] of [
  ['change',true,'UpdateItem'],['change',false,'UpdateItem'],['cancel',false,'CreateItem'],
  ['masterChange',false,'UpdateItem'],['meetingCreate',false,'CreateItem'],
])for(const [delta,boundary] of [[-1,'expires-1'],[0,'expires'],[1,'expires+1']]){
  const label=kind==='change'?`change ${planned?'с планом':'без плана'}`:kind;
  test(`${label} при ${boundary}`,async()=>{
    const h=setup(kind,planned),{token}=await h.preview();
    const intent=h.ctl.previews.get(token);
    assert.equal(intent.kind,kind==='meetingCreate'?'create':kind);
    assert.equal(Boolean(intent.plan),planned);
    assert.equal(intent.expires,issuedAt+ttl);
    assert.deepEqual(h.saves,[]);
    const from=h.soap.length;
    h.at(intent.expires+delta);
    if(delta<0){
      const expected={accepted:true,verified:true,duplicate:false,...(kind==='cancel'?{slotStatus:'verified'}:{})};
      assert.deepEqual({...await h.ctl.confirm(token)},expected);
      const calls=h.soap.slice(from);
      assert.deepEqual(calls.filter(op=>op==='CreateItem'||op==='UpdateItem'),[write]);
      assert.equal(calls.filter(op=>op==='GetUserAvailability').length,planned?1:0);
      assert.deepEqual(Object.values(h.saves[0]).map(e=>e.state),['pending']);
      assert.deepEqual(Object.values(h.journal()).map(e=>[e.state,e.verified]),[['sent',true]]);
    }else{
      await assert.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
      assert.deepEqual(h.soap.slice(from),[]);
      assert.deepEqual(h.saves,[]);
      assert.deepEqual(h.journal(),{});
    }
    assert.equal(h.ctl.previews.has(token),false);
  });
}
