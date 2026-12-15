'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {resolve}=require('node:path');
const {getFolderReply}=require(resolve('xpi/shared-get-folder.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const {createSharedScreen}=require(resolve('xpi/shared-screen.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const scope={readerSmtp:'reader@example.invalid',gen:8};
const ownerSmtp='owner@example.invalid',FolderId='private-folder',key='private-key';
const binding={...scope,ownerSmtp,FolderId};
const day='2026-04-10',time=h=>`${day}T${h}:00:00.000Z`;
const from=time('00'),to='2026-04-11T00:00:00.000Z',interval=`${time('09')} — ${time('10')}`;
const proof=[['identity',binding],['folder',binding]];
const full=[...proof,['calendarView',binding,FolderId,from,to],...proof];

// Проверяем обработку раздельных снимков, а не свежесть данных на сервере.
function freeze(value){
 if(value&&typeof value==='object'){
  Object.values(value).forEach(freeze);Object.freeze(value);
 }
 return value;
}
function snapshot({readerSmtp=scope.readerSmtp,gen=scope.gen,id=FolderId,read='true',extra=[]}={}){
 const CalendarFolder={FolderId:{Id:id},FolderClass:'IPF.Appointment',
  EffectiveRights:[['Read',read],['Modify','true'],['ViewPrivateItems','true'],...extra]};
 return freeze({readerSmtp,gen,ResponseMessages:[{GetFolderResponseMessage:{
  ResponseClass:'Success',ResponseCode:'NoError',Folders:[{CalendarFolder}]}}]});
}
function dom(){
 const nodes=[];
 function createElement(tag){
  const events=new Map();let text='';
  const node={tag,ownerDocument:{createElement},children:[],history:[],attrs:{},value:'',
   addEventListener(k,f){events.set(k,f);},fire(k='click'){return events.get(k)();},
   setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...children){this.children=children;},
   get textContent(){return text;},set textContent(v){this.history.push(v);text=v;}};
  nodes.push(node);return node;
 }
 return {root:createElement('div'),nodes};
}
async function open(){
 const {root,nodes}=dom(),calls=[],folders=[];
 const traps=Object.fromEntries(['send','sendOnBehalf','create','update','delete','write']
  .map(name=>[name,(...args)=>calls.push([name,...args])]));
 const driver={...traps,binding:()=>scope,page(...args){
  calls.push(['page',...args]);
  return {...scope,offset:0,complete:true,rows:[{key,label:'Группа',ownerSmtp,FolderId}]};
 }};
 const source=createSharedSource({...traps,binding:k=>k===key?binding:null,
  identity(...args){
   calls.push(['identity',...args]);
   return {...scope,status:'Success',operation:'identity',rows:[{ownerSmtp,FolderId}]};
  },
  folder(...args){
   calls.push(['folder',...args]);
   const {raw,gate}=folders.shift();
   if(!gate)return getFolderReply(raw);
   gate.entered.resolve(true);
   return gate.release.promise.then(()=>getFolderReply(raw));
  },
  calendarView(...args){
   calls.push(['calendarView',...args]);
   const items=[{folderId:FolderId,start:time('09'),end:time('10'),busy:'Busy',cancelled:false,
    Subject:'private-subject',Location:'private-room',Body:'private-body'}];
   return {...scope,status:'Success',operation:'calendarView',page:{folderId:FolderId,from,to,
    includesLastItemInRange:true,totalItemsInView:1,items}};
  }});
 const screen=createSharedScreen(root,[{source,driver,...scope,label:'Ящик'}]);
 const [mail,first,last,load,buttons,status,list]=root.children;
 mail.value=mail.children[1].value;mail.fire('change');first.value=last.value=day;first.fire('input');
 await load.fire();
 async function review(){
  const decision=await policy.recheck(scope.readerSmtp,ownerSmtp,FolderId,{...traps,
   binding:()=>source.binding(key),now:()=>15,evidence:()=>({actorSmtp:'reader@example.invalid',
    ownerSmtp:'owner@example.invalid',FolderId:'private-folder',calendarPermission:'Editor',
    sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false})});
  a.equal(decision,'review-required');
 }
 function check(trace,visible=false){
  a.deepEqual(calls,[['page',scope,0],...trace]);
  a.deepEqual(buttons.children.map(n=>n.textContent),['Группа']);
  a.equal(status.textContent,visible?'Занято (UTC). Остальное неизвестно.':'Нет данных');
  a.equal(list.textContent,visible?interval:'');
  for(const n of nodes)a.doesNotMatch(JSON.stringify([n.history,n.attrs,n.value,n.innerHTML]),
   /private-|@example|review-required|Editor|sendOnBehalf|свободно/i);
 }
 function select(first,second,gate){
  folders.push({raw:snapshot(first)});
  if(second!==null)folders.push({raw:snapshot(second),gate});
  return buttons.children[0].fire();
 }
 function emptySince(index){a.ok(list.history.slice(index).every(text=>text===''));}
 await review();check([]);
 return {select,check,review,render:screen.render,emptySince,list};
}

const denied={read:'false'};
for(const [name,change] of Object.entries({readerSmtp:{readerSmtp:'other@example.invalid'},
 gen:{gen:9},FolderId:{id:'private-other'},'отзыв Read':denied,
 'дубликат Read':{extra:[['Read','true']]},'битый Read':{read:'yes'},
 'битое соседнее право':{extra:[['Delete','maybe']]}})){
 for(const n of [1,2])test(`review-required не заменяет GetFolder №${n}: ${name}`,async()=>{
  const f=await open();
  if(n===1)await f.select(change,null);else await f.select({},change);
  f.render();f.check(n===1?proof:full);f.emptySince(0);
 });
}
async function published(){
 const f=await open();await f.select();f.check(full,true);
 a.ok(f.list.history.every(text=>text===''||text===interval));
 await f.review();f.check(full,true);return f;
}
test('повторный выбор сразу очищает интервалы; второй GetFolder отзывает Read',async()=>{
 const f=await published();
 const gate={entered:Promise.withResolvers(),release:Promise.withResolvers()};
 const job=f.select({},denied,gate);
 a.equal(f.list.textContent,'');a.equal(f.list.history.at(-1),'');
 const mark=f.list.history.length;
 a.equal(await Promise.race([gate.entered.promise,job]),true);
 f.check([...full,...full]);
 gate.release.resolve();await job;f.render();f.check([...full,...full]);f.emptySince(mark);
});
test('поздний успешный второй GetFolder не возвращает интервалы после нового отказа',async()=>{
 const f=await published();
 const gate={entered:Promise.withResolvers(),release:Promise.withResolvers()};
 const old=f.select({},{},gate);
 a.equal(f.list.textContent,'');const mark=f.list.history.length;
 a.equal(await Promise.race([gate.entered.promise,old]),true);
 f.check([...full,...full]);
 await f.select(denied,null);
 const trace=[...full,...full,...proof];f.check(trace);
 await f.review();gate.release.resolve();await old;f.check(trace);
 f.render();f.check(trace);f.emptySince(mark);
});
