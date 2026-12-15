'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedView}=require(resolve('xpi/shared-view.js'));
const at=h=>`2024-01-01T${String(h).padStart(2,'0')}:00:00.000Z`;
const interval=(lo,hi)=>({start:at(lo),end:at(hi)});
const busy=(...intervals)=>({state:'busy',intervals});
const unknown={state:'unknown',intervals:[]};
function fixture(){
 const A={ownerSmtp:'a@dept.invalid',FolderId:'Ab',gen:0};
 const B={ownerSmtp:'b@dept.invalid',FolderId:'ab',gen:0};
 const source={
  allowed:true,
  binding:key=>({A,B})[key],
  identityRows:({ownerSmtp,FolderId})=>[{ownerSmtp,FolderId}],
  folderRows({FolderId}){return [{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',this.allowed]]}];},
  events:b=>b===A?[interval(1,8)]:[interval(10,12)],
  calendarView(b,folderId,from,to){
   const items=this.events(b).map(event=>Object.assign(event,{folderId,cancelled:false,busy:'Busy'}));
   return {folderId,from,to,includesLastItemInRange:true,totalItemsInView:items.length,items};
  }
 };
 const view=createSharedView(source);
 const run=(key='A',lo=2,hi=14)=>view.refresh(key,at(lo),at(hi));
 return {source,view,run,A};
}
function pauseNext(source){
 const read=source.calendarView;
 let signal,release;
 const started=new Promise(resolve=>{signal=resolve;});
 source.calendarView=function(...args){
  this.calendarView=read;
  const page=read.apply(this,args);
  return new Promise(resolve=>{release=()=>resolve(page);signal();});
 };
 return {started,finish:()=>release()};
}

test('parallel mailboxes, shifted window and binding invalidation stay independent',async()=>{
 const {source,view,run,A}=fixture();
 const first=busy(interval(2,8)),second=busy(interval(10,12));
 a.deepEqual(await Promise.all([run(),run('B')]),[first,second]);
 a.deepEqual(view.row('A'),first);
 const gate=pauseNext(source),pending=run('A',5,7);
 a.deepEqual(view.row('A'),unknown);
 await gate.started;
 a.deepEqual(view.row('A'),unknown);
 a.deepEqual(view.row('B'),second);
 gate.finish();
 a.deepEqual(await pending,busy(interval(5,7)));
 a.deepEqual(view.row('A'),busy(interval(5,7)));
 A.gen++;
 a.deepEqual(view.row('A'),unknown);
 a.deepEqual(view.row('B'),second);
});
test('merge only overlaps and touches, without reading private fields or sharing output',async()=>{
 const {source,view,run}=fixture();let hits=0;
 source.events=()=>[interval(11,15),interval(6,8),interval(4,6),interval(1,5),
  {...interval(3,4),get subject(){hits++;throw Error();},get body(){hits++;throw Error();}}];
 const expected=busy(interval(2,8),interval(11,14));
 const result=await run();
 a.deepEqual(result,expected);
 result.intervals[0].end=at(10);
 const next=view.row('A');
 a.deepEqual(next,expected);
 next.intervals.length=0;
 a.deepEqual(view.row('A'),expected);
 a.equal(hits,0);
});
test('missing, empty and revoked during refresh are unknown, never free',async()=>{
 const {source,view,run}=fixture();
 a.deepEqual(view.row('missing'),unknown);
 a.deepEqual(await run('missing'),unknown);
 a.deepEqual(await run(),busy(interval(2,8)));
 const gate=pauseNext(source),pending=run();
 await gate.started;
 source.allowed=false;gate.finish();
 a.deepEqual(await pending,unknown);
 a.deepEqual(view.row('A'),unknown);
 source.allowed=true;
 a.deepEqual(await run(),busy(interval(2,8)));
 source.events=()=>[];
 a.deepEqual(await run(),unknown);
 a.deepEqual(view.row('A'),unknown);
});
for(const reset of [false,true])test(`late refresh cannot borrow replacement (reset=${reset})`,async()=>{
 const {source,view,run}=fixture();
 const gate=pauseNext(source),old=run();
 await gate.started;
 if(reset)view.reset('A');
 const replacement=busy(interval(4,6));
 a.deepEqual(await run('A',4,6),replacement);
 gate.finish();
 a.deepEqual(await old,unknown);
 a.deepEqual(view.row('A'),replacement);
 view.reset('A');
 a.deepEqual(view.row('A'),unknown);
});
test('reset alone invalidates an outstanding refresh',async()=>{
 const {source,view,run}=fixture();
 const gate=pauseNext(source),old=run();
 await gate.started;
 view.reset('A');gate.finish();
 a.deepEqual(await old,unknown);
 a.deepEqual(view.row('A'),unknown);
});

const {createSharedView:screenView}=require(resolve('xpi/shared-comparison-screen.js'));
function element(tag){
 const events={};
 return {tag,value:'',children:[],textContent:'',ownerDocument:{createElement:element},
  setAttribute(k,v){this[k]=v;},replaceChildren(...nodes){this.children=nodes;},
  addEventListener(k,f){events[k]=f;},edit(v){this.value=v;events.change();},click(){return events.click();}};
}
function screens(){
 const root=element('div'),calls=[],state={};
 const day='2024-01-01',from=at(0),to='2024-01-02T00:00:00.000Z';
 const success={ResponseClass:'Success',ResponseCode:'NoError'};
 function freeze(value){
  if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
  return value;
 }
 function mailbox(label){
  const scope={readerSmtp:label+'@local.invalid',gen:1};
  const rows=['A','B'].map(key=>({key:'key'+key,label:'Календарь '+key,ownerSmtp:key.toLowerCase()+'@local.invalid',FolderId:key}));
  const handles=rows.map(({ownerSmtp,FolderId})=>({...scope,ownerSmtp,FolderId}));
  const catalogDriver={binding:()=>scope,page(...args){
   calls.push(['page',...args]);return {...scope,offset:0,complete:true,rows:rows.map(r=>({...r}))};
  }};
  const readDriver={binding:key=>handles[rows.findIndex(row=>row.key===key)],identity(...args){
   calls.push(['identity',...args]);const {ownerSmtp,FolderId}=args[0];
   return freeze({...scope,status:'Success',identity:{ownerSmtp,FolderId}});
  },folder(...args){
   calls.push(['folder',...args]);const CalendarFolder={FolderId:{Id:args[0].FolderId},FolderClass:'IPF.Appointment',EffectiveRights:[['Read','true']]};
   return freeze({...scope,ResponseMessages:[{GetFolderResponseMessage:{...success,Folders:[{CalendarFolder}]}}]});
  },calendarView(...args){
   calls.push(['view',...args]);const folderId=args[1];
   const CalendarItem={ItemId:{Id:'event'},ParentFolderId:{Id:folderId},Start:at(1),End:at(2),IsCancelled:'false',LegacyFreeBusyStatus:'Busy'};
   const RootFolder={Items:[{CalendarItem}],TotalItemsInView:'1',IncludesLastItemInRange:'true'};
   const result=freeze({...scope,folderId,from,to,ResponseMessages:[{FindItemResponseMessage:{...success,RootFolder}}]});
   return state.pause?.(result)??result;
  }};
  const reads=handles.map(h=>{
   const proof=[['identity',h],['folder',h]];
   return [...proof,['view',h,h.FolderId,from,to],...proof];
  });
  return {entry:{label,binding:{...scope},catalogDriver,readDriver},page:['page',scope,0],reads};
 }
 const one=mailbox('one'),two=mailbox('two'),entries=[one.entry,two.entry];
 const view=screenView(root,entries),[mail,mode,host]=root.children;
 function trace(...expected){a.deepEqual(calls.splice(0),expected);}
 return {root,view,entries,one,two,mail,mode,host,day,trace,state};
}
test('Единый экран: режимы, ящики, точные чтения и очистка',async()=>{
 const {root,view,one,two,mail,mode,host,day,trace}=screens();
 a.deepEqual(root.children.map(n=>n.tag),['select','select','div']);
 a.deepEqual([mail['aria-label'],mode['aria-label']],['Почтовый ящик','Режим']);
 a.deepEqual(mail.children.map(n=>n.value),['','0','1']);
 a.deepEqual(mode.children.map(n=>n.value),['single','compare']);
 a.equal(mode.value,'single');view.render();a.deepEqual(host.children,[]);
 mail.edit('0');a.deepEqual(host.children.map(n=>n.tag),['input','input','button','div','div','pre','div','div','pre','input']);
 const [first,last,load,buttons,,list,actions,selection,daily,filter]=host.children;
 first.edit(day);last.edit(day);trace();await load.click();trace(one.page);
 const old=buttons.children[0];await old.click();trace(...one.reads[0]);
 a.equal(list.textContent,`${at(1)} — ${at(2)}`);a.ok(daily.textContent);a.equal(filter.type,'search');
 mode.edit('compare');a.equal(mail.value,'0');a.equal(buttons.children.length+actions.children.length,0);
 for(const n of [list,selection,daily])a.equal(n.textContent,'');
 await old.click();await load.click();trace();
 const previous=host.children[0];mail.edit('1');a.equal(mode.value,'compare');await previous.click();trace();
 a.deepEqual(host.children.map(n=>n.tag),['button','select','select','input','input','button','div','pre','pre','pre','button','button','input','input','pre','input','input','div']);
 const [open,x,y,start,end,compare,,left,right,common]=host.children;
 await open.click();trace(two.page,two.page);x.edit('0');y.edit('1');start.edit(day);end.edit(day);trace();
 await compare.click();trace(...two.reads.flat());
 for(const n of [left,right,common])a.ok(n.textContent.includes(at(1)));
 mode.edit('single');await compare.click();await open.click();trace();
 for(const n of [left,right,common,x,y])a.equal(n.value||n.textContent,'');
 a.deepEqual(host.children[3].children,[]);mail.edit('');a.deepEqual(host.children,[]);
});
test('Единый экран: исходный массив и необратимость отзыва между режимами',async()=>{
 const {entries,view,one,mail,mode,host,day,trace}=screens();
 mail.edit('0');const [first,last,load]=host.children;first.edit(day);last.edit(day);
 await load.click();trace(one.page);entries[0]={...one.entry};view.render();entries[0]=one.entry;
 mode.edit('compare');await host.children[0].click();trace();
 view.rebind([one.entry,one.entry]);mail.edit('1');mode.edit('single');a.deepEqual(host.children,[]);
});
test('Единый экран: вложенный выбор при смене режима, поздний ответ и отзыв',async()=>{
 const {view,entries,root,mail,mode,host,day,trace,one,two,state}=screens();
 mail.edit('0');const [first,last,load,buttons,,list]=host.children;
 first.edit(day);last.edit(day);await load.click();trace(one.page);
 const gate=Promise.withResolvers(),entered=Promise.withResolvers();
 state.pause=result=>{entered.resolve(true);return gate.promise.then(()=>result);};
 const pending=buttons.children[0].click();a.equal(await Promise.race([pending,entered.promise]),true);trace(...one.reads[0].slice(0,3));
 let nested;
 Object.defineProperty(list,'textContent',{set(){mail.edit('1');nested=host.children[0];},get(){return '';}});
 mode.edit('compare');a.ok(nested);a.equal(host.children[0],nested);await nested.click();trace(two.page,two.page);
 gate.resolve();await pending;view.render();trace();a.equal(host.children[0],nested);
 view.rebind(entries);mode.edit('single');mail.edit('0');await nested.click();trace();a.deepEqual(host.children,[]);
 const [next,selector,body]=root.children;next.edit('0');const stale=body.children[2];
 view.revoke();next.edit('1');selector.edit('compare');await stale.click();view.render();trace();a.deepEqual(body.children,[]);
});
