'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedScreen}=require(resolve('xpi/shared-screen.js'));
const {createSharedIdentitySource,createSharedSnapshotSource}=require(resolve('xpi/shared-snapshot-source.js'));
const day='2026-03-01',from=day+'T00:00:00.000Z',to='2026-03-02T00:00:00.000Z';
const start=day+'T10:00:00.000Z',end=day+'T11:00:00.000Z';
const scope={readerSmtp:'reader@local.invalid',gen:3},ownerSmtp='owner@local.invalid',FolderId='folder',key='key';
const binding={...scope,ownerSmtp,FolderId},proof=[['identity',binding],['folder',binding]];
const steps=[...proof,['calendarView',binding,FolderId,from,to],...proof];
function tree(value){
 if(value&&typeof value==='object'&&!Object.isFrozen(value)){
  for(const child of Object.values(value))tree(child);
  Object.freeze(value);
 }
 return value;
}
function parts(){
 return tree({identity:{ownerSmtp,FolderId},Read:['Read','true'],CalendarItem:{ItemId:{Id:'item'},
  ParentFolderId:{Id:FolderId},Start:start,End:end,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}});
}
function folder(pair){
 const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[pair]};
 return tree({...scope,ResponseMessages:[{GetFolderResponseMessage:{ResponseClass:'Success',
  ResponseCode:'NoError',Folders:[{CalendarFolder}]}}]});
}
function view(CalendarItem){
 return tree({...scope,folderId:FolderId,from,to,ResponseMessages:[{FindItemResponseMessage:{
  ResponseClass:'Success',ResponseCode:'NoError',RootFolder:{Items:[{CalendarItem}],
   TotalItemsInView:'1',IncludesLastItemInRange:'true'}}}]});
}
function element(){
 const events=new Map();
 return {ownerDocument:{createElement:element},children:[],history:[],value:'',
  set textContent(text){this.history.push(text);},get textContent(){return this.history.at(-1);},
  setAttribute(){},replaceChildren(...nodes){this.children=nodes;},
  addEventListener(k,f){events.set(k,f);},click(){return events.get('click')();}};
}
for(const promised of [false,true])for(const [name,count] of [['identity',1],['Read',2],['CalendarItem',3],['identity',4],['Read',5]]){
 test(`${promised?'Promise':'sync'}: после отзыва повтор ${name} на шаге ${count}`,async()=>{
  const root=element(),screen=createSharedScreen(root,[]),trace=[],old=parts();
  let reuse;
  const answer=raw=>promised?Promise.resolve(raw):raw;
  const next=()=>trace.length===reuse?old:parts();
  const driver={binding:k=>k===key?binding:null,
   identity(...args){trace.push(['identity',...args]);return answer(tree({...scope,status:'Success',identity:next().identity}));},
   folder(...args){trace.push(['folder',...args]);return answer(folder(next().Read));},
   calendarView(...args){trace.push(['calendarView',...args]);return answer(view(next().CalendarItem));}};
  async function connect(){
   const source=createSharedIdentitySource(driver);
   screen.rebind([{...scope,label:'Ящик',source,driver:{binding:()=>scope,page(...args){
    trace.push(['page',...args]);return {...scope,offset:0,complete:true,rows:[{key,label:'Группа',ownerSmtp,FolderId}]};
   }}}]);
   const [mail,first,last,load,choices,status,list]=root.children;
   mail.value='0';first.value=last.value=day;screen.render();await load.click();
   a.deepEqual(trace.splice(0),[['page',scope,0]]);
   async function select(step,busy){
    reuse=step;
    const pending=choices.children[0].click();
    a.equal(list.textContent,'');a.equal(status.textContent,'Нет данных');
    await pending;screen.render();
    a.deepEqual(trace.splice(0),busy?steps:steps.slice(0,count));
    a.equal(status.textContent,busy?'Занято (UTC). Остальное неизвестно.':'Нет данных');
    a.equal(list.textContent,busy?`${start} — ${end}`:'');
    if(!busy)a.ok(list.history.every(text=>text===''));
   }
   return {select,list};
  }
  const first=await connect();await first.select(count,true);
  screen.revoke();a.equal(first.list.textContent,'');a.equal(root.children[6].textContent,'');
  const second=await connect();await second.select(count,false);
  await second.select(undefined,true);
 });
}
test('невалидный драйвер не выдаёт привязку',()=>{
 for(const driver of [null,undefined,0,'bad',true,Symbol(),{}])a.equal(createSharedIdentitySource(driver).binding(key),null);
});
test('старый источник сохраняет локальное потребление снимков',()=>{
 const raw=folder(parts().Read),driver={binding:()=>binding,identity(){},folder:()=>raw,calendarView(){}};
 for(let i=0;i<2;i++){
  const source=createSharedSnapshotSource(driver),handle=source.binding(key);
  a.ok(source.folderRows(handle));a.equal(source.folderRows(handle),null);
 }
});
