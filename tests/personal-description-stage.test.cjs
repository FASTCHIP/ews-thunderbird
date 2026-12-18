'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=read('api').split('var {ExtensionUtils}')[0].replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const owner='me@example.invalid',hash=v=>createHash('sha256').update(v).digest('hex');
const text=' \tПлан\n😀  \n',reads=['auth','GetFolder','GetFolder','GetItem'],order=['journal',...reads,'journal'];
const expired={code:'PreviewExpired'};
async function setup(t,days=false,code=source){
  const row={id:'i',ck:'v',title:'Тема',itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:'2028-02-29T09:00:00Z',b:'2028-02-29T10:00:00Z'};
  if(days)Object.assign(row,{dateOnly:true,startTz:'UTC',a:'2028-02-29',b:'2028-03-01'});
  const box={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',box.hash,'i']));
  const s={ck:row.ck,version:162,text},calls=[],writes=[];
  const ctx=vm.createContext({writeRestricted:()=>s.version>=163});vm.runInContext(code,ctx);
  const {Ews:{m,t:ns,soap},OccurrenceController}=ctx.makeEwsRuntime(URL);
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null,
    getAttributeNS:(_,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
  function parseFromString(){
    const op=calls.at(-1),kind=op.slice(3);
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:'i',ChangeKey:s.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',row.title),
      n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),n('IsRecurring','false'),
      n('IsAllDayEvent',String(days)),n('Start',days?row.a+'T00:00:00Z':row.a),n('End',days?row.b+'T00:00:00Z':row.b),
      n('StartTimeZone',[],{Id:'UTC'}),n('EndTimeZone',[],{Id:'UTC'}),n('ReminderIsSet','false'),
      n('LegacyFreeBusyStatus','Busy'),n('Sensitivity','Normal'),n('Categories',[n('String','Планы')]),
      n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])]),
      ...s.other||s.missing?[]:[n('Body',s.text,{BodyType:'Text',IsTruncated:'false',...s.attrs})]];
    if(s.strict)fields.push(n('EffectiveRights',['Read','Modify','Delete'].map(r=>n(r,String(s.deny!==calls.length+r)))));
    const items=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const step=op=>{calls.push(op);if(calls.length===s.at)s.change();};
  const c=new OccurrenceController({binding:()=>box,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({parseFromString}),
    hash,uuid:()=>'12345678-1234-4234-8123-123456789abc',saveJournal:()=>writes.push('journal'),async readJournal(){
      step('journal');return s.busy?{[alias]:{state:'pending',personalOp:'location'}}:{};
    },credentials:async()=>step('auth'),async call(b,auth,op,body){
      if(!['GetFolder','GetItem'].includes(op))writes.push(op);
      if(!calls.includes('auth'))writes.push('вне чтения: '+op);
      if(s.strict){
        a.equal(body,[W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),
          s.other?W.personalModifyRequest('i'):W.personalDescriptionRequest('i')][calls.length-calls.indexOf('auth')-1]);
        if(op==='GetItem'&&!s.other){a.match(body,/<t:BodyType>Best<\/t:BodyType>/);a.match(body,/FieldURI="item:Body"/);}
      }
      step(op);return '<synthetic/>';
    }});
  const W=c.W,trace=(expected=order)=>a.deepEqual(calls.splice(0),expected);
  const {revision}=await c.personalInspect('k','i');trace(reads);s.strict=true;
  const args=['k','i',text,'',revision];
  const stage=async()=>{const p=await c.personalDescriptionStage(...args);trace();return p;};
  const take=token=>c.personalDescriptionTake(token);
  t.after(()=>{trace([]);a.deepEqual(writes,[]);
    for(const map of [c.personalEdits,c.activePersonalEdits,c.journalQueues,c.locks])a.equal(map.size,0);});
  return Object.assign(s,{c,args,trace,stage,take,box,row});
}
module.exports={setup,source};
if(require.main===module){
test('Точное описание, очистка и подмена результата; Check без журнала',async t=>{
  const s=await setup(t),{c,args,trace,stage,take}=s;
  for(const [before,after] of [[text,''],['','\tА\n '],[text,text.trimEnd()],[text,'😀'.repeat(8000)]]){
    s.text=args[2]=before;args[3]=after;
    const expected={owner,before,after};
    a.deepEqual(structuredClone(await c.personalDescriptionCheck(...args)),expected);trace(reads);
    const p=await stage(),{token}=p;
    a.equal(typeof token,'string');a.equal(c.personalEdits.get(token).field,'description');
    a.deepEqual(structuredClone(p),{...expected,token});
    Object.assign(p,{owner:'чужой',before:'замена',after:'подмена'});
    const first=take(token);await a.rejects(take(token),expired);
    a.deepEqual(structuredClone(await first),expected);trace();await a.rejects(take(token),expired);
  }
});
test('Неверные аргументы отклоняются до журнала',async t=>{
  const {c,args:v}=await setup(t);
  for(const args of [v.slice(0,4),[...v,undefined],v.with(0,'a b'),v.with(1,'i\u202e'),v.with(4,'X'),v.with(3,text),
    ...[null,1,new String('а'),'\r','\u202e','😀'.repeat(8000)+'я'].flatMap(x=>[v.with(2,x),v.with(3,x)])])
    await a.rejects(c.personalDescriptionStage(...args),{code:'InvalidDraft'});
});
test('Чужой Discard не расходует токен, чужой Take расходует',async t=>{
  const s=await setup(t),{c,stage,take}=s,{token}=await stage();
  a.equal(c.personalSubjectDiscard(token),false);a.equal(c.personalDescriptionDiscard(token),true);
  a.equal(c.personalDescriptionDiscard(token),false);await a.rejects(take(token),expired);
  const p=await stage();await a.rejects(c.personalDetailsTake(p.token),expired);await a.rejects(take(p.token),expired);
  s.other=true;const q=await c.personalSubjectStage('k','i','Тема','Другая',s.args[4]);s.trace();
  a.equal(c.personalDescriptionDiscard(q.token),false);await a.rejects(take(q.token),expired);
  await a.rejects(c.personalSubjectTake(q.token),expired);
});
class ExtensionError extends Error{}
function publicReader(t,{c,box}){
  const log=[],ctx={Services:{appinfo:{version:'162.0'},vc:{compare:(v,b)=>parseInt(v)-parseInt(b)},
    console:{logStringMessage:v=>log.push(v)}},ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}};
  vm.runInNewContext(read('api'),ctx);
  const reader=new ctx.ewsReader(),api=reader.getAPI({}).ewsReader;
  reader.bindings=new Map([[box.key,box]]);reader.ensure=async()=>{};reader.meet=c;
  t.after(()=>a.deepEqual(log,[]));
  return api;
}
function refused(publicCall,token){
  return e=>{
    if(publicCall)a.ok(e instanceof ExtensionError);
    a.equal(e.name,'Error');
    a.equal(e.message,publicCall?'Подтверждение уже использовано или истекло. Откройте предпросмотр заново.':'PreviewExpired');
    a.deepEqual(Reflect.ownKeys(e).sort(),publicCall?['code','message','stack']:['code','delay','message','stack']);
    a.deepEqual({...e},publicCall?expired:{...expired,delay:0});
    for(const marker of [token,owner,'План','Закрытый текст'])a.equal(String(e.stack).includes(marker),false);
    return true;
  };
}
const otherFields=['Subject','Location','Details','Time','Days','Reminder','Busy','Sensitivity','Categories','Delete'];
for(const entry of ['контроллер','getAPI'])for(const name of otherFields){
  test(`${entry}: ${name}Confirm расходует токен описания, ${name}Discard сохраняет`,async t=>{
    const s=await setup(t),{c,args,trace,take}=s,api=entry==='getAPI'?publicReader(t,s):c;
    args[3]='Закрытый текст после правки';
    async function fresh(){
      const {token}=await api.personalDescriptionStage(...args);trace();
      a.equal(c.personalEdits.get(token).field,'description');return token;
    }
    const first=await fresh();
    await a.rejects(api[`personal${name}Confirm`](first),refused(api!==c,first));
    a.equal(c.personalEdits.has(first),false);
    a.equal(await api.personalDescriptionDiscard(first),false);
    await a.rejects(take(first),refused(false,first));trace([]);
    const second=await fresh(),record=c.personalEdits.get(second);
    a.notEqual(second,first);
    a.equal(await api[`personal${name}Discard`](second),false);
    a.equal(c.personalEdits.get(second),record);
    a.equal(await api.personalDescriptionDiscard(second),true);
    a.equal(await api.personalDescriptionDiscard(second),false);trace([]);
  });
}
for(const name of otherFields){
  test(`Реальный ${name}Stage: Discard описания сохраняет токен, внутренний Take расходует`,async t=>{
    const s=await setup(t,name==='Days'),{c,row,args,trace,take}=s,api=publicReader(t,s);
    s.other=true;
    const changes={Subject:['Тема','Другая'],Location:['','Зал'],Details:['Тема','','Другая','Зал'],
      Time:[row.a,row.b,'UTC','2028-02-29T11:00','2028-02-29T12:00'],
      Days:[row.a,row.b,'UTC','2028-03-02','2028-03-02'],Reminder:['off','15'],Busy:['Busy','Free'],
      Sensitivity:['Normal','Private'],Categories:['["Планы"]','["Дела"]'],Delete:[]};
    async function fresh(){
      const {token}=await api[`personal${name}Stage`]('k','i',...changes[name],args[4]);trace();
      a.equal(c.personalEdits.get(token).field,name.toLowerCase());return token;
    }
    const first=await fresh(),record=c.personalEdits.get(first);
    a.equal(await api.personalDescriptionDiscard(first),false);
    a.equal(c.personalDescriptionDiscard(first),false);
    a.equal(c.personalEdits.get(first),record);
    a.equal(await api[`personal${name}Discard`](first),true);trace([]);
    const second=await fresh();a.notEqual(second,first);
    await a.rejects(take(second),refused(false,second));
    a.equal(c.personalEdits.has(second),false);
    a.equal(await api[`personal${name}Discard`](second),false);
    await a.rejects(take(second),refused(false,second));trace([]);
  });
}
async function rejectAt(t,taking,prepare,code,count){
  const s=await setup(t),p=taking&&await s.stage();prepare(s);
  await a.rejects(taking?s.take(p.token):s.c.personalDescriptionStage(...s.args),{code});s.trace(order.slice(0,count));
  if(taking)await a.rejects(s.take(p.token),expired);
}
test('Обе сверки требуют явно полный Text, точный текст и актуальную версию',async t=>{
  await rejectAt(t,false,s=>s.args[4]='0'.repeat(64),'Stale',5);
  for(const take of [false,true]){
    for(const change of [{missing:true},{text:'\r'},...[{BodyType:'HTML'},{BodyType:null},{IsTruncated:null},
      {IsTruncated:'true'}].map(attrs=>({attrs}))])await rejectAt(t,take,s=>Object.assign(s,change),'InvalidResponse',5);
    for(const change of [{text:text.trimEnd()},{text:text.replace('\t',' ')},{ck:'v2'}])
      await rejectAt(t,take,s=>Object.assign(s,change),'Stale',5);
  }
});
test('Права на обе папки и элемент, блокировка другим полем до и во время чтения',async t=>{
  for(const take of [false,true]){
    for(const at of [3,4,5])for(const right of ['Read','Modify'])
      await rejectAt(t,take,s=>s.deny=at+right,'InvalidResponse',at);
    await rejectAt(t,take,s=>s.busy=true,'Uncertain',1);
    for(const at of [3,5])await rejectAt(t,take,s=>{s.at=at;s.change=()=>s.busy=true;},'Uncertain',6);
  }
});
test('Отзыв и TB163+ сразу останавливают чтение',async t=>{
  for(const take of [false,true])for(const at of [0,1,2,3,4,5,6])for(const blocked of [true,false]){
    if(!take&&!at&&!blocked)continue;
    await rejectAt(t,take,s=>{
      s.at=at;s.change=()=>blocked?s.version=163:s.c.revokePreviews('k');if(!at)s.change();
    },blocked?'BETA_READONLY':'PreviewExpired',at);
  }
});
test('Одновременный Take другого токена того же события отклонён до журнала',async t=>{
  const s=await setup(t),p=await s.stage(),q=await s.stage();
  const first=s.take(p.token);await a.rejects(s.take(q.token),{code:'Uncertain'});
  await first;s.trace();await a.rejects(s.take(q.token),expired);
});
}
