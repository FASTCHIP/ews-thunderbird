'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const read=name=>readFileSync('xpi/'+name,'utf8');
const markup=read('meetings.html'),ui=read('meetings.js');
const refusal='Ответы на серии и отдельные экземпляры пока не поддерживаются.';
const readonly='В Thunderbird 163 запись в Exchange отключена: при сетевом сбое клиент может повторить запрос. Календарь, адресная книга и планирование доступны. Для отправки используйте стабильный Thunderbird.';
const actions=['accept','tentative','decline'];
const labels=['Принять','Предварительно принять','Отклонить'];
const organizer='organizer@example.invalid';
const start='2030-07-01T09:00:00Z',end='2030-07-01T10:00:00Z';
class ExtensionError extends Error{}

function form(){
 const nodes=new Map();
 function el(tag,attrs=new Map()){
  return {tag,value:'',textContent:'',disabled:attrs.has('disabled'),hidden:attrs.has('hidden'),
   checked:attrs.has('checked'),dataset:{},children:[],
   append(n){this.children.push(n);},replaceChildren(){this.children=[];},
   querySelectorAll(selector){return this.children.filter(n=>n.tag===selector);},
   getAttribute:k=>attrs.get(k)??null,setAttribute:(k,v)=>attrs.set(k,v),removeAttribute:k=>attrs.delete(k)};
 }
 for(const [,tag,raw] of markup.matchAll(/<([\w-]+)\b([^<>]*)>/g)){
  const attrs=new Map([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
  if(attrs.has('id'))nodes.set(attrs.get('id'),el(tag,attrs));
 }
 const $=id=>nodes.get(id)??null,buttons=()=>$('verbs').children;
 const document={getElementById:$,createElement:tag=>el(tag),querySelectorAll(selector){
  if(selector==='button')return [...nodes.values(),...buttons()].filter(n=>n.tag==='button');
  assert.equal(selector,'#controls input,#controls select,#controls textarea');
  return [...nodes.values()].filter(n=>['input','select','textarea'].includes(n.tag)&&n!==$('owner'));
 }};
 return {$,buttons,document};
}

function harness({beta=false}={}){
 const calls=[],writes=[],issued=[],journals=new Map(),apiCalls=[];
 const boxes=['a','b'].map(id=>{
  const key='box-'+id,email=id+'@example.invalid',internetId='<invite-'+id+'@example.invalid>';
  const detail={id:'invite-'+id,ck:'ck-1',itemType:'Single',isMeeting:true,org:organizer,subject:'Встреча '+id,
   start,end,uid:'uid-'+id,guests:[email],actions,proposable:true,internetId,mine:'NoResponseReceived',cancelled:false};
  const box={key,email,hash:id,account:'account-'+id,ready:true,gen:1,backoff:0,detail,
   rows:[{id:detail.id,title:detail.subject,a:start,organizer:{address:organizer},guests:[{address:email}]}],
   c:{getProperty:()=>false}};
  return box;
 });
 const bind=key=>boxes.find(b=>b.key===key);
 const ctx=vm.createContext({ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},
  ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){return {};}}}})},
  Services:{appinfo:{version:beta?'163.0':'158.0'},vc:{compare:()=>beta?0:-1},
   console:{logStringMessage:s=>assert.fail(s)}}});
 for(const name of ['core.js','meeting-wire.js','meeting-controller.js','api.js']){
  vm.runInContext(read(name),ctx,{filename:name});
 }
 // Подменяем декодирование ответов чтения, но не проверки контроллера и не XML ответа на встречу.
 ctx.MeetingWire={...ctx.MeetingWire,folderRequest:(folder,owner)=>({folder,owner}),parseFolder:(_p,id)=>id,
  find:(folder,field,value)=>({folder,field,value}),found:(_p,item)=>item,
  detailsRequest:(id,kind)=>({id,kind}),details:(_p,detail)=>detail,parseWrite:(_p,result)=>result};
 const ctl=new ctx.MeetingController({binding:bind,forAccount:a=>boxes.find(b=>b.account===a),
  offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>null,
  hash:s=>createHash('sha256').update(s).digest('hex'),uuid(){const token='preview-'+(issued.length+1);issued.push(token);return token;},
  readJournal:async b=>structuredClone(journals.get(b.key)||{}),
  saveJournal:async(b,data)=>journals.set(b.key,structuredClone(data)),refresh(){},
  async call(b,_auth,op,body){
   calls.push([b.key,op]);
   switch(op){
    case 'GetFolder':
     assert.equal(body.owner===''||body.owner===b.email,true);
     return b.key+'-'+body.folder;
    case 'FindItem':
     assert.deepEqual(body,{folder:b.key+'-inbox',field:'internet',value:b.detail.internetId});
     return {id:b.detail.id};
    case 'GetItem':
     assert.equal(body.id,b.detail.id);
     assert.equal(['calendar','request'].includes(body.kind),true);
     return {...b.detail,kind:body.kind,folder:b.key+(body.kind==='request'?'-inbox':'-calendar')};
    default: {
     const verb=typeof body==='string'?/<m:Items><t:(\w+)>/.exec(body)?.[1]:undefined;
     const action=['AcceptItem','TentativelyAcceptItem','DeclineItem'].includes(verb)?'RespondToMeetingInvitation':op;
     writes.push({key:b.key,method:'POST',op,action,verb});
     if(op!=='CreateItem'||verb!=='AcceptItem')throw Error('Неожиданная команда записи: '+op);
     b.detail.mine='Accept';
     return {id:b.detail.id};
    }
   }
  }});
 const experiment=new ctx.ewsReader();
 experiment.ensure=async()=>{};
 experiment.inspectCalendars=()=>({calendars:boxes.map(b=>({key:b.key,mail:b.email})),
  writeWarning:beta?vm.runInContext('BETA_READONLY',ctx):''});
 experiment.meet=ctl;
 ctl.proposalMail=async()=>null;
 const api=experiment.getAPI({}).ewsReader;
 const browser={ewsReader:new Proxy(api,{get(target,name){return (...args)=>{
  apiCalls.push(name);return target[name](...args);
 };}}),runtime:{async sendMessage(m){
  assert.equal(m.type,'exchange-mail-context');
  const b=bind(m.key);return {account:b.account,header:b.detail.internetId};
 }}};
 async function open(mailbox){
  const f=form();
  vm.runInNewContext(ui,{document:f.document,browser,location:{hash:mailbox?'#mail-'+mailbox.key:''},
   RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false}},
  {filename:'xpi/meetings.js'});
  await new Promise(resolve=>setImmediate(resolve));
  return f;
 }
 return {ctl,apiCalls,boxes,open,calls,writes,issued};
}

function counts(h,expected){
 assert.deepEqual({posts:h.writes.filter(w=>w.method==='POST').length,
  responses:h.writes.filter(w=>w.action==='RespondToMeetingInvitation').length,
  issued:h.issued.length},expected);
}
const zero={posts:0,responses:0,issued:0};
const calendarSource=b=>({kind:'calendar',id:b.detail.id});
async function openCalendar($,b){
 $('owner').value=b.key;await $('owner').onchange();await $('tabReply').onclick();
 $('event').value=b.detail.id;await $('loadEvent').onclick();
}
function refused(f){
 const {$,buttons}=f;
 assert.equal($('status').getAttribute('role'),'status');
 assert.equal($('status').hidden,false);
 assert.equal($('status').textContent,refusal);
 assert.deepEqual(buttons(),[]);
 assert.equal($('proposeBox').hidden,true);
 assert.equal($('review').hidden,true);
}

for(const itemType of ['RecurringMaster','Occurrence']){
 test(`${itemType}: отказ при открытии из календаря в обоих ящиках, включая повторное открытие`,async()=>{
  const h=harness(),f=await h.open(),{$,buttons}=f;
  for(const b of h.boxes){
   b.detail.itemType=itemType;
   await openCalendar($,b);
   refused(f);
   counts(h,zero);
   b.detail.itemType='Single';
   await $('loadEvent').onclick();
   assert.deepEqual(buttons().map(v=>v.dataset.action),actions);
   const staleButtons=buttons().slice();
   b.detail.itemType=itemType;
   const before=h.calls.length;
   await $('loadEvent').onclick();
   assert.equal($('owner').value,b.key);
   assert.equal($('replyPanel').hidden,false);
   assert.equal($('picker').hidden,false);
   assert.equal($('loadEvent').disabled,false);
   refused(f);
   assert.equal($('details').textContent,'');
   assert.equal($('replyCommentRow').hidden,true);
   assert.equal($('commentNote').hidden,true);
   for(const button of staleButtons)await button.onclick();
   await $('send').onclick(); // скрытое подтверждение не может отправить ответ
   assert.equal($('status').textContent,refusal);
   assert.deepEqual(h.calls.slice(before),['GetFolder','GetFolder','GetItem'].map(op=>[b.key,op]));
   assert.equal(h.apiCalls.filter(n=>n==='meetReply'||n==='meetConfirm').length,0);
   counts(h,zero);
   await assert.rejects(h.ctl.previewReply(b.key,calendarSource(b),'accept'),{code:'SeriesUnsupported'});
   counts(h,zero);
   assert.equal(h.ctl.previews.size,0);
  }
 });
 for(const beta of [false,true]){
  test(`${itemType}: письмо в обоих ящиках, Thunderbird ${beta?'163+':'158'}`,async()=>{
   const h=harness({beta});
   for(const b of h.boxes){
    b.detail.itemType=itemType;
    const before=h.calls.length;
    const f=await h.open(b),{$}=f;
    refused(f);
    assert.equal($('owner').disabled,true);
    assert.equal($('replyPanel').hidden,true);
    assert.equal($('writeWarning').hidden,!beta);
    assert.equal($('writeWarning').textContent,beta?readonly:'');
    assert.equal($('send').disabled,beta);
    assert.deepEqual(h.calls.slice(before),['GetFolder','GetFolder','GetFolder','GetFolder','FindItem','GetItem'].map(op=>[b.key,op]));
    await $('send').onclick();
    assert.equal(h.apiCalls.filter(n=>['meetReply','meetConfirm','meetProposalMail'].includes(n)).length,0);
    counts(h,zero);
    assert.equal(h.ctl.previews.size,0);
   }
  });
 }
}

test('Single: кнопки доступны в обоих ящиках, один предпросмотр и один ответ на явное подтверждение',async()=>{
 const h=harness(),f=await h.open(),{$,buttons}=f;
 for(const b of h.boxes){
  await openCalendar($,b);
  assert.equal($('status').textContent,'');
  assert.equal($('replyPanel').hidden,false);
  assert.equal($('replyCommentRow').hidden,false);
  assert.equal($('proposeBox').hidden,false);
  assert.equal($('review').hidden,true);
  assert.deepEqual(buttons().map(v=>[v.dataset.action,v.textContent,v.hidden,v.disabled]),
   actions.map((action,i)=>[action,labels[i],false,false]));
  const n=h.writes.length;
  counts(h,{posts:n,responses:n,issued:n});
  await buttons()[0].onclick();
  assert.equal($('review').hidden,false);
  assert.equal($('send').disabled,false);
  assert.equal($('send').textContent,'Отправить ответ');
  counts(h,{posts:n,responses:n,issued:n+1});
  await $('send').onclick();
  assert.equal($('status').textContent,'Exchange принял отправку. Изменение в календаре проверено. Запрошенное уведомление: '+organizer+'.');
  counts(h,{posts:n+1,responses:n+1,issued:n+1});
 }
 assert.deepEqual(h.writes,h.boxes.map(b=>({key:b.key,method:'POST',op:'CreateItem',action:'RespondToMeetingInvitation',verb:'AcceptItem'})));
 assert.deepEqual(h.issued,['preview-1','preview-2']);
});
