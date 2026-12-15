'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindRequestSnapshotChooser}=require(resolve('xpi/shared-chooser.js'));
const first=[{key:'A',label:'<Север>'},{key:'B',label:'Юг'}];
const second=[{key:'C',label:'Запад'},{key:'D',label:'Восток'}];
const from='2024-02-28T00:00:00.000Z',to='2024-03-01T00:00:00.000Z';
const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
 '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
 '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
 `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
 '<m:ParentFolderIds><t:FolderId Id="A&amp;B"/></m:ParentFolderIds></m:FindItem>';
function freeze(value){
 if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
 return value;
}
function driver(){
 const scope={readerSmtp:'r@local.invalid',gen:1},ok={ResponseClass:'Success',ResponseCode:'NoError'};
 const boxes=new Map([...first,...second].map(({key})=>[key,{...scope,ownerSmtp:key.toLowerCase()+'@local.invalid',FolderId:key==='A'?'A&B':key}]));
 return {boxes,pages:[],lookups:0,start:from,
  binding(key){this.lookups++;return boxes.get(key);},
  identity({ownerSmtp,FolderId}){return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});},
  folder({FolderId}){
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read','true']]};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...ok,Folders:[{CalendarFolder}]}}]});
  },
  calendarView(...args){
   this.pages.push(args);
   const [,folderId]=args;
   const Items=this.empty?[]:[{CalendarItem:{ItemId:{Id:'event'},ParentFolderId:{Id:folderId},
    Start:this.start,End:to,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
   const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
   const page=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...ok,RootFolder}}]});
   return this.pause?this.pause(page):page;
  }};
}
function field(value=''){
 const events=new Map();
 return {value,addEventListener(type,fn){a.ok(!events.has(type));events.set(type,fn);},fire(type){return events.get(type)();}};
}
function mount(){
 const key=Object.assign(field(),{tagName:'SELECT',ownerDocument:{createElement(tag){a.equal(tag,'option');return {};}},
  replaceChildren(){this.children=[];},appendChild(node){if(!this.children.length)this.value=node.value;this.children.push(node);}});
 const c={key,first:field('2024-02-28'),last:field('2024-02-29'),show:field(),clear:field(),status:field(),list:field()};
 const chooser=bindRequestSnapshotChooser(c);
 return {c,key,chooser,show:()=>c.show.fire('click'),pick(value){key.value=value;key.fire('change');}};
}
function blank(c){a.equal(c.status.textContent,'Нет данных');a.equal(c.list.textContent,'');}
function busy(c,start=from){
 a.equal(c.status.textContent,'Занято (UTC). Остальное неизвестно.');a.equal(c.list.textContent,`${start} — ${to}`);
}
function options(key,rows){
 a.equal(key.value,'');a.equal(key.selectedIndex,-1);
 a.deepEqual(key.children.map(o=>({key:o.value,label:o.textContent})),rows);
}
test('две группы, только явный выбор, точный XML с последним днём включительно и повторное чтение',async()=>{
 const {c,key,chooser,show,pick}=mount(),d=driver();
 a.deepEqual(Reflect.ownKeys(chooser).sort(),['render','replace','reset']);
 chooser.replace(d,first);options(key,first);blank(c);await show();a.equal(d.lookups,0);
 pick('A');await show();busy(c);await show();busy(c);
 const args=[d.boxes.get('A'),'A&B',from,to,xml];a.deepEqual(d.pages,[args,args]);
 chooser.replace(d,second);options(key,second);blank(c);
 const before=d.lookups;pick('A');await show();blank(c);a.equal(d.lookups,before);
 pick('D');await show();busy(c);a.equal(d.pages.at(-1)[1],'D');
 chooser.reset();options(key,second);blank(c);await show();blank(c);
 pick('C');await show();busy(c);a.equal(d.pages.at(-1)[1],'C');
});
for(const action of ['A→B','A→B→A','сброс','геттер'])test(`отложенная страница: ${action}`,async()=>{
 const {c,key,chooser,show,pick}=mount(),d=driver(),other=driver();
 const started=Promise.withResolvers(),gate=Promise.withResolvers();
 d.pause=page=>{started.resolve(true);return gate.promise.then(()=>page);};
 chooser.replace(d,first);pick('A');const old=show();
 a.equal(await Promise.race([started.promise,old]),true);blank(c);d.pause=null;
 let touches=0;
 if(action==='геттер')Object.defineProperty(d,'folder',{get(){touches++;throw Error('геттер');}});
 else if(action==='сброс'){chooser.reset();options(key,first);pick('A');}
 else{
  other.empty=true;chooser.replace(other,first);options(key,first);pick('A');await show();
  if(action==='A→B→A'){
   d.start='2024-02-29T12:00:00.000Z';chooser.replace(d,first);options(key,first);blank(c);pick('A');await show();
  }
 }
 function check(){
  if(action==='A→B→A')busy(c,d.start);
  else if(action==='A→B'){
   a.equal(c.status.textContent,'За период событий не получено. Доступность неизвестна.');a.equal(c.list.textContent,'');
  }else blank(c);
 }
 check();gate.resolve();await old;check();chooser.render();check();a.equal(touches,0);
 if(action==='сброс'){await show();busy(c);}
});
for(const name of ['binding','identity','folder','calendarView'])test(`геттер ${name} отзывает уже показанные данные`,async()=>{
 const {c,chooser,show,pick}=mount(),d=driver(),method=d[name];let touches=0;
 chooser.replace(d,first);pick('A');await show();busy(c);
 Object.defineProperty(d,name,{get(){touches++;return method;}});chooser.render();blank(c);
 Object.defineProperty(d,name,{value:method});await show();blank(c);a.equal(touches,0);a.equal(d.pages.length,1);
 chooser.replace(d,first);pick('A');await show();busy(c);
});
for(const action of ['replace','показ'])test(`вложенный replace при очистке списка: ${action}`,async()=>{
 const {c,key,chooser,show,pick}=mount(),d=driver(),other=driver();
 chooser.replace(d,first);pick('A');await show();busy(c);
 let text=c.list.textContent,armed=true;
 Object.defineProperty(c.list,'textContent',{get(){return text;},set(value){
  if(armed&&!value){armed=false;chooser.replace(other,second);}
  text=value;
 }});
 const before=d.lookups;
 if(action==='replace')chooser.replace(d,first);else await show();
 options(key,second);blank(c);chooser.render();blank(c);
 a.equal(d.lookups,before);a.equal(other.lookups,0);
 pick('C');await show();busy(c);a.equal(other.pages.length,1);a.equal(d.pages.length,1);
});
