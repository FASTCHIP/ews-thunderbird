'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {createRequestSnapshotComparison,requestComparisonChoices}=require(require('node:path').resolve('xpi/shared-comparison.js'));
const first='2024-02-28',last='2024-02-29',from=first+'T00:00:00.000Z',to='2024-03-01T00:00:00.000Z';
const blank={choices:[],rows:[]};
function freeze(value){
 if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
 return value;
}
function fixture(){
 const scope={readerSmtp:'r@local.invalid',gen:1},ok={ResponseClass:'Success',ResponseCode:'NoError'};
 const rows=['a','b'].map(key=>({key,label:'Группа '+key,ownerSmtp:key+'@local.invalid',FolderId:key+'&1'}));
 const handles=rows.map(({ownerSmtp,FolderId})=>({...scope,ownerSmtp,FolderId}));
 const pages=[],calls=[],views=[],state={};
 const catalogDriver={binding:()=>scope,page(h,offset){
  const page={...scope,offset,complete:true,rows:rows.map(row=>({...row}))};pages.push(page);return page;
 }};
 const readDriver={binding(key){a.equal(this,readDriver);return handles[key==='a'?0:1];},
  identity({ownerSmtp,FolderId}){
   calls.push('identity '+FolderId);return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
  },folder({FolderId}){
   calls.push('folder '+FolderId);
   const rights=[['Read','true']];
   if(!state.saved)state.saved=rights;
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:state.replay&&FolderId==='b&1'?state.saved:rights};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...ok,Folders:[{CalendarFolder}]}}]});
  },calendarView(...args){
   a.equal(this,readDriver);views.push(args);const [,folderId,from,to]=args;calls.push('view '+folderId);
   const Items=folderId==='b&1'?[]:[{CalendarItem:{ItemId:{Id:'event'},ParentFolderId:{Id:folderId},Start:from,End:to,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
   const RootFolder={Items,TotalItemsInView:String(Items.length),IncludesLastItemInRange:'true'};
   const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...ok,RootFolder}}]});
   return state.pause&&folderId==='b&1'?state.pause(reply):reply;
  }};
 const entry={label:'Ящик',binding:{...scope},catalogDriver,readDriver};
 return {entry,handles,pages,calls,views,state};
}
test('Два календаря: исходные привязки, билеты, границы UTC и XML FindItem',async()=>{
 const {entry,handles,pages,calls,views}=fixture(),c=createRequestSnapshotComparison(entry);
 await c.open();a.equal(pages.length,2);const [x,y]=c.snapshot().choices;
 await c.compare(x,y,last,first);await c.compare(x,{...y},first,last);a.deepEqual(calls,[]);
 await c.compare(x,y,first,last);
 a.deepEqual(c.snapshot().rows,[{label:'Группа a',status:'Занято (UTC). Остальное неизвестно.',list:from+' — '+to},
  {label:'Группа b',status:'За период событий не получено. Доступность неизвестна.',list:''}]);
 a.equal(views.length,2);
 for(const [i,key] of ['a','b'].entries()){
  const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
   '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
   '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
   `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
   `<m:ParentFolderIds><t:FolderId Id="${key}&amp;1"/></m:ParentFolderIds></m:FindItem>`;
  a.equal(views[i][0],handles[i]);a.deepEqual(views[i],[handles[i],key+'&1',from,to,xml]);
 }
});
test('Правая сторона не принимает вложенные права из левого ответа',async()=>{
 const {entry,state,views}=fixture(),c=createRequestSnapshotComparison(entry);state.replay=true;
 await c.open();await c.compare(...c.snapshot().choices,first,last);
 a.equal(views.length,1);a.deepEqual(c.snapshot().rows,[]);
});
for(const action of ['отзыв','запись массива','привязка','левый handle','левый каталог','cancel'])test('Правый запрос: '+action,async()=>{
 const {entry,state,calls,handles,pages}=fixture(),entries=[entry];
 const [choice]=requestComparisonChoices(entries);a.equal(choice.label,entry.label);
 const c=choice.create();await c.open();const [x,y]=c.snapshot().choices;
 const started=Promise.withResolvers(),gate=Promise.withResolvers();
 state.pause=reply=>{delete state.pause;started.resolve(true);return gate.promise.then(()=>reply);};
 const pending=c.compare(x,y,first,last);a.equal(await Promise.race([pending,started.promise]),true);
 a.deepEqual(c.snapshot().rows,[]);
 if(action==='отзыв')c.revoke();
 if(action==='запись массива')entries[0]={...entry};
 if(action==='привязка')entry.binding={...entry.binding};
 if(action==='левый handle')handles[0]={...handles[0]};
 if(action==='левый каталог')pages[0].rows[0]={...pages[0].rows[0]};
 if(action==='cancel'){
  c.cancel();await c.compare(y,x,last,last);
  a.deepEqual(c.snapshot().rows.map(r=>r.list),['',last+'T00:00:00.000Z — '+to]);
 }
 const count=calls.length;gate.resolve();await pending;a.equal(calls.length,count);
 if(action==='cancel')a.deepEqual(c.snapshot().rows.map(r=>r.label),[y.label,x.label]);
 else a.deepEqual(c.snapshot(),blank);
});
