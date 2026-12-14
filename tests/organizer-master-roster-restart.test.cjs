'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const scripts=['zones','core','recurrence','meeting-wire','roster-wire','organizer-wire','meeting-controller','organizer-controller']
 .map(name=>{const filename=`xpi/${name}.js`;return [readFileSync(filename,'utf8'),{filename}];});
const [owner,anna,ben,carl,eve,room]=['owner','anna','ben','carl','eve','room'].map(n=>`${n}@dept.invalid`);
const key='binding',id='series-master',otherId='other-master',folder='owned-calendar';
const ck='master-v1',nextCk='master-v2',foreignCk='foreign-key';
const date='2030-07-01',start=`${date}T09:00:00Z`,end=`${date}T10:00:00Z`,title='Тема серии';
const before={required:[anna,carl],optional:[ben],resources:[room]};
const after={required:[anna,eve],optional:[ben],resources:[room]};
const groups={required:'RequiredAttendees',optional:'OptionalAttendees',resources:'Resources'};
const kind='masterRosterChange',plain=x=>JSON.parse(JSON.stringify(x));
const hash=x=>createHash('sha256').update(x).digest('hex');
const alias=item=>hash(JSON.stringify(['org-lock-v1',key,item]));
const masterAlias=alias(id);
const siblings={[alias(otherId)]:{state:'pending',orgOp:kind,item:otherId,at:1,ack:false,title:'Другая серия',start}};
const readMaster=version=>['GetFolder','GetFolder',`GetItem:${version}`];
const confirmed={accepted:true,verified:true,duplicate:false};

const node=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
 children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',getAttribute:k=>attrs[k]??null});
const S=node('http://schemas.xmlsoap.org/soap/envelope/');
const T=node('http://schemas.microsoft.com/exchange/services/2006/types');
const M=node('http://schemas.microsoft.com/exchange/services/2006/messages');
function reply(op,fields){
 const msg=M(`${op}ResponseMessage`,[M('ResponseCode','NoError'),...fields],{ResponseClass:'Success'});
 return {documentElement:S('Envelope',[S('Body',[M(`${op}Response`,[M('ResponseMessages',[msg])])])])};
}
const mailbox=email=>T('Mailbox',[T('RoutingType','SMTP'),T('EmailAddress',email)]);
const itemId=version=>T('ItemId',[],{Id:id,ChangeKey:version});
function master({version,members}){
 const fields={Subject:title,Location:'Зал',Start:start,End:end,UID:'series-uid',
  CalendarItemType:'RecurringMaster',IsMeeting:'true',IsCancelled:'false',IsRecurring:'true',
  IsAllDayEvent:'false',MeetingRequestWasSent:'true',MyResponseType:'Organizer'};
 return T('CalendarItem',[itemId(version),T('ParentFolderId',[],{Id:folder}),
  ...Object.entries(fields).map(([k,v])=>T(k,v)),T('Organizer',[mailbox(owner)]),
  ...Object.entries(groups).filter(([role])=>members[role].length).map(([role,tag])=>
   T(tag,members[role].map(email=>T('Attendee',[mailbox(email)])))),
  T('EffectiveRights',[T('Modify','true')]),T('StartTimeZone',[],{Id:'UTC'}),
  T('Recurrence',[T('DailyRecurrence',[T('Interval','1')]),T('NoEndRecurrence',[T('StartDate',date)])])]);
}

function applyRoster(xml,members){
 for(const [,method,tag,body] of xml.matchAll(/<t:(AppendToItemField|SetItemField|DeleteItemField)><t:FieldURI FieldURI="calendar:(RequiredAttendees|OptionalAttendees|Resources)"\s*\/>(.*?)<\/t:\1>/gs)){
  const role=Object.keys(groups).find(k=>groups[k]===tag);
  const emails=[...body.matchAll(/<t:EmailAddress>([^<]+)<\/t:EmailAddress>/g)].map(([,email])=>email);
  members[role]=method==='DeleteItemField'?[]:method==='SetItemField'?emails:[...members[role],...emails];
 }
}

function setup(){
 const calls=[],journalWrites=[],transport={};
 let journal=structuredClone(siblings),remote={version:ck,members:structuredClone(before)},tokens=0;
 const entries=()=>structuredClone(journal);
 // Перезапуск создаёт новый VM, контроллер и привязку. Сервер и хранилище остаются прежними.
 function boot(){
  const env=vm.createContext({});
  for(const [source,options] of scripts)vm.runInContext(source,env,options);
  const b={key,email:owner,hash:'synthetic-mailbox',ready:true,gen:1,c:{getProperty:()=>false},
   rows:[{id,itemType:'RecurringMaster',title,a:start,organizer:{address:owner},guests:[{address:anna}]}]};
  const responses=new Map();
  const ctl=new env.OrganizerController({binding:k=>k===key?b:null,offline:()=>false,
   ownerStillMatches:binding=>binding===b,credentials:async()=>null,hash,
   uuid:()=>`00000000-0000-4000-8000-${String(++tokens).padStart(12,'0')}`,refresh:()=>{},
   async readJournal(binding){assert.equal(binding,b);return entries();},
   async saveJournal(binding,value){
    assert.equal(binding,b);journal=structuredClone(value);journalWrites.push(entries());
   },
   parser:()=>({parseFromString:token=>responses.get(token)}),
   async call(binding,auth,op,xml){
    assert.equal(binding,b);assert.equal(auth,null);
    const call={op,xml,journal:entries()},token=String(calls.push(call));
    let response;
    if(op==='GetFolder'){
     response=reply(op,[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])]);
    }else if(op==='GetItem'){
     assert.ok(xml.includes(`<m:ItemIds><t:ItemId Id="${id}"/></m:ItemIds>`));
     const snapshot=structuredClone(remote);
     transport.mutateRead?.(snapshot);
     call.version=snapshot.version;
     response=reply(op,[M('Items',[master(snapshot)])]);
    }else if(op==='UpdateItem'){
     applyRoster(xml,remote.members);remote.version=nextCk;
     if(transport.dropReply)throw new Error('Соединение оборвано после применения UpdateItem');
     call.ackVersion=transport.ackVersion??remote.version;
     response=reply(op,[M('Items',[T('CalendarItem',[itemId(call.ackVersion)])]),M('ConflictResults',[T('Count','0')])]);
    }else assert.fail(`Неожиданная операция EWS: ${op}`);
    responses.set(token,response);
    return token;
   }});
  return {inspect:()=>ctl.orgInspect(key,id),preview:stamp=>ctl.orgMasterRosterPreview(key,id,stamp,{members:after}),
   confirm:token=>ctl.confirm(token),recover:()=>ctl.orgRecover(key,id),ui:()=>mountList(env,ctl)};
 }
 return {boot,entries,journalWrites,transport,calls,remote:()=>structuredClone(remote),
  ops:from=>calls.slice(from).map(({op,version})=>version===undefined?op:`${op}:${version}`),
  updates:()=>calls.filter(({op})=>op==='UpdateItem')};
}

async function previews(h,client,count){
 const {stamp}=await client.inspect(),from=h.calls.length,views=[];
 for(let n=0;n<count;n++){
  const view=await client.preview(stamp);
  assert.equal(typeof view.token,'string');
  assert.deepEqual(plain({id:view.id,kind:view.kind,series:view.series,before:view.before,after:view.after}),
   {id,kind,series:true,before,after});
  views.push(view.token);
 }
 assert.deepEqual(h.ops(from),views.flatMap(()=>readMaster(ck)));
 assert.deepEqual(h.updates(),[]);
 assert.deepEqual(h.journalWrites,[]);
 assert.deepEqual(h.entries(),siblings);
 return views;
}

function assertUpdate(h){
 assert.equal(h.updates().length,1);
 const [update]=h.updates();
 const {xml,journal}=update;
 assert.equal((xml.match(/<m:UpdateItem\b/g)??[]).length,1);
 assert.match(xml,/<m:UpdateItem\b[^>]*\sConflictResolution="NeverOverwrite"/);
 assert.equal((xml.match(/<t:ItemChange>/g)??[]).length,1);
 assert.deepEqual(xml.match(/<t:(?:ItemId|OccurrenceItemId|RecurringMasterItemId)\b[^>]*>/g),
  [`<t:ItemId Id="${id}" ChangeKey="${ck}"/>`]);
 assert.deepEqual(h.remote(),{version:nextCk,members:after});
 const record=journal[masterAlias];
 assert.ok(record,'pending должен быть сохранён до отправки');
 assert.deepEqual(journal,{...siblings,[masterAlias]:record});
 assert.deepEqual({state:record.state,kind:record.orgOp,item:record.item,ck:record.ck,ack:record.ack,verified:record.verified},
  {state:'pending',kind,item:id,ck,ack:false,verified:undefined});
 assert.match(record.sig,/^[a-f0-9]{64}$/);
 return record;
}
const pending=record=>({...siblings,[masterAlias]:record});
function receipt(h,record){
 const entries=h.entries(),sent=entries[record.sig];
 assert.ok(Number.isFinite(sent?.at));
 assert.deepEqual(entries,{...siblings,[record.sig]:{state:'sent',at:sent.at,verified:true}});
 return entries;
}

async function rejectWithoutWrites(h,action,code,ops=[]){
 const from=h.calls.length,entries=h.entries(),writes=h.journalWrites.length;
 await assert.rejects(action,{code});
 assert.deepEqual(h.ops(from),ops);
 assert.deepEqual(h.entries(),entries);
 assert.equal(h.journalWrites.length,writes);
}

test('два токена: первый закрывается после чтения, второй перечитывает мастер и получает Stale',async()=>{
 const h=setup(),client=h.boot();
 const [first,second]=await previews(h,client,2);
 assert.notEqual(first,second);
 const from=h.calls.length;
 assert.deepEqual(plain(await client.confirm(first)),confirmed);
 assert.deepEqual(h.ops(from),[...readMaster(ck),'UpdateItem',`GetItem:${nextCk}`]);
 const record=assertUpdate(h),acked=pending({...record,ack:true});
 assert.deepEqual(h.calls.at(-1).journal,acked);
 assert.deepEqual(h.journalWrites,[pending(record),acked,receipt(h,record)]);
 await rejectWithoutWrites(h,()=>client.confirm(first),'PreviewExpired');
 await rejectWithoutWrites(h,()=>client.confirm(second),'Stale',readMaster(nextCk));
 await rejectWithoutWrites(h,()=>client.confirm(second),'PreviewExpired');
 assertUpdate(h);
});

test('обрыв до ACK: после перезапуска новый предпросмотр заблокирован, восстановление только читает',async()=>{
 const h=setup(),client=h.boot();
 const [token,queued]=await previews(h,client,2),from=h.calls.length;
 assert.notEqual(token,queued);
 h.transport.dropReply=true;
 await assert.rejects(client.confirm(token),{code:'OrganizerUncertain'});
 assert.deepEqual(h.ops(from),[...readMaster(ck),'UpdateItem']);
 const record=assertUpdate(h);
 assert.deepEqual(h.entries(),pending(record));
 assert.deepEqual(h.journalWrites,[pending(record)]);
 delete h.transport.dropReply;
 await rejectWithoutWrites(h,()=>client.confirm(queued),'OrganizerUncertain');
 const restarted=h.boot();
 // Токены не переживают перезапуск. Новый токен нельзя получить, пока мастер в pending.
 await rejectWithoutWrites(h,()=>restarted.confirm(token),'PreviewExpired');
 const {stamp,pending:isPending}=await restarted.inspect();
 assert.equal(isPending,true);
 await rejectWithoutWrites(h,()=>restarted.preview(stamp),'OrganizerUncertain',readMaster(nextCk));
 await rejectWithoutWrites(h,()=>restarted.recover(),'OrganizerUncertain',readMaster(nextCk));
 assert.deepEqual(h.entries(),pending(record));
 assertUpdate(h);
});

test('другой ChangeKey в свежем GetItem до отправки: токен устарел, записи нет',async()=>{
 const h=setup(),client=h.boot(),[token]=await previews(h,client,1);
 h.transport.mutateRead=snapshot=>{snapshot.version=foreignCk;};
 await rejectWithoutWrites(h,()=>client.confirm(token),'Stale',readMaster(foreignCk));
 assert.deepEqual(h.remote(),{version:ck,members:before});
 assert.deepEqual(h.updates(),[]);
});

test('ACK с другим ChangeKey не заменяет чтение: pending снимается только после проверки состава',async()=>{
 const h=setup(),client=h.boot(),[token]=await previews(h,client,1),from=h.calls.length;
 h.transport.ackVersion=foreignCk;
 h.transport.mutateRead=snapshot=>{
  if(snapshot.version===nextCk)snapshot.members=structuredClone(before);
 };
 await assert.rejects(client.confirm(token),{code:'OrganizerUncertain'});
 assert.deepEqual(h.ops(from),[...readMaster(ck),'UpdateItem',`GetItem:${nextCk}`]);
 const record=assertUpdate(h),acked=pending({...record,ack:true});
 assert.equal(h.updates()[0].ackVersion,foreignCk);
 assert.deepEqual(h.calls.at(-1).journal,acked);
 assert.deepEqual(h.entries(),acked);
 assert.deepEqual(h.journalWrites,[pending(record),acked]);
 const restarted=h.boot();
 await rejectWithoutWrites(h,()=>restarted.recover(),'OrganizerUncertain',readMaster(nextCk));
 delete h.transport.mutateRead;
 const retryFrom=h.calls.length;
 // Контроллер не связывает версию чтения с CK из ACK: нужны новый CK и точный ожидаемый состав.
 assert.deepEqual(plain(await restarted.recover()),{verified:true,kind});
 assert.deepEqual(h.ops(retryFrom),readMaster(nextCk));
 assert.deepEqual(h.calls.at(-1).journal,acked);
 assert.deepEqual(h.journalWrites,[pending(record),acked,receipt(h,record)]);
 await rejectWithoutWrites(h,()=>client.confirm(token),'PreviewExpired');
 await rejectWithoutWrites(h,()=>restarted.confirm(token),'PreviewExpired');
 assertUpdate(h);
});

function mountList(env,ctl){
 const createElement=tag=>({tag,dataset:{},children:[],append(child){this.children.push(child);},
  replaceChildren(){this.children=[];}});
 const nodes={owner:{value:key},orgEvent:createElement('select'),orgPending:createElement('div'),status:{}};
 const trace=[],results=[];
 const api={
  orgList(k){trace.push(['orgList',k]);return ctl.orgList(k);},
  async orgRecover(k,item){
   trace.push(['orgRecover',k,item]);
   const result=await ctl.orgRecover(k,item);results.push(plain(result));return result;
  },
  occPending:async()=>[]};
 Object.assign(env,{api,document:{createElement},$:name=>nodes[name],localInstant:d=>d.toISOString(),
  work:fn=>fn(),tell:text=>{nodes.status.textContent=text;},RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 const filename='xpi/organizer-ui.js';
 vm.runInContext(readFileSync(filename,'utf8'),env,{filename});
 const rows=()=>nodes.orgPending.children.flatMap(box=>box.children.filter(b=>b.tag==='button')
  .map(button=>({button,warning:box.textContent})));
 return {list:()=>env.OrganizerUI.list(),trace,results,status:()=>nodes.status.textContent,
  ids:()=>rows().map(r=>r.button.dataset.item).sort(),
  target:()=>rows().find(r=>r.button.dataset.item===id)};
}

test('после ACK и перезапуска кнопка проверяет состав всей серии без повторной отправки',async t=>{
 const h=setup(),client=h.boot(),[token]=await previews(h,client,1),from=h.calls.length;
 h.transport.mutateRead=snapshot=>{if(snapshot.version===nextCk)snapshot.version=null;};
 await assert.rejects(client.confirm(token),{code:'OrganizerUncertain'});
 assert.deepEqual(h.ops(from),[...readMaster(ck),'UpdateItem','GetItem:null']);
 const record=assertUpdate(h),acked=pending({...record,ack:true});
 assert.deepEqual(h.entries(),acked);
 assert.deepEqual(h.journalWrites,[pending(record),acked]);

 const restart=h.calls.length,ui=h.boot().ui(),list=['orgList',key],recover=['orgRecover',key,id];
 await ui.list();
 assert.deepEqual(ui.trace,[list]);
 assert.deepEqual(h.ops(restart),[]);
 assert.deepEqual(ui.ids(),[otherId,id]);
 const first=ui.target();
 await first.button.onclick();
 assert.deepEqual(ui.trace,[list,recover,list]);
 assert.deepEqual(ui.results,[{verified:false,missingChangeKey:true}]);
 assert.deepEqual(h.ops(restart),readMaster(null));
 assert.deepEqual(h.entries(),acked);
 assert.deepEqual(h.journalWrites,[pending(record),acked]);
 assert.deepEqual(ui.ids(),[otherId,id]);
 const second=ui.target(),unconfirmed=ui.status();
 assert.notEqual(second.button,first.button);
 assert.match(unconfirmed,/не подтвержд[её]н/i);

 delete h.transport.mutateRead;
 await first.button.onclick();
 assert.deepEqual(ui.trace,[list,recover,list]);
 assert.deepEqual(h.ops(restart),readMaster(null));
 assert.deepEqual(h.entries(),acked);
 assert.equal(ui.status(),unconfirmed);
 await second.button.onclick();
 assert.deepEqual(ui.trace,[list,recover,list,recover,list]);
 assert.deepEqual(ui.results,[{verified:false,missingChangeKey:true},{verified:true,kind}]);
 assert.deepEqual(h.ops(restart),[...readMaster(null),...readMaster(nextCk)]);
 assert.deepEqual(h.journalWrites,[pending(record),acked,receipt(h,record)]);
 assert.deepEqual(ui.ids(),[otherId]);
 assertUpdate(h);

 await t.test('предупреждение о всей серии до и после перечитывания',()=>{
  for(const row of [first,second])assert.match(row.warning,/всей серии/);
 });
 await t.test('нет версии именно серии',()=>{
  assert.match(unconfirmed,/ChangeKey|верси/i);
  assert.match(unconfirmed,/серии/);
 });
 await t.test('подтверждено изменение всей серии, а не отдельной встречи',()=>{
  assert.match(ui.status(),/подтвержд[её]н|проверен/i);
  assert.doesNotMatch(ui.status(),/не подтвержд|не проверен|Изменение проверено чтением/i);
  assert.match(ui.status(),/всей серии/);
 });
});
