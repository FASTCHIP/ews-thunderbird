'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {createReader}=require(require('node:path').resolve('xpi/shared-reader.js'));
const from='2024-01-01T00:00:00.000Z',mid='2024-01-01T12:00:00.000Z',to='2024-01-02T00:00:00.000Z';
const order=['identity','folder','items','identity','folder'];
const alice={ownerSmtp:'alice@dept.invalid',FolderId:'AbC'},bob={ownerSmtp:'bob@dept.invalid',FolderId:'abc'};
const first=[{start:from,end:mid}],second=[{start:mid,end:to}];
function fixture(){
 const bindings={A:{gen:0,...alice},B:{gen:1,...bob}},calls=[],hooks=[];
 const ids=new Map([[bindings.A,alice],[bindings.B,bob]]);
 let hits=0;
 function reply(b,name,data){
  if(b===bindings.B)return data;
  calls.push(name);
  const hook=hooks[calls.length-1];
  return hook?hook(data):data;
 }
 const source={binding:key=>bindings[key],
  identityRows:b=>reply(b,'identity',[{...ids.get(b)}]),
  folderRows:b=>reply(b,'folder',[{FolderId:ids.get(b).FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',true]]}]),
  items(b,id,lo,hi){
   const identity=ids.get(b);
   a.deepEqual([id,lo,hi],[identity.FolderId,from,to]);
   return reply(b,'items',{complete:true,items:[{folderId:id,...(identity===alice?first:second)[0],
    cancelled:false,busy:'OOF',body:'private',get subject(){hits++;}}]});
  }};
 const reader=createReader(source);
 return {bindings,calls,hooks,source,reader,hits:()=>hits,run:(key='A')=>reader.refresh(key,from,to)};
}

test('independent responses in order, two isolated busy snapshots, no private fields or mutable aliases',async()=>{
 const f=fixture(),r=f.reader;
 const [result,b]=await Promise.all([f.run(),f.run('B')]);
 a.deepEqual(f.calls,order);a.deepEqual(result,first);a.deepEqual(b,second);
 for(const value of [result,r.peek('A')]){
  a.deepEqual(Reflect.ownKeys(value[0]).sort(),['end','start']);
  if(!Object.isFrozen(value[0]))value[0].end=to;
  if(!Object.isFrozen(value))value.length=0;
  a.deepEqual(r.peek('A'),first);
 }
 a.equal(f.hits(),0);r.reset('A');a.equal(r.peek('A'),null);a.deepEqual(r.peek('B'),second);
});
test('either proof: swapped owner, matching but foreign ids, duplicate rights or denial fail closed',async()=>{
 for(const offset of [0,3])for(const change of ['owner','both','folder','duplicate','deny']){
  const f=fixture();
  f.hooks[offset]=rows=>change==='owner'?[{...alice,ownerSmtp:bob.ownerSmtp}]:
   change==='both'?[{...alice,FolderId:bob.FolderId}]:rows;
  f.hooks[offset+1]=rows=>{
   if(['both','folder'].includes(change))rows[0].FolderId=bob.FolderId;
   if(change==='duplicate')rows[0].EffectiveRights.push(['Read',true]);
   if(change==='deny')rows[0].EffectiveRights=[['Read',false]];
   return rows;
  };
  a.equal(await f.run(),null);a.deepEqual(f.calls,order.slice(0,offset+(['owner','both'].includes(change)?1:2)));a.equal(f.reader.peek('A'),null);
 }
});
test('revocation, failure and empty or foreign pages erase only the checked key',async()=>{
 for(const [index,hook] of [[4,()=>[]],[0,async()=>{throw Error();}],[2,()=>({complete:true,items:[]})],
  [2,page=>{page.items[0].folderId=bob.FolderId;return page;}]]){
  const f=fixture();await f.run('B');a.deepEqual(await f.run(),first);
  f.hooks[5+index]=hook;
  const checking=f.run();a.equal(f.reader.peek('A'),null);a.equal(await checking,null);
  a.equal(f.reader.peek('A'),null);a.deepEqual(f.reader.peek('B'),second);
 }
});
for(const offset of [0,3])test(`identity cannot be repaired before folder dispatch at ${offset}`,async()=>{
 for(const field of ['ownerSmtp','FolderId']){
  const f=fixture();let identity;
  f.hooks[offset]=rows=>{
   identity=rows[0];identity[field]=bob[field];queueMicrotask(()=>{identity[field]=alice[field];});return rows;
  };
  a.equal(await f.run(),null);a.equal(identity[field],alice[field]);
  a.equal(f.reader.peek('A'),null);a.deepEqual(f.calls,order.slice(0,offset+1));
  const g=fixture(),entered=Promise.withResolvers(),release=Promise.withResolvers();
  g.hooks[offset]=rows=>{identity=rows[0];return rows;};
  g.hooks[offset+1]=async rows=>{entered.resolve(true);await release.promise;return rows;};
  const pending=g.run();a.equal(await Promise.race([entered.promise,pending]),true);
  identity[field]=bob[field];release.resolve();
  a.equal(await pending,null);a.equal(g.reader.peek('A'),null);a.deepEqual(g.calls,order.slice(0,offset+2));
 }
});
test('neither response can reuse any earlier evidence container',async()=>{
 for(const [index,wrap] of [[0,x=>x],[0,x=>[x[0]]],[1,x=>x],[1,x=>[x[0]]],
  [1,x=>[{...x[0]}]],[1,x=>[{...x[0],EffectiveRights:[x[0].EffectiveRights[0]]}]]]){
  const f=fixture();let earlier;
  f.hooks[index]=rows=>earlier=rows;
  f.hooks[index+3]=()=>wrap(earlier);
  a.equal(await f.run(),null);a.deepEqual(f.calls,order.slice(0,index+4));a.equal(f.reader.peek('A'),null);
 }
});
test('revocation inside an earlier pair during items clears only A before any further request',async()=>{
 const f=fixture(),entered=Promise.withResolvers(),release=Promise.withResolvers();let pair;
 await f.run('B');a.deepEqual(await f.run(),first);
 f.hooks[6]=rows=>{pair=rows[0].EffectiveRights[0];return rows;};
 f.hooks[7]=async page=>{entered.resolve();await release.promise;return page;};
 const pending=f.run();await entered.promise;pair[1]=false;release.resolve();
 a.equal(await pending,null);a.deepEqual(f.calls,order.concat(order.slice(0,3)));
 a.equal(f.reader.peek('A'),null);a.deepEqual(f.reader.peek('B'),second);
});
test('fresh equal rights pass, but later restoration cannot undo observed revocation',async()=>{
 for(const revoke of [false,true]){
  const f=fixture();let read;
  for(const index of [1,4])f.hooks[index]=rows=>{
   const rights=rows[0].EffectiveRights;
   rights.unshift(['Modify',false]);
   if(index===1)read=rights[1];
   return rows;
  };
  f.hooks[2]=page=>{
   if(revoke){read[1]=false;queueMicrotask(()=>{read[1]=true;});}
   return page;
  };
  a.deepEqual(await f.run(),revoke?null:first);a.equal(read[1],true);
  a.deepEqual(f.calls,revoke?order.slice(0,3):order);
  a.deepEqual(f.reader.peek('A'),revoke?null:first);
 }
});
test('both proofs remain intact through projection, without reading accessors',async()=>{
 for(const index of [0,1,3,4]){
  const f=fixture();let row,hits=0;
  f.hooks[index]=rows=>{row=rows[0];return rows;};
  f.hooks[2]=page=>{
   page.items[0]=new Proxy(page.items[0],{ownKeys(item){
    const target=index===0||index===3?row:row.EffectiveRights[0];
    Object.defineProperty(target,target===row?'ownerSmtp':1,{get(){hits++;return true;}});
    return Reflect.ownKeys(item);
   }});return page;
  };
  a.equal(await f.run(),null);a.equal(hits,0);a.equal(f.reader.peek('A'),null);
 }
});
const changes=[b=>{b.A=null;},b=>{b.A={...b.A};},b=>{b.A.gen++;},
 b=>{b.A.ownerSmtp=bob.ownerSmtp;},b=>{b.A.FolderId=bob.FolderId;}];
test('binding identity and every field checked at each pending response and on cache access',async()=>{
 for(const change of changes){
  for(let i=0;i<order.length;i++){
   const f=fixture(),entered=Promise.withResolvers(),release=Promise.withResolvers();
   f.hooks[i]=async data=>{entered.resolve();await release.promise;return data;};
   const pending=f.run();await entered.promise;change(f.bindings);release.resolve();
   a.equal(await pending,null);a.deepEqual(f.calls,order.slice(0,i+1));a.equal(f.reader.peek('A'),null);
  }
  const f=fixture(),original=f.bindings.A;await f.run();change(f.bindings);
  a.equal(f.reader.peek('A'),null);f.bindings.A=Object.assign(original,alice,{gen:0});a.equal(f.reader.peek('A'),null);
 }
});
test('change at dispatch or between final projection and publication cannot escape',async()=>{
 for(let i=0;i<order.length;i++){
  const f=fixture();
  f.hooks[i]=data=>{f.bindings.A.gen++;queueMicrotask(()=>f.bindings.A.gen--);return Promise.resolve(data);};
  a.equal(await f.run(),null);a.deepEqual(f.calls,order.slice(0,i+1));
 }
 const f=fixture();
 f.hooks[2]=page=>{
  page.items[0]=new Proxy(page.items[0],{ownKeys(item){queueMicrotask(()=>f.bindings.A.gen++);return Reflect.ownKeys(item);}});
  return page;
 };
 a.equal(await f.run(),null);a.equal(f.reader.peek('A'),null);
});
test('late success or failure cannot repopulate after reset or erase a newer refresh',async()=>{
 for(const reset of [true,false])for(const fail of [true,false]){
  const f=fixture(),entered=Promise.withResolvers(),release=Promise.withResolvers();
  await f.run('B');
  f.hooks[2]=async page=>{entered.resolve();await release.promise;if(fail)throw Error();return page;};
  const old=f.run();await entered.promise;
  if(reset)f.reader.reset('A');
  else{
   f.hooks[5]=page=>{Object.assign(page.items[0],second[0]);return page;};
   a.deepEqual(await f.run(),second);
  }
  release.resolve();a.equal(await old,null);a.deepEqual(f.reader.peek('A'),reset?null:second);
  a.deepEqual(f.reader.peek('B'),second);
 }
});
