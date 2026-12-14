'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const scripts=['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller','occurrence-controller','api']
  .map(name=>{const filename=`xpi/${name}.js`;return [readFileSync(filename,'utf8'),filename];});
const version140='140.0',version163='163.0';
const key='binding',master='master',folder='calendar',owner='owner@example.invalid';
const endpoint='https://ews.example.invalid/EWS/Exchange.asmx';
const input={subject:'Новая тема серии',audience:'SendToNone'};
const now=Date.parse('2030-07-01T10:00:00Z');
const hash=value=>createHash('sha256').update(value).digest('hex');
const reads=['GetFolder','FindItem','GetItem','GetAttachment','ResolveNames','GetRoomLists','GetRooms','GetUserAvailability'];
const forbidden=['CreateItem','UpdateItem','DeleteItem','SyncFolderItems'];
const ownershipReads=['GetFolder','GetFolder','GetItem'];
const setupReads=['GetItem',...ownershipReads];
const journalPath=`synthetic-cache/${hash(owner)}.sendlog`;
const noWrites='TB163: запрещённая операция дошла до транспорта';

function setup(version,mutate){
  const requests=[],responses=new Map(),history=[],attempts=[];
  const sibling={[hash('other')]:{state:'pending',orgOp:'change',item:'other',at:now}};
  const b={key,hash:hash(owner),email:owner,url:endpoint,ready:true,gen:1,rows:[],c:{getProperty:()=>null}};
  let saved={version:1,owner:b.hash,entries:structuredClone(sibling)},tokens=0;
  let subject='Старая тема серии',ck='ck1';
  class ExtensionError extends Error{}
  const window={AbortController,TextEncoder,TextDecoder,fetch:async(url,{method,headers,body})=>{
    const action=headers.SOAPAction,op=/<s:Body><m:(\w+)\b/.exec(body)?.[1];
    const token=String(requests.push({method,action,op,body}));
    assert.equal(url,endpoint);
    assert.equal(method,'POST');
    assert.equal(action,`"${E.m}/${op}"`);
    let document;
    switch(op){
      case 'GetFolder':
        document=reply(op,M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])]));
        break;
      case 'GetItem':
        assert.match(body,/<m:ItemIds><t:ItemId Id="master"\/>/);
        document=detail();
        break;
      case 'UpdateItem':
        assert.match(body,/<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">/);
        assert.match(body,/<t:ItemId Id="master" ChangeKey="ck1"\/>/);
        assert.ok(body.includes(`<t:Subject>${input.subject}</t:Subject>`));
        subject=input.subject;ck='ck2';
        document=reply(op,M('Items',[T('CalendarItem',[itemId()])]),M('ConflictResults',[T('Count','0')]));
        break;
      default: assert.fail(`Неожиданный SOAP: ${action}`);
    }
    responses.set(token,document);
    let done=false;
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
      if(done)return {done:true};
      done=true;
      return {done:false,value:new TextEncoder().encode(token)};
    }})}};
  }};
  const appinfo={version};
  const env=vm.createContext({Date:class extends Date{static now(){return now;}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},setTimeout,clearTimeout})},
    Services:{appinfo,vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},wm:{getMostRecentWindow:()=>window}},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{exists:async path=>path===journalPath,stat:async()=>({size:1}),
      readJSON:async()=>structuredClone(saved),write:async(path,bytes)=>{
        assert.equal(path,journalPath);
        saved=JSON.parse(new TextDecoder().decode(bytes));
        history.push(saved.entries);
      }}});
  for(const [source,filename] of scripts){
    vm.runInContext(filename==='xpi/api.js'&&mutate?mutate(source):source,env,{filename});
  }
  const {Ews:E,OrganizerWire,OccurrenceController,ewsReader:API}=env;
  const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
    getAttribute:name=>attrs[name]??null});
  const M=node(E.m),T=node(E.t),S=node(E.soap);
  const reply=(op,...payload)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
    M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),...payload],{ResponseClass:'Success'})])
  ])])])});
  const itemId=()=>T('ItemId',[],{Id:master,ChangeKey:ck});
  const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
  const detail=()=>reply('GetItem',M('Items',[T('CalendarItem',[
    itemId(),T('ParentFolderId',[],{Id:folder}),T('UID','series-uid'),T('Subject',subject),T('Location','Зал'),
    T('Start','2030-07-01T13:00:00Z'),T('End','2030-07-01T14:00:00Z'),T('CalendarItemType','RecurringMaster'),
    T('IsRecurring','true'),T('IsAllDayEvent','false'),T('IsMeeting','true'),T('IsCancelled','false'),
    T('MeetingRequestWasSent','true'),T('MyResponseType','Organizer'),T('Organizer',[mailbox(owner)]),
    T('RequiredAttendees',[T('Attendee',[mailbox('guest@example.invalid')])]),T('EffectiveRights',[T('Modify','true')])
  ])]));
  const api=Object.assign(new API(),{E,closed:false,cacheDir:'synthetic-cache',initPromise:Promise.resolve()});
  const ctl=api.meet=new OccurrenceController({binding:k=>k===key?b:null,offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>null,hash,uuid:()=>`master-token-${++tokens}`,
    parser:()=>({parseFromString:token=>responses.get(token)}),refresh:()=>{},
    call:(binding,auth,op,body)=>{attempts.push(op);return api.call(binding,auth,op,body);},
    readJournal:binding=>api.readJournal(binding),saveJournal:(...args)=>api.saveJournal(...args)});
  return {E,api,ctl,b,appinfo,history,attempts,requests,sibling,ExtensionError,
    restricted:()=>vm.runInContext('writeRestricted()',env),tokens:()=>tokens,
    entries:()=>api.readJournal(b),snapshot:()=>OrganizerWire.detail({parseFromString:detail},'',master)};
}

function assertTransport(h,expected){
  assert.deepEqual(h.requests.map(r=>[r.method,r.action,r.op]),
    expected.map(op=>['POST',`"${h.E.m}/${op}"`,op]));
}

async function preview(mutate){
  const h=setup(version163,mutate);
  assert.equal(h.restricted(),true);
  const reader=h.api.getAPI({}).ewsReader,d=h.snapshot();
  // Специальный предпросмотр мастера опубликован, но на ветке только чтения закрыт до контроллера.
  assert.equal(typeof reader.orgMasterPreview,'function');
  assert.equal(reader.orgMasterPropose,undefined);
  await assert.rejects(reader.orgMasterPreview(key,master,h.ctl.versionStamp(h.b,d),
    {subject:input.subject,audience:'SendToNone'}),
  error=>error instanceof h.ExtensionError&&/^В Thunderbird 163 запись в Exchange отключена:/.test(error.message));
  await assert.rejects(reader.orgPreview(key,master,h.ctl.versionStamp(h.b,d),'change',input),
    error=>error instanceof h.ExtensionError&&/^В Thunderbird 163 запись в Exchange отключена:/.test(error.message));
  // orgMasterPropose работает на готовом снимке; токен выдаёт отдельный orgMasterPreview.
  const proposal=h.ctl.orgMasterPropose({b:h.b},d,{subject:input.subject});
  assert.equal(proposal.kind,'masterChange');
  assert.equal(proposal.id,master);
  assert.equal(proposal.values.subject,input.subject);
  assert.equal(Object.hasOwn(proposal,'token'),false);
  assert.equal(h.tokens(),0);
  assert.equal(h.ctl.previews.size,0);
  assert.deepEqual(h.attempts,[]);
  assert.deepEqual(h.history,[]);
  assertTransport(h,[]);
}

async function prepare(mutate){
  const h=setup(version140,mutate);
  assert.equal(h.restricted(),false);
  const stamp=h.ctl.versionStamp(h.b,await h.ctl.orgDetail(await h.ctl.io(key),master));
  const view=await h.ctl.orgMasterPreview(key,master,stamp,input);
  assert.equal(view.kind,'masterChange');
  assert.equal(view.token,'master-token-1');
  assert.equal(h.ctl.previews.get(view.token)?.kind,'masterChange');
  assertTransport(h,setupReads);
  assert.deepEqual(h.history,[]);
  return {h,token:view.token,alias:h.ctl.guardKey(h.b,master)};
}

async function refused(mutate){
  const {h,token,alias}=await prepare(mutate);
  // Один и тот же действительный токен; меняется лишь версия перед отправкой.
  h.appinfo.version=version163;
  assert.equal(h.restricted(),true);
  await assert.rejects(h.api.getAPI({}).ewsReader.meetConfirm(token),
    error=>error instanceof h.ExtensionError&&/^В Thunderbird 163 запись в Exchange отключена:/.test(error.message));
  assertTransport(h,setupReads);
  assert.ok(h.ctl.previews.has(token));
  // Внутренний confirm вызывает submit(masterChange), минуя только внешний барьер.
  const failure=await h.ctl.confirm(token).then(()=>null,error=>error);
  const ops=h.requests.map(r=>r.op);
  assert.deepEqual(ops.filter(op=>forbidden.includes(op)),[],noWrites);
  assert.ok(ops.every(op=>reads.includes(op)));
  assertTransport(h,[...setupReads,...ownershipReads]);
  assert.deepEqual(h.attempts,[...setupReads,...ownershipReads,'UpdateItem']);
  assert.ok(failure instanceof h.E.Fault);
  assert.equal(failure.code,'Unavailable');
  assert.equal(h.ctl.previews.has(token),false);
  const [pending,cleared]=h.history;
  assert.equal(h.history.length,2);
  assert.equal(pending[alias]?.state,'pending');
  assert.equal(pending[alias]?.ack,false);
  assert.equal(pending[alias]?.orgOp,'masterChange');
  assert.deepEqual(cleared,h.sibling);
  assert.deepEqual(await h.entries(),h.sibling);
}

async function allowed(mutate){
  const {h,token,alias}=await prepare(mutate);
  const result=await h.ctl.confirm(token);
  assert.deepEqual({...result},{accepted:true,verified:true,duplicate:false});
  assertTransport(h,[...setupReads,...ownershipReads,'UpdateItem','GetItem']);
  const sig=h.history[0][alias].sig;
  assert.deepEqual(await h.entries(),{...h.sibling,[sig]:{state:'sent',at:now,verified:true}});
}

const scenarios=[
  ['(1) TB163: предложение правки мастера без POST и токена',preview],
  ['(2) TB163: submit мастера отклонён, весь журнал SOAP содержит только чтения',refused],
  ['(4) TB140: та же правка мастера даёт ровно один UpdateItem',allowed]
];
for(const [name,run] of scenarios)test(name,()=>run());

test('(5) UpdateItem в allowlist ломает только сценарий (2)',async()=>{
  // Отдельная копия исходника в VM: лимит записи запрещает создавать файлы в TMPDIR.
  const mutate=source=>{
    const gate="if(writeRestricted()&&!['GetFolder',";
    assert.equal(source.split(gate).length,2);
    return source.replace(gate,"if(writeRestricted()&&!['UpdateItem','GetFolder',");
  };
  const failures=[];
  for(const [name,run] of scenarios){
    try{await run(mutate);}catch(error){failures.push({name,error});}
  }
  assert.deepEqual(failures.map(f=>f.name),[scenarios[1][0]]);
  const {error}=failures[0];
  assert.equal(error.code,'ERR_ASSERTION');
  assert.ok(error.message.includes(noWrites));
  assert.deepEqual(error.actual,['UpdateItem']);
  assert.deepEqual(error.expected,[]);
});
