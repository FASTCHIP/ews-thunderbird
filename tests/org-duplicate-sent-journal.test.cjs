'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const scripts=['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller']
  .map(name=>{const filename=`xpi/${name}.js`;return new vm.Script(readFileSync(filename,'utf8'),{filename});});
const owner='owner@example.invalid',guest='guest@example.invalid',id='meeting-1',folder='calendar-1';
const subject='Планёрка',start='2030-07-01T13:00:00Z',end='2030-07-01T14:00:00Z';
const original={ck:'ck1',cancelled:false},applied={ck:'ck2',cancelled:true};
const hash=value=>createHash('sha256').update(value).digest('hex');
const alias=hash(JSON.stringify(['org-lock-v1',owner,id]));
const detailReads=['GetFolder','GetFolder','GetItem'];
const plain=value=>({...value});

function fixture(){
  const trace=[],saves=[];
  let entries={},meeting=original,tokens=0;
  const snapshot=()=>structuredClone(entries);

  // Новый контроллер и привязка, но тот же серверный снимок и журнал.
  function boot(){
    const env=vm.createContext({});
    for(const script of scripts)script.runInContext(env);
    const {Ews:E,OrganizerController}=env;
    const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
      children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
      getAttribute:name=>attrs[name]??null});
    const M=node(E.m),T=node(E.t),S=node(E.soap);
    const reply=(op,payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
      M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),payload],{ResponseClass:'Success'})])
    ])])])});
    const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
    const itemId=()=>T('ItemId',[],{Id:id,ChangeKey:meeting.ck});
    const b={key:owner,email:owner,hash:'synthetic-mailbox',ready:true,gen:1,c:{getProperty:()=>false},
      rows:[{id,title:subject,a:start,organizer:{address:owner},guests:[{address:guest}]}]};
    const responses=new Map();
    async function read(binding,auth,op,body){
      assert.equal(binding,b);assert.equal(auth,null);
      const token=String(trace.push({op,body,journal:snapshot()}));
      let payload;
      if(op==='GetFolder'){
        payload=M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]);
      }else if(op==='GetItem'){
        assert.match(body,/<m:ItemIds><t:ItemId Id="meeting-1"\/><\/m:ItemIds>/);
        const fields={UID:'single-uid',Subject:subject,Location:'Зал',Start:start,End:end,CalendarItemType:'Single',
          IsRecurring:'false',IsAllDayEvent:'false',IsMeeting:'true',IsCancelled:String(meeting.cancelled),
          MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
        payload=M('Items',[T('CalendarItem',[itemId(),T('ParentFolderId',[],{Id:folder}),
          ...Object.entries(fields).map(([name,value])=>T(name,value)),T('Organizer',[mailbox(owner)]),
          T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),T('EffectiveRights',[T('Modify','true'),T('Delete','true')]),
          T('ResponseObjects',[T('CancelCalendarItem')])])]);
      }else if(op==='CreateItem'){
        meeting=applied;
        payload=M('Items',[T('CancelCalendarItem',[itemId()])]);
      }else assert.fail(`Неожиданный SOAP: ${op}`);
      responses.set(token,reply(op,payload));
      return token;
    }
    const ctl=new OrganizerController({binding:key=>key===owner?b:null,offline:()=>false,ownerStillMatches:()=>true,
      credentials:async()=>null,parser:()=>({parseFromString:token=>responses.get(token)}),call:read,refresh:()=>{},
      hash,uuid:()=>`token-${++tokens}`,readJournal:async()=>snapshot(),saveJournal:async(_,next)=>{
        entries=structuredClone(next);saves.push(snapshot());
      }});
    return {confirm:token=>ctl.confirm(token),async preview(){
      const {stamp}=await ctl.orgInspect(owner,id);
      return ctl.orgPreview(owner,id,stamp,'cancel',{reason:'Перенос'});
    }};
  }
  return {boot,trace,saves,snapshot,serve:value=>{meeting=value;},seed:value=>{entries=structuredClone(value);},
    // Чтения EWS тоже идут по HTTP POST; здесь считаем только команды записи.
    posts:()=>trace.filter(({op})=>!['GetFolder','GetItem'].includes(op))};
}

async function sendOnce(h){
  const client=h.boot(),{token}=await client.preview();
  assert.deepEqual(plain(await client.confirm(token)),{accepted:true,duplicate:false,verified:true,slotStatus:'verified'});
  assert.deepEqual(h.posts().map(({op})=>op),['CreateItem']);
  const [post]=h.posts(),pending=post.journal[alias];
  assert.match(post.body,/<t:ReferenceItemId Id="meeting-1" ChangeKey="ck1"\/>/);
  assert.equal(pending?.state,'pending');
  assert.equal(pending.ack,false);
  assert.equal(pending.item,id);
  assert.match(pending.sig,/^[a-f0-9]{64}$/);
  const sent=h.snapshot()[pending.sig];
  assert.ok(Number.isFinite(sent?.at));
  assert.deepEqual(h.saves,[{[alias]:pending},
    {[alias]:{...pending,ack:true,ackId:id,ackCk:applied.ck,slotStatus:'verified'}},
    {[pending.sig]:{state:'sent',at:sent.at,verified:true}}]);
  assert.deepEqual(h.snapshot(),h.saves.at(-1));
  return {token,pending,sent};
}

for(const verified of [true,false])test(`Журнал после перезапуска: sent с verified=${verified} не отправляется повторно`,async()=>{
  const h=fixture(),{token,pending,sent}=await sendOnce(h);
  if(!verified)h.seed({[pending.sig]:{...sent,verified:false}});
  // После доказательной вычитки сервер снова показывает исходный снимок.
  // С актуальным ck2 тот же план остановился бы на Stale, не дойдя до sig.
  h.serve(original);
  const restarted=h.boot(),fresh=await restarted.preview();
  assert.notEqual(fresh.token,token);
  const before=h.snapshot(),offset=h.trace.length,writes=h.saves.length;
  const result=await restarted.confirm(fresh.token);
  assert.deepEqual(h.posts().map(({op})=>op),['CreateItem'],'Дубликат дошёл до второго POST');
  assert.deepEqual(plain(result),{accepted:true,duplicate:true,verified});
  assert.deepEqual(h.trace.slice(offset).map(({op})=>op),detailReads);
  assert.equal(h.saves.length,writes);
  assert.deepEqual(h.snapshot(),before);
});

test('Вместо sent сохранён pending под ключом блокировки: OrganizerUncertain до SOAP и записи',async()=>{
  const h=fixture(),{pending}=await sendOnce(h);
  h.serve(original);
  const restarted=h.boot(),{token}=await restarted.preview();
  const before={[alias]:pending};
  h.seed(before);
  const offset=h.trace.length,writes=h.saves.length;
  await assert.rejects(restarted.confirm(token),{code:'OrganizerUncertain'});
  assert.equal(h.trace.length,offset);
  assert.equal(h.saves.length,writes);
  assert.deepEqual(h.snapshot(),before);
});

test('Чужой ChangeKey блокирует подтверждение до записи даже при сохранённом sent',async()=>{
  const h=fixture();
  await sendOnce(h);
  h.serve(original);
  const restarted=h.boot(),{token}=await restarted.preview();
  h.serve({...original,ck:'foreign-key'});
  const before=h.snapshot(),offset=h.trace.length,writes=h.saves.length;
  await assert.rejects(restarted.confirm(token),{code:'Stale'});
  assert.deepEqual(h.trace.slice(offset).map(({op})=>op),detailReads);
  assert.equal(h.saves.length,writes);
  assert.deepEqual(h.snapshot(),before);
});
