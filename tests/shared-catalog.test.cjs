'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const {bindSharedCatalog}=require(resolve('xpi/shared-catalog.js'));
const reader='reader@local.invalid',day='2026-03-01',gen=0;
const start=day+'T10:00:00.000Z',end=day+'T11:00:00.000Z';
function fixture(n=2,asyncFolder=false){
 const rows=Array.from({length:n},(_,i)=>({key:'k'+i,label:`<Группа ${i}>`,ownerSmtp:`o${i}@local.invalid`,FolderId:'private-'+i}));
 const boxes=new Map(rows.map(({key,ownerSmtp,FolderId})=>[key,{readerSmtp:reader,gen,ownerSmtp,FolderId}]));
 const trace=[],rights=[];
 const reply=operation=>{trace.push(operation);return {operation,status:'Success',readerSmtp:reader,gen};};
 const driver={binding:k=>boxes.get(k),identity:({ownerSmtp,FolderId})=>({...reply('identity'),rows:[{ownerSmtp,FolderId}]}),
  folder({FolderId}){
   const pair=['Read',this.allowed];rights.push(pair);
   return {...reply('folder'),rows:[{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[pair]}]};
  },allowed:true,
  calendarView(b,folderId,from,to){return {...reply('calendarView'),page:{folderId,from,to,totalItemsInView:1,
   includesLastItemInRange:true,items:[{folderId,start,end,busy:'Busy',cancelled:false,subject:'private'}]}};}};
 if(asyncFolder){
  const folder=driver.folder;
  driver.folder=async b=>folder.call(driver,b);
 }
 const source=createSharedSource(driver);
 const field=()=>({value:day,addEventListener(name,fn){a.ok(!this[name]);this[name]=fn;}});
 const key={...field(),ownerDocument:{createElement:()=>({})},replaceChildren(){this.children=[];},appendChild(o){this.children.push(o);}};
 const show=field(),list={},status={};
 const catalog=bindSharedCatalog({key,first:field(),last:field(),show,clear:field(),list,status});
 const replace=(data=rows)=>catalog.replace(source,reader,gen,data);
 const select=(value='k0')=>{key.value=value;return show.click();};
 function unknown(){a.equal(list.textContent,'');a.equal(status.textContent,'Нет данных');}
 function closed(){unknown();a.equal(key.value,'');a.deepEqual(key.children,[]);}
 return {catalog,source,driver,boxes,rows,replace,select,trace,rights,key,list,unknown,closed};
}
test('only public options, pinned snapshot and fresh proofs on every selection',async()=>{
 const f=fixture();f.replace();f.unknown();a.equal(f.key.value,'');a.deepEqual(f.trace,[]);
 a.deepEqual(f.key.children,f.rows.map(({key,label})=>({value:key,textContent:label})));
 f.rows[0].key='other';await f.select('other');a.deepEqual(f.trace,[]);
 await f.select();a.equal(f.list.textContent,start+' — '+end);
 a.deepEqual(f.trace,['identity','folder','calendarView','identity','folder']);
 f.rights[1][1]=false;f.catalog.render();f.unknown();
 f.driver.allowed=false;await f.select();f.unknown();a.deepEqual(f.trace.slice(5),['identity','folder']);
 f.driver.allowed=true;await f.select('k1');a.equal(f.list.textContent,start+' — '+end);
 f.catalog.reset();f.unknown();a.equal(f.key.value,'');
});
test('empty, 100, 101; any mismatch closes the entire catalog',async()=>{
 const f=fixture(101);f.replace(f.rows.slice(0,100));a.equal(f.key.children.length,100);
 await f.select('k99');a.equal(f.list.textContent,start+' — '+end);
 f.replace();f.closed();f.replace(f.rows.slice(0,1));f.replace([]);f.closed();
 for(const patch of [{gen:1},{readerSmtp:'other@local.invalid'},{FolderId:'PRIVATE-1'},{ownerSmtp:'other@local.invalid'}]){
  const g=fixture();Object.assign(g.boxes.get('k1'),patch);g.replace();g.closed();await g.select();a.deepEqual(g.trace,[]);
 }
});
test('no ambiguous aliases, extra properties, holes, proxies or accessors',()=>{
 const f=fixture(),[x,y]=f.rows;let touches=0;
 const get=()=>{touches++;return y;};
 const alias={...y,ownerSmtp:x.ownerSmtp,FolderId:x.FolderId};
 f.boxes.set('alias',{...f.boxes.get(x.key)});
 for(const bad of [null,Promise.resolve([x]),[x,,y],[x,{...y,key:x.key}],[x,{...y,label:x.label}],
  [x,{...y,label:x.key}],[x,{...alias,key:'alias'}],[x,{...y,[Symbol()]:1}],Object.assign([x],{extra:true}),
  [Object.create(x)],Object.defineProperty([x,y],1,{get}),[x,Object.defineProperty({...y},'ownerSmtp',{get})],
  new Proxy([x],{ownKeys:get}),[new Proxy(x,{ownKeys:get})]]){
  f.replace();a.equal(f.key.children.length,2);f.replace(bad);f.closed();
 }
 Object.defineProperty(f.source,'binding',{get});f.replace();f.closed();a.equal(touches,0);
});
test('equal handle substitution and source method changes permanently revoke until replace',async()=>{
 for(const method of ['binding','identityRows','folderRows','calendarView',null]){
  const f=fixture();f.replace();const original=f.source[method];let hits=0;
  if(method)Object.defineProperty(f.source,method,{configurable:true,get(){hits++;return original;}});
  else f.boxes.set('k0',{...f.boxes.get('k0')});
  await f.select();f.closed();a.equal(hits,0);
  if(method)Object.defineProperty(f.source,method,{value:original});
  await f.select();a.deepEqual(f.trace,[]);
 }
 const f=fixture();f.replace();await f.select();f.boxes.get('k1').gen++;f.catalog.render();f.closed();
});
test('async Read proofs remain live after publication; private identifiers are not options',async()=>{
 const f=fixture(2,true);
 f.replace();await f.select();a.equal(f.list.textContent,start+' — '+end);
 f.rights[0][1]=false;f.catalog.render();f.unknown();
 for(const label of [reader,f.rows[0].ownerSmtp,f.rows[1].FolderId]){
  f.replace([{...f.rows[0],label},f.rows[1]]);f.closed();
 }
});
test('replacement clears before lookup and cancels outstanding proof',async()=>{
 const f=fixture();let release,cleared=false;
 const identity=f.source.identityRows;
 f.source.identityRows=b=>new Promise(resolve=>{release=()=>resolve(identity(b));});
 f.replace();const pending=f.select();
 const binding=f.source.binding;
 f.source.binding=k=>{cleared=f.key.children.length===0&&f.key.value==='';return binding(k);};
 f.replace();a.ok(cleared);release();await pending;f.unknown();a.deepEqual(f.trace,['identity']);
});
test('changed proof after publication is rejected on render',async()=>{
 for(const change of [r=>r.EffectiveRights.push(['Read',false]),r=>r.FolderId='other',r=>r.FolderClass='other',r=>r.EffectiveRights[0]=['Read',true]]){
  const f=fixture(),folders=[],folder=f.driver.folder;
  f.driver.folder=function(b){const result=folder.call(this,b);folders.push(result.rows[0]);return result;};
  const source=createSharedSource(f.driver);
  f.catalog.replace(source,reader,gen,f.rows);await f.select();a.equal(f.list.textContent,start+' \u2014 '+end);
  change(folders[0]);f.catalog.render();f.unknown();a.equal(f.trace.length,5);
 }
});
test('changed identity invalidates the rendered intervals without a new lookup',async()=>{
 const f=fixture(),proofs=[],identity=f.driver.identity;
 f.driver.identity=b=>{const reply=identity(b);proofs.push(reply.rows);return reply;};
 f.catalog.replace(createSharedSource(f.driver),reader,gen,f.rows);await f.select();a.ok(f.list.textContent);
 proofs[1][0].ownerSmtp='wrong@local.invalid';f.catalog.render();f.unknown();a.equal(f.trace.length,5);
});
