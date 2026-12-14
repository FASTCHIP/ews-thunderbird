'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const read=name=>readFileSync(`xpi/${name}`,'utf8');
const html=read('meetings.html');
const scripts=['roster-ui','zones','planner-ui','organizer-ui','meetings'].map(name=>
 new vm.Script(read(name+'.js'),{filename:`xpi/${name}.js`}));
const uncertain=read('api.js').match(/OrganizerUncertain:'([^']+)'/u)[1];
const owner='one@example.invalid',guest='guest@example.invalid',added='new@example.invalid';
const id='single',token='preview-token',stamp='a'.repeat(64);
const old={subject:'Совещание',location:'Зал',start:'2030-07-01T13:00:00Z',end:'2030-07-01T14:00:00Z'};
const members={required:[guest],optional:[added],resources:[]};
const reads=[['orgList',owner],['occPending',owner]];

function dom(){
 const nodes=new Map(),stack=[];
 const $=id=>nodes.get(id)??null;
 const descendants=n=>n.children.flatMap(child=>[child,...descendants(child)]);
 function element(tag,attrs={}){
  return {tagName:tag.toUpperCase(),id:attrs.id,children:[],dataset:{},textContent:'',value:attrs.value??'',
   checked:'checked' in attrs,hidden:'hidden' in attrs,disabled:'disabled' in attrs,open:'open' in attrs,
   get selectedOptions(){return this.children.filter(n=>n.value===this.value);},
   addEventListener(type,fn){if(type==='click')this.onclick=fn;},setAttribute(k,v){attrs[k]=String(v);},getAttribute:k=>attrs[k]??null,
   removeAttribute(k){delete attrs[k];},classList:{toggle(){}},scrollIntoView(){},focus(){document.activeElement=this;},
   append(...children){for(const n of children){n.remove();n.parentElement=this;this.children.push(n);}},
   remove(){const p=this.parentElement;if(p)p.children.splice(p.children.indexOf(this),1);this.parentElement=null;},
   replaceChildren(...children){for(const n of [...this.children])n.remove();this.append(...children);},
   querySelectorAll(sel){return descendants(this).filter(n=>sel==='button'?n.tagName==='BUTTON':
    sel==='[data-slot]'?'slot' in n.dataset:sel==='button[data-index]'?'index' in n.dataset:
    ['INPUT','SELECT','TEXTAREA'].includes(n.tagName));}
  };
 }
 for(const [,close,tag,raw] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|[^">])*)>/g)){
  if(close){assert.equal(stack.pop().tagName,tag.toUpperCase());continue;}
  const attrs=Object.fromEntries([...raw.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)].map(([,k,v])=>[k,v??'']));
  const n=element(tag,attrs);stack.at(-1)?.append(n);if(n.id)nodes.set(n.id,n);
  if(!['link','meta','input','br','hr','img'].includes(tag))stack.push(n);
 }
 const document={getElementById:$,createElement:tag=>element(tag),addEventListener(){},
  querySelectorAll:sel=>$('controls').parentElement.querySelectorAll(sel)};
 return {$,document};
}

async function attempt(kind,stage,error=Error(uncertain)){
 const {$,document}=dom(),calls=[];
 let pending=false;
 function fail(){pending=true;throw error;}
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  orgList:()=>({items:['other',id].map(id=>({id,type:'Single',title:old.subject,start:old.start})),
   pending:pending?[{id,kind,title:old.subject}]:[]}),occPending:()=>[],
  orgInspect:()=>({...old,id,stamp,owner,complete:true,canChange:true,canCancel:true,att:[{email:guest,role:'Required'}]}),
  availability:(_key,{start,end})=>({start,count:4,rows:[owner,guest,added].map((email,i)=>
   ({email,role:['Organizer','Required','Optional'][i],slots:'0000'})),choices:[{index:0,start,end,optionalConflicts:[]}]}),
  orgPreview:(_key,_id,_stamp,action,input)=>stage==='orgPreview'?fail():
   ({kind:action,old,owner,token,...input,recipients:[guest],resources:[]}),
  meetConfirm:fail,orgRecover:()=>{pending=false;return {verified:true,kind};}
 };
 const api=new Proxy(methods,{get:(obj,key)=>async(...args)=>{
  calls.push([key,...structuredClone(args)]);return obj[key](...args);
 }});
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''}});
 for(const script of scripts)script.runInContext(ctx);
 await new Promise(setImmediate);
 $('owner').value=owner;await $('tabOrg').onclick();$('orgEvent').value=id;await $('orgLoad').onclick();
 const option=$('orgEvent').selectedOptions[0];assert.ok(option);assert.equal($('orgSubject').value,old.subject);
 $('orgCancelBox').open=true;
 $('orgSubject').value='Новая тема';$('orgLocation').value='Другой зал';$('orgReason').value='Изменились планы';
 $('rosterRole').value='optional';$('rosterEmail').value=added;await $('rosterAdd').onclick();
 assert.deepEqual(structuredClone(ctx.RosterUI.draft()),members);
 $('planDate').value='2030-07-02';$('planFrom').value='10:00';$('planUntil').value='11:00';$('planDuration').value='60';
 await $('planCheck').onclick();
 const choice=$('planChoices').children[0];assert.ok(choice,$('status').textContent);await choice.onclick();
 const guard=structuredClone(ctx.PlannerUI.guard());assert.ok(guard,$('status').textContent);
 const fields=['orgSubject','orgLocation','orgStart','orgEnd','orgReason'];
 const values=()=>Object.fromEntries(fields.map(key=>[key,$(key).value]));
 const draft=values();assert.ok(ctx.OrganizerUI.unsavedEdit());
 const input=kind==='cancel'?{reason:draft.orgReason}:{subject:draft.orgSubject,location:draft.orgLocation,
  start:guard.spec.start,end:guard.spec.end,members};
 const expected=[['orgPreview',owner,id,stamp,kind,input,kind==='change'?guard:{}]];
 calls.length=0;
 await $(kind==='change'?'orgChange':'orgCancel').onclick();
 if(stage==='meetConfirm'){
  assert.equal($('review').hidden,false,$('status').textContent);
  await $('send').onclick();expected.push(['meetConfirm',token]);
 }
 assert.deepEqual(calls.slice(0,expected.length),expected);
 assert.equal($('review').hidden,true);assert.equal($('controls').hidden,false);
 function retained(){
  assert.deepEqual(values(),draft);
  assert.equal($('orgEvent').value,id);assert.strictEqual($('orgEvent').selectedOptions[0],option);
  assert.equal($('orgDetail').hidden,false);assert.equal($('orgEdit').hidden,false);
  // После отзыва проверки времени draft() блокирует отправку, но состав остаётся доступен.
  const list=role=>Array.from(ctx.RosterUI.list(role));
  assert.deepEqual({required:list('Required'),optional:list('Optional'),resources:list('Resource')},members);
  assert.equal(ctx.RosterUI.changed(),true);assert.ok(ctx.OrganizerUI.unsavedEdit());
 }
 return {$,ctx,calls,expected,retained};
}

for(const kind of ['change','cancel']){
 const stages=['orgPreview','meetConfirm'];
 // Отдельно проверяем путь согласия даже до исправления автоматического обновления.
 if(kind==='change')stages.push('явное чтение журнала');
 for(const stage of stages){
  test(`${kind} / ${stage}: проверка без повторной отправки только после отказа от правок`,async()=>{
   const manual=stage==='явное чтение журнала';
   const {$,ctx,calls,expected,retained}=manual?
    await attempt(kind,'orgPreview',Error('Ошибка предпросмотра.')):await attempt(kind,stage);
   if(manual)await ctx.OrganizerUI.list(()=>true,false,true);
   const refreshed=[...expected,...reads];
   assert.deepEqual(calls,refreshed);
   retained();assert.equal(ctx.PlannerUI.guard(),null);
   const buttons=()=>$('orgPending').querySelectorAll('button');
   assert.equal(buttons().length,1);
   const [button]=buttons(),click=button.onclick;
   assert.equal(button.textContent,'Проверить без повторной отправки');assert.equal(button.disabled,false);
   for(const stay of [true,false]){
    await click();assert.equal($('switchNotice').hidden,false);
    assert.match($('switchText').textContent,/проверить.*без повторной отправки/iu);
    assert.match($('switchConfirm').textContent,/отброс/iu);
    retained();assert.deepEqual(calls,refreshed);
    if(stay){
     await $('switchStay').onclick();assert.equal($('switchNotice').hidden,true);
     retained();assert.deepEqual(calls,refreshed);assert.equal(buttons()[0],button);
    }
   }
   await $('switchConfirm').onclick();
   const recovered=[...refreshed,['orgRecover',owner,id],...reads];
   assert.deepEqual(calls,recovered);assert.equal(buttons().length,0);
   assert.equal(ctx.OrganizerUI.unsavedEdit(),null);assert.equal($('orgReason').value,'');
   await click();assert.equal($('switchNotice').hidden,true);assert.deepEqual(calls,recovered);
  });
 }
 for(const [label,error] of [['чужой код',Object.assign(Error(uncertain),{code:'OrganizerRights'})],
  ['неточное сообщение',Error(uncertain+' Подробности.')]]){
  test(`${kind} / orgPreview: ${label} не вызывает чтение журнала`,async()=>{
   const {$,calls,expected,retained}=await attempt(kind,'orgPreview',error);
   assert.deepEqual(calls,expected);assert.equal($('orgPending').children.length,0);retained();
  });
 }
}
