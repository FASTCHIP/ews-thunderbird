'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedScreen}=require(resolve('xpi/shared-screen.js'));
const {createSharedSnapshotSource}=require(resolve('xpi/shared-snapshot-source.js'));
const {createSnapshotConsumer}=require(resolve('xpi/shared-consume.js'));
const {calendarViewReply}=require(resolve('xpi/shared-calendar-view.js'));
const day='2026-03-01',from=day+'T00:00:00.000Z',to='2026-03-02T00:00:00.000Z';
const start=day+'T10:00:00.000Z',end=day+'T11:00:00.000Z';
const scope={readerSmtp:'reader@local.invalid',gen:3},ownerSmtp='owner@local.invalid';
const FolderId='private-folder',key='private-key',binding={...scope,ownerSmtp,FolderId};
const proof=[['identity',binding],['folder',binding]],steps=[...proof,['calendarView',binding,FolderId,from,to],...proof];
const freeze=Object.freeze;
function tree(value){
 if(value&&typeof value==='object'&&!Object.isFrozen(value)){
  for(const child of Object.values(value))tree(child);
  freeze(value);
 }
 return value;
}
const read=()=>freeze(['Read','true']);
function folder(pair=read()){
 const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[pair]};
 return tree({...scope,ResponseMessages:[{GetFolderResponseMessage:{ResponseClass:'Success',
  ResponseCode:'NoError',Folders:[{CalendarFolder}]}}]});
}
function item(i=0){
 return tree({ItemId:{Id:`private-item-${i}`},ParentFolderId:{Id:FolderId},Start:start,End:end,
  IsCancelled:'false',LegacyFreeBusyStatus:'Busy'});
}
function view(rows=[item()]){
 const Items=rows.map(CalendarItem=>({CalendarItem}));
 return tree({...scope,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{
  ResponseClass:'Success',ResponseCode:'NoError',RootFolder:{Items,TotalItemsInView:String(Items.length),
   IncludesLastItemInRange:'true'}}}]});
}
function element(){
 const events=new Map();
 return {ownerDocument:{createElement:element},attrs:{},children:[],history:[],value:'',
  set textContent(text){this.history.push(text);},get textContent(){return this.history.at(-1);},
  setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;},
  addEventListener(k,f){events.set(k,f);},click(){return events.get('click')();}};
}
async function setup(promised){
 const root=element(),trace=[],writes=[],pairs=[],items=[];
 const traps=Object.fromEntries(['delegate','send','sendOnBehalf','create','update','delete','write']
  .map(op=>[op,()=>writes.push(op)]));
 const answer=raw=>promised?Promise.resolve(raw):raw;
 const source=createSharedSnapshotSource({...traps,binding:k=>k===key?binding:null,
  identity(...args){
   trace.push(['identity',...args]);
   return {...scope,status:'Success',operation:'identity',rows:[{ownerSmtp,FolderId}]};
  },
  folder(...args){trace.push(['folder',...args]);return answer(folder(pairs.shift()));},
  calendarView(...args){trace.push(['calendarView',...args]);return answer(view([items.shift()||item()]));}});
 const screen=createSharedScreen(root,[{...scope,label:'Ящик',source,driver:{...traps,binding:()=>scope,
  page(b,offset){trace.push(['page',b,offset]);return {...scope,offset,complete:true,rows:[{key,label:'Группа',ownerSmtp,FolderId}]};}}}]);
 const [mail,first,last,load,choices,status,list]=root.children;
 mail.value='0';first.value=last.value=day;screen.render();await load.click();
 a.deepEqual(trace.splice(0),[['page',scope,0]]);
 function check(expected,busy){
  a.deepEqual(writes,[]);
  a.doesNotMatch(JSON.stringify(root),/private|@local|свободно|делегир|отправить/i);
  a.deepEqual({trace,status:status.textContent,list:list.textContent},{trace:expected,
   status:busy?'Занято (UTC). Остальное неизвестно.':'Нет данных',list:busy?`${start} — ${end}`:''});
 }
 async function select(expected,busy){
  const mark=list.history.length,pending=choices.children[0].click();
  a.equal(list.textContent,'');a.equal(status.textContent,'Нет данных');
  await pending;check(expected,busy);screen.render();check(expected,busy);
  if(!busy)a.ok(list.history.slice(mark).every(text=>text===''));
 }
 return {pairs,items,select};
}
for(const promised of [false,true]){
 const mode=promised?'Promise':'sync';
 test(`${mode}: одна пара Read до и после просмотра не разрешает первую публикацию`,async()=>{
  const f=await setup(promised),pair=read();
  f.pairs.push(pair,pair);await f.select(steps,false);
 });
 for(const [name,count] of [['Read до просмотра',2],['CalendarItem',3],['Read после просмотра',5],['все ссылки новые',0]]){
  test(`${mode}: обновление — ${name}`,async()=>{
   const f=await setup(promised),before=read(),after=read(),row=item();
   f.pairs.push(before,after);f.items.push(row);await f.select(steps,true);
   if(count===2)f.pairs.push(after);
   if(count===3)f.items.push(row);
   if(count===5)f.pairs.push(read(),before);
   await f.select([...steps,...steps.slice(0,count||steps.length)],count===0);
  });
 }
}

test('consume: одноразовые ссылки на любой глубине, область одного источника',()=>{
 const consume=createSnapshotConsumer(),pair=read(),raw=folder(pair),row=item();
 a.equal(consume(raw),true);a.equal(consume(raw),false);
 a.equal(consume(folder(pair)),false);a.equal(consume(folder()),true);
 a.equal(createSnapshotConsumer()(raw),true);
 a.equal(consume(view([row])),true);a.equal(consume(view([row])),false);
 a.equal(consume(view([{...item(),ItemId:row.ItemId}])),false);
 const next=read();a.equal(consume(freeze([pair,next])),false);a.equal(consume(folder(next)),false);
});
test('consume: циклы, общие узлы, изменяемые и нестандартные данные запрещены',()=>{
 const consume=createSnapshotConsumer(),cycle={},leaf=read();cycle.self=cycle;
 for(const raw of [null,1,{},freeze({child:[]}),freeze(cycle),freeze([leaf,leaf]),freeze(Array(2)),
  freeze(new Date()),freeze({then:1}),freeze({[Symbol()]:1}),freeze({f(){}}),
  freeze(Object.defineProperty({},'hidden',{value:1}))])a.equal(consume(raw),false);
});
test('consume: без вызова геттеров и ловушек Proxy',()=>{
 let hits=0;function trap(){hits++;throw Error();}
 const proxy=new Proxy(freeze({}),{get:trap,getPrototypeOf:trap,isExtensible:trap,ownKeys:trap,getOwnPropertyDescriptor:trap});
 const revoked=Proxy.revocable([],{});revoked.revoke();
 for(const value of [proxy,revoked.proxy,freeze({get Read(){return trap();}}),
  freeze(Object.defineProperty([],'0',{enumerable:true,get:trap}))]){
  a.equal(createSnapshotConsumer()(value),false);
  a.equal(createSnapshotConsumer()(freeze({nested:value})),false);
 }
 a.equal(hits,0);
});
test('consume: полная и пустая страницы, границы глубины, ширины и общего бюджета',()=>{
 const consume=createSnapshotConsumer();
 for(const n of [0,1000]){
  const raw=view(Array.from({length:n},(_,i)=>item(i)));
  a.equal(calendarViewReply(raw).page.items.length,n);a.equal(consume(raw),true);
 }
 function chain(n){let v=freeze({});while(n--)v=freeze({v});return v;}
 a.equal(consume(chain(10)),true);a.equal(consume(chain(11)),false);
 a.equal(consume(freeze(Array(1001).fill(0))),false);
 a.equal(consume(tree(Array.from({length:1000},()=>[{}, {}, {}, {}]))),false);
 a.equal(consume(tree(Array.from({length:1000},()=>Array(12).fill(0)))),false);
 a.equal(consume(folder()),true);
});
