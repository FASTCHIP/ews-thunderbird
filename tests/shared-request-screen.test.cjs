'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {createRequestSnapshotScreen}=require(require('node:path').resolve('xpi/shared-screen.js'));
const day='2026-03-01',next='2026-03-02',utc=d=>d+'T00:00:00.000Z';
const ok={ResponseClass:'Success',ResponseCode:'NoError'};
function freeze(v){
 if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}
 return v;
}
function element(tag){
 const events=new Map(),attrs={};let text='';
 return {tag,attrs,children:[],value:'',ownerDocument:{createElement:element},
  set innerHTML(v){a.fail('HTML');},get textContent(){return text;},
  set textContent(v){text=v;this.onText?.(v);},
  setAttribute(k,v){attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;},
  addEventListener(k,f){events.set(k,f);},fire(k='click'){return events.get(k)();},
  edit(v,k='input'){this.value=v;return this.fire(k);}
 };
}
function controls(root){
 const [mail,first,last,load,folders,status,list,actions,selection,daily,filter]=root.children;
 return {mail,first,last,load,folders,status,list,actions,selection,daily,filter};
}
function empty(c){
 a.deepEqual([c.status.textContent,c.list.textContent,c.daily.textContent,c.selection.textContent],['Нет данных','','','']);
 a.deepEqual(c.folders.children,[]);a.deepEqual(c.actions.children,[]);a.equal(c.filter.value,'');
}
function fixture(){
 const root=element('div'),views=[],calls=[],state={};
 function box(label){
  const scope={readerSmtp:label.toLowerCase()+'@local.invalid',gen:3};
  const rows=['1','2'].map(n=>({key:'private-key'+n,label:'Группа '+n,ownerSmtp:'owner'+n+'@local.invalid',FolderId:'private-'+label+'&'+n}));
  const handles=new Map(rows.map(({key,ownerSmtp,FolderId})=>[key,{...scope,ownerSmtp,FolderId}]));
  const driver={binding:()=>scope,page(h,offset){calls.push('page');return {...scope,offset,complete:true,rows};}};
  const source={binding:key=>handles.get(key),identity({ownerSmtp,FolderId}){
   calls.push('identity');return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
  },folder({FolderId}){
   calls.push('folder');
   const CalendarFolder={FolderId:{Id:FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read','true']]};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...ok,Folders:[{CalendarFolder}]}}]});
  },calendarView(...args){
   calls.push('view');views.push(args);
   const [,folderId,from,to]=args;
   const Items=[{CalendarItem:{ItemId:{Id:'private-event'},ParentFolderId:{Id:folderId},Start:from,End:to,IsCancelled:'false',LegacyFreeBusyStatus:'Busy'}}];
   const RootFolder={Items,TotalItemsInView:'1',IncludesLastItemInRange:'true'};
   const reply=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...ok,RootFolder}}]});
   return state.pause?state.pause(reply):reply;
  }};
  return {label,...scope,source,driver,handles};
 }
 const A=box('A'),B=box('B'),screen=createRequestSnapshotScreen(root,[A,B]),c=controls(root);
 c.mail.edit('0','change');c.first.edit(day);c.last.edit(day);
 return {root,screen,c,A,B,views,calls,state};
}
function busy(root,c,date,end,n){
 a.equal(c.status.textContent,'Занято (UTC). Остальное неизвестно.');
 a.equal(c.list.textContent,utc(date)+' — '+utc(end));
 a.equal(c.daily.textContent,date+' 00:00:00.000 — 24:00:00.000');
 a.ok(c.selection.textContent.includes('Группа '+n));
 a.doesNotMatch(JSON.stringify(root),/private|@local|FindItem|свободно/i);
}
test('A → B → A: две папки, перенос периода, XML и сброс выбора при смене ящика',async()=>{
 const {root,c,A,B,views,calls}=fixture();await c.load.fire();
 const [one,two]=c.folders.children;
 a.deepEqual([one.textContent,two.textContent],['Группа 1','Группа 2']);
 await one.fire();busy(root,c,day,next,1);await two.fire();busy(root,c,day,next,2);
 const old=c.actions.children;await old[2].fire();
 const end='2026-03-03',from=utc(next),to=utc(end);
 busy(root,c,next,end,2);a.deepEqual([c.first.value,c.last.value],[next,next]);
 const xml='<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
  '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>'+
  '<t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  '<m:ParentFolderIds><t:FolderId Id="private-A&amp;2"/></m:ParentFolderIds></m:FindItem>';
 a.deepEqual(views[2],[A.handles.get('private-key2'),'private-A&2',from,to,xml]);
 const before=calls.length;for(const button of [one,two,...old])await button.fire();a.equal(calls.length,before);
 c.filter.edit('2');const stale=[...c.folders.children,...c.actions.children];
 c.mail.edit('1','change');empty(c);await c.load.fire();const b=c.folders.children[0];
 await b.fire();busy(root,c,next,end,1);a.equal(views[3][0],B.handles.get('private-key1'));
 c.mail.edit('0','change');empty(c);await c.load.fire();
 const count=calls.length;for(const button of [...stale,b])await button.fire();a.equal(calls.length,count);
 await c.folders.children[0].fire();busy(root,c,next,end,1);
 a.deepEqual(views.map(v=>v[1]),['private-A&1','private-A&2','private-A&2','private-B&1','private-A&1']);
});
for(const phase of ['чтения','публикации'])test('Отзыв во время '+phase+': старые обработчики инертны',async()=>{
 const {root,screen,c,state,calls,A}=fixture();await c.load.fire();
 const [one,two]=c.folders.children;await one.fire();busy(root,c,day,next,1);
 const old=[c.load,one,two,...c.actions.children];let count;
 function revoke(){count=calls.length;screen.revoke();}
 if(phase==='чтения'){
  const started=Promise.withResolvers(),gate=Promise.withResolvers();
  state.pause=reply=>{started.resolve(true);return gate.promise.then(()=>reply);};
  const pending=two.fire();a.equal(await Promise.race([started.promise,pending]),true);
  revoke();empty(c);empty(controls(root));gate.resolve();await pending;delete state.pause;
 }else{
  c.list.onText=text=>{if(text)revoke();};await two.fire();
 }
 a.ok(count);empty(c);const fresh=controls(root);empty(fresh);a.equal(fresh.mail.children.length,1);
 c.mail.edit('0','change');c.first.edit(next);fresh.mail.edit('0','change');await fresh.load.fire();
 for(const button of old)await button.fire();screen.render();empty(c);empty(fresh);a.equal(calls.length,count);
 screen.rebind([A]);const rebound=controls(root);rebound.mail.edit('0','change');await rebound.load.fire();
 for(const button of old)await button.fire();a.equal(calls.length,count+1);
 await rebound.folders.children[0].fire();busy(root,rebound,day,next,1);
});
