'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedPeriod}=require(resolve('xpi/shared-period.js'));
const {bindSharedChooser}=require(resolve('xpi/shared-chooser.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const date='2026-03-01',from=date+'T00:00:00.000Z',to='2026-03-02T00:00:00.000Z';
const end=date+'T13:00:00.000Z';
const unknown={state:'unknown',intervals:[]};
const busy=k=>({state:'busy',intervals:[{start:date+(k==='A'?'T10':'T11')+':00:00.000Z',end}]});
const steps=k=>[['identity',k],['folder',k],['calendarView',k,'id'+k,from,to],['identity',k],['folder',k]];
function fixture(change=r=>r){
 const boxes={A:{readerSmtp:'one@local.invalid',gen:0,ownerSmtp:'a@local.invalid',FolderId:'idA'},
  B:{readerSmtp:'two@local.invalid',gen:7,ownerSmtp:'b@local.invalid',FolderId:'idB'}};
 const trace=[];let privateReads=0;
 function reply(operation,b,...args){
  const k=b===boxes.A?'A':b===boxes.B?'B':'?';
  trace.push([operation,k,...args]);
  const response={operation,status:'Success',readerSmtp:k==='A'?'one@local.invalid':'two@local.invalid',gen:k==='A'?0:7};
  if(operation==='identity')response.rows=[{ownerSmtp:k==='A'?'a@local.invalid':'b@local.invalid',FolderId:'id'+k}];
  if(operation==='folder')response.rows=[{FolderId:'id'+k,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',true]]}];
  if(operation==='calendarView')response.page={folderId:'id'+k,from,to,includesLastItemInRange:true,totalItemsInView:1,
   items:[{folderId:'id'+k,...busy(k).intervals[0],cancelled:false,busy:'Tentative',location:'private',
    get subject(){privateReads++;throw Error();}}]};
  return change(response,trace.length,b);
 }
 const driver={binding:key=>boxes[key],identity:b=>reply('identity',b),folder:b=>reply('folder',b),
  calendarView:(b,...args)=>reply('calendarView',b,...args)};
 const source=createSharedSource(driver),period=createSharedPeriod(source);
 return {driver,source,boxes,trace,period,select:(k='A')=>period.select(k,date,date),privateReads:()=>privateReads};
}

test('driver replacement behind a stable source revokes all old proofs',async()=>{
 for(const field of ['binding','identity','folder','calendarView']){
  let hits=0;
  const f=fixture(),original=f.driver[field];
  a.deepEqual(await f.select(),busy('A'));
  Object.defineProperty(f.driver,field,{configurable:true,get(){hits++;return original;}});
  a.deepEqual(f.period.row(),unknown);a.equal(hits,0);
  Object.defineProperty(f.driver,field,{value:original});
  a.deepEqual(await f.select(),unknown);a.deepEqual(f.trace,steps('A'));
  const fresh=createSharedPeriod(createSharedSource(f.driver));
  a.deepEqual(await fresh.select('A',date,date),busy('A'));
 }
 const f=fixture((r,i)=>{if(i===2)f.driver.calendarView=()=>{throw Error('wrong driver');};return r;});
 a.deepEqual(await f.select(),unknown);a.deepEqual(f.trace,steps('A').slice(0,2));
 a.equal(f.source.binding('A'),null);
});

test('two stable bindings, exact reads and only busy intervals',async()=>{
 const f=fixture((r,i)=>i%2?r:Promise.resolve(r));
 a.deepEqual(Object.keys(f.source).sort(),['binding','calendarView','folderRows','identityRows']);
 for(const k of ['A','B']){
  a.equal(f.source.binding(k),f.source.binding(k));
  a.deepEqual(await f.select(k),busy(k));a.deepEqual(f.period.row(),busy(k));
 }
 a.deepEqual(f.trace,[...steps('A'),...steps('B')]);a.equal(f.privateReads(),0);
 f.boxes.B.readerSmtp='other@local.invalid';a.deepEqual(f.period.row(),unknown);
});
async function denied(change,count){
 const f=fixture(change);
 a.deepEqual(await f.select(),unknown);a.deepEqual(f.period.row(),unknown);
 a.deepEqual(f.trace,steps('A').slice(0,count));a.equal(f.privateReads(),0);
}
test('each response independently requires exact own status, operation, reader, generation and payload',async()=>{
 let reads=0;
 for(const at of [1,2,3,4,5])for(const alter of [
  r=>({...r,status:'Error'}),r=>({...r,operation:r.operation==='folder'?'identity':'folder'}),
  r=>({...r,readerSmtp:'two@local.invalid'}),r=>({...r,gen:7}),r=>({...r,gen:'0'}),
  r=>({...r,extra:1}),r=>Object.create(r),r=>({...r,get status(){reads++;return 'Success';}}),
  r=>({...r,get then(){reads++;return resolve=>resolve(r);}}),
  r=>Object.defineProperty(Promise.resolve(r),'constructor',{get(){reads++;return Promise;}}),
  r=>Object.defineProperty(r,at===3?'page':'rows',{get(){reads++;return null;}}),
  r=>{
   Object.defineProperty(at===3?r.page:r.rows,'then',{get(){reads++;return undefined;}});
   return Promise.resolve(r);
  },
  ()=>Promise.reject(Error('private'))
 ])await denied((r,i)=>i===at?alter(r):r,at);
 a.equal(reads,0);
});
test('no requested owner, folder or range substituted for response evidence',async()=>{
 for(const at of [1,2,4,5])await denied((r,i)=>{
  if(i===at)r.rows[0][at===1||at===4?'ownerSmtp':'FolderId']=at===1||at===4?'b@local.invalid':'idB';
  return r;
 },at);
 for(const patch of [{folderId:'idB'},{from:end},{to:end},{includesLastItemInRange:false}]){
  await denied(r=>{if(r.page)Object.assign(r.page,patch);return r;},3);
 }
});
test('synchronous denial on either read cannot be repaired by a microtask',async()=>{
 for(const at of [2,5])await denied((r,i)=>{
  if(i===at){const pair=r.rows[0].EffectiveRights[0];pair[1]=false;queueMicrotask(()=>{pair[1]=true;});}
  return r;
 },at);
});
test('original evidence remains live: replacement and shared inner pairs fail',async()=>{
 let identity,pair;
 await denied((r,i)=>{if(i===1)identity=r.rows;if(i===2)identity[0]={...identity[0]};return r;},2);
 await denied((r,i)=>{
  if(i===2)pair=r.rows[0].EffectiveRights[0];
  if(i===5)r.rows[0].EffectiveRights[0]=pair;
  return Promise.resolve(r);
 },5);
 await denied((r,i)=>{if(i===2)pair=r.rows[0].EffectiveRights[0];if(i===3)pair[1]=false;return r;},3);
});
test('invalid bindings and forged handles never dispatch',async()=>{
 let reads=0;
 for(const patch of [{readerSmtp:''},{gen:-1},{gen:'0'},{ownerSmtp:'bad'},{FolderId:' '},
  {get readerSmtp(){reads++;return 'one@local.invalid';}}]){
  const f=fixture(),handle=f.source.binding('A');
  a.equal(f.source.folderRows({...handle}),null);
  a.equal(f.source.calendarView(handle,'idB',from,to),null);
  Object.defineProperties(f.boxes.A,Object.getOwnPropertyDescriptors(patch));
  a.equal(f.source.identityRows(handle),null);
  a.deepEqual(await f.select(),unknown);a.deepEqual(f.trace,[]);
 }
 a.equal(reads,0);
});
test('dispatch loss cannot be hidden by queued restoration',async()=>{
 await denied((r,i,b)=>{
  if(i===2){b.gen++;queueMicrotask(()=>{b.gen--;});}
  return Promise.resolve(r);
 },2);
});
test('late view discarded on rebind, generation change or selection switch',async()=>{
 for(const action of ['replace','gen','reader','switch']){
  let release,signal;
  const started=new Promise(resolve=>{signal=resolve;});
  const f=fixture((r,i)=>i!==3?r:new Promise(resolve=>{release=()=>resolve(r);signal(true);}));
  const pending=f.select();a.equal(await Promise.race([started,pending]),true);
  if(action==='replace')f.boxes.A={...f.boxes.A};
  if(action==='gen')f.boxes.A.gen++;
  if(action==='reader')f.boxes.A.readerSmtp='other@local.invalid';
  if(action==='switch')a.deepEqual(await f.select('B'),busy('B'));
  release();a.deepEqual(await pending,unknown);
  a.deepEqual(f.period.row(),action==='switch'?busy('B'):unknown);
  a.deepEqual(f.trace,[...steps('A').slice(0,3),...action==='switch'?steps('B'):[]]);
 }
});
test('chooser uses the same source and clears busy text on revocation',async()=>{
 const f=fixture((r,i)=>{if(i===10)r.rows[0].EffectiveRights[0][1]=false;return r;});
 const field=()=>({value:date,addEventListener(name,fn){this[name]=fn;}});
 const key={...field(),replaceChildren(){},appendChild(){},ownerDocument:{createElement:()=>({})}};
 const show=field(),status={},list={};
 const chooser=bindSharedChooser({key,first:field(),last:field(),show,clear:field(),status,list});
 chooser.replace(f.source,[{key:'A',label:'Calendar'}]);key.value='A';await show.click();
 a.equal(list.textContent,busy('A').intervals[0].start+' — '+end);
 await show.click();a.equal(status.textContent,'Нет данных');a.equal(list.textContent,'');
 a.deepEqual(f.trace,[...steps('A'),...steps('A')]);a.equal(f.privateReads(),0);
});
