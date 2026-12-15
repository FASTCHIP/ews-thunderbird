'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedScreen}=require(resolve('xpi/shared-screen.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const day='2026-03-01',utc=h=>`${day}T${h}:00:00.000Z`;
const from=utc('00'),to='2026-03-02T00:00:00.000Z';
const scope={readerSmtp:'reader@local.invalid',gen:7};
const ownerSmtp='owner@local.invalid',FolderId='private-folder',key='private-key';
const identity=['identity',ownerSmtp,FolderId],folder=['folder',ownerSmtp,FolderId];
const read=[identity,folder,['calendarView',FolderId,from,to]],full=[...read,identity,folder];
const catalog=[['page',0]],unknown='Нет данных',busy='Занято (UTC). Остальное неизвестно.';

function fixture(){
 const history=[],writes=[];
 function element(tag){
  const events=new Map();let text='';
  return {tag,ownerDocument:{createElement:element},children:[],
   replaceChildren(...nodes){this.children=nodes;},
   addEventListener(k,f){events.set(k,f);},fire(k='click'){return events.get(k)();},
   setAttribute(k,v){history.push([tag,k,v]);if(tag==='pre'&&k==='aria-label'&&v==='Интервалы по дням (UTC)')tag='daily';},
   set value(v){this.val=v;history.push([tag,'value',v]);},get value(){return this.val;},
   set innerHTML(v){writes.push(['innerHTML',v]);},
   set textContent(v){text=v;history.push([tag,'text',v]);},get textContent(){return text;}
  };
 }
 const root=element('div');
 const traps=Object.fromEntries(['send','sendOnBehalf','create','update','delete','write'].map(op=>
  [op,(...args)=>writes.push([op,...args])]));
 function box(start,end,fault,pass){
  const handle={...scope,ownerSmtp,FolderId},binding={...scope},calls=[],state={checks:0};
  const driver={...traps,binding(){state.checks++;return binding;},page(b,offset){
   calls.push(['page',offset]);
   return {...scope,offset,complete:true,rows:[{key,label:'Группа',ownerSmtp,FolderId}]};
  }};
  const reply=operation=>({...scope,operation,status:'Success'});
  let identities=0,folders=0;
  const source=createSharedSource({...traps,
   binding(k){state.checks++;return k===key?handle:null;},
   identity(b){
    calls.push(['identity',b.ownerSmtp,b.FolderId]);
    const row={ownerSmtp:'owner@local.invalid',FolderId:'private-folder'};
    if(++identities===pass){
     if(fault==='нет ответа')return null;
     if(fault==='нет строки')return {...reply('identity'),rows:[]};
     if(fault==='другой владелец')row.ownerSmtp='other@local.invalid';
     if(fault==='другая папка')row.FolderId='private-other';
    }
    return {...reply('identity'),rows:[row]};
   },
   folder(b){
    calls.push(['folder',b.ownerSmtp,b.FolderId]);
    const EffectiveRights=++folders===pass&&fault==='нет Read'?[]:[['Read',true]];
    return {...reply('folder'),rows:[{FolderId,FolderClass:'IPF.Appointment',EffectiveRights}]};
   },
   calendarView(b,folderId,from,to){
    calls.push(['calendarView',folderId,from,to]);
    const items=[{folderId,start,end,busy:'Busy',cancelled:false,Subject:'private-subject'}];
    const result={...reply('calendarView'),page:{folderId,from,to,items,includesLastItemInRange:true,totalItemsInView:1}};
    if(!state.gate)return result;
    state.gate.entered.resolve(true);
    return state.gate.release.promise.then(()=>result);
   }
  });
  async function review(){
   const evidence=[];
   const decision=await policy.recheck(scope.readerSmtp,ownerSmtp,FolderId,{...traps,
    binding:()=>source.binding(key),now:()=>15,evidence(b){
     evidence.push(b);
     return {actorSmtp:'reader@local.invalid',ownerSmtp:'owner@local.invalid',FolderId:'private-folder',
      calendarPermission:'Editor',sendOnBehalf:true,validFromMs:10,expiresAtMs:20,revoked:false};
    }});
   a.equal(decision,'review-required');a.deepEqual(evidence,[handle,handle]);
  }
  return {dayText:`${day} ${start.slice(11,23)} — ${end.slice(11,23)}`,mailbox:{...scope,source,driver,label:'Ящик'},state,calls,review,interval:`${start} — ${end}`};
 }
 async function open(box){
  const [mail,first,last,load,buttons,status,list,,,daily]=root.children;
  mail.value=mail.children[1].value;mail.fire('change');first.value=last.value=day;first.fire('input');
  await load.fire();await box.review();
  a.deepEqual(buttons.children.map(n=>n.textContent),['Группа']);
  function check(trace,interval=''){
   a.deepEqual(box.calls,[...catalog,...trace]);a.deepEqual(writes,[]);
   a.equal(status.textContent,interval?busy:unknown);a.equal(list.textContent,interval);
   a.equal(daily.textContent,interval?box.dayText:'');
   a.doesNotMatch(JSON.stringify(history),/private-|@local|review-required|свободно/i);
   for(const [tag,k,v] of history){
    if(tag==='pre'&&k==='text')a.ok(v===''||v===interval,v);
    if(tag==='daily'&&k==='text')a.ok(v===''||interval&&v===box.dayText,v);
    if(!interval)a.doesNotMatch(String(v),/T\d\d:|Занято/);
   }
  }
  check([]);
  return {choice:buttons.children[0],status,list,check};
 }
 return {root,box,open,history};
}

for(const pass of [1,2])for(const fault of ['другой владелец','другая папка','нет ответа','нет строки','нет Read']){
 test(`review-required, проверка ${pass}: ${fault} — остановка без публикации`,async()=>{
  const f=fixture(),box=f.box(utc('09'),utc('10'),fault,pass);
  const screen=createSharedScreen(f.root,[box.mailbox]),ui=await f.open(box);
  const prefix=pass===1?[]:[...read];prefix.push(identity);
  if(fault==='нет Read')prefix.push(folder);
  await ui.choice.fire();ui.check(prefix);screen.render();ui.check(prefix);
 });
}

for(const delayed of [false,true])test(`rebind с теми же ключами: старый выбор, отложенный ответ: ${delayed}`,async()=>{
 const f=fixture(),A=f.box(utc('09'),utc('10')),B=f.box(utc('15'),utc('16'));
 const screen=createSharedScreen(f.root,[A.mailbox]),old=await f.open(A);
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 if(delayed)A.state.gate={entered,release};
 const job=old.choice.fire();
 if(delayed)a.equal(await Promise.race([entered.promise,job]),true);
 else await job;
 const pending=delayed?read:full;
 old.check(pending,delayed?'':A.interval);
 f.history.length=0;screen.rebind([B.mailbox]);
 const fresh=await f.open(B),checks=()=>[A.state.checks,B.state.checks],before=checks();
 await old.choice.fire();a.deepEqual(checks(),before);fresh.check([]);
 await fresh.choice.fire();fresh.check(full,B.interval);
 release.resolve();await job;screen.render();fresh.check(full,B.interval);
 a.deepEqual(A.calls,[...catalog,...pending]);
 a.equal(old.status.textContent,unknown);a.equal(old.list.textContent,'');
 a.doesNotMatch(JSON.stringify(f.history),/[T ]09:|[T ]10:/);
});
