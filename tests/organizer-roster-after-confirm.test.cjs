'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
const note=readFileSync('xpi/meetings.js','utf8').match(/^function externalNote\(v\)\{[^]{1,1500}?^\}(?=\nconst occurrenceUncertainText=)/m);
assert.ok(note,'Не найдена функция externalNote');
const key='box',row='occurrence-1',id='master-1',token='roster-preview';
const oldAddress='old@example.invalid',newAddress='new@example.invalid',room='room@example.invalid';
const roster=address=>({required:[address],optional:[],resources:[room],addresses:[address,room]});
const before={kind:'seriesReadOnly',id,stamp:'before',canChange:true,subject:'Тема',location:'Зал',
 owner:'owner@example.invalid',startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'count',start:'2030-07-01',count:3}},
 exceptions:{modified:0,deleted:0},roster:roster(oldAddress)};
const after={...before,stamp:'after',roster:roster(newAddress)};
const previewId='orgMasterRosterPreviewBtn',confirmId='orgMasterRosterConfirmBtn',messageId='orgMasterRosterMessage';
const walk=node=>[node,...node.children.flatMap(walk)];

const action={id,kind:'masterRosterChange',title:before.subject};
const listed=()=>({items:[{id:'other',title:'Другая встреча'}],pending:[action]});
async function harness({reload=()=>after,reply={verified:true},orgList,occPending=()=>[],failure}={}){
 const calls=[],document={activeElement:null};
 function el(tag,id=''){
  const attrs=new Map();let text='';
  return {tag,id,children:[],dataset:{},disabled:false,hidden:false,value:'',checked:false,
   append(...nodes){this.children.push(...nodes);},
   replaceChildren(){
    if(this.children.some(child=>walk(child).includes(document.activeElement)))document.activeElement=null;
    this.children=[];text='';
   },
   get textContent(){return text+this.children.map(n=>n.textContent).join('');},
   set textContent(value){this.replaceChildren();text=String(value);},
   setAttribute(name,value){attrs.set(name,String(value));},getAttribute(name){return attrs.get(name)??null;},
   removeAttribute(name){attrs.delete(name);},addEventListener(){},
   focus(){
    assert.equal(this.getAttribute('tabindex'),'-1');
    assert.ok(walk(root).includes(this),'Статус должен быть в перерисованной карточке');
    assert.equal($('orgDetail').hidden,false);
    document.activeElement=this;
   }};
 }
 const root=el('main');document.createElement=el;
 for(const name of ['owner','status','writeWarning','orgEvent','orgLoad','orgAbout','orgDetail','orgWarning',
  'orgMasterEdit','orgMasterSubject','orgMasterAudience','orgMasterPreviewBtn','orgMasterConfirmBtn',
  'orgMasterMessage','orgMasterConfirmMessage'])root.append(el('div',name));
 const $=name=>walk(root).find(n=>n.id===name)??null;
 $('owner').value=key;$('orgEvent').value=row;
 const option=el('option');option.value=row;$('orgEvent').append(option);
 if(orgList)root.append(el('div','orgPending'));
 const methods={orgInspect:(_key,selected)=>selected===row?before:reload(),
  orgList:orgList||listed,occPending,orgRecover:()=>{},occRecover:()=>{},
  orgMasterRosterPreview:()=>({token,audience:{mode:'SendToChangedAndSaveCopy',added:[newAddress],
   removed:[oldAddress],updates:[],silent:[room],moved:[]}}),orgMasterConfirm:()=>{if(failure)throw failure;return reply;},
  orgMasterPreview:()=>({token:'subject-preview',old:after,values:{...after,subject:'Новая тема'},audience:'SendToNone'})};
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const warnings=[];
 const ctx=vm.createContext({$,api,document,work:fn=>fn(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}},
  bound:key,epoch:1,warnSwitch:notice=>warnings.push(notice)});
 ctx.knownDomains=new Set(['internal.invalid']);
 vm.runInContext(note[0],ctx,{filename:'xpi/meetings.js'});
 vm.runInContext(source,ctx,{filename:'xpi/organizer-ui.js'});
 ctx.OrganizerUI.bind();await $('orgLoad').onclick();
 assert.deepEqual(calls.splice(0),[['orgInspect',key,row]]);
 const editors=()=>walk($('orgMasterRoster')).filter(n=>n.tag==='textarea');
 assert.equal(editors()[0].value,oldAddress);
 editors()[0].value=newAddress;
 await $(previewId).onclick();
 const confirm=$(confirmId),message=$(messageId);
 assert.equal(confirm.hidden,false);
 const confirms=()=>calls.filter(([name])=>name==='orgMasterConfirm');
 return {$,calls,editors,confirm,message,document,confirms,option,ui:ctx.OrganizerUI,warnings};
}
const writeCalls=[['orgMasterRosterPreview',key,id,before.stamp,
 {members:{required:[newAddress],optional:[],resources:[room]},notifyAll:false}],['orgMasterConfirm',token]];
const refreshCalls=[...writeCalls,['orgInspect',key,id]];
const pendingCalls=[...writeCalls,['orgList',key],['occPending',key]];

async function assertNoResend(h){
 assert.doesNotMatch(h.$('orgMasterRoster').textContent,/Внешние адреса/u);
 assert.equal(h.$(confirmId).hidden,true);
 assert.equal(h.$(confirmId).disabled,true);
 await h.$(confirmId).onclick();
 await h.confirm.onclick(token);
 assert.deepEqual(h.confirms(),[['orgMasterConfirm',token]]);
}

test('Предпросмотр → подтверждение → перечитывание мастера: новый состав и права, фокус на новом статусе',async()=>{
 let resolve;
 const h=await harness({reload:()=>new Promise(yes=>{resolve=yes;})});
 const notes=h.$('orgMasterRosterAudience').children.filter(n=>n.tag==='p').slice(1).map(n=>n.textContent);
 const pending=h.confirm.onclick();
 await new Promise(setImmediate);
 assert.deepEqual(h.calls,refreshCalls);
 await assertNoResend(h);
 resolve({...after,canChange:false});await pending;
 assert.deepEqual(h.editors().map(n=>n.value),[newAddress,'',room]);
 assert.ok(h.$('orgAbout').textContent.includes(newAddress));
 assert.ok(!h.$('orgAbout').textContent.includes(oldAddress));
 assert.match(h.$('orgAbout').textContent,/только чтение/u);
 assert.equal(h.$(previewId).disabled,true);
 assert.equal(h.$('orgMasterPreviewBtn').disabled,true);
 const message=h.$(messageId);
 assert.notEqual(message,h.message);
 assert.equal(message.getAttribute('role'),'status');
 assert.equal(h.document.activeElement,message);
 assert.match(message.textContent,/подтверждено чтением Exchange\. Карточка обновлена\./u);
 await assertNoResend(h);
 assert.deepEqual(h.calls,refreshCalls);
 assert.deepEqual(notes,[`Внешние адреса (вне доменов организации): ${newAddress}, ${oldAddress}`]);
});

test('Дальнейший предпросмотр темы использует перечитанную версию мастера',async()=>{
 const h=await harness();await h.confirm.onclick();
 assert.deepEqual(h.calls,refreshCalls);
 h.$('orgMasterSubject').value='Новая тема';h.$('orgMasterAudience').value='SendToNone';
 await h.$('orgMasterPreviewBtn').onclick();
 assert.deepEqual(h.calls.at(-1),['orgMasterPreview',key,id,after.stamp,{subject:'Новая тема',audience:'SendToNone'}]);
});

test('Отказ перечитывания не выдаёт старую карточку за обновлённую',async()=>{
 const h=await harness({reload:()=>{throw Error('Не удалось прочитать серию');}});
 await h.confirm.onclick();
 assert.deepEqual(h.calls,refreshCalls);
 assert.equal(h.$('orgDetail').hidden,false);
 assert.ok(h.$('orgAbout').textContent.includes(oldAddress));
 assert.match(h.$(messageId).textContent,/подтверждено чтением Exchange\. Карточка не обновлена\./u);
 assert.equal(h.document.activeElement,h.message);
 await assertNoResend(h);
});

for(const reply of [{verified:false},{verified:false,uncertain:true},{verified:true,uncertain:true}]){
 test(`Неподтверждённый или неопределённый ответ (${JSON.stringify(reply)}) не обновляет карточку`,async()=>{
  const h=await harness({reply});await h.confirm.onclick();
  assert.deepEqual(h.calls,writeCalls);
  assert.equal(h.$('orgDetail').hidden,false);
  assert.equal(h.$(messageId),h.message);
  assert.ok(h.$('orgAbout').textContent.includes(oldAddress));
  assert.match(h.message.textContent,/не подтверждено.*проверьте.*без повторной отправки/iu);
  await assertNoResend(h);
 });
}

for(const reply of [{verified:false},{verified:false,uncertain:true},{verified:true,uncertain:true},{verified:false,duplicate:true}]){
 for(const pending of [[action],[]])test(`Проверка состава ${JSON.stringify(reply)}, операций: ${pending.length}`,async()=>{
  const h=await harness({reply,orgList:()=>({...listed(),pending})});
  const editor=h.editors()[0];h.document.activeElement=null;
  await h.confirm.onclick();
  const buttons=walk(h.$('orgPending')).filter(n=>n.tag==='button');
  assert.deepEqual(buttons.map(b=>b.dataset.item),pending.map(p=>p.id));
  if(pending.length){
   assert.equal(buttons[0].textContent,'Проверить без повторной отправки');
   assert.equal(buttons[0].disabled,false);assert.equal(typeof buttons[0].onclick,'function');
  }
  assert.equal(h.$('orgEvent').value,row);assert.equal(h.$('orgEvent').children.length,1);
  assert.equal(h.$('orgEvent').children[0],h.option);
  assert.equal(h.editors()[0],editor);assert.equal(editor.value,newAddress);
  assert.equal(h.document.activeElement,h.message);assert.match(h.message.textContent,/не подтверждено/u);
  await assertNoResend(h);assert.deepEqual(h.calls,pendingCalls);
 });
}

test('Код и прежнее сообщение OrganizerUncertain: проверка требует отказа от черновика',async()=>{
 for(const failure of [Object.assign(Error(token),{code:'OrganizerUncertain'}),Error('Результат операции пока не подтверждён. '+token)]){
  const h=await harness({failure,orgList:listed,occPending:()=>[{kind:'occChange',id,index:1,date:'2030-07-01'}]});
  await h.confirm.onclick();
  assert.match(h.message.textContent,/проверьте её без повторной отправки/iu);
  assert.ok(!h.message.textContent.includes(token));
  const buttons=walk(h.$('orgPending')).filter(n=>n.tag==='button');
  assert.deepEqual(buttons.map(b=>b.textContent),['Проверить без повторной отправки','Проверить чтением']);
  await buttons[0].onclick();assert.equal(h.warnings.length,1);
  h.editors()[0].value=oldAddress;
  await h.warnings[0].navigate();assert.deepEqual(h.calls,pendingCalls);
 }
});

test('Отказ в правах, режим чтения и подтверждённая запись не запрашивают список',async()=>{
 for(const failure of [Error('OrganizerRights'),Error('BETA_READONLY'),null]){
  const h=await harness({failure,orgList:listed});await h.confirm.onclick();
  assert.deepEqual(h.calls,failure?writeCalls:refreshCalls);
 }
});

test('Ошибка чтения не удаляет прежние операции и не раскрывает ответ сервера',async()=>{
 const fail=()=>{throw Error(token);};
 for(const orgList of [fail,listed]){
  const h=await harness({reply:{verified:false},orgList,occPending:fail});
  const pending=h.$('orgPending');pending.textContent='Прежняя операция';
  await h.confirm.onclick();
  assert.deepEqual(h.calls,orgList===fail?pendingCalls.slice(0,-1):pendingCalls);
  assert.equal(pending.textContent,'Прежняя операция');assert.equal(h.$('orgEvent').children[0],h.option);
  assert.equal(h.editors()[0].value,newAddress);assert.equal(h.document.activeElement,h.message);
  assert.match(h.message.textContent,/не подтверждено/u);assert.doesNotMatch(h.message.textContent,/roster-preview|подтверждено чтением/u);
 }
});

for(const change of ['owner','orgEvent','writeWarning','reset','list'])test(`Поздний ответ списка не публикуется: ${change}`,async()=>{
 let finish;
 const h=await harness({reply:{verified:false},orgList:listed,occPending:()=>new Promise(resolve=>{finish=resolve;})});
 const pending=h.$('orgPending');pending.textContent='Прежняя операция';
 const request=h.confirm.onclick();await new Promise(setImmediate);
 assert.deepEqual(h.calls,pendingCalls);assert.equal(pending.textContent,'Прежняя операция');
 if(change==='reset')h.ui.reset();
 else if(change==='list')await h.ui.list(()=>false);
 else if(change==='writeWarning')h.$(change).textContent='Только чтение';
 else h.$(change).value='other';
 finish([]);await request;
 assert.equal(pending.textContent,change==='list'?'':'Прежняя операция');
});
