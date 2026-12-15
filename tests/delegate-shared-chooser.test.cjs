'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindSharedChooser}=require(resolve('xpi/shared-chooser.js'));
const DelegatePolicy=require(resolve('xpi/delegate-policy.js'));
const day='2026-12-14',key='opaque',ownerSmtp='owner@dept.invalid',FolderId='calendar';
const names=['binding','identityRows','folderRows','calendarView'];
const proof=id=>[id+'.identity',id+'.folder'];
const full=id=>[...proof(id),id+'.calendar',...proof(id)];
const start=id=>day+(id==='A'?'T09':'T15')+':00:00.000Z',end=day+'T16:00:00.000Z';
function control(value=''){
 const events=new Map();
 return {value,addEventListener(type,fn){events.set(type,fn);},click(){return events.get('click')();}};
}
function fixture(){
 const select=Object.assign(control(),{ownerDocument:{createElement:()=>({})},
  replaceChildren(){this.options=[];},appendChild(option){this.options.push(option);}});
 const list={},status={},show=control(),trace=[],box={ownerSmtp,FolderId,gen:1};
 const chooser=bindSharedChooser({key:select,first:control(day),last:control(day),show,clear:control(),list,status});
 function source(id){
  return {read:true,binding(){if(id==='B')trace.push('B.binding');return box;},
   identityRows(){trace.push(id+'.identity');return [{ownerSmtp,FolderId}];},
   folderRows(){trace.push(id+'.folder');return [{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',this.read]]}];},
   calendarView(binding,folderId,from,to){
    trace.push(id+'.calendar');
    return {folderId,from,to,totalItemsInView:1,includesLastItemInRange:true,
     items:[{folderId,start:start(id),end,busy:'Busy',cancelled:false,get subject(){trace.push('private');}}]};
   }};
 }
 function replace(s,label='Команда'){
  chooser.replace(s,[{key,label}]);a.equal(select.value,'');select.value=key;
 }
 function check(expected,id){
  a.deepEqual(trace,expected);
  a.equal(list.textContent,id?`${start(id)} — ${end}`:'');
  a.equal(status.textContent,id?'Занято (UTC). Остальное неизвестно.':'Нет данных');
 }
 return {A:source('A'),B:source('B'),box,chooser,select,replace,check,show:()=>show.click()};
}
function pause(s,method){
 const original=s[method];let signal,release;
 const started=new Promise(resolve=>{signal=resolve;});
 s[method]=function(...args){
  const result=original.apply(this,args);
  if(!signal)return result;
  return new Promise(resolve=>{release=()=>resolve(result);signal(true);signal=null;});
 };
 return {started,release:()=>release()};
}
for(const method of names){
 for(const phase of ['identityRows','folderRows','calendarView','render'])test(`Подмена ${method} при ${phase}: отзыв до replace`,async()=>{
  const {A,B,chooser,select,replace,check,show}=fixture();
  const gate=phase==='render'?null:pause(A,phase),original=A[method];
  replace(A);
  const pending=show();
  const expected=gate?full('A').slice(0,names.indexOf(phase)):full('A');
  if(gate){a.equal(await Promise.race([gate.started,pending]),true);check(expected);}
  else{await pending;check(expected,'A');}
  A[method]=B[method];
  if(gate){gate.release();await pending;}else chooser.render();
  check(expected);
  A[method]=original;select.value=key;chooser.render();await show();check(expected);
  replace(A);await show();check([...expected,...full('A')],'A');
 });
 test(`Геттер ${method} не вызывается при replace и render`,async()=>{
  const {A,chooser,select,replace,show,check}=fixture();
  const original=A[method];let touches=0;
  const accessor={configurable:true,get(){touches++;return original;}};
  Object.defineProperty(A,method,accessor);replace(A);a.equal(touches,0);a.equal(select.options.length,0);
  Object.defineProperty(A,method,{value:original});replace(A);await show();check(full('A'),'A');
  Object.defineProperty(A,method,accessor);chooser.render();a.equal(touches,0);check(full('A'));
  Object.defineProperty(A,method,{value:original});select.value=key;await show();check(full('A'));
 });
}
test('Тот же ключ: review-required после replace не заменяет Read',async()=>{
 const {A,B,box,replace,check,show,chooser}=fixture(),actorSmtp='delegate@dept.invalid';
 replace(A);await show();check(full('A'),'A');
 B.read=false;
 B.binding=()=>box;
 replace(B,'Другая команда');check(full('A'));
 a.equal(await DelegatePolicy.recheck(actorSmtp,ownerSmtp,FolderId,{
  binding:B.binding,now:()=>15,evidence:()=>({actorSmtp,ownerSmtp,FolderId,
   calendarPermission:'Editor',sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})
 }),'review-required');
 const denied=[...full('A'),...proof('B')];
 await show();check(denied);B.read=true;chooser.render();check(denied);
 await show();check([...denied,...full('B')],'B');
});
