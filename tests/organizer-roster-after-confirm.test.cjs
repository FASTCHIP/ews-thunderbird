'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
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

async function harness({reload=()=>after,reply={verified:true}}={}){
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
 const methods={orgInspect:(_key,selected)=>selected===row?before:reload(),
  orgMasterRosterPreview:()=>({token,audience:{mode:'SendToChangedAndSaveCopy',added:[newAddress],
   removed:[oldAddress],updates:[],silent:[room],moved:[]}}),orgMasterConfirm:()=>reply,
  orgMasterPreview:()=>({token:'subject-preview',old:after,values:{...after,subject:'Новая тема'},audience:'SendToNone'})};
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const ctx=vm.createContext({$,api,document,work:fn=>fn(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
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
 return {$,calls,editors,confirm,message,document,confirms};
}
const writeCalls=[['orgMasterRosterPreview',key,id,before.stamp,
 {members:{required:[newAddress],optional:[],resources:[room]},notifyAll:false}],['orgMasterConfirm',token]];
const refreshCalls=[...writeCalls,['orgInspect',key,id]];

async function assertNoResend(h){
 assert.equal(h.$(confirmId).hidden,true);
 assert.equal(h.$(confirmId).disabled,true);
 await h.$(confirmId).onclick();
 await h.confirm.onclick(token);
 assert.deepEqual(h.confirms(),[['orgMasterConfirm',token]]);
}

test('Предпросмотр → подтверждение → перечитывание мастера: новый состав и права, фокус на новом статусе',async()=>{
 let resolve;
 const h=await harness({reload:()=>new Promise(yes=>{resolve=yes;})});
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
