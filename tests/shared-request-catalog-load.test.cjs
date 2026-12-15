'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindRequestSnapshotCatalogLoad}=require(resolve('xpi/shared-catalog-load.js'));
const {createSharedCatalogPages}=require(resolve('xpi/shared-catalog-pages.js'));
const scope={readerSmtp:'r@local.invalid',gen:3},ok={ResponseClass:'Success',ResponseCode:'NoError'};
const day='2026-03-01',from=day+'T00:00:00.000Z',to='2026-03-02T00:00:00.000Z';
function freeze(value){
 if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
 return value;
}
function fixture(){
 const rows=['a','b'].map(key=>({key,label:'Группа '+key,ownerSmtp:key+'@local.invalid',FolderId:key+'&1'}));
 const boxes=rows.map(({ownerSmtp,FolderId})=>({...scope,ownerSmtp,FolderId}));
 const calls=[],labels=[],writes=[],offsets=[];
 const driver={binding:k=>boxes[rows.findIndex(r=>r.key===k)],
  identity({ownerSmtp,FolderId}){return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});},
  folder({FolderId}){
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read','true']]};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...ok,Folders:[{CalendarFolder}]}}]});
  },
  calendarView(b,folderId){
   const Items=[{CalendarItem:{ItemId:{Id:'event'},ParentFolderId:{Id:folderId},Start:from,End:to,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
   const RootFolder={Items,TotalItemsInView:'1',IncludesLastItemInRange:'true'};
   return freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...ok,RootFolder}}]});
  }};
 for(const name of ['identity','folder','calendarView']){
  const fn=driver[name];driver[name]=function(...args){calls.push({name,args,source:this});return fn(...args);};
 }
 const field=()=>({value:day,addEventListener(type,fn){this[type]=fn;}});
 const key={...field(),ownerDocument:{createElement:()=>({})},replaceChildren(){this.options=[];},
  appendChild(o){labels.push(o.textContent);this.options.push(o);}};
 const show=field(),list={set textContent(v){writes.push(v);this.text=v;}},status={};
 const loader=bindRequestSnapshotCatalogLoad({key,show,first:field(),last:field(),clear:field(),list,status});
 const reply={...scope,complete:true,rows};
 const provider={binding:()=>scope,list:()=>reply};
 const page=offset=>({...scope,offset,complete:offset===1,rows:[rows[offset]]});
 const pages={binding:()=>scope,page(h,offset){offsets.push(offset);return page(offset);}};
 const load=(p=provider,d=driver)=>loader.load(d,scope.readerSmtp,scope.gen,p);
 function select(i){key.value=key.options[i].value;key.selectedIndex=i;key.change();return show.click();}
 function closed(){a.deepEqual(key.options,[]);a.equal(key.value,'');a.equal(list.text,'');a.equal(status.textContent,'Нет данных');}
 return {driver,provider,pages,page,rows,boxes,offsets,calls,labels,writes,loader,list,load,select,closed};
}
test('полный и постраничный каталог: обе позиции, исходная привязка и XML пятым аргументом',async()=>{
 for(const paged of [false,true]){
  const f=fixture();await f.load(paged?createSharedCatalogPages(f.pages):f.provider);
  a.deepEqual(f.offsets,paged?[0,1]:[]);a.deepEqual(f.labels,f.rows.map(r=>r.label));a.deepEqual(f.calls,[]);
  for(const i of [0,1]){
   await f.select(i);f.loader.render();a.equal(f.list.text,from+' — '+to);
   a.deepEqual(f.calls.map(c=>c.name),['identity','folder','calendarView','identity','folder']);
   const {args}=f.calls[2];a.equal(args.length,5);a.deepEqual(args.slice(1,4),[f.rows[i].FolderId,from,to]);
   a.ok(args[4].includes(`<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`));
   a.ok(args[4].includes(`<t:FolderId Id="${f.rows[i].key}&amp;1"/>`));
   for(const c of f.calls.splice(0)){a.equal(c.source,f.driver);a.equal(c.args[0],f.boxes[i]);}
  }
  f.loader.reset();f.closed();
 }
});
test('нельзя заморозить за драйвер или скопировать повторный ответ',async()=>{
 for(const replay of [false,true]){
  const f=fixture(),identity=f.driver.identity;let saved;
  f.driver.identity=function(b){const value=identity.call(this,b);return replay?(saved??=value):{...value};};
  await f.load();await f.select(0);a.ok(!f.writes.some(Boolean));
  a.equal(f.calls.length,replay?4:1);
 }
});
const methods=['binding','identity','folder','calendarView'];
test('геттер не читается, подмена до полного ответа запрещена',async()=>{
 for(const name of methods)for(const getter of [false,true]){
  const f=fixture(),gate=Promise.withResolvers();let hits=0,lists=0;
  f.provider.list=()=>{lists++;return gate.promise;};
  const original=f.driver[name];
  if(getter)Object.defineProperty(f.driver,name,{get(){hits++;return original;}});
  const pending=f.load();if(!getter)f.driver[name]=(...args)=>original(...args);
  gate.resolve({...scope,complete:true,rows:f.rows});await pending;
  a.equal(hits,0);a.equal(lists,getter?0:1);a.deepEqual(f.labels,[]);f.closed();
 }
});
test('при отмене первой страницы нет продолжения и старых меток',async()=>{
 for(const reason of [...methods,'отзыв','reset','замена']){
  const f=fixture(),gate=Promise.withResolvers(),page=f.pages.page;
  f.pages.page=(h,i)=>{const result=page(h,i);return i?result:gate.promise.then(()=>result);};
  const pending=f.load(createSharedCatalogPages(f.pages));a.deepEqual(f.offsets,[0]);
  if(reason==='замена'){
   const next=fixture();next.rows[0].label='Новая';await f.load(next.provider,next.driver);
  }else if(reason==='reset')f.loader.reset();
  else if(reason==='отзыв')f.pages.binding=()=>null;
  else{const fn=f.driver[reason];f.driver[reason]=(...args)=>fn(...args);}
  gate.resolve();await pending;f.loader.render();a.deepEqual(f.offsets,[0]);
  if(reason==='замена'){a.deepEqual(f.labels,['Новая','Группа b']);await f.select(1);a.ok(f.list.text);}
  else{a.deepEqual(f.labels,[]);f.closed();}
 }
});
test('поздний CalendarView не публикует результат и не стирает новый',async()=>{
 for(const replace of [false,true]){
  const f=fixture(),gate=Promise.withResolvers(),started=Promise.withResolvers(),view=f.driver.calendarView;
  f.driver.calendarView=function(...args){const result=view.apply(this,args);started.resolve(true);return gate.promise.then(()=>result);};
  await f.load();const pending=f.select(0);a.equal(await Promise.race([started.promise,pending]),true);
  if(replace){const next=fixture();await f.load(next.provider,next.driver);await f.select(1);a.ok(f.list.text);}
  else f.driver.calendarView=view;
  f.writes.length=0;gate.resolve();await pending;a.equal(f.calls.length,3);a.ok(!f.writes.some(Boolean));
  if(replace)a.equal(f.list.text,from+' — '+to);else f.closed();
 }
});
test('вложенная загрузка при начальной очистке побеждает до вызова внешнего провайдера',async()=>{
 const f=fixture(),next=fixture();next.rows[0].label='Новая';let armed=true,nested,hits=0;
 f.provider.binding=()=>{hits++;return scope;};
 Object.defineProperty(f.list,'textContent',{set(v){this.text=v;if(!v&&armed){armed=false;nested=f.load(next.provider,next.driver);}}});
 await f.load();await nested;a.equal(hits,0);a.deepEqual(f.labels,['Новая','Группа b']);await f.select(0);a.ok(f.list.text);
});
