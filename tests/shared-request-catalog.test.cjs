'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {bindRequestSnapshotCatalog}=require(require('node:path').resolve('xpi/shared-catalog.js'));
const scope={readerSmtp:'r@local.invalid',gen:3},ok={ResponseClass:'Success',ResponseCode:'NoError'};
const day='2026-03-01',from=day+'T00:00:00.000Z',to='2026-03-02T00:00:00.000Z';
const xml=id=>'<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
 '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
 '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
 `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
 `<m:ParentFolderIds><t:FolderId Id="${id}"/></m:ParentFolderIds></m:FindItem>`;
const full=['identity','folder','calendarView','identity','folder'];
function freeze(value){
 if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
 return value;
}
function fixture(){
 const rows=['a','b'].map(key=>({key,label:'<Группа '+key+'>',ownerSmtp:key+'@local.invalid',FolderId:key+'&1'}));
 const boxes=rows.map(({ownerSmtp,FolderId})=>({...scope,ownerSmtp,FolderId}));
 const calls=[],labels=[],writes=[];
 const driver={enabled:true,binding(k){return boxes[['a','b'].indexOf(k)];},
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
 for(const name of new Set(full)){
  const fn=driver[name];
  driver[name]=function(...args){calls.push({name,args,source:this});return fn(...args);};
 }
 const field=()=>({value:day,addEventListener(type,fn){a.equal(this[type],undefined);this[type]=fn;}});
 const key={...field(),ownerDocument:{createElement:()=>({})},replaceChildren(){this.options=[];},
  appendChild(o){labels.push(o.textContent);this.options.push(o);}};
 const show=field(),status={},list={set textContent(v){writes.push(v);this.text=v;}};
 const catalog=bindRequestSnapshotCatalog({key,first:field(),last:field(),show,clear:field(),list,status});
 const replace=()=>catalog.replace(driver,scope.readerSmtp,scope.gen,rows,()=>driver.enabled);
 function select(i){key.value=['a','b'][i];key.selectedIndex=i;key.change();return show.click();}
 function blank(){a.equal(list.text,'');a.equal(status.textContent,'Нет данных');a.equal(key.value,'');a.equal(key.selectedIndex,-1);}
 function closed(){blank();a.deepEqual(key.options,[]);}
 function busy(){a.equal(list.text,from+' — '+to);a.equal(status.textContent,'Занято (UTC). Остальное неизвестно.');}
 return {driver,rows,boxes,calls,labels,writes,key,list,catalog,replace,select,blank,closed,busy};
}
test('обе позиции: исходный handle, точный XML и свежие проверки после сброса',async()=>{
 const f=fixture();f.catalog.replace(f.driver,scope.readerSmtp,scope.gen,f.rows);
 for(const i of [0,1,1]){
  f.blank();a.deepEqual(f.key.options,f.rows.map(({key,label})=>({value:key,textContent:label})));
  await f.select(i);f.catalog.render();f.busy();
  a.deepEqual(f.calls.map(c=>c.name),full);
  for(const {source,name,args} of f.calls.splice(0)){
   a.equal(source,f.driver);a.equal(args[0],f.boxes[i]);
   a.deepEqual(args,name==='calendarView'?[f.boxes[i],f.rows[i].FolderId,from,to,xml(f.rows[i].key+'&amp;1')]:[f.boxes[i]]);
  }
  f.catalog.reset();
 }
});
test('повтор замороженного ответа после replace не даёт нового доступа',async()=>{
 const f=fixture(),identity=f.driver.identity;
 let saved,replay=false;
 f.driver.identity=function(b){
  const fresh=identity.call(this,b);
  saved??=fresh;
  return replay?saved:fresh;
 };
 f.replace();await f.select(0);f.busy();f.calls.length=0;
 replay=true;f.replace();await f.select(0);a.equal(f.list.text,'');
 a.deepEqual(f.calls.map(c=>c.name),['identity']);
 replay=false;await f.select(0);f.busy();
});
test('отказ до первой метки и чтения',async()=>{
 for(const change of [f=>f.driver.enabled=false,f=>f.rows[1].label=scope.readerSmtp,f=>f.driver.folder=null,
  ...['readerSmtp','gen','ownerSmtp','FolderId'].map(k=>f=>f.boxes[1][k]='wrong'),
  f=>f.driver.binding=k=>({...f.boxes[k==='a'?0:1]}),
  f=>f.driver.binding=k=>{if(k==='b')f.rows[0]={...f.rows[0]};return f.boxes[k==='a'?0:1];}]){
  const f=fixture();change(f);f.replace();f.closed();await f.select(0);a.deepEqual(f.labels,[]);a.deepEqual(f.calls,[]);
 }
});
const changes={
 active:f=>[f.driver,'enabled',false],строка:f=>[f.rows,1,{...f.rows[1]}],метка:f=>[f.rows[1],'label','Другая'],
 массив:f=>[f.rows,'extra',1],handle:f=>[f.boxes,1,{...f.boxes[1]}],
 ...Object.fromEntries(['readerSmtp','gen','ownerSmtp','FolderId'].map(k=>[k,f=>[f.boxes[1],k,'wrong']])),
 ...Object.fromEntries(['binding',...full].map(k=>[k,f=>[f.driver,k,()=>null]]))
};
for(const [name,target] of Object.entries(changes))test('необратимый отзыв: '+name,async()=>{
 for(const step of [-1,0,1,2,3,4]){
  const f=fixture(),gate=Promise.withResolvers(),started=Promise.withResolvers();
  if(step>=0){
   const op=full[step],fn=f.driver[op];
   f.driver[op]=function(...args){const result=fn.apply(this,args);if(f.calls.length!==step+1)return result;
    started.resolve(true);return gate.promise.then(()=>result);};
  }
  f.replace();const pending=f.select(0);
  if(step<0){await pending;f.busy();}else a.equal(await Promise.race([started.promise,pending]),true);
  const [obj,k,value]=target(f),old=obj[k];obj[k]=value;f.writes.length=0;
  if(step<0)f.catalog.render();else{gate.resolve();await pending;}
  f.closed();a.ok(!f.writes.some(Boolean));
  if(old===undefined)delete obj[k];else obj[k]=old;
  f.catalog.render();f.closed();await f.select(0);a.deepEqual(f.calls.map(c=>c.name),step<0?full:full.slice(0,step+1));
  f.replace();await f.select(1);f.busy();
 }
});
test('вложенный replace при очистке побеждает внешнюю замену',async()=>{
 const f=fixture(),next=fixture();next.rows[0].label='Новая';f.replace();await f.select(0);f.busy();
 let armed=true;
 Object.defineProperty(f.list,'textContent',{set(v){
  if(armed&&!v){armed=false;f.catalog.replace(next.driver,scope.readerSmtp,scope.gen,next.rows);}
  this.text=v;
 }});
 f.replace();f.blank();a.equal(f.key.options[0].textContent,'Новая');await f.select(0);f.busy();
 a.deepEqual(next.calls.map(c=>c.name),full);a.equal(f.calls.length,full.length);
});
