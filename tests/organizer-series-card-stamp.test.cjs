'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {createHash}=require('node:crypto');

test('карточка мастера содержит версию и блокирует правку при pending без новых чтений SOAP',async()=>{
 const key='binding-key',owner='owner@dept.invalid',guest='guest@dept.invalid',folder='calendar-1';
 const master='series-master',single='single-meeting',start='2030-07-01T13:00:00Z',end='2030-07-01T14:00:00Z';
 const detail={id:master,folder,uid:'series-uid',org:owner,ck:'ck-master',type:'RecurringMaster',mine:'Organizer',
  recurring:true,allDay:false,meeting:true,sent:true,cancelled:false,subject:'Мастер серии',location:'Переговорная',
  start,end,att:[{role:'Required',email:guest}],complete:true,modify:true,remove:true,cancelAction:true};
 const standalone={...detail,id:single,uid:'single-uid',ck:'ck-single',type:'Single',recurring:false};
 const series={id:master,folder,uid:detail.uid,ck:detail.ck,itemType:detail.type,organizer:owner,isMeeting:true,
  allDay:false,cancelled:false,subject:detail.subject,location:detail.location,start,end,startTz:'UTC',
  recurrence:{type:'Daily',interval:1,range:{kind:'none',start:'2030-07-01'}},exceptions:{modified:0,deleted:0},
  guests:[guest],resources:[]};
 const env=vm.createContext({Intl,URL});
 for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller']){
  const path=`xpi/${name}.js`;
  vm.runInContext(readFileSync(path,'utf8'),env,{filename:path});
 }
 const b={key,email:owner,hash:'test-box',rows:[master,single].map(id=>({id,a:start,title:id,organizer:{address:owner},guests:[guest]}))};
 const calls=[],entries={};let journalReads=0;
 const ctl=new env.OrganizerController({hash:v=>createHash('sha256').update(v).digest('hex'),
  readJournal:async box=>{assert.equal(box,b);journalReads++;return {...entries};},
  saveJournal:async()=>assert.fail('Карточка записала журнал')});
 ctl.W={folderRequest:(_folder,mail)=>['folder',mail],parseFolder:(_parser,result)=>result,
  seriesRequest:id=>['series',id],series:(_parser,result)=>result};
 ctl.io=async seen=>{
  assert.equal(seen,key);
  return {b,async read(op,request){
   calls.push([op,request]);
   if(op==='GetFolder')return folder;
   if(op==='GetItem'&&request[0]==='series'&&request[1]===master)return series;
   if(op==='GetItem'&&request[0]==='detail')return request[1]===master?detail:standalone;
   assert.fail(`Неожиданный SOAP: ${op} ${request}`);
  }};
 };
 ctl.orgDetail=(ctx,id)=>ctx.read('GetItem',['detail',id]);
 const folderReads=[['GetFolder',['folder','']],['GetFolder',['folder',owner]]];
 const masterReads=[...folderReads,['GetItem',['detail',master]],['GetItem',['series',master]]];
 const card=await ctl.orgInspect(key,master);
 assert.equal(card.kind,'seriesReadOnly');
 assert.match(card.stamp,/^[a-f0-9]{64}$/);
 assert.equal(card.stamp,ctl.versionStamp(b,detail));
 assert.deepEqual([card.pending,card.canChange,card.canCancel],[false,true,true]);
 assert.deepEqual(calls,masterReads);
 assert.equal(journalReads,1);

 entries[ctl.guardKey(b,master)]={state:'pending',orgOp:'masterChange',item:master,at:Date.now()};
 const locked=await ctl.orgInspect(key,master);
 assert.deepEqual([locked.kind,locked.stamp,locked.pending,locked.canChange,locked.canCancel],
  ['seriesReadOnly',card.stamp,true,false,false]);
 assert.deepEqual(calls,[...masterReads,...masterReads]);
 assert.equal(journalReads,2);

 const singleCard=await ctl.orgInspect(key,single);
 assert.equal(Object.hasOwn(singleCard,'kind'),false);
 assert.deepEqual([singleCard.pending,singleCard.canChange,singleCard.canCancel],[false,true,true]);
 assert.deepEqual(calls,[...masterReads,...masterReads,...folderReads,['GetItem',['detail',single]]]);
 assert.equal(journalReads,3);
 assert.equal(ctl.previews.size,0);
});
