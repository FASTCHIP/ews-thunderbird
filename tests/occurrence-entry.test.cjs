'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

const owner='organizer@dept.invalid',id='exception-opaque-17',seriesId='series-opaque-42';
const date='2030-12-09',siblingDate='2030-12-16';
// Перенесённое исключение: дата слота отличается от отображаемой даты.
const old={start:'2030-12-10T12:00:00.000Z',end:'2030-12-10T13:00:00.000Z'};
const change={start:'2030-12-10T14:00:00.000Z',end:'2030-12-10T15:00:00.000Z'};
const row={id,title:'Серия',a:old.start,organizer:{address:owner},guests:['guest@dept.invalid']};
const singleId='single-opaque-23';
const fault=code=>Object.assign(new Error(code),{code});
const run=(ctx,file)=>vm.runInContext(fs.readFileSync('xpi/'+file,'utf8'),ctx,{filename:file});

function dom(){
 const nodes=new Map(),buttons=[];
 const el=()=>({value:'',textContent:'',hidden:false,disabled:false,dataset:{},children:[],
  get selectedOptions(){return this.children.filter(n=>n.value===this.value).slice(0,1);},
  append(...n){this.children.push(...n);},replaceChildren(...n){this.children=n;},
  addEventListener(name,fn){this['on'+name]=fn;}});
 function $(id){
  if(!nodes.has(id)){
   const n=el();n.hidden=['orgPanel','personalForm','replyPanel','review'].includes(id);
   if(id==='orgRoster')n.tBodies=[el()];
   nodes.set(id,n);
  }
  return nodes.get(id);
 }
 for(const id of ['tabOrg','orgLoad','occPreview','occCancelPreview','send','cancel'])buttons.push($(id));
 return {$,document:{getElementById:$,createElement:()=>el(),querySelectorAll:s=>s==='button'?buttons:[]}};
}

async function harness({missingUid=false,includeSingle=false}={}){
 const {$,document}=dom(),calls=[],ews=[],writes=[];
 const b={key:owner,email:owner,rows:[{...row}]};
 const master={id:seriesId,ck:'ck',itemType:'RecurringMaster',folder:'cal',uid:'series-uid',
  organizer:owner,subject:'Мастер серии',location:'Переговорная',guests:row.guests,resources:[],exceptions:{modified:1,deleted:0},
  isMeeting:true,start:date+'T12:00:00.000Z',end:date+'T13:00:00.000Z',
  startTz:'UTC',recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:date}}};
 const exception={...old,id,itemType:'Exception',ck:'ock',uid:master.uid,organizer:owner,seriesId,recurrenceId:master.start,
  folder:'cal',subject:row.title,guests:row.guests};
 const sibling={...exception,id:'sibling-id',itemType:'Occurrence',recurrenceId:siblingDate+'T12:00:00.000Z',
  start:siblingDate+'T12:00:00.000Z',end:siblingDate+'T13:00:00.000Z'};
 const single={...old,id:singleId,itemType:'Single',ck:'sck',uid:'single-uid',organizer:owner,folder:'cal',
  subject:'Разовая встреча',guests:row.guests};
 if(includeSingle)b.rows.push({...row,id:single.id,title:single.subject,itemType:single.itemType});
 const items=new Map([master,exception,sibling,...(includeSingle?[single]:[])].map(item=>[item.id,item]));
 const wire={seriesRequest:item=>({item}),series:(_,req)=>items.get(req.item),
  occurrenceReadRequest:(item,ck,index)=>({item,ck,index}),occurrenceRead:(_,req)=>req.index===1?exception:sibling};
 const ctx=vm.createContext({document,location:{hash:''},MeetingWire:wire});
 for(const file of ['zones.js','core.js','recurrence.js','organizer-wire.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js'])run(ctx,file);
 const ctl=new ctx.OccurrenceController({binding:k=>k===owner?b:null,hash:v=>createHash('sha256').update(v).digest('hex')});
 ctl.io=async key=>{
  assert.equal(key,owner);
  return {b,read:async(op,req)=>{ews.push([op,req]);if(op!=='GetItem')writes.push(op);return req;}};
 };
 ctl.owned=async()=> 'cal';
 ctl.orgDetail=async(_ctx,itemId)=>{
  const d=items.get(itemId);
  assert.ok(d,`Неожиданный ItemId: ${itemId}`);
  const {id,uid,folder,organizer:org,itemType:type,ck,subject,location='',start,end}=d;
  return {id,uid:missingUid&&id===row.id?'':uid,folder,org,mine:'Organizer',type,recurring:type!=='Single',
   allDay:false,meeting:true,sent:true,cancelled:false,ck,subject,location,start,end,complete:true,
   att:d.guests.map(email=>({email,role:'Required',name:'',status:'Unknown',time:''})),modify:true,remove:true,cancelAction:true};
 };
 ctl.journal=async(_b,fn)=>fn({}).value;
 ctl.remember=(intent,view)=>({...view,token:'token-for-'+intent.id});
 let inspected;
 const methods={inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  refresh:k=>assert.equal(k,owner),
  orgList:k=>ctl.orgList(k),occPending:()=>[],orgInspect:async(k,i)=>inspected=await ctl.orgInspect(k,i),
  orgPreview:(...args)=>ctl.orgPreview(...args),
  occPreview:(k,i,p)=>ctl.occPreview(k,i,p),occCancelPreview:(k,i,p)=>ctl.occCancelPreview(k,i,p),
  meetConfirm:()=>{writes.push('meetConfirm');return {accepted:true,verified:true};}};
 ctx.browser={ewsReader:new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...JSON.parse(JSON.stringify(args))]);
  if(!Object.hasOwn(target,name))throw fault('Неожиданный вызов API: '+name);
  return target[name](...args);
 };}})};
 for(const file of ['roster-ui.js','planner-ui.js','organizer-ui.js','meetings.js'])run(ctx,file);
 await new Promise(resolve=>setImmediate(resolve));
 await $('tabOrg').onclick();
 assert.equal($('orgEvent').children[0].value,id);
 assert.equal($('orgEvent').children[0].dataset.start,old.start);
 $('orgEvent').value=$('orgEvent').children[0].value;
 $('orgEvent').onchange();
 function draft(day=date){
  $('occDate').value=day;
  $('occAudience').value='SendToNone';
  for(const [field,instant] of [['occStart',change.start],['occEnd',change.end]])
   $(field).value=vm.runInContext(`formatLocal(new Date(${JSON.stringify(instant)}))`,ctx);
 }
 return {$,b,calls,ews,writes,draft,api:ctx.browser.ewsReader,get inspected(){return inspected;}};
}

async function assertRefused(h,message){
 assert.match(h.$('status').textContent,message);
 assert.equal(h.$('review').hidden,true);
 await h.$('send').onclick();
 assert.deepEqual(h.writes,[]);
 assert.ok(!h.calls.some(([name])=>name==='meetConfirm'||name==='orgPreview'));
}

const listing=[['inspect'],['orgList',owner],['occPending',owner]];

test('загрузка и выбор строки серии не запускают предпросмотр',async()=>{
 const h=await harness();
 assert.deepEqual(h.calls,listing);
 assert.deepEqual(h.ews,[]);
 assert.equal(h.$('review').hidden,true);
});

test('явная кнопка передаёт исходный ItemId и дату слота, контроллер сохраняет SeriesId',async()=>{
 const h=await harness();h.draft();
 await h.$('occPreview').onclick();
 assert.deepEqual(h.calls,[...listing,['refresh',owner],['orgList',owner],['occPreview',owner,id,{scope:'occurrence',date,audience:'SendToNone',change}]]);
 assert.deepEqual(h.ews.map(([,req])=>req),[{item:id},{item:seriesId},{item:seriesId,ck:'ck',index:1}]);
 assert.equal(h.$('review').hidden,false,h.$('status').textContent);
 assert.match(h.$('reviewText').textContent,new RegExp(date));
 assert.match(h.$('reviewText').textContent,/только этого экземпляра/);
 assert.deepEqual(h.writes,[]);
 await h.$('send').onclick();
 assert.ok(h.calls.some(([name,token])=>name==='meetConfirm'&&token==='token-for-'+seriesId));
});

test('без исходного Id или даты слота предпросмотр и запись недоступны',async()=>{
 const h=await harness();h.draft('');
 await h.$('occPreview').onclick();
 await assertRefused(h,/Укажите исходную дату экземпляра/);
 h.draft();h.$('orgEvent').value='';
 await h.$('occPreview').onclick();
 await assertRefused(h,/Не удалось определить экземпляр серии/);
 assert.deepEqual(h.calls,listing);
 assert.deepEqual(h.ews,[]);
});

test('строка, исчезнувшая из списка, не передаётся в предпросмотр',async()=>{
 const h=await harness();h.draft();h.b.rows=[];
 await h.$('occPreview').onclick();
 await assertRefused(h,/Не удалось сопоставить экземпляр со строкой списка/);
 assert.deepEqual(h.calls,[...listing,['refresh',owner],['orgList',owner]]);
 assert.deepEqual(h.ews,[]);
});

test('другой слот той же серии не даёт подтвердить изменение или отмену',async()=>{
 const h=await harness();h.draft(siblingDate);
 for(const button of ['occPreview','occCancelPreview']){
  await h.$(button).onclick();
  // Выбранная строка — исключение с другим RecurrenceId, поэтому теперь отказ даёт сам
  // контроллер (идентичность экземпляра), а не сверка строки в UI.
  await assertRefused(h,/Предпросмотр экземпляра не получен.*SlotChanged/);
  assert.equal(h.ews.at(-1)[1].index,2);
 }
});

test('одинаковое начало двух строк не подменяет идентификатор экземпляра',async()=>{
 const h=await harness();h.draft();h.b.rows.push({...row,id:'another-id'});
 await h.$('occPreview').onclick();
 await assertRefused(h,/Нельзя однозначно определить экземпляр/);
 assert.deepEqual(h.calls,[...listing,['refresh',owner],['orgList',owner]]);
 assert.deepEqual(h.ews,[]);
});

test('строка серии без UID не открывает редактор или карточку мастера',async()=>{
 const h=await harness({missingUid:true});
 await h.$('orgLoad').onclick();
 await assertRefused(h,/OrganizerSeries/);
 assert.equal(h.$('orgEdit').hidden,true);
 assert.equal(h.$('orgCancelBox').hidden,true);
 assert.deepEqual(h.calls,[...listing,['orgInspect',owner,id]]);
 assert.equal(h.$('orgDetail').hidden,true);
 assert.deepEqual(h.ews,[]);
});

test('открытие строки серии показывает мастера, но orgPreview отвергает эту строку',async()=>{
 const h=await harness();
 await h.$('orgLoad').onclick();
 const d=h.inspected;
 assert.equal(d?.kind,'seriesReadOnly',h.$('status').textContent);
 assert.deepEqual([d.id,d.owner,d.subject,d.location,d.start,d.end,d.startTz],
  [seriesId,owner,'Мастер серии','Переговорная',date+'T12:00:00.000Z',date+'T13:00:00.000Z','UTC']);
 assert.deepEqual(d.recurrence,{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:date}});
 assert.deepEqual([...d.roster.addresses],row.guests);
 assert.equal(d.roster.complete,false);
 assert.equal(h.$('orgDetail').hidden,false);
 assert.match(h.$('orgAbout').textContent,/Мастер серии — изменение темы и места/);
 assert.equal(d.pending,false);
 assert.match(d.stamp,/^[a-f0-9]{64}$/);
 assert.match(h.$('orgAbout').textContent,/2030-12-09 12:00:00/);
 assert.equal(h.$('orgEdit').hidden,true);
 assert.equal(h.$('orgCancelBox').hidden,true);
 assert.equal(h.$('review').hidden,true);
 assert.deepEqual(h.calls,[...listing,['orgInspect',owner,id]]);
 await assert.rejects(h.api.orgPreview(owner,h.$('orgEvent').value,undefined,'cancel',{reason:''},{}),{code:'OrganizerSeries'});
 assert.deepEqual(h.ews,[['GetItem',{item:id}],['GetItem',{item:seriesId}]]);
 assert.deepEqual(h.writes,[]);
});

test('разовая встреча по-прежнему открывает редактор и допускает предпросмотр',async()=>{
 const h=await harness({includeSingle:true}),select=h.$('orgEvent');
 select.value=select.children.find(option=>option.value===singleId).value;
 select.onchange();
 await h.$('orgLoad').onclick();
 const d=h.inspected;
 assert.equal(d?.id,singleId,h.$('status').textContent);
 assert.equal(Object.hasOwn(d,'kind'),false);
 assert.match(d.stamp,/^[a-f0-9]{64}$/);
 assert.equal(h.$('orgEdit').hidden,false);
 assert.equal(h.$('orgCancelBox').hidden,false);
 assert.equal(h.$('orgSubject').value,'Разовая встреча');
 const v=await h.api.orgPreview(owner,singleId,d.stamp,'cancel',{reason:''},{});
 assert.equal(v.kind,'cancel');
 assert.equal(v.token,'token-for-'+singleId);
 assert.deepEqual(h.ews,[]);
 assert.deepEqual(h.writes,[]);
});
