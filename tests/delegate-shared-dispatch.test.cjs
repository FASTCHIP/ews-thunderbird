'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {createReader}=require(resolve('xpi/shared-reader.js'));
const policy=require(resolve('xpi/delegate-policy.js'));
const A={ownerSmtp:'alice@dept.invalid',FolderId:'Cal-A'};
const B={ownerSmtp:'bob@dept.invalid',FolderId:'Cal-B'};
const from='2026-12-14T09:00:00.000Z',mid='2026-12-14T10:00:00.000Z',to='2026-12-14T11:00:00.000Z';
function review(){
 const binding={gen:1};
 return policy.recheck('delegate@dept.invalid',A.ownerSmtp,A.FolderId,{
  binding:()=>binding,now:()=>15,evidence:()=>({actorSmtp:'delegate@dept.invalid',
   ownerSmtp:'alice@dept.invalid',FolderId:'Cal-A',calendarPermission:'Editor',
   sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})
 });
}
const cases=[['контроль','без изменений']];
for(const step of ['items','identityRows №2','folderRows №2']){
 for(const field of ['Read','owner','страница']){
  if(step!=='items'||field!=='страница')cases.push([step,field]);
 }
}
for(const [step,field] of cases)for(const kind of ['sync','resolved','rejected']){
 if(step==='контроль'&&kind==='rejected')continue;
 test(`${step}: ${field}, ${kind}`,async()=>{
  const bindings={A:{...A,gen:1},B:{...B,gen:1}};
  let identity,read,page,restored=false,hits=0;
  function reply(at,data){
   if(at===step){
    const [obj,key,bad]=field==='Read'?[read,1,false]:field==='owner'?
     [identity,'ownerSmtp',B.ownerSmtp]:[page.items[0],'cancelled',true];
    const original=obj[key];
    obj[key]=bad;
    queueMicrotask(()=>{obj[key]=original;restored=true;});
    if(kind==='rejected')return Object.defineProperty(Promise.reject(Error('offline')),'then',{
     get(){hits++;throw Error('then');}
    });
   }
   return kind==='resolved'?Promise.resolve(data):data;
  }
  const reader=createReader({binding:key=>bindings[key],
   identityRows(b){
    if(b===bindings.B)return [{...B}];
    if(identity)return reply('identityRows №2',[{...A}]);
    identity={...A};return [identity];
   },
   folderRows(b){
    const pair=['Read',true];
    const rows=[{FolderId:b===bindings.A?A.FolderId:B.FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[pair]}];
    if(b===bindings.B)return rows;
    if(read)return reply('folderRows №2',rows);
    read=pair;return rows;
   },
   items(b){
    const primary=b===bindings.A;
    const data={complete:true,items:[{folderId:primary?A.FolderId:B.FolderId,start:primary?from:mid,
     end:primary?mid:to,busy:'Busy',cancelled:false,get subject(){hits++;}}]};
    if(!primary)return data;
    page=data;return reply('items',page);
   }});
  const neighbor=await reader.refresh('B',from,to);
  assert.deepEqual(neighbor,[{start:mid,end:to}]);
  const [decision,busy]=await Promise.all([review(),reader.refresh('A',from,to)]);
  if(kind==='rejected')await new Promise(done=>setImmediate(done));
  assert.equal(decision,'review-required');
  assert.equal(restored,step!=='контроль');
  assert.equal(hits,0);
  assert.equal(reader.peek('B'),neighbor);
  assert.deepEqual(busy,step==='контроль'?[{start:from,end:mid}]:null);
  assert.equal(reader.peek('A'),busy);
 });
}
