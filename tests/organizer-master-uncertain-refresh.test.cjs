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
 append(node){this.children.push(node);},replaceChildren(){this.children=[];},addEventListener(){},
 setAttribute(name,value){(this.attrs??=new Map()).set(String(name),String(value));},
 getAttribute(name){return this.attrs?.get(String(name))??null;},
 removeAttribute(name){this.attrs?.delete(String(name));}};}

async function harness({confirmReply,pending=false,recoverReply,removed=false,opened=true,warning=''}={}){
 const calls=[],nodes=Object.fromEntries(['owner','status','writeWarning','orgEvent','orgPending','orgAbout','orgDetail',
  'orgMasterEdit','orgMasterSubject','orgMasterLocation','orgMasterAudience',preview,'orgMasterMessage',
  confirm,message,'orgLoad'].map(id=>[id,element()]));
 const $=id=>nodes[id]??null,select=$('orgEvent');
 Object.defineProperties(select,{
  value:{get(){return this.selection??this.children[0]?.value??'';},
   set(value){this.selection=this.children.some(node=>node.value===value)?value:'';}},
  selectedOptions:{get(){return this.children.filter(node=>node.value===this.value);}}
 });
 select.replaceChildren=function(){this.children=[];this.selection=undefined;};
 $('owner').value=owner;$('writeWarning').textContent=warning;
 let recovered=false;
 const item=id=>({id,type:'Occurrence',title:old.subject,start:'2030-07-01T09:00:00Z'});
 const methods={
  orgList:()=>({items:[item('other-1'),...(!recovered||!removed?[item(row)]:[])],
   pending:pending?[{id:master,kind:'masterChange',title:old.subject}]:[]}),
  occPending:()=>[],
  orgInspect:()=>({...card,pending,canChange:!pending,...(recovered&&recoverReply.verified?values:{})}),
  orgMasterPreview:()=>({token,old,values,audience}),
  orgMasterConfirm:()=>{pending=true;return confirmReply();},
  orgRecover:async()=>{await Promise.resolve();pending=false;recovered=true;return recoverReply;}
 };
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const ctx=vm.createContext({$,api,document:{createElement:element},work:fn=>fn(),
  tell:text=>{$('status').textContent=text;},RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 vm.runInContext(source,ctx,{filename:'organizer-ui.js'});
 ctx.OrganizerUI.bind();await ctx.OrganizerUI.list();select.value=row;
 if(opened)await $('orgLoad').onclick();
 return {$,calls,recovery:()=>$('orgPending').children[0]?.children[0]};
}

for(const [name,confirmReply,text] of [
 ['неопределённый ответ',()=>({uncertain:true}),
  'Изменение серии в Exchange не подтверждено. Проверьте состояние серии перед новой попыткой.'],
 ['исключение',()=>{throw Error('Ошибка подтверждения.');},'Ошибка подтверждения.'],
 ['BETA_READONLY',()=>{throw Object.assign(Error('Запись недоступна.'),{code:'BETA_READONLY'});},beta]
]){
 test(`После подтверждения: ${name} обновляет только список`,async()=>{
  const {$,calls,recovery}=await harness({confirmReply});
  $('orgMasterSubject').value=values.subject;$('orgMasterAudience').value=audience;
  await $(preview).onclick();assert.equal($(confirm).hidden,false);
  const first=$(confirm).onclick();await $(confirm).onclick();await first;await $(confirm).onclick();
  assert.deepEqual(calls,[...listCalls,inspectCall,
   ['orgMasterPreview',owner,master,card.stamp,{audience,subject:values.subject}],
   ['orgMasterConfirm',token],...listCalls]);
  assert.equal(recovery()?.textContent,'Проверить без повторной отправки');
  assert.equal($('orgEvent').value,row);
  assert.equal($('orgDetail').hidden,false);
  assert.match($('orgAbout').textContent,/Старая тема/u);
  assert.equal($(message).textContent,text);
  assert.equal($(message).hidden,false);
  assert.equal($(confirm).hidden,true);
 });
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
