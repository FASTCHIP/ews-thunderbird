'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindSharedPanel}=require(resolve('xpi/shared-panel.js'));
const DelegatePolicy=require(resolve('xpi/delegate-policy.js'));
const day='2026-12-14',from=day+'T00:00:00.000Z',to='2026-12-15T00:00:00.000Z';
const start={A:day+'T09:00:00.000Z',B:day+'T15:00:00.000Z'};
const proof=(id,gen,read)=>[['identityRows',id,gen],['folderRows',id,gen,read]];
function allowed(id,gen=1){
 const rows=proof(id,gen,true);
 return [...rows,['calendarView',id,gen,id,from,to],...rows];
}
function control(value=''){
 const listeners=new Map();
 return {value,addEventListener(type,fn){listeners.set(type,fn);},click(){return listeners.get('click')();}};
}
function fixture(){
 const boxes={A:{ownerSmtp:'alice@dept.invalid',FolderId:'A',gen:1},B:{ownerSmtp:'bob@dept.invalid',FolderId:'B',gen:1}};
 const c={key:control('A'),first:control(day),last:control(day),show:control(),clear:control(),status:{},list:{}};
 const trace=[],state={read:true,privateReads:0};
 const panel=bindSharedPanel({
  binding:key=>boxes[key],
  identityRows({FolderId,ownerSmtp,gen}){
   trace.push(['identityRows',FolderId,gen]);
   return [{FolderId,ownerSmtp}];
  },
  folderRows({FolderId,gen}){
   trace.push(['folderRows',FolderId,gen,state.read]);
   return [{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',state.read]]}];
  },
  calendarView({FolderId,gen},folderId,lo,hi){
   trace.push(['calendarView',FolderId,gen,folderId,lo,hi]);
   const page={folderId,from:lo,to:hi,includesLastItemInRange:true,totalItemsInView:1,
    items:[{folderId,start:start[folderId],end:hi,cancelled:false,busy:'Busy',
     get subject(){state.privateReads++;throw Error('private-subject');},
     get location(){state.privateReads++;throw Error('private-location');}}]};
   return state.hold?state.hold(page):page;
  }
 },c);
 function check(expected,id){
  assert.deepEqual(trace,expected);
  assert.equal(state.privateReads,0);
  assert.equal(c.list.textContent,id?`${start[id]} — ${to}`:'');
  assert.equal(c.status.textContent,id?'Занято (UTC). Остальное неизвестно.':'Нет данных');
 }
 check([]);
 return {boxes,c,panel,state,check,show:()=>c.show.click()};
}
const changes={key:'B',first:'2026-12-13',last:'2026-12-15'};
for(const [field,value] of Object.entries(changes)){
 for(const phase of ['ответ','render до ответа','видимый результат'])test(`${phase}: ${field} без события`,async()=>{
  const {c,panel,state,check,show}=fixture();
  const initial=c[field].value;
  const expected=allowed('A');
  if(phase==='видимый результат'){
   await show();check(expected,'A');
   c[field].value=value;
  }else{
   let signal,release;
   const started=new Promise(resolve=>{signal=resolve;});
   state.hold=page=>new Promise(resolve=>{release=()=>resolve(page);signal(true);});
   const pending=show();
   assert.equal(await Promise.race([started,pending]),true);
   check(expected.slice(0,3));
   c[field].value=value;
   if(phase==='render до ответа'){
    expected.splice(3);
    panel.render();check(expected);
    c[field].value=initial;
   }
   state.hold=null;release();await pending;check(expected);
  }
  panel.render();check(expected);
  c[field].value=initial;panel.render();check(expected);
  await show();check([...expected,...allowed('A')],'A');
 });
}
for(const action of ['gen','reset'])test(`видимый результат: ${action} и повторный render`,async()=>{
 const {boxes,panel,check,show}=fixture();
 const expected=allowed('A');
 await show();panel.render();check(expected,'A');
 if(action==='gen'){boxes.A.gen++;panel.render();}else panel.reset();
 check(expected);panel.render();check(expected);
 await show();check([...expected,...allowed('A',boxes.A.gen)],'A');
});
test('review-required не заменяет Read для B',async()=>{
 const {boxes,c,panel,state,check,show}=fixture();
 await show();check(allowed('A'),'A');
 c.key.value='B';state.read=false;
 const {ownerSmtp,FolderId}=boxes.B,actorSmtp='delegate@dept.invalid';
 assert.equal(await DelegatePolicy.recheck(actorSmtp,ownerSmtp,FolderId,{
  binding:()=>boxes.B,now:()=>15,evidence:()=>({actorSmtp,ownerSmtp,FolderId,
   calendarPermission:'Editor',sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})
 }),'review-required');
 const expected=[...allowed('A'),...proof('B',1,false)];
 await show();check(expected);
 state.read=true;panel.render();check(expected);
 await show();check([...expected,...allowed('B')],'B');
});
