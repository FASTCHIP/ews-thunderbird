'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
const owner='box-1',row='occurrence-1',master='master-1',token='preview-token';
const audience='SendToNone',old={subject:'Старая тема',location:'Старое место'};
const values={subject:'Новая тема',location:'Новое место'};
const oldStamp='a'.repeat(64),newStamp='b'.repeat(64);
const card={kind:'seriesReadOnly',id:master,stamp:oldStamp,canChange:true,...old,
 owner,startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'none',start:'2030-07-01'}},
 exceptions:{modified:0,deleted:0},roster:{addresses:[],resources:[]}};
const button='orgMasterConfirmBtn',message='orgMasterConfirmMessage';
const success='Изменение серии подтверждено чтением Exchange.';
const duplicate='Повторная операция изменения серии не выполнялась.';

function element(){return {value:'',textContent:'',hidden:true,dataset:{},children:[],
 append(node){this.children.push(node);},replaceChildren(){this.children=[];},addEventListener(){},
 setAttribute(name,value){(this.attrs??=new Map()).set(String(name),String(value));},
 getAttribute(name){return this.attrs?.get(String(name))??null;},
 removeAttribute(name){this.attrs?.delete(String(name));}};}

async function harness(reply,{removed=false}={}){
 const calls=[],nodes=Object.fromEntries(['owner','status','writeWarning','orgPanel','orgEvent','orgPending','orgAbout','orgDetail',
  'orgMasterEdit','orgMasterSubject','orgMasterLocation','orgMasterAudience','orgMasterPreviewBtn',
  'orgMasterMessage',button,message,'orgLoad'].map(id=>[id,element()]));
 const $=id=>nodes[id]??null;
 $('orgPanel').hidden=false;
 $('orgMasterEdit').parentElement=$('orgPanel');
 $(message).parentElement=$('orgMasterEdit');
 $('orgMasterEdit').after=function(node){node.parentElement=this.parentElement;};
 const select=$('orgEvent');
 Object.defineProperties(select,{
  value:{get(){return this.children.find(node=>node.value===this.selection)?.value??this.children[0]?.value??'';},
   set(value){this.selection=value;}},
  selectedOptions:{get(){return this.children.filter(node=>node.value===this.value);}}
 });
 select.replaceChildren=function(){this.children=[];this.selection='';};
 $('owner').value=owner;
 let confirmed=false,shownAtList;
 const item=(id,title)=>({id,type:'Occurrence',title,start:'2030-07-01T09:00:00Z'});
 const methods={
  orgList:()=>{
   if(confirmed)shownAtList=$(message).textContent;
   const items=[item('other-1','Другая встреча')];
   if(!confirmed||!removed)items.push(item(row,confirmed?values.subject:old.subject));
   return {items,pending:[]};
  },
  occPending:()=>[],
  orgInspect:()=>confirmed?{...card,...values,stamp:newStamp}:card,
  orgMasterPreview:()=>({token,old,values,audience}),
  orgMasterConfirm:()=>{const result=reply();confirmed=result.verified===true&&result.uncertain!==true;return result;}
 };
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const ctx=vm.createContext({$,api,document:{createElement:element},work:fn=>fn(),
  localInstant:d=>d.toLocaleString(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 vm.runInContext(source,ctx,{filename:'organizer-ui.js'});
 ctx.OrganizerUI.bind();await ctx.OrganizerUI.list();select.value=row;
 await $('orgLoad').onclick();assert.match($('orgAbout').textContent,/Тема: Старая тема/u);
 const preview=async(subject,location)=>{
  $('orgMasterSubject').value=subject;$('orgMasterLocation').value=location;$('orgMasterAudience').value=audience;
  await $('orgMasterPreviewBtn').onclick();assert.equal($(button).hidden,false);
 };
 await preview(values.subject,values.location);
 return {$,calls,preview,confirm:()=>$(button).onclick(),shownAtList:()=>shownAtList,
  async warn(){
   $('writeWarning').textContent='В Thunderbird 163 запись в Exchange отключена.';
   await ctx.OrganizerUI.list();select.value=row;
  }};
}

const initial=[['orgList',owner],['occPending',owner],['orgInspect',owner,row],
 ['orgMasterPreview',owner,master,oldStamp,{audience,...values}]];
const confirmedCalls=[...initial,['orgMasterConfirm',token]];

for(const [result,text] of [[{verified:true},success],[{duplicate:true,verified:true},duplicate]]){
 test(`Обновление карточки: ${text}`,async()=>{
  const h=await harness(()=>result);
  const pending=h.confirm();await h.confirm();await pending;await h.confirm();
  assert.deepEqual(h.calls,[...confirmedCalls,['orgList',owner],['occPending',owner],['orgInspect',owner,row]]);
  assert.equal(h.shownAtList(),text);
  assert.equal(h.$('orgEvent').value,row);
  assert.equal(h.$('orgDetail').hidden,false);
  assert.match(h.$('orgAbout').textContent,/Тема: Новая тема/u);
  assert.match(h.$('orgAbout').textContent,/Место: Новое место/u);
  assert.equal(h.$(message).textContent,text);
  assert.equal(h.$(message).hidden,false);
  assert.equal(h.$(button).hidden,true);
  // Следующий ручной предпросмотр читает stamp из обновлённого masterEdit.
  await h.preview('Следующая тема','');
  assert.deepEqual(h.calls.at(-1),['orgMasterPreview',owner,master,newStamp,{audience,subject:'Следующая тема'}]);
 });
}

test('Исчезнувшая из списка встреча не открывается заново',async()=>{
 const h=await harness(()=>({verified:true}),{removed:true});await h.confirm();
 assert.deepEqual(h.calls,[...confirmedCalls,['orgList',owner],['occPending',owner]]);
 assert.equal(h.$('orgDetail').hidden,true);
 assert.equal(h.$('orgMasterEdit').hidden,true);
 assert.equal(h.$('orgAbout').textContent,'');
 assert.equal(h.$(message).textContent,success);
 assert.equal(h.$(message).hidden,false);
 assert.equal(h.$(message).parentElement,h.$('orgPanel'));
});

const uncertain='Изменение серии в Exchange не подтверждено. Проверьте состояние серии перед новой попыткой.';
for(const [name,reply,text] of [
 ['неопределённость',()=>({uncertain:true}),uncertain],
 ['неопределённость при verified',()=>({verified:true,uncertain:true}),uncertain],
 ['неподтверждённый дубликат',()=>({duplicate:true,verified:false}),duplicate],
 ['исключение',()=>{throw Error('Ошибка подтверждения.');},'Ошибка подтверждения.'],
 ['BETA_READONLY',()=>{throw Object.assign(Error('Запись недоступна.'),{code:'BETA_READONLY'});},
  'В Thunderbird 163 запись в Exchange отключена.']
]){
 test(`Без перечитывания карточки: ${name}`,async()=>{
  const h=await harness(reply);await h.confirm();await h.confirm();
  assert.deepEqual(h.calls,[...confirmedCalls,['orgList',owner],['occPending',owner]]);
  assert.match(h.$('orgAbout').textContent,/Тема: Старая тема/u);
  assert.equal(h.$(message).textContent,text);
  assert.equal(h.$(message).hidden,false);
  assert.equal(h.$(button).hidden,true);
  assert.equal(h.$('orgMasterMessage').textContent,'');
 });
}

test('writeWarning отзывает предпросмотр и блокирует повторные чтения и подтверждение',async()=>{
 const h=await harness(()=>({verified:true}));await h.warn();
 const calls=h.calls.slice();
 await h.$('orgMasterPreviewBtn').onclick();await h.confirm();
 assert.deepEqual(h.calls,calls);
 assert.equal(h.$('orgMasterPreviewBtn').disabled,true);
 assert.equal(h.$(button).hidden,true);
 assert.equal(h.$(message).textContent,'');
});
