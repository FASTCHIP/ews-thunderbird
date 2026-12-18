'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {createRequestSnapshotSharedView}=require(require('node:path').resolve('xpi/shared-comparison-screen.js'));
const day='2024-02-29',from=day+'T00:00:00.000Z',to='2024-03-01T00:00:00.000Z';
const ok={ResponseClass:'Success',ResponseCode:'NoError'};
function freeze(value){
 if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
 return value;
}
function element(){
 const events=new Map();
 return {children:[],value:'',ownerDocument:{createElement:element},setAttribute(){},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(k,f){events.set(k,f);},
  click(){return events.get('click')();},change(value){this.value=value;events.get('change')();}};
}
function fixture(){
 const root=element(),calls=[],views=[],state={};
 function box(label){
  const scope={readerSmtp:label.toLowerCase()+'@local.invalid',gen:1};
  const rows=['a','b'].map(key=>({key,label:'Группа '+key,ownerSmtp:key+'@local.invalid',FolderId:label+'&'+key}));
  const handles=new Map(rows.map(({key,ownerSmtp,FolderId})=>[key,{...scope,ownerSmtp,FolderId}]));
  const catalogDriver={binding:()=>scope,page(h,offset){
   calls.push(label+' каталог');return {...scope,offset,complete:true,rows:rows.map(row=>({...row}))};
  }};
  const readDriver={binding(key){a.equal(this,readDriver);return handles.get(key);},
   identity({ownerSmtp,FolderId}){
    calls.push('identity '+FolderId);return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
   },folder({FolderId}){
    calls.push('folder '+FolderId);
    const rights=[['Read','true']];state.saved??=rights;
    const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:state.replay?state.saved:rights};
    return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...ok,Folders:[{CalendarFolder}]}}]});
   },calendarView(...args){
    const [handle,folderId,from,to]=args;
    calls.push('view '+folderId);views.push(args);a.equal(this,readDriver);a.equal(handle,handles.get(folderId.at(-1)));
    const Items=[{CalendarItem:{ItemId:{Id:'event'},ParentFolderId:{Id:folderId},Start:from,End:to,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
    const RootFolder={Items,TotalItemsInView:'1',IncludesLastItemInRange:'true'};
    const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...ok,RootFolder}}]});
    return state.pause&&folderId.endsWith('&b')?state.pause(reply):reply;
   }};
  return {label,binding:{...scope},catalogDriver,readDriver};
 }
 const entries=[box('A'),box('B')],view=createRequestSnapshotSharedView(root,entries);
 const [mail,mode,host]=root.children;
 mail.change('0');
 async function pair(){
  mode.change('compare');
  const [load,left,right,first,last,compare,status,x,y,common,,,,,daily]=host.children;
  await load.click();left.change('0');right.change('1');first.change(day);last.change(day);
  a.equal(compare.disabled,false);
  function blank(){a.deepEqual([status,x,y,common,daily].map(n=>n.textContent),['Нет данных','','','','']);}
  return {load,compare,x,y,common,blank};
 }
 return {root,view,entries,mail,mode,host,pair,calls,views,state};
}
async function single(host){
 const [first,last,load,folders,,list]=host.children;
 first.change(day);last.change(day);await load.click();await folders.children[0].click();
 a.equal(list.textContent,from+' — '+to);return list;
}
test('Единый выбор ящика, смена режима и точный пятый аргумент FindItem',async()=>{
 const {view,mail,host,pair,views}=fixture();
 a.deepEqual(mail.children.map(n=>n.textContent),['Выберите ящик','A','B']);
 const list=await single(host);mail.change('1');a.equal(list.textContent,'');
 const {compare,x,y,common}=await pair();await compare.click();view.render();
 a.match(x.textContent,/^Группа a\n/);a.match(y.textContent,/^Группа b\n/);
 a.ok(common.textContent.endsWith(from+' — '+to));
 a.equal(views.length,3);
 for(const [i,id] of ['A&a','B&a','B&b'].entries()){
  const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
   '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
   '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
   `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
   `<m:ParentFolderIds><t:FolderId Id="${id.replace('&','&amp;')}"/></m:ParentFolderIds></m:FindItem>`;
  a.deepEqual(views[i].slice(1),[id,from,to,xml]);
 }
});
test('Сравнение не принимает вложенные права из одиночного режима',async()=>{
 const {host,pair,state,views}=fixture();await single(host);state.replay=true;
 const {compare,blank}=await pair();await compare.click();blank();a.equal(views.length,1);
});
for(const action of ['привязка','запись массива','отзыв','rebind'])test('Правый запрос без частичной публикации: '+action,async()=>{
 const {view,root,entries,mode,host,pair,state,calls}=fixture();
 const {compare,load,blank}=await pair();
 const started=Promise.withResolvers(),gate=Promise.withResolvers();
 state.pause=reply=>{started.resolve(true);return gate.promise.then(()=>reply);};
 const pending=compare.click();a.equal(await Promise.race([pending,started.promise]),true);
 view.render();blank();const count=calls.length;
 if(action==='привязка')entries[0].binding={...entries[0].binding};
 if(action==='запись массива')entries[0]={...entries[0]};
 if(action==='отзыв')view.revoke();
 if(action==='rebind')view.rebind([entries[1]]);
 gate.resolve();await pending;view.render();blank();await compare.click();await load.click();blank();
 mode.change('single');
 if(action==='отзыв'||action==='rebind')a.deepEqual(host.children,[]);
 else{
  const [first,last,open]=host.children;first.change(day);last.change(day);await open.click();
 }
 a.equal(calls.length,count);
 if(action==='rebind'){const [mail,,fresh]=root.children;mail.change('0');await single(fresh);}
});
