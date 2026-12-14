'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const scripts=['core','meeting-wire','organizer-wire','meeting-controller','organizer-controller']
 .map(name=>{const filename=`xpi/${name}.js`;return [readFileSync(filename,'utf8'),{filename}];});
const owner='owner@example.invalid',guest='guest@example.invalid';
const master='master',folder='calendar',uid='series-uid';
const start='2030-07-01T13:00:00Z',end='2030-07-01T14:00:00Z';
const original={subject:'Старая тема',location:'Старый зал',ck:'ck1',modify:true};
const change={subject:'Новая тема',location:'Новый зал'};
const applied={...change,ck:'ck2'},audience='SendToNone';
const hash=s=>createHash('sha256').update(s).digest('hex');
const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
 children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:k=>attrs[k]??null,
 getElementsByTagNameNS(ns,tag){return this.children.flatMap(n=>[
  ...(n.namespaceURI===ns&&n.localName===tag?[n]:[]),...n.getElementsByTagNameNS(ns,tag)]);}});
const T=node('http://schemas.microsoft.com/exchange/services/2006/types');
const M=node('http://schemas.microsoft.com/exchange/services/2006/messages');
const S=node('http://schemas.xmlsoap.org/soap/envelope/');
const reply=(op,content)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[
 M('ResponseMessages',[M(op+'ResponseMessage',[M('ResponseCode','NoError'),content],{ResponseClass:'Success'})])
])])])});
const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
function masterReply({subject,location,ck,modify}){
 const fields={UID:uid,Subject:subject,Location:location,Start:start,End:end,CalendarItemType:'RecurringMaster',
  IsAllDayEvent:'false',IsMeeting:'true',IsCancelled:'false',IsRecurring:'true',MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
 return reply('GetItem',M('Items',[T('CalendarItem',[
  T('ItemId',[],ck===null?{Id:master}:{Id:master,ChangeKey:ck}),T('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([k,v])=>T(k,v)),T('Organizer',[mailbox(owner)]),
  T('RequiredAttendees',[T('Attendee',[mailbox(guest)])]),T('EffectiveRights',[T('Modify',String(modify))])
 ])]));
}

function setup({ack=false,remote={},siblings={}}={}){
 const env=vm.createContext({});
 for(const [source,options] of scripts)vm.runInContext(source,env,options);
 const calls=[],writes=[],trace=[];
 const b={key:'binding',hash:hash('mailbox'),ready:true,gen:1,email:owner,c:{getProperty:()=>null}};
 const responses={
  GetFolder:reply('GetFolder',M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])),
  GetItem:masterReply({...original,...remote}),
 };
 let stored;
 const ctl=new env.OrganizerController({
  binding:key=>key===b.key?b:null,offline:()=>false,ownerStillMatches:binding=>binding===b,
  hash,credentials:async()=>null,parser:()=>({parseFromString:token=>responses[token]}),
  async call(binding,auth,op,body){
   calls.push(op);
   if(op==='UpdateItem'||op==='CreateItem')writes.push(op);
   assert.equal(binding,b);assert.equal(auth,null);
   if(op==='GetFolder')return op;
   if(op==='GetItem'){
    assert.match(body,/<m:ItemIds><t:ItemId Id="master"\/><\/m:ItemIds>/);
    return op;
   }
   assert.fail(`Неожиданный вызов SOAP: ${op}`);
  },
  readJournal:async()=>structuredClone(stored),
  saveJournal:async(binding,entries)=>{assert.equal(binding,b);stored=structuredClone(entries);trace.push('journal');},
  refresh:key=>trace.push(`refresh:${key}`),
 });
 const d=env.OrganizerWire.detail({parseFromString:()=>masterReply(original)},'',master);
 const alias=ctl.guardKey(b,master),oldStamp=ctl.versionStamp(b,d);
 const sig=hash(JSON.stringify(['org-master-v1',oldStamp,change,audience]));
 const record={state:'pending',orgOp:'masterChange',item:master,at:1,title:d.subject,start:d.start,
  anchor:ctl.anchor(b,d),sig,expected:ctl.masterEffect(change),oldStamp,ck:d.ck,ack};
 stored=structuredClone({...siblings,[alias]:record});
 return {alias,sig,trace,entries:()=>structuredClone(stored),recover:()=>ctl.orgRecover(b.key,master),
  assertReadOnly(){
   assert.equal(writes.length,0,'восстановление не должно вызывать UpdateItem или CreateItem');
   assert.deepEqual(calls,['GetFolder','GetFolder','GetItem']);
  },
 };
}

test('мастер: ACK, новый ChangeKey и ожидаемый результат закрывают запись как verified',async()=>{
 const h=setup({ack:true,remote:applied});
 assert.deepEqual({...await h.recover()},{verified:true,kind:'masterChange'});
 h.assertReadOnly();
 const entries=h.entries();
 assert.deepEqual(Object.keys(entries),[h.sig]);
 assert.equal(entries[h.sig].state,'sent');
 assert.equal(entries[h.sig].verified,true);
 assert.deepEqual(h.trace,['journal','refresh:binding']);
});

test('мастер: неизменённый оригинал разрешает явный повтор без квитанции',async()=>{
 const h=setup();
 assert.deepEqual({...await h.recover()},{applied:false,retry:true});
 h.assertReadOnly();
 // Повтор разблокируется: orgFinish удаляет pending, не создавая sent.
 assert.deepEqual(h.entries(),{});
 assert.deepEqual(h.trace,['journal','refresh:binding']);
});

for(const [name,remote] of [['оригинал',{}],['ожидаемый результат',applied]]){
 test(`мастер: ${name} без ChangeKey оставляет запись в ожидании`,async()=>{
  const h=setup({ack:true,remote:{...remote,ck:null}}),before=h.entries();
  assert.deepEqual({...await h.recover()},{verified:false,missingChangeKey:true});
  h.assertReadOnly();
  assert.deepEqual(h.entries(),before);
  assert.deepEqual(h.trace,[]);
 });
}

for(const [name,ack,remote] of [
 ['чужая версия при прежнем ChangeKey',true,{subject:'Чужая тема'}],
 ['чужой ChangeKey при прежних полях',true,{ck:'foreign-ck'}],
 ['потеря права изменения',false,{modify:false}],
 ['ожидаемый эффект без ACK',false,applied],
])test(`мастер: ${name} даёт OrganizerUncertain`,async()=>{
 const h=setup({ack,remote}),before=h.entries();
 await assert.rejects(h.recover(),{code:'OrganizerUncertain'});
 h.assertReadOnly();
 assert.deepEqual(h.entries(),before);
 assert.deepEqual(h.trace,[]);
});

test('мастер: закрытие подтверждённой записи сохраняет посторонние pending-записи',async()=>{
 const siblings={
  [hash('other-change')]:{state:'pending',orgOp:'change',item:'other',ack:false,at:1},
  [hash('other-occurrence')]:{state:'pending',orgOp:'occChange',item:'other-occ',sig:hash('occ-sig'),ack:true,at:2},
 };
 const h=setup({ack:true,remote:applied,siblings});
 assert.deepEqual({...await h.recover()},{verified:true,kind:'masterChange'});
 h.assertReadOnly();
 const entries=h.entries();
 assert.equal(entries[h.alias],undefined);
 const {[h.sig]:receipt,...remaining}=entries;
 assert.equal(receipt?.verified,true);
 assert.deepEqual(remaining,siblings);
 assert.deepEqual(h.trace,['journal','refresh:binding']);
});
