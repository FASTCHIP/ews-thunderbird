'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindSharedChooser}=require(resolve('xpi/shared-chooser.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const DelegatePolicy=require(resolve('xpi/delegate-policy.js'));
const A='a@dept.invalid',B='b@dept.invalid',ownerSmtp='owner@dept.invalid',FolderId='Cal',gen=7;
const key='opaque',label='Команда',day='2026-12-14';
const from=day+'T00:00:00.000Z',to='2026-12-15T00:00:00.000Z';
const interval=hour=>({start:`${day}T${hour}:00:00.000Z`,end:`${day}T${hour}:30:00.000Z`});
const oldA=interval('09'),busyB=interval('12'),freshA=interval('15');
const proof=id=>[[id,'identity'],[id,'folder']];
const view=id=>[...proof(id),[id,'calendarView',FolderId,from,to]];
const full=id=>[...view(id),...proof(id)];
function control(value=''){
 const events=new Map();
 return {value,addEventListener(type,fn){events.set(type,fn);},click(){return events.get('click')();}};
}
function fixture(){
 const calls=[],writes=[];
 function output(name){
  let text;
  return {get textContent(){return text;},set textContent(value){writes.push([name,value]);text=value;}};
 }
 const select=Object.assign(control(),{ownerDocument:{createElement:()=>({})},
  replaceChildren(){this.options=[];},appendChild(option){this.options.push(option);this.value=option.value;this.selectedIndex=0;}});
 const show=control(),list=output('list'),status=output('status');
 const chooser=bindSharedChooser({key:select,first:control(day),last:control(day),show,clear:control(),list,status});
 function source(readerSmtp,slots,gate,read=true){
  const raw={readerSmtp,ownerSmtp,FolderId,gen};
  let folders=0;
  function reply(binding,operation,data,...args){
   calls.push([readerSmtp,operation,...args]);
   if(binding!==raw)calls.push('Чужая привязка');
   const result={readerSmtp,gen,operation,status:'Success',...data};
   if(gate&&gate.stage===operation&&(operation==='calendarView'||folders===2)){
    gate.entered.resolve(true);
    gate=null;
    return release.promise.then(()=>result);
   }
   return result;
  }
  const release=gate?.release;
  return createSharedSource({
   binding:value=>value===key?raw:null,
   identity:b=>reply(b,'identity',{rows:[{ownerSmtp,FolderId}]}),
   folder(b){
    folders++;
    return reply(b,'folder',{rows:[{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',read]]}]});
   },
   calendarView(b,folderId,lo,hi){
    const item={folderId,...slots.shift(),busy:'Busy',cancelled:false};
    return reply(b,'calendarView',{page:{folderId,from:lo,to:hi,totalItemsInView:1,
     includesLastItemInRange:true,items:[item]}},folderId,lo,hi);
   }
  });
 }
 function check(expected,slot){
  a.deepEqual(calls,expected);
  const values={list:slot?`${slot.start} — ${slot.end}`:'',status:slot?'Занято (UTC). Остальное неизвестно.':'Нет данных'};
  a.equal(list.textContent,values.list);a.equal(status.textContent,values.status);
  for(const [name,value] of writes)a.equal(value,values[name]);
  writes.length=0;
 }
 function replace(source,expected){
  const previous=select.options[0];
  chooser.replace(source,[{key,label}]);
  a.deepEqual(select.options,[{value:key,textContent:label}]);
  a.notEqual(select.options[0],previous);
  a.equal(select.value,'');a.equal(select.selectedIndex,-1);
  check(expected);chooser.render();check(expected);
  select.value=key;select.selectedIndex=0;
  chooser.render();check(expected);
 }
 function start(expected,id){
  check(expected);
  const pending=show.click();
  check([...expected,[id,'identity']]);
  return pending;
 }
 function render(expected,slot){chooser.render();check(expected,slot);}
 return {source,replace,start,check,render,writes};
}
for(const stage of ['calendarView','folder'])for(const back of [false,true])for(const fail of [false,true])
 test(`${back?'A→B→A':'A→B'}: поздний ${stage==='folder'?'повторный folder':stage} — ${fail?'ошибка':'успех'}`,async()=>{
  const {source,replace,start,check,render,writes}=fixture();
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const first=source(A,[oldA,freshA],{stage,entered,release}),second=source(B,[busyB]);
  replace(first,[]);
  const pending=start([],A);
  a.equal(await Promise.race([entered.promise,pending]),true);
  const prefix=stage==='folder'?full(A):view(A);
  check(prefix);
  replace(second,prefix);
  await start(prefix,B);
  const both=[...prefix,...full(B)];
  check(both,busyB);render(both,busyB);
  // Возвращаем именно прежний источник и handle, но с другим интервалом.
  const expected=back?[...both,...full(A)]:both,slot=back?freshA:busyB;
  if(back){replace(first,both);await start(both,A);check(expected,slot);render(expected,slot);}
  if(fail)release.reject(new Error(stage));else release.resolve();
  await pending;
  a.deepEqual(writes,[]);
  check(expected,slot);render(expected,slot);
 });
test('После замены каталога review-required без Read не даёт интервалов',async()=>{
 const {source,replace,start,check,render}=fixture();
 replace(source(A,[oldA]),[]);await start([],A);check(full(A),oldA);
 const second=source(B,[busyB],null,false);
 replace(second,full(A));
 a.equal(await DelegatePolicy.recheck(B,ownerSmtp,FolderId,{
  binding:()=>second.binding(key),now:()=>15,
  evidence:({readerSmtp})=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',
   sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})
 }),'review-required');
 await start(full(A),B);
 const denied=[...full(A),...proof(B)];
 check(denied);render(denied);
});
