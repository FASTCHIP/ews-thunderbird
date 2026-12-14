'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
const owner='box-1',row='occurrence-1',master='master-1',token='preview-token';
const audience='SendToNone',old={subject:'Старая тема',location:'Место'},values={...old,subject:'Новая тема'};
const card={kind:'seriesReadOnly',id:master,stamp:'a'.repeat(64),...old,
 owner,startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'none',start:'2030-07-01'}},
 exceptions:{modified:0,deleted:0},roster:{addresses:[],resources:[]}};
const confirm='orgMasterConfirmBtn',message='orgMasterConfirmMessage',preview='orgMasterPreviewBtn';
const beta='В Thunderbird 163 запись в Exchange отключена.';
const listCalls=[['orgList',owner],['occPending',owner]];
const inspectCall=['orgInspect',owner,row];

function element(){return {value:'',textContent:'',hidden:true,dataset:{},children:[],
 append(node){this.children.push(node);},replaceChildren(){this.children=[];},addEventListener(type,fn){this['on'+type]=fn;},
 setAttribute(name,value){(this.attrs??=new Map()).set(String(name),String(value));},
 getAttribute(name){return this.attrs?.get(String(name))??null;},
 removeAttribute(name){this.attrs?.delete(String(name));}};}

const rosterKind='masterRosterChange',before='before@example.test',after='after@example.test';
async function harness({confirmReply,pending=false,recoverReply,removed=false,opened=true,warning='',kind='masterChange'}={}){
 const calls=[],nodes=Object.fromEntries(['owner','status','writeWarning','orgEvent','orgPending','orgAbout','orgDetail',
  'orgMasterEdit','orgMasterSubject','orgMasterLocation','orgMasterAudience',preview,'orgMasterMessage',
  confirm,message,'orgLoad','orgMasterClearLocationBtn'].map(id=>[id,element()]));
 const $=id=>nodes[id]??null,select=$('orgEvent');
 Object.defineProperties(select,{
  value:{get(){return this.selection??this.children[0]?.value??'';},
   set(value){this.writes=(this.writes||0)+1;this.selection=this.children.some(node=>node.value===value)?value:'';}},
  selectedOptions:{get(){return this.children.filter(node=>node.value===this.value);}}
 });
 select.replaceChildren=function(){this.children=[];this.selection=undefined;};
 $('owner').value=owner;$('writeWarning').textContent=warning;
 let recovered=false;
 const item=id=>({id,type:'Occurrence',title:old.subject,start:'2030-07-01T09:00:00Z'});
 const methods={
  orgList:()=>({items:[item('other-1'),...(!recovered||!removed?[item(row)]:[])],
   pending:pending?[{id:master,kind,title:old.subject}]:[]}),
  occPending:()=>[],
  orgInspect:()=>{
   const current={...card,pending,canChange:!pending},changed=recovered&&recoverReply.verified;
   if(kind!==rosterKind)return {...current,...(changed?values:{})};
   const addresses=[changed?after:before];
   return {...current,roster:{addresses,required:addresses,optional:[],resources:[]}};
  },
  orgMasterRosterPreview:()=>({token}),
  orgMasterPreview:()=>({token,old,values,audience}),
  orgMasterConfirm:()=>{pending=true;return confirmReply();},
  orgRecover:async()=>{
   await Promise.resolve();
   if(recoverReply instanceof Error)throw recoverReply;
   if(recoverReply.verified||(recoverReply.applied===false&&recoverReply.retry)){
    pending=false;recovered=true;
   }
   return recoverReply;
  }
 };
 const api=Object.fromEntries(Object.keys(methods).map(name=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return methods[name](...args);
 }]));
 const ctx=vm.createContext({$,api,document:{createElement:element},work:fn=>fn(),
  tell:text=>{$('status').textContent=text;},localInstant:d=>d.toLocaleString(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 vm.runInContext(source,ctx,{filename:'organizer-ui.js'});
 ctx.OrganizerUI.bind();await ctx.OrganizerUI.list();select.value=row;
 if(opened)await $('orgLoad').onclick();
 return {$,calls,methods,ui:ctx.OrganizerUI,select,recovery:()=>$('orgPending').children[0]?.children[0]};
}

const uncertain='Изменение серии в Exchange не подтверждено. Проверьте состояние серии перед новой попыткой.';
const fault=()=>Object.assign(Error('Внутренние данные'),{code:'OrganizerUncertain'});
for(const [error,clear,journal] of [[fault(),false,true],[Error('Результат операции пока не подтверждён. Подробности'),true,true],
 ['Не удалось выполнить операцию EWS: OrganizerUncertain',false,true],['OrganizerUncertain',false,false]]){
 test(`Предпросмотр серии: ${error}, очистка: ${clear}`,async()=>{
  const {$,calls,methods,select,recovery}=await harness(),option=select.selectedOptions[0];
  methods.orgMasterPreview=()=>{throw error;};
  methods.orgList=()=>({items:[],pending:journal?[{kind:'masterChange',id:master}]:[]});
  $('orgMasterSubject').value=values.subject;$('orgMasterLocation').value='Зал';$('orgMasterAudience').value=audience;
  await $(clear?'orgMasterClearLocationBtn':preview).onclick();await $(confirm).onclick();
  assert.equal(recovery()?.dataset.item,journal?master:undefined);
  assert.deepEqual(calls,[...listCalls,inspectCall,['orgMasterPreview',owner,master,card.stamp,
   clear?{audience,location:''}:{audience,subject:values.subject,location:'Зал'}],...listCalls]);
  assert.match($('orgMasterMessage').textContent,/проверьте.*без повторной отправки/iu);
  assert.doesNotMatch($('orgMasterMessage').textContent,/OrganizerUncertain|Внутренние|Подробности/u);
  assert.equal($(confirm).hidden,true);assert.equal(select.selectedOptions[0],option);
  assert.equal($('orgMasterLocation').value,clear?'':'Зал');
 });
}

for(const [name,confirmReply,text] of [
 ['конфликт',()=>({verified:true,uncertain:true}),uncertain],
 ['дубликат',()=>({duplicate:true}),'Повторная операция изменения серии не выполнялась.'],
 ['OrganizerUncertain',()=>{throw fault();},uncertain],
 ['неопределённый ответ',()=>({uncertain:true}),
  'Изменение серии в Exchange не подтверждено. Проверьте состояние серии перед новой попыткой.'],
 ['исключение',()=>{throw Error('Ошибка подтверждения.');},'Ошибка подтверждения.'],
 ['BETA_READONLY',()=>{throw Object.assign(Error('Запись недоступна.'),{code:'BETA_READONLY'});},beta]
]){
 test(`После подтверждения: ${name} обновляет только список`,async()=>{
  const {$,calls,recovery,select}=await harness({confirmReply}),option=select.selectedOptions[0],writes=select.writes;
  $('orgMasterSubject').value=values.subject;$('orgMasterAudience').value=audience;
  await $(preview).onclick();assert.equal($(confirm).hidden,false);
  const first=$(confirm).onclick();await $(confirm).onclick();await first;await $(confirm).onclick();
  assert.deepEqual(calls,[...listCalls,inspectCall,
   ['orgMasterPreview',owner,master,card.stamp,{audience,subject:values.subject}],
   ['orgMasterConfirm',token],...listCalls]);
  assert.equal(recovery()?.textContent,'Проверить без повторной отправки');
  assert.equal(select.selectedOptions[0],option);
  assert.equal(select.writes,writes);
  assert.equal($('orgMasterSubject').value,values.subject);
  assert.equal($('orgEvent').value,row);
  assert.equal($('orgDetail').hidden,false);
  assert.match($('orgAbout').textContent,/Старая тема/u);
  assert.equal($(message).textContent,text);
  assert.equal($(message).hidden,false);
  assert.equal($(confirm).hidden,true);
 });
}

for(const stage of ['предпросмотр','подтверждение']){
 for(const [read,change] of [['orgList','ошибка'],['occPending','ошибка'],['orgList','ящик'],
  ['orgList','режим чтения'],['occPending','режим чтения'],['occPending','правка'],
  ['occPending','сброс'],['occPending','новый список']]){
  test(`${stage}: ${read} — ${change}`,async()=>{
   const {$,methods,ui,select,calls}=await harness({confirmReply:()=>({uncertain:true})});
   const option=select.selectedOptions[0],previous=element(),pending=$('orgPending');
   pending.append(previous);$('status').textContent='Статус';
   $('orgMasterSubject').value=values.subject;$('orgMasterAudience').value=audience;
   const preparing=stage==='предпросмотр';
   if(preparing)methods.orgMasterPreview=()=>{throw fault();};
   else await $(preview).onclick();
   const original=methods.orgList;
   methods.orgList=()=>({items:[],pending:[{kind:'masterChange',id:master}]});
   const start=Promise.withResolvers(),reply=Promise.withResolvers();
   methods[read]=()=>{start.resolve();return reply.promise;};
   const operation=$(preparing?preview:confirm).onclick();
   assert.equal(await Promise.race([start.promise.then(()=>true),operation.then(()=>false)]),true,`Не начато чтение ${read}`);
   const count=calls.length;
   if(change==='ящик')$('owner').value='box-2';
   if(change==='режим чтения')$('writeWarning').textContent=beta;
   if(change==='правка'){$('orgMasterSubject').value='Правка';$('orgMasterSubject').oninput();}
   if(change==='сброс')ui.reset();
   if(change==='новый список'){
    methods.orgList=()=>({...original(),pending:[]});methods.occPending=()=>[];
    await ui.list();select.value=row;
   }
   if(change==='ошибка')reply.reject(Error('Ошибка чтения'));
   else reply.resolve(read==='orgList'?{items:[],pending:[]}:[]);
   await operation;
   if(change==='новый список'){assert.equal(pending.children.length,0);return;}
   assert.equal(calls.length,count);assert.equal(pending.children[0],previous);
   assert.equal(select.selectedOptions[0],option);
   if(change==='сброс'){assert.equal($('orgMasterEdit').hidden,true);return;}
   assert.equal($('orgMasterEdit').hidden,false);assert.equal($('status').textContent,'Статус');
   assert.equal($('orgMasterSubject').value,change==='правка'?'Правка':values.subject);
   assert.equal($('orgMasterAudience').value,audience);
   if(change==='ошибка'){
    if(preparing)assert.match($('orgMasterMessage').textContent,/без повторной отправки/u);
    else assert.equal($(message).textContent,uncertain);
   }
  });
 }
}

for(const [name,recoverReply,removed,opened] of [
 ['подтверждено',{verified:true},false,true],
 ['не применилось',{applied:false,retry:true},false,true],
 ['строка исчезла',{verified:true},true,true],
 ['карточка не открыта',{verified:true},false,false]
]){
 test(`Проверка из списка: ${name}`,async()=>{
  const {$,calls,recovery}=await harness({pending:true,recoverReply,removed,opened});
  const reopen=opened&&!removed;
  if(opened){
   assert.equal($(preview).disabled,true);
   assert.match($('orgAbout').textContent,/только чтение/u);
  }
  const button=recovery();assert.ok(button);
  const first=button.onclick();await button.onclick();await first;await button.onclick();
  assert.deepEqual(calls,[...listCalls,...(opened?[inspectCall]:[]),['orgRecover',owner,master],
   ...listCalls,...(reopen?[inspectCall]:[])]);
  assert.equal(recovery(),undefined);
  assert.equal($('orgDetail').hidden,!reopen);
  if(reopen){
   assert.equal($('orgEvent').value,row);
   assert.equal($(preview).disabled,false);
   assert.equal($('orgMasterMessage').textContent,'');
   assert.match($('orgAbout').textContent,/изменение темы и места/u);
   assert.ok($('orgAbout').textContent.includes(recoverReply.verified?values.subject:old.subject));
  }
 });
}

test('writeWarning блокирует подтверждение и проверку из списка',async()=>{
 const {$,calls,recovery}=await harness({pending:true,warning:beta});
 const initial=calls.slice(),button=recovery();assert.equal(button.disabled,true);
 await $(confirm).onclick();await button.onclick();
 assert.deepEqual(calls,initial);
});

const verified={verified:true,kind:rosterKind},recoverCall=['orgRecover',owner,master];
function checkCard($,disabled,address){
 assert.equal($('orgEvent').value,row);
 assert.equal($('orgDetail').hidden,false);
 assert.equal($('orgMasterEdit').hidden,false);
 assert.equal($(preview).disabled,disabled);
 const panel=$('orgDetail').children.find(node=>node.id==='orgMasterRoster');
 assert.equal(panel.hidden,false);
 assert.equal(panel.children.find(node=>node.id==='orgMasterRosterPreviewBtn').disabled,disabled);
 const text=$('orgAbout').textContent;
 assert.ok(text.includes(old.subject));
 assert.ok(text.includes(address));
 assert.ok(!text.includes(address===after?before:after));
}

for(const [name,recoverReply,removed,opened] of [
 ['состав подтверждён',verified,false,true],
 ['состав не изменился',{applied:false,retry:true},false,true],
 ['экземпляр исчез',verified,true,true],
 ['карточка не открыта',verified,false,false],
 ['нет ChangeKey',{verified:false,missingChangeKey:true},false,true]
]){
 test(`Проверка состава серии: ${name}`,async()=>{
  const {$,calls,recovery}=await harness({kind:rosterKind,pending:true,recoverReply,removed,opened});
  const notice=$('orgPending').children[0].textContent,button=recovery();
  assert.equal(button.disabled,false);
  assert.equal($('orgEvent').value,row);
  assert.equal($('orgDetail').hidden,!opened);
  if(opened)checkCard($,true,before);
  const click=button.onclick,first=click();await click();await first;
  const reopen=opened&&!removed&&!recoverReply.missingChangeKey;
  const expected=[...listCalls,...(opened?[inspectCall]:[]),recoverCall,...listCalls,...(reopen?[inspectCall]:[])];
  assert.deepEqual(calls,expected);
  await click();
  assert.deepEqual(calls,expected);
  if(reopen)checkCard($,false,recoverReply.verified?after:before);
  else{
   assert.equal($('orgEvent').value,'other-1');
   assert.equal($('orgDetail').hidden,true);
   assert.equal($('orgMasterEdit').hidden,true);
   assert.equal($('orgEvent').children.some(option=>option.value===row),!removed);
  }
  if(recoverReply.missingChangeKey){
   assert.notEqual(recovery(),button);
   assert.equal(recovery().dataset.item,master);
   assert.equal(recovery().disabled,false);
   assert.match($('orgPending').children[0].textContent,/сери/iu);
  }else assert.equal(recovery(),undefined);
  assert.match(notice,/сери/iu);
  assert.match($('status').textContent,/сери/iu);
 });
}

test('Проверка состава серии: ошибка контроллера сохраняет блокировку карточки',async()=>{
 const error=Object.assign(Error('Ошибка чтения.'),{code:'OrganizerUncertain'});
 const {$,calls,recovery}=await harness({kind:rosterKind,pending:true,recoverReply:error});
 const button=recovery();assert.equal(button.disabled,false);
 const first=button.onclick();await button.onclick();
 await assert.rejects(first,e=>e===error);
 assert.deepEqual(calls,[...listCalls,inspectCall,recoverCall]);
 assert.equal(recovery(),button);
 assert.equal(button.disabled,false);
 checkCard($,true,before);
});

test('Проверка состава серии: writeWarning блокирует чтение из pending',async()=>{
 const {$,calls,recovery}=await harness({kind:rosterKind,pending:true,recoverReply:verified,warning:beta});
 const button=recovery();assert.equal(button.disabled,true);
 await button.onclick();await button.onclick();
 assert.deepEqual(calls,[...listCalls,inspectCall]);
 assert.equal(recovery(),button);
 assert.equal(button.disabled,true);
 checkCard($,true,before);
});
