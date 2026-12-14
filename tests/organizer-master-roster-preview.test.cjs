'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const scripts=['zones','core','recurrence','meeting-wire','roster-wire','organizer-wire','meeting-controller','organizer-controller']
 .map(name=>{const filename=`xpi/${name}.js`;return [readFileSync(filename,'utf8'),{filename}];});
const [owner,anna,ben,room,eve]=['owner','anna','ben','room','eve'].map(n=>`${n}@dept.invalid`);
const id='series-master',folder='owned-calendar',key='binding',ck='master-v1';
const date='2030-07-01',start=`${date}T09:00:00Z`,end=`${date}T10:00:00Z`;
const old={subject:'Старая тема',location:'Старый зал'};
const before={required:[anna],optional:[ben],resources:[room]};
const after={...before,required:[anna,eve]};
const kind='masterRosterChange',plain=x=>JSON.parse(JSON.stringify(x));
const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
 children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:k=>attrs[k]??null});
const S=node('http://schemas.xmlsoap.org/soap/envelope/');
const T=node('http://schemas.microsoft.com/exchange/services/2006/types');
const M=node('http://schemas.microsoft.com/exchange/services/2006/messages');
function reply(op,body){
 const msg=M(op+'ResponseMessage',[M('ResponseCode','NoError'),body],{ResponseClass:'Success'});
 return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
}
const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
function master(d){
 const fields={Subject:old.subject,Location:old.location,Start:start,End:end,UID:'series-uid',
  CalendarItemType:'RecurringMaster',IsMeeting:'true',IsCancelled:'false',IsRecurring:'true',
  IsAllDayEvent:'false',MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
 const group=(tag,emails)=>T(tag,emails.map(email=>T('Attendee',[mailbox(email)])));
 return T('CalendarItem',[T('ItemId',[],{Id:id,ChangeKey:d.ck}),T('ParentFolderId',[],{Id:d.folder}),
  ...Object.entries(fields).map(([k,v])=>T(k,v)),T('Organizer',[mailbox(d.org)]),
  group('RequiredAttendees',[anna]),group('OptionalAttendees',[d.incomplete?'unresolved':ben]),group('Resources',[room]),
  T('EffectiveRights',[T('Modify',String(d.modify))]),T('StartTimeZone',[],{Id:'UTC'}),
  T('Recurrence',[T('DailyRecurrence',[T('Interval','1')]),T('NoEndRecurrence',[T('StartDate',date)])])]);
}

function setup(t){
 const env=vm.createContext({});
 for(const [src,options] of scripts)vm.runInContext(src,env,options);
 const b={key,email:owner,hash:'synthetic-mailbox',ready:true,gen:1,c:{getProperty:()=>false},
  rows:[{id,itemType:'RecurringMaster',title:old.subject,a:start,organizer:{address:owner},guests:[{address:anna}]}]};
 const calls=[],responses=new Map(),entries={},d={ck,folder,org:owner,modify:true},hooks={};
 let tokens=0,writes=0;
 const ctl=new env.OrganizerController({binding:k=>k===key?b:null,offline:()=>false,ownerStillMatches:()=>true,
  credentials:async()=>null,hash:x=>createHash('sha256').update(x).digest('hex'),uuid:()=>String(++tokens),
  readJournal:async()=>{await hooks.journal?.();return structuredClone(entries);},
  saveJournal:async()=>{writes++;assert.fail('Запись журнала до подтверждения');},
  parser:()=>({parseFromString:token=>responses.get(token)}),
  async call(binding,_auth,op,xml){
   assert.equal(binding,b);
   const token=String(calls.push({op,xml}));
   if(op==='GetFolder'){
    const selected=xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`);
    const fid=selected?(hooks.principal??folder):folder;
    responses.set(token,reply(op,M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:fid})])])));
   }else{
    assert.equal(op,'GetItem','До подтверждения разрешено только чтение');
    assert.ok(xml.includes(`<m:ItemIds><t:ItemId Id="${id}"/></m:ItemIds>`));
    responses.set(token,reply(op,M('Items',[master(d)])));
    await hooks.item?.();
   }
   return token;
  }});
 t.after(()=>{
  assert.equal(calls.some(({op})=>op==='UpdateItem'||op==='CreateItem'),false);
  assert.equal(writes,0);
 });
 return {ctl,b,d,hooks,calls,inspect:()=>ctl.orgInspect(key,id),tokens:()=>tokens,
  preview:(stamp,input={members:after})=>ctl.orgMasterRosterPreview(key,id,stamp,input),
  pending:()=>{entries[ctl.guardKey(b,id)]={state:'pending',orgOp:kind,item:id,at:Date.now()};}};
}

const previewReads=h=>h.calls.map(({op,xml})=>op==='GetItem'?'detail':xml.includes(owner)?'principal':'primary');
async function refuse(h,stamp,code,input){
 await assert.rejects(h.preview(stamp,input),{code});
 assert.equal(h.ctl.previews.size,0);
 assert.equal(h.tokens(),0);
}

test('предпросмотр перечитывает мастер и сохраняет добавление отдельно от view',async t=>{
 const h=setup(t),card=await h.inspect();
 assert.equal(card.canChange,true);
 assert.equal(h.calls.filter(({op,xml})=>op==='GetItem'&&xml.includes('item:EffectiveRights')).length,1);
 h.calls.length=0;
 const members=structuredClone(after),view=await h.preview(card.stamp,{members});
 assert.deepEqual(previewReads(h),['primary','principal','detail']);
 assert.ok(h.calls[2].xml.includes('item:EffectiveRights'));
 const {token,...summary}=plain(view);
 assert.ok(token);
 assert.deepEqual(summary,{kind,id,owner,itemType:'RecurringMaster',recurring:true,old,values:old,
  stamp:card.stamp,series:true,before,after,audience:{mode:'SendToChangedAndSaveCopy',
   added:[eve],removed:[],updates:[],silent:[anna,ben,room],moved:[]},recipients:[eve],resources:[room]});
 const intent=h.ctl.previews.get(token);
 assert.equal(intent.binding,h.b);
 assert.deepEqual(plain({kind:intent.kind,id:intent.id,ck:intent.ck,stamp:intent.stamp}),{kind,id,ck,stamp:card.stamp});
 members.required.length=0;
 view.before.required.length=0;view.after.required.length=0;view.after.optional.pop();view.after.resources.pop();
 view.audience.added.pop();view.audience.removed.push(anna);view.audience.updates.push(ben);view.audience.silent.length=0;
 view.recipients.length=0;view.resources.length=0;view.values.location='Подмена';
 assert.deepEqual(plain(intent.plan),{before,after,changed:true,mode:'SendToChangedAndSaveCopy',
  added:[eve],removed:[],updates:[],silent:[anna,ben,room],moved:[]});
 assert.deepEqual(plain(intent.values),old);
});

test('смена роли и удаление: уведомления не смешиваются, объекты переходов скопированы',async t=>{
 const h=setup(t),{stamp}=await h.inspect();
 const view=await h.preview(stamp,{members:{required:[ben,eve],optional:[],resources:[room]},notifyAll:true});
 assert.deepEqual(plain(view.audience),{mode:'SendToAllAndSaveCopy',added:[eve],removed:[anna],
  updates:[ben,room],silent:[],moved:[{email:ben,from:'Optional',to:'Required'}]});
 assert.deepEqual(plain(view.recipients),[eve,anna,ben,room]);
 view.audience.moved[0].to='Resource';
 assert.equal(h.ctl.previews.get(view.token).plan.moved[0].to,'Required');
});

for(const [name,patch] of [['права без смены ChangeKey',{modify:false}],['ChangeKey',{ck:'master-v2'}],
 ['полнота состава',{incomplete:true}]])test(`новое чтение: изменились ${name}`,async t=>{
 const h=setup(t),card=await h.inspect();
 Object.assign(h.d,patch);h.calls.length=0;
 await refuse(h,card.stamp,'Stale');
 assert.deepEqual(previewReads(h),['primary','principal','detail']);
 if(patch.modify===false||patch.incomplete){
  const fresh=await h.inspect();
  assert.equal(fresh.canChange,false);
  await refuse(h,fresh.stamp,'OrganizerRights');
 }
});

for(const [name,change,code,reads] of [
 ['папка principal',h=>{h.hooks.principal='foreign-calendar';},'WrongPrincipal',['primary','principal']],
 ['папка элемента',h=>{h.d.folder='foreign-calendar';},'WrongFolder',['primary','principal','detail']],
 ['организатор',h=>{h.d.org=eve;},'NotOrganizer',['primary','principal','detail']],
 ['pending',h=>h.pending(),'OrganizerUncertain',['primary','principal','detail']],
])test(`отказ без токена: ${name}`,async t=>{
 const h=setup(t),{stamp}=await h.inspect();
 change(h);h.calls.length=0;
 await refuse(h,stamp,code);
 assert.deepEqual(previewReads(h),reads);
});

for(const where of ['item','journal'])test(`очистка во время await: ${where}`,async t=>{
 const h=setup(t),{stamp}=await h.inspect();
 let entered,resume;
 const waiting=new Promise(resolve=>{entered=resolve;});
 const hold=new Promise(resolve=>{resume=resolve;});
 h.hooks[where]=()=>{entered();return hold;};
 const result=refuse(h,stamp,'PreviewExpired');
 await Promise.race([waiting,result.then(()=>assert.fail('Предпросмотр не дождался чтения'))]);
 // Очистка меняет поколение той же привязки и отзывает выданные токены.
 h.b.gen++;h.b.rows=[];h.ctl.revokePreviews(key);
 resume();await result;
});
