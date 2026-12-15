'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedScreen}=require(resolve('xpi/shared-screen.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const policy=require(resolve('xpi/delegate-policy.js'));

const day='2026-03-01',utc=h=>`${day}T${h}:00:00.000Z`;
const from=utc('00'),to='2026-03-02T00:00:00.000Z';
const key='hidden-key',label='Группа';
const page=[['page',0]];
const proof=(id,read)=>[['identity',id],['folder',id,read]];
const waiting=id=>[...page,...proof(id,true),['calendarView',id,from,to]];
const full=id=>[...waiting(id),...proof(id,true)];

function element(tag){
 const events=new Map();let text='';
 return {tag,ownerDocument:{createElement:element},children:[],attrs:{},value:'',history:[],
  setAttribute(k,v){this.attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;},
  addEventListener(k,f){events.set(k,f);},fire(k='click'){return events.get(k)();},
  get textContent(){return text;},set textContent(v){text=v;this.history.push(v);this.onText?.();},
  tree(){return [this,...this.children.flatMap(n=>n.tree())];}
 };
}
async function open(name,read,start,end){
 const root=element('div'),calls=[],writes=[];
 const write=op=>(...args)=>writes.push([op,...args]);
 const traps=Object.fromEntries(['send','sendOnBehalf','create','update','delete','write'].map(op=>[op,write(op)]));
 const readerSmtp=name+'@local.invalid',gen=7,scope={readerSmtp,gen};
 const ownerSmtp='owner@local.invalid',FolderId='hidden-'+name,handle={...scope,ownerSmtp,FolderId};
 const state={read,checks:0};
 const driver={...traps,binding(){state.checks++;state.onCheck?.();return scope;},
  page(b,offset){calls.push(['page',offset]);return {...b,offset,complete:true,rows:[{key,label,ownerSmtp,FolderId}]};}};
 const reply=operation=>({...scope,operation,status:'Success'});
 const source=createSharedSource({...traps,
  binding(k){state.checks++;return k===key?handle:null;},
  identity(b){calls.push(['identity',b.FolderId]);return {...reply('identity'),rows:[{ownerSmtp,FolderId}]};},
  folder(b){
   calls.push(['folder',b.FolderId,state.read]);state.right=['Read',state.read];
   return {...reply('folder'),rows:[{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[state.right]}]};
  },
  calendarView(b,folderId,from,to){
   calls.push(['calendarView',folderId,from,to]);
   const items=[{folderId,start,end,busy:'Busy',cancelled:false,Subject:'hidden-subject'}];
   const result={...reply('calendarView'),page:{folderId,from,to,items,includesLastItemInRange:true,totalItemsInView:1}};
   if(!state.gate)return result;
   const gate=state.gate;delete state.gate;gate.entered.resolve(true);
   return gate.release.promise.then(()=>result);
  }});
 const {render}=createSharedScreen(root,[{source,driver,readerSmtp,gen,label:'Ящик'}]);
 const [mail,first,last,load,buttons,status,list]=root.children;
 mail.value=mail.children[1].value;mail.fire('change');first.value=last.value=day;first.fire('input');
 await load.fire();
 const choice=()=>buttons.children[0];
 function check(trace,busy=false){
  a.deepEqual(writes,[]);a.deepEqual(calls,trace);
  a.deepEqual(buttons.children.map(n=>n.textContent),[label]);
  a.equal(status.textContent,busy?'Занято (UTC). Остальное неизвестно.':'Нет данных');
  a.equal(list.textContent,busy?`${start} — ${end}`:'');
  for(const n of root.tree())a.doesNotMatch(JSON.stringify([n.value,n.attrs,n.history,n.innerHTML]),/hidden-|@local|review-required|свободно/i);
  for(const v of list.history)a.ok(v===''||v===`${start} — ${end}`);
 }
 async function review(){
  const decision=await policy.recheck(readerSmtp,ownerSmtp,FolderId,{...traps,binding:()=>source.binding(key),now:()=>15,
   evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
    validFromMs:10,expiresAtMs:20,revoked:false})});
  a.equal(decision,'review-required');
 }
 function deny(){state.read=false;state.right[1]=false;}
 check(page);
 return {state,choice,render,review,deny,check,status,list,first,id:FolderId};
}
async function pair(read=true){
 const A=await open('a',read,utc('09'),utc('10')),B=await open('b',true,utc('15'),utc('16'));
 await B.choice().fire();B.check(full(B.id),true);
 const checks=B.state.checks,button=B.choice(),count=B.list.history.length;
 function isolated(){
  B.check(full(B.id),true);a.equal(B.choice(),button);a.equal(B.state.checks,checks);a.equal(B.list.history.length,count);
 }
 return {A,isolated};
}

test('одинаковые ключи и названия: review-required и Read соседнего экрана не дают Read',async()=>{
 const {A,isolated}=await pair(false);await A.review();await A.choice().fire();A.render();
 A.check([...page,...proof(A.id,false)]);isolated();
});
for(const restore of [false,true])test(`отзыв во время calendarView, восстановление до ответа: ${restore}`,async()=>{
 const {A,isolated}=await pair();
 const entered=Promise.withResolvers(),release=Promise.withResolvers();A.state.gate={entered,release};
 const job=A.choice().fire();a.equal(await Promise.race([entered.promise,job]),true);
 const prefix=waiting(A.id);A.check(prefix);await A.review();A.deny();A.render();A.check(prefix);isolated();
 if(restore)A.state.right[1]=A.state.read=true;
 release.resolve();await job;A.render();isolated();A.check(prefix);
 a.ok(A.list.history.every(v=>v===''));
});
test('после публикации render очищает интервалы; прежняя кнопка требует нового Read',async()=>{
 const {A,isolated}=await pair(),old=A.choice(),trace=full(A.id);
 await old.fire();A.check(trace,true);await A.review();A.deny();
 const mark=A.list.history.length;A.render();A.check(trace);isolated();
 await old.fire();const denied=[...trace,...proof(A.id,false)];A.check(denied);
 A.state.read=true;A.render();A.check(denied);isolated();a.ok(A.list.history.slice(mark).every(v=>v===''));
});
test('повторный вход из binding при render меняет период; снятый обработчик не обращается к источнику',async()=>{
 const {A,isolated}=await pair(),old=A.choice(),trace=full(A.id);
 await old.fire();A.check(trace,true);await A.review();A.deny();
 A.state.onCheck=()=>{delete A.state.onCheck;A.first.value='';A.render();A.first.value=day;A.render();};
 A.render();a.notEqual(A.choice(),old);A.check(trace);
 const before=A.state.checks;await old.fire();a.equal(A.state.checks,before);A.check(trace);isolated();
 await A.choice().fire();A.check([...trace,...proof(A.id,false)]);isolated();
});
test('вложенный render при выводе статуса: внешний вызов не возвращает отозванный интервал',async()=>{
 const {A,isolated}=await pair(),trace=full(A.id);
 await A.choice().fire();A.check(trace,true);await A.review();
 const mark=A.list.history.length;
 A.status.onText=()=>{delete A.status.onText;A.deny();A.render();A.check(trace);};
 A.render();isolated();A.check(trace);a.ok(A.list.history.slice(mark).every(v=>v===''));
});
