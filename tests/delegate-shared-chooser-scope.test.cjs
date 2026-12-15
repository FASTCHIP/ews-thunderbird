'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindSharedChooser}=require(resolve('xpi/shared-chooser.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const DelegatePolicy=require(resolve('xpi/delegate-policy.js'));
const A='a@dept.invalid',B='b@dept.invalid',ownerSmtp='owner@dept.invalid',FolderId='Cal';
const day='2026-12-14',key='opaque',from=day+'T00:00:00.000Z',to='2026-12-15T00:00:00.000Z';
const intervals={
 [A]:{start:day+'T09:00:00.000Z',end:day+'T10:00:00.000Z'},
 [B]:{start:day+'T15:00:00.000Z',end:day+'T16:00:00.000Z'}
};
const proof=id=>[[id,'identity'],[id,'folder']];
const view=(id,folder=FolderId)=>[...proof(id),[id,'calendarView',folder,from,to]];
const full=(id,folder)=>[...view(id,folder),...proof(id)];
function control(value=''){
 const events=new Map();
 return {value,addEventListener(type,fn){events.set(type,fn);},click(){return events.get('click')();}};
}
function output(){
 const writes=[];
 let current;
 return {set textContent(value){current=value;writes.push(value);},check(expected,empty){
  a.equal(current,expected);
  for(const value of writes)a.ok(value===empty||value===expected,`Лишний вывод: ${value}`);
  writes.length=0;
 }};
}
async function review(raw){
 const {FolderId}=raw,evidence=[];
 a.equal(await DelegatePolicy.recheck(B,ownerSmtp,FolderId,{
  binding:()=>raw,now:()=>15,evidence(binding){
   const actorSmtp=binding.readerSmtp;
   evidence.push(actorSmtp);
   return {actorSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
    validFromMs:10,expiresAtMs:20,revoked:false};
  }
 }),'review-required');
 a.deepEqual(evidence,[B,B]);
}
const cases=[{stage:'calendarView'},{stage:'render после выдачи'}];
for(const other of [false,true])for(const outcome of ['успех','Read=false','отклонение Promise'])
 cases.push({stage:'повторный folder',other,outcome});
for(const {stage,other,outcome} of cases)test(`${other?'Смена календаря':'Смена читателя без replace'}: ${stage}${outcome?' — '+outcome:''}`,async()=>{
 const pending=stage==='calendarView'||!!outcome;
 const raw={readerSmtp:A,ownerSmtp,FolderId,gen:7},calls=[];
 const second={...raw,readerSmtp:B,FolderId:'CalB'},keyB='opaqueB';
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 let readB=!!other,foldersA=0;
 function reply(binding,operation,data,...args){
  const {readerSmtp,gen}=binding;
  calls.push([readerSmtp,operation,...args]);
  if(binding!==(other&&readerSmtp===B?second:raw))calls.push('другая привязка');
  return {readerSmtp,gen,operation,status:'Success',...data};
 }
 const source=createSharedSource({
  binding:value=>value===key?raw:other&&value===keyB?second:null,
  identity:b=>reply(b,'identity',{rows:[{ownerSmtp,FolderId:b.FolderId}]}),
  folder(b){
   const delay=outcome&&b.readerSmtp===A&&++foldersA===2;
   const read=b.readerSmtp===A?!(delay&&outcome==='Read=false'):readB;
   const result=reply(b,'folder',{rows:[{FolderId:b.FolderId,FolderClass:'IPF.Appointment',
    EffectiveRights:[['Read',read]]}]});
   if(!delay)return result;
   entered.resolve(true);
   return release.promise.then(()=>result);
  },
  calendarView(b,folderId,lo,hi){
   const item={folderId,...intervals[b.readerSmtp],busy:'Busy',cancelled:false,
    get subject(){calls.push('subject');return 'Приватная тема';},
    get body(){calls.push('body');return 'Приватный текст';}};
   const result=reply(b,'calendarView',{page:{folderId,from:lo,to:hi,totalItemsInView:1,
    includesLastItemInRange:true,items:[item]}},folderId,lo,hi);
   if(stage==='calendarView'&&b.readerSmtp===A){entered.resolve(true);return release.promise.then(()=>result);}
   return result;
  }
 });
 const select=Object.assign(control(),{ownerDocument:{createElement:()=>({})},
  replaceChildren(){this.options=[];},appendChild(option){this.options.push(option);}});
 const show=control(),list=output(),status=output();
 const chooser=bindSharedChooser({key:select,first:control(day),last:control(day),show,clear:control(),list,status});
 const choices=[{key,label:'Команда'}];
 if(other)choices.push({key:keyB,label:'Другая команда'});
 chooser.replace(source,choices);select.value=key;
 function check(expected,id,keep=false){
  a.deepEqual(calls,expected);
  const text=id?`${intervals[id].start} — ${intervals[id].end}`:'';
  const message=id?'Занято (UTC). Остальное неизвестно.':'Нет данных';
  list.check(text,keep?text:'');
  status.check(message,keep?message:'Нет данных');
 }
 function finish(){
  if(outcome==='отклонение Promise')release.reject(new Error('Отказ folder'));
  else release.resolve();
 }
 const prefix=stage==='calendarView'?view(A):full(A),request=show.click();
 if(pending)a.equal(await Promise.race([entered.promise,request]),true);
 else await request;
 check(prefix,pending?null:A);
 if(other){
  select.value=keyB;
  await review(second);
  chooser.render();check(prefix);
  const both=[...prefix,...full(B,second.FolderId)];
  await show.click();check(both,B);
  chooser.render();check(both,B,true);
  finish();await request;check(both,B,true);
  chooser.render();check(both,B,true);
  select.value=key;chooser.render();check(both);
  await show.click();check([...both,...full(A)],A);
  return;
 }
 raw.readerSmtp=B;
 await review(raw);
 if(pending){finish();await request;check(prefix);}
 chooser.render();check(prefix);
 const denied=[...prefix,...proof(B)];
 await show.click();check(denied);
 readB=true;chooser.render();check(denied);
 await show.click();check([...denied,...full(B)],B);
});
