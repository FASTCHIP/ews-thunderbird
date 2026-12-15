'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const {bindSharedCatalogLoad}=require(resolve('xpi/shared-catalog-load.js'));
const readerSmtp='reader@local.invalid',gen=0,day='2026-03-01';
const start=day+'T10:00:00.000Z',end=day+'T11:00:00.000Z';
function fixture(){
 const handle={readerSmtp,gen},target={ownerSmtp:'owner@local.invalid',FolderId:'private'};
 const box={...handle,...target},rows=[{key:'k',label:'Группа',...target}];
 const reply={...handle,complete:true,rows},trace=[];
 const provider={binding(){return handle;},list(h){trace.push(h);return reply;}};
 const result=operation=>{trace.push(operation);return {...handle,operation,status:'Success'};};
 const driver={allowed:false,binding:key=>key==='k'?box:null,
  identity:()=>({...result('identity'),rows:[{...target}]}),
  folder:()=>({...result('folder'),rows:[{FolderId:target.FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',driver.allowed]]}]}),
  calendarView:(b,folderId,from,to)=>({...result('calendarView'),page:{folderId,from,to,totalItemsInView:1,
   includesLastItemInRange:true,items:[{folderId,start,end,busy:'Busy',cancelled:false}]}})};
 const source=createSharedSource(driver);
 const field=()=>({value:day,addEventListener(name,fn){a.ok(!this[name]);this[name]=fn;}});
 const key={...field(),ownerDocument:{createElement:()=>({})},replaceChildren(){this.children=[];},appendChild(o){this.children.push(o);}};
 const show=field(),list={},status={};
 const loader=bindSharedCatalogLoad({key,first:field(),last:field(),show,clear:field(),list,status});
 const load=(p=provider)=>loader.load(source,readerSmtp,gen,p);
 const select=()=>{key.value='k';return show.click();};
 function closed(){a.deepEqual(key.children,[]);a.equal(key.value,'');a.equal(list.textContent,'');a.equal(status.textContent,'Нет данных');}
 function open(){a.deepEqual(key.children,[{value:'k',textContent:'Группа'}]);}
 return {loader,load,select,closed,open,driver,provider,handle,reply,trace,list,box};
}
test('список не даёт Read; выбор проверяет права, reset закрывает каталог',async()=>{
 const f=fixture();await f.load();f.open();a.deepEqual(f.trace,[f.handle]);a.equal(f.trace[0],f.handle);
 await f.select();a.deepEqual(f.trace.slice(1),['identity','folder']);a.equal(f.list.textContent,'');
 f.driver.allowed=true;await f.select();f.loader.render();a.equal(f.list.textContent,start+' — '+end);
 f.loader.reset();f.closed();const n=f.trace.length;await f.select();a.equal(f.trace.length,n);
});
test('неполный ответ нельзя исправить микрозадачей или испортить перед публикацией',async()=>{
 for(const initial of [false,true])for(const asyncReply of [false,true]){
  const f=fixture();f.reply.complete=initial;
  f.provider.list=()=>asyncReply?Promise.resolve(f.reply):f.reply;
  const pending=f.load();queueMicrotask(()=>{f.reply.complete=!initial;});await pending;f.closed();
 }
});
test('отказ, неверная область, лишние поля и неверные строки закрывают прежний каталог',async()=>{
 const f=fixture();
 for(const list of [()=>{throw Error();},()=>Promise.reject(Error()),()=>({...f.reply,gen:1}),
  ()=>({...f.reply,readerSmtp:'other@local.invalid'}),()=>({...f.reply,[Symbol()]:0}),
  ()=>({...f.reply,rows:[...f.reply.rows,...f.reply.rows]})]){
  await f.load();f.open();await f.load({...f.provider,list});f.closed();
 }
});
test('не вызывает геттеры, прокси и thenable',async()=>{
 const f=fixture();let hits=0;const get=()=>{hits++;return f.reply;};
 const accessor=(o,k)=>Object.defineProperty({...o},k,{get});
 for(const p of [Object.create(f.provider),accessor(f.provider,'list'),new Proxy(f.provider,{getOwnPropertyDescriptor:get}),
  {...f.provider,binding:()=>accessor(f.handle,'gen')},...[
   accessor(f.reply,'rows'),{then:get},accessor({},'then'),new Proxy(f.reply,{ownKeys:get}),
   Object.defineProperty(Promise.resolve(f.reply),'constructor',{get})
  ].map(value=>({...f.provider,list:()=>value}))]){await f.load(p);f.closed();}
 a.equal(hits,0);
});
test('смена привязки или метода до ответа и отзыв при render',async()=>{
 for(const mutate of [f=>f.provider.binding=()=>f.handle,f=>f.provider.list=()=>f.reply,
  f=>f.handle={...f.handle},f=>f.handle.gen++,f=>f.handle=null,f=>f.box.gen++]){
  for(const pending of [false,true]){
   const f=fixture();f.provider.binding=function(){return f.handle;};
   if(pending){let send;f.provider.list=()=>new Promise(r=>{send=r;});const p=f.load();mutate(f);send(f.reply);await p;}
   else{await f.load();f.open();f.driver.allowed=true;await f.select();mutate(f);f.loader.render();}
   f.closed();
  }
 }
});
test('замеченный отзыв необратим даже при восстановлении до ответа',async()=>{
 const f=fixture();let send;
 f.provider.list=()=>new Promise(r=>{send=r;});
 const pending=f.load();f.handle.gen++;f.loader.render();f.handle.gen--;
 send(f.reply);await pending;f.closed();
 f.provider.list=function(){
  const original=this.list;this.list=()=>f.reply;queueMicrotask(()=>{this.list=original;});
  return Promise.resolve(f.reply);
 };
 await f.load();f.closed();
});
test('немедленное закрытие, reset, A→B→A и поздняя ошибка A',async()=>{
 const f=fixture();await f.load();f.open();let send,fail;
 const A={...f.provider,list:()=>new Promise((r,j)=>{send=r;fail=j;})};
 const first=f.load(A);f.closed();f.loader.reset();send(f.reply);await first;f.closed();
 const old=f.load(A),late=send;await f.load();f.open();const fresh=f.load(A);f.closed();
 late(f.reply);await old;f.closed();send(f.reply);await fresh;f.open();
 const stale=f.load(A);await f.load();f.open();fail(Error());await stale;f.open();
});
test('Отзыв перечня перед выбором не допускает даже identity',async()=>{
 for(const change of [f=>f.handle.gen++,f=>f.reply.complete=false,f=>f.provider.list=null,f=>f.reply.rows.length=0]){
  const f=fixture();f.driver.allowed=true;await f.load();f.open();change(f);await f.select();a.equal(f.trace.length,1);f.closed();
 }
});
test('Нельзя заменить или исправить строки между ответом и публикацией',async()=>{
 for(const deferred of [false,true])for(const repair of [false,true]){
  const f=fixture(),rows=f.reply.rows,original=rows[0];if(repair)rows[0]={...original,FolderId:'other'};
  let send;if(deferred)f.provider.list=()=>new Promise(r=>{send=r;});
  const pending=f.load();if(deferred)send(f.reply);queueMicrotask(()=>{rows[0]=repair?original:{...original};});
  await pending;f.closed();
 }
});
test('Отзыв во время чтения закрывает перечень до повторной identity',async()=>{
 const f=fixture();f.driver.allowed=true;
 // Одноразовая точка наблюдения внутри настоящего синтетического драйвера.
 const push=f.trace.push;f.trace.push=function(op){if(op==='calendarView')f.reply.complete=false;return push.call(this,op);};
 await f.load();f.open();await f.select();a.deepEqual(f.trace.slice(1),['identity','folder','calendarView']);f.closed();
});
