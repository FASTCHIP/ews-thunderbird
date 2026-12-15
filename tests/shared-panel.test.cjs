'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindSharedPanel}=require(resolve('xpi/shared-panel.js'));
const day='2024-02-29',A='key-A',B='key-B';
const stamp=hour=>`${day}T${hour}:00:00.000Z`;
function element(value=''){
 const listeners=new Map();
 return {value,textContent:'old',set innerHTML(_){a.fail('HTML');},
  addEventListener(type,fn){listeners.set(type,fn);},
  fire(type){return listeners.get(type)();}};
}
function fixture(){
 const boxes=new Map([A,B].map(key=>[key,{FolderId:'folder-'+key,ownerSmtp:key.toLowerCase()+'@dept.invalid',gen:0}]));
 const source={allowed:true,empty:false,reads:0,lookups:0,
  binding(key){this.lookups++;return boxes.get(key);},
  identityRows({ownerSmtp,FolderId}){return [{ownerSmtp,FolderId}];},
  folderRows({FolderId}){return [{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',this.allowed]]}];},
  calendarView(binding,folderId,from,to){
   const hours=folderId===boxes.get(A).FolderId?[['12','13'],['09','10']]:[['15','16']];
   const items=this.empty?[]:hours.map(([start,end])=>({folderId,start:stamp(start),end:stamp(end),
    cancelled:false,busy:'Tentative',location:'<private>',get subject(){source.reads++;throw Error('private');}}));
   return {folderId,from,to,includesLastItemInRange:true,totalItemsInView:items.length,items};
  }
 };
 const c={key:element(A),first:element(day),last:element(day),show:element(),clear:element(),status:element(),list:element()};
 const panel=bindSharedPanel(source,c);
 return {c,panel,source,boxes,show:()=>c.show.fire('click')};
}
function unknown(c){a.equal(c.list.textContent,'');a.equal(c.status.textContent,'Нет данных');}
function busy(c,key){
 a.equal(c.status.textContent,'Занято (UTC). Остальное неизвестно.');
 a.equal(c.list.textContent,key===A?`${stamp('09')} — ${stamp('10')}\n${stamp('12')} — ${stamp('13')}`:`${stamp('15')} — ${stamp('16')}`);
}
test('only an explicit click shows UTC intervals; render checks the live binding',async()=>{
 const {c,panel,source,boxes,show}=fixture();
 unknown(c);panel.render();unknown(c);a.equal(source.lookups,0);
 await show();busy(c,A);a.equal(source.reads,0);
 boxes.get(A).gen++;panel.render();unknown(c);
 c.key.value=B;c.key.fire('change');await show();busy(c,B);
 panel.reset();unknown(c);panel.render();unknown(c);
});
test('denied, empty, failed and invalid requests never imply free time',async()=>{
 const {c,source,show}=fixture();
 await show();busy(c,A);
 source.allowed=false;const denied=show();unknown(c);await denied;unknown(c);
 source.allowed=true;source.empty=true;await show();unknown(c);
 source.empty=false;await show();busy(c,A);
 c.last.value='2024-02-30';source.lookups=0;await show();unknown(c);a.equal(source.lookups,0);
 c.last.value=day;source.calendarView=()=>Promise.reject(Error('private'));await show();unknown(c);
});
test('both events on every field and clear discard visible results synchronously',async()=>{
 const {c,panel,show}=fixture();
 for(const field of [c.key,c.first,c.last])for(const event of ['input','change']){
  await show();busy(c,A);field.fire(event);unknown(c);panel.render();unknown(c);
 }
 await show();busy(c,A);c.clear.fire('click');unknown(c);panel.render();unknown(c);
});
for(const action of ['first','last','reset','clear','A-B-A','new request'])test(`late response after ${action}`,async()=>{
 const {c,source,panel,show}=fixture();
 const read=source.calendarView;
 let release,signal;
 const started=new Promise(resolve=>{signal=resolve;});
 source.calendarView=function(...args){
  this.calendarView=read;
  const page=read.apply(this,args);
  return new Promise(resolve=>{release=()=>resolve(page);signal();});
 };
 const pending=show();a.equal(await Promise.race([started.then(()=>true),pending.then(()=>false)]),true);
 if(action==='first'||action==='last'){
  c[action].value=action==='first'?'2024-02-28':'2024-03-01';c[action].fire('input');
 }else if(action==='reset')panel.reset();
 else if(action==='clear')c.clear.fire('click');
 else if(action==='A-B-A'){
  c.key.value=B;c.key.fire('change');await show();busy(c,B);
  c.key.value=A;c.key.fire('change');unknown(c);
 }else{c.key.value=B;await show();busy(c,B);}
 release();await pending;
 const check=()=>action==='new request'?busy(c,B):unknown(c);
 check();panel.render();check();
});
