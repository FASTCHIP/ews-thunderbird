'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const read=name=>require('node:fs').readFileSync('xpi/'+name,'utf8');
const notice=read('api.js').match(/OrganizerUncertain:'([^']+)'/)[1];
const coded={code:'OrganizerUncertain',message:'Сырые данные'};
for(const error of [Error(notice+'!'),{code:'Stale',message:notice}]){
 test(`Не подменять ошибку: ${error.code||'лишний текст'}`,async()=>{
  const {$,calls,focus}=await page('preview',error);
  await $('orgChange').onclick();
  assert.deepEqual(calls,['change']);assert.equal($('status').textContent,error.message);
  assert.ok(!focus.includes('status'));
 });
}
for(const [name,change] of Object.entries({
 'ящик':$=>{$('owner').value='b';},
 'строка':$=>{$('orgEvent').children[0]={value:'one'};},
 'черновик':$=>{$('orgReason').value='Другая причина';},
 'режим записи':$=>{$('writeWarning').textContent='Только чтение';},
 'поколение':($,ctx)=>ctx.OrganizerUI.reset()
}))for(const stage of ['preview','confirm']){
 test(`${stage}: во время чтения изменился контекст — ${name}`,async()=>{
  const {$,ctx,api,focus}=await page(stage);
  const old={};$('orgPending').append(old);
  let requested,release;
  const started=new Promise(resolve=>{requested=resolve;});
  api.occPending=()=>new Promise(resolve=>{release=resolve;requested();});
  const preview=$('orgChange').onclick();
  if(stage==='confirm')await preview;
  const done=stage==='confirm'?$('send').onclick():preview;
  assert.equal(await Promise.race([started.then(()=>true),done.then(()=>false)]),true,'No pending read');change($,ctx);release([]);await done;
  assert.equal($('orgPending').children[0],old);assert.ok(!focus.includes('status'));
  assert.equal($('status').textContent,stage==='confirm'&&name!=='ящик'?notice:'');
 });
}
async function page(stage,error=coded){
 const nodes={},calls=[],focus=[];
 function element(id){return {id,value:'',textContent:'',children:[],dataset:{},hidden:false,
  append(...items){this.children.push(...items);},replaceChildren(){this.children=[];},
  get selectedOptions(){return this.children.filter(o=>o.value===this.value);},
  addEventListener(){},setAttribute(k,v){this[k]=v;},focus(){focus.push(id);}};}
 for(const [,id] of read('meetings.html').matchAll(/\bid="([^"]+)"/g))nodes[id]=element(id);
 const $=id=>nodes[id];
 const document={getElementById:$,createElement:()=>element(),querySelectorAll:s=>s==='button'?[$('send')]:[$('orgSubject')]};
 const card={id:'one',owner:'a',stamp:'version',subject:'Тема',location:'Зал',canChange:true,canCancel:true,complete:true,
  start:'2030-07-01T10:00:00Z',end:'2030-07-01T11:00:00Z',att:[]};
 let guard=null,members=[];
 const api={inspect:async()=>({calendars:[{key:'a',mail:'a@example.invalid'}]}),meetContext:async()=>({key:'a',kind:'manage',id:'one'}),
  orgInspect:async()=>card,orgList:async key=>{calls.push('list:'+key);return {items:[card],pending:calls.length>1?[{id:'one',title:'Журнал'}]:[]};},
  occPending:async()=>{calls.push('occ');return [];},orgRecover:()=>calls.push('recover'),
  async orgPreview(key,id,stamp,kind,draft){calls.push(kind);if(stage==='preview')throw error;
   return {...card,...draft,kind,old:card,token:'once',resources:[],recipients:[]};},
  async meetConfirm(token){calls.push(token);throw error;}};
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:'#ctx-test'},
  PlannerUI:{bind(){},setEdit(){},clearResults(){},wallState(){},guard:()=>guard,invalidate(){guard=null;}},
  RosterUI:{bind(){},clear(){members=[];},start(){},changed:()=>!!members.length,list:r=>r==='Required'?members:[],draft:()=>({required:members})}});
 for(const file of ['organizer-ui.js','meetings.js'])vm.runInContext(read(file),ctx);
 await new Promise(setImmediate);
 assert.equal($('orgSubject').value,card.subject,$('status').textContent);
 $('orgSubject').value='Правка';$('orgReason').value='Причина';$('orgCancelBox').open=true;
 members=['guest@example.invalid'];guard={slot:'test'};calls.length=0;
 return {$,ctx,api,calls,focus,option:$('orgEvent').selectedOptions[0]};
}
for(const kind of ['change','cancel'])for(const stage of ['preview','confirm']){
 test(`${kind}: ${stage} — только журнал, без сброса редактора`,async()=>{
  const {$,ctx,calls,focus,option}=await page(stage,kind==='change'?coded:Error(notice));
  await $(kind==='change'?'orgChange':'orgCancel').onclick();
  if(stage==='confirm'){
   assert.equal($('review').hidden,false);await $('send').onclick();await $('send').onclick();
   assert.equal($('orgSubject').value,'Правка');
  }
  assert.deepEqual(calls,[kind,...(stage==='confirm'?['once']:[]),'list:a','occ']);
  assert.match($('orgPending').children[0].textContent,/Журнал/);
  assert.equal($('orgEvent').selectedOptions[0],option);assert.ok(option);
  assert.equal($('orgReason').value,'Причина');assert.equal($('orgCancelBox').open,true);
  assert.deepEqual(ctx.RosterUI.list('Required'),['guest@example.invalid']);
  assert.equal(ctx.PlannerUI.guard(),null);assert.equal(vm.runInContext('pending===null&&!busy',ctx),true);
  assert.equal($('review').hidden,true);assert.equal($('controls').hidden,false);
  assert.equal($('status').textContent,notice);assert.equal($('status').tabindex,'-1');
  assert.equal(focus.at(-1),'status');assert.ok(!focus.includes('send'));
 });
}
