'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const scripts=['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller','api']
  .map(name=>{const filename=`xpi/${name}.js`;return new vm.Script(readFileSync(filename,'utf8'),{filename});});
const owner='owner@example.invalid',guest='guest@example.invalid',id='meeting-1',folder='calendar-1';
const subject='Планёрка',start='2030-07-01T13:00:00Z',end='2030-07-01T14:00:00Z';
const draft={reason:'Конфликт & перенос'};
const detailReads=['GetFolder','GetFolder','GetItem'];

function fixture({loseReply=false,modify=true}={}){
  const appinfo={version:'162.0'};
  const ctx=vm.createContext({URL,Intl,Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
  for(const script of scripts)script.runInContext(ctx);
  const {Ews:E,OrganizerController,ewsReader:API}=ctx;
  const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
    getAttribute:name=>attrs[name]??null});
  const M=node(E.m),T=node(E.t),S=node(E.soap);
  const reply=(op,...payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
    M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),...payload],{ResponseClass:'Success'})])
  ])])])});
  const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
  const b={key:owner,email:owner,hash:'mailbox',ready:true,gen:1,c:{getProperty:()=>false},
    rows:[{id,title:subject,a:start,organizer:{address:owner},guests:[{address:guest}]}]};
  const meeting={ck:'ck1',cancelled:false,mine:'Organizer'};
  const trace=[],saves=[],responses=new Map();
  let entries={},tokens=0;
  async function read(binding,auth,op,body){
    assert.equal(binding,b);
    assert.equal(auth,null);
    // SOAP-чтения тоже используют HTTP POST; отдельно считаем все не-читающие операции.
    const request=String(trace.push({method:'POST',op,body}));
    if(op==='GetFolder'){
      responses.set(request,reply(op,M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])));
    }else if(op==='GetItem'){
      assert.match(body,/<m:ItemIds><t:ItemId Id="meeting-1"\/><\/m:ItemIds>/);
      responses.set(request,reply(op,M('Items',[T('CalendarItem',[
        T('ItemId',[],{Id:id,ChangeKey:meeting.ck}),T('ParentFolderId',[],{Id:folder}),T('UID','single-uid'),
        T('Subject',subject),T('Location','Зал'),T('Start',start),T('End',end),T('CalendarItemType','Single'),
        T('IsRecurring','false'),T('IsAllDayEvent','false'),T('IsMeeting','true'),T('IsCancelled',String(meeting.cancelled)),
        T('MeetingRequestWasSent','true'),T('MyResponseType',meeting.mine),T('Organizer',[mailbox(owner)]),
        T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),T('EffectiveRights',[T('Modify',String(modify)),T('Delete','true')]),
        T('ResponseObjects',[T('CancelCalendarItem')])
      ])])));
    }else if(op==='CreateItem'){
      meeting.cancelled=true;
      meeting.ck='ck2';
      if(loseReply)throw new E.Fault('Network');
      responses.set(request,reply(op,M('Items',[T('CancelCalendarItem',[T('ItemId',[],{Id:id,ChangeKey:meeting.ck})])])));
    }else assert.fail(`Неожиданный SOAP: ${op}`);
    return request;
  }
  const ctl=new OrganizerController({binding:key=>key===owner?b:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>({parseFromString:token=>responses.get(token)}),call:read,refresh:()=>{},
    hash:value=>createHash('sha256').update(value).digest('hex'),uuid:()=>`token-${++tokens}`,
    readJournal:async()=>structuredClone(entries),saveJournal:async(_,next)=>{entries=structuredClone(next);saves.push(entries);}});
  const api=Object.assign(new API(),{meet:ctl,initPromise:Promise.resolve()}).getAPI({}).ewsReader;
  const args=stamp=>[owner,id,stamp,'cancel',draft];
  const inspect=()=>ctl.orgInspect(owner,id);
  const preview=async()=>ctl.orgPreview(...args((await inspect()).stamp));
  return {ctl,api,appinfo,args,inspect,preview,meeting,trace,saves,entries:()=>structuredClone(entries),
    posts:()=>trace.filter(({method,op})=>method==='POST'&&!['GetFolder','GetItem'].includes(op)),
    recover:()=>ctl.orgRecover(owner,id)};
}

test('Предпросмотр только читает; подтверждение отправляет одну отмену, токен одноразовый',async()=>{
  const h=fixture();
  const view=await h.preview();
  assert.equal(view.kind,'cancel');
  assert.ok(typeof view.token==='string'&&view.token.length);
  assert.deepEqual(h.trace.map(r=>r.op),[...detailReads,...detailReads]);
  assert.equal(h.posts().length,0);
  assert.equal(h.saves.length,0);

  const result=await h.ctl.confirm(view.token);
  assert.equal(result.accepted,true);
  assert.equal(result.verified,true);
  assert.equal(h.posts().length,1);
  const [post]=h.posts();
  assert.equal(post.op,'CreateItem');
  assert.match(post.body,/<m:CreateItem MessageDisposition="SendAndSaveCopy"><m:Items><t:CancelCalendarItem>/);
  assert.match(post.body,/<t:ReferenceItemId Id="meeting-1" ChangeKey="ck1"\/>/);
  assert.match(post.body,/<t:NewBodyContent BodyType="Text">Конфликт &amp; перенос<\/t:NewBodyContent>/);
  await assert.rejects(h.ctl.confirm(view.token),{code:'PreviewExpired'});
  assert.equal(h.posts().length,1);
});

test('Ответ потерян после применения: журнал сохранён, проверка читает встречу без повторной отправки',async()=>{
  const h=fixture({loseReply:true});
  const {token}=await h.preview();
  await assert.rejects(h.ctl.confirm(token),{code:'OrganizerUncertain'});
  assert.deepEqual(h.posts().map(r=>r.op),['CreateItem']);
  const saved=h.entries(),[pending]=Object.values(saved);
  assert.equal(pending?.item,id);
  assert.equal(pending.orgOp,'cancel');
  assert.equal(pending.state,'pending');
  assert.equal(pending.ack,false);
  assert.equal(h.meeting.cancelled,true);

  const offset=h.trace.length;
  await assert.rejects(h.recover(),{code:'CancelUnverifiedMissing'});
  assert.deepEqual(h.trace.slice(offset).map(r=>r.op),detailReads);
  assert.equal(h.posts().length,1);
  assert.deepEqual(h.entries(),saved);
});

test('Новая версия между предпросмотром и подтверждением даёт Stale до POST',async()=>{
  const h=fixture();
  const {token}=await h.preview();
  h.meeting.ck='foreign-key';
  await assert.rejects(h.ctl.confirm(token),{code:'Stale'});
  assert.equal(h.posts().length,0);
  assert.equal(h.saves.length,0);
});

test('Утрата статуса организатора после предпросмотра: отказ до POST',async()=>{
  const h=fixture();
  const {token}=await h.preview();
  h.meeting.mine='Accept';
  await assert.rejects(h.ctl.confirm(token),{code:'NotOrganizer'});
  assert.equal(h.posts().length,0);
  assert.equal(h.saves.length,0);
});

test('Нет права Modify, хотя Delete и CancelCalendarItem доступны: отказ до POST',async()=>{
  const h=fixture({modify:false});
  try{
    await assert.rejects(async()=>{
      const {token}=await h.preview();
      await h.ctl.confirm(token);
    },{code:'OrganizerRights'});
  }finally{
    assert.equal(h.posts().length,0,'Отмена без Modify дошла до транспорта');
    assert.equal(h.saves.length,0);
  }
});

for(const version of ['163.0','164.0'])test(`TB ${version}: BETA_READONLY блокирует предпросмотр и уже выданный токен`,async()=>{
  const h=fixture();
  const {stamp}=await h.inspect();
  const {token}=await h.api.orgPreview(...h.args(stamp));
  const offset=h.trace.length;
  h.appinfo.version=version;
  await assert.rejects(h.api.orgPreview(...h.args(stamp)),{code:'BETA_READONLY'});
  await assert.rejects(h.api.meetConfirm(token),{code:'BETA_READONLY'});
  assert.equal(h.trace.length,offset);
  assert.equal(h.posts().length,0);
  assert.equal(h.saves.length,0);
});
