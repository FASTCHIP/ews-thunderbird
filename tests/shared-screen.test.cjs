'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const {createSharedScreen}=require(resolve('xpi/shared-screen.js'));
const day='2026-03-01',next='2026-03-02',label='<b>Группа</b>';
const utc=(d,h='00')=>`${d}T${h}:00:00.000Z`;
function element(tag){
 const events=new Map(),attrs={};
 return {tag,ownerDocument:{createElement:element},children:[],value:'',textContent:'',attrs,
  set innerHTML(value){a.fail('HTML');},
  setAttribute(k,v){attrs[k]=v;},replaceChildren(...nodes){this.children=nodes;},
  addEventListener(k,f){events.set(k,f);},fire(k='click'){return events.get(k)();},
  edit(value,event='input'){this.value=value;return this.fire(event);},
  tree(){return [this,...this.children.flatMap(node=>node.tree())];}
 };
}
function fixture(){
 const root=element('div'),trace=[];
 function box(name){
  const readerSmtp=name.toLowerCase()+'@local.invalid',gen=0,scope={readerSmtp,gen};
  const FolderId='private-'+name,ownerSmtp='owner@local.invalid',key='private-key';
  const handle={...scope,ownerSmtp,FolderId},state={scope,allowed:true};
  const driver={binding:()=>{state.checks=(state.checks||0)+1;state.onCheck?.();return state.scope;},page(binding,offset){
   trace.push([name,'page',offset]);
   const result={...scope,offset,complete:true,rows:[{key,label,ownerSmtp,FolderId}]};
   return state.page?state.page(result):result;
  }};
  const reply=operation=>({...scope,operation,status:'Success'});
  const source=createSharedSource({binding:k=>k===key?handle:null,
   identity(b){trace.push([name,'identity',b.FolderId]);return {...reply('identity'),rows:[{ownerSmtp,FolderId}]};},
   folder(b){
    trace.push([name,'folder',b.FolderId]);state.right=['Read',state.allowed];
    return {...reply('folder'),rows:[{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[state.right]}]};
   },
   calendarView(b,folderId,from,to){
    trace.push([name,'calendarView',folderId,from,to]);
    const date=from.slice(0,10),[start,end]=(name==='A'?['10','11']:['12','13']).map(h=>utc(date,h));
    const items=state.empty?[]:[{folderId,start,end,busy:'Busy',cancelled:false,Subject:'private-subject'}];
    const result={...reply('calendarView'),page:{folderId,from,to,includesLastItemInRange:true,totalItemsInView:items.length,items}};
    return state.view?state.view(result):result;
   }});
  return Object.assign(state,{source,driver,readerSmtp,gen,label:name});
 }
 const A=box('A'),B=box('B'),screen=createSharedScreen(root,[A,B]);
 const nodes=tag=>root.tree().filter(n=>n.tag===tag);
 const [mail]=nodes('select'),[first,last]=nodes('input'),[load]=nodes('button');
 const choice=()=>nodes('button')[1];
 function select(name){mail.edit(nodes('option').find(n=>n.textContent===name).value,'change');}
 function setup(){select('A');first.edit(day);last.edit(day);}
 function check(text='',status='Нет данных'){
  a.equal(nodes('pre')[0].textContent,text);
  a.equal(root.tree().find(n=>n.attrs.role==='status').textContent,status);
  for(const n of root.tree()){
   if(n.tag==='button'){a.equal(n.type,'button');a.ok(n.textContent);}
   a.doesNotMatch(JSON.stringify([n.value,n.textContent,n.attrs]),/private|@local|свободно/i);
  }
 }
 function busy(h='10',end='11',date=day){check(utc(date,h)+' — '+utc(date,end),'Занято (UTC). Остальное неизвестно.');}
 return {A,B,trace,screen,mail,first,last,load,select,setup,choice,check,busy,nodes};
}
const page=n=>[n,'page',0];
const proof=n=>[[n,'identity','private-'+n],[n,'folder','private-'+n]];
const read=(n,from=day,to=next)=>[...proof(n),[n,'calendarView','private-'+n,utc(from),utc(to)]];
const published=n=>[...read(n),...proof(n)];
function pause(box,key){
 const start=Promise.withResolvers(),gate=Promise.withResolvers();
 box[key]=reply=>{delete box[key];start.resolve();return gate.promise.then(()=>reply);};
 return {started:start.promise,release:gate.resolve};
}
test('явный выбор, проверка Read, отзыв доказательства и привязки при render',async()=>{
 const {A,trace,screen,mail,first,last,load,select,choice,check,busy}=fixture();
 a.equal(mail.value,'');a.equal(first.type,'date');a.equal(last.type,'date');
 a.deepEqual([mail,first,last].map(n=>n.attrs['aria-label']),['Ящик','С даты','По дату']);
 check();await load.fire();select('A');await load.fire();first.edit(day);last.edit(day);
 a.deepEqual(trace,[]);await load.fire();check();a.equal(choice().textContent,label);
 const old=choice();await old.fire();busy();A.right[1]=false;screen.render();check();
 await choice().fire();busy();A.scope={...A.scope};screen.render();check();a.equal(choice(),undefined);
 await old.fire();check();a.deepEqual(trace,[page('A'),...published('A'),...published('A')]);
});
test('Совпадающий фильтр перепроверяет Read без смены привязки и без нового запроса',async()=>{
 const {A,trace,setup,load,choice,busy,nodes,check}=fixture();setup();await load.fire();await choice().fire();busy();
 const search=nodes('input').find(n=>n.type==='search'),both=()=>nodes('pre').map(n=>n.textContent);
 a.deepEqual(both(),[utc(day,'10')+' — '+utc(day,'11'),day+' 10:00:00.000 — 11:00:00.000']);
 const right=A.right;a.deepEqual(right,['Read',true]);right[1]=false;
 search.edit('ГРУП');check();a.deepEqual(both(),['','']);a.equal(choice().textContent,label);
 right[1]=true;search.edit('');check();a.deepEqual(both(),['','']);a.deepEqual(trace,[page('A'),...published('A')]);
});
test('A → B → A: одинаковые ключи, старые кнопки и позднее чтение',async()=>{
 const {A,B,trace,setup,select,load,choice,check,busy}=fixture();setup();await load.fire();
 const old=choice();await old.fire();busy();select('B');check();a.equal(choice(),undefined);
 await load.fire();const b=choice(),before=B.checks;await old.fire();a.equal(B.checks,before);check();await b.fire();busy('12','13');
 select('A');await load.fire();await old.fire();await b.fire();check();
 const late=pause(A,'view'),job=choice().fire();await late.started;
 select('B');await load.fire();await choice().fire();busy('12','13');late.release();await job;busy('12','13');
 a.deepEqual(trace,[page('A'),...published('A'),page('B'),...published('B'),page('A'),...read('A'),page('B'),...published('B')]);
});
test('даты меняют билет; отказ и пустота не означают доступность',async()=>{
 const {A,trace,setup,first,last,load,choice,check,busy}=fixture();setup();await load.fire();
 const old=choice();await old.fire();busy();last.edit(next,'change');check();first.edit(next);
 await old.fire();check();await choice().fire();busy('10','11',next);
 A.allowed=false;const job=choice().fire();check();await job;check();
 A.allowed=true;A.empty=true;await choice().fire();check('','За период событий не получено. Доступность неизвестна.');
 const later=read('A',next,'2026-03-03');
 a.deepEqual(trace,[page('A'),...published('A'),...later,...proof('A'),...proof('A'),...later,...proof('A')]);
});
test('возврат к тем же датам не возобновляет загрузку или чтение',async()=>{
 for(const method of ['page','view']){
  const {A,trace,setup,first,load,choice,check}=fixture();setup();
  if(method==='view')await load.fire();
  const late=pause(A,method),old=choice(),job=(old||load).fire();await late.started;
  first.edit('');check();a.equal(choice(),undefined);first.edit(day);
  late.release();await job;check();
  if(old){a.notEqual(choice(),old);await old.fire();check();}
  else a.equal(choice(),undefined);
  a.deepEqual(trace,old?[page('A'),...read('A')]:[page('A')]);
 }
});
test('вложенный клик из проверки источника оставляет только один запрос',async()=>{
 const {A,trace,setup,load,choice,busy}=fixture();setup();await load.fire();
 let inner;A.onCheck=()=>{delete A.onCheck;inner=choice().fire();};
 await choice().fire();a.ok(inner);await inner;busy();a.deepEqual(trace,[page('A'),...published('A')]);
});
test('поздний каталог после изменения дат не подменяет новый',async()=>{
 const {A,trace,setup,first,select,load,choice,check,busy}=fixture();setup();
 const late=pause(A,'page'),job=load.fire();await late.started;first.edit('');first.edit(day);
 select('B');await load.fire();const fresh=choice();await fresh.fire();busy('12','13');
 late.release();await job;a.equal(choice(),fresh);busy('12','13');
 a.deepEqual(trace,[page('A'),page('B'),...published('B')]);
});
function cleared(f,...names){
 f.check();a.equal(f.choice(),undefined);
 a.deepEqual(f.nodes('option').map(n=>n.textContent),['Выберите ящик',...names]);
 a.equal(f.nodes('select')[0].value,'');a.equal(f.nodes('button')[0].disabled,true);
}
async function reload(f){
 const {nodes,choice,check,busy}=f;
 const [load]=nodes('button');await load.fire();
 nodes('select')[0].edit(nodes('option')[1].value,'change');
 check();a.equal(choice(),undefined);a.equal(load.disabled,false);
 await f.load.fire();a.equal(choice(),undefined);
 await load.fire();await choice().fire();busy('12','13');
}
test('revoke сразу убирает ящики и результат; rebind требует нового выбора и загрузки',async()=>{
 const f=fixture(),{A,B,screen,setup,load,choice,busy,trace}=f;
 setup();await load.fire();const old=choice();await old.fire();busy();
 const checks=A.checks;
 screen.revoke();cleared(f);screen.revoke();cleared(f);
 f.nodes('select')[0].edit('0');screen.render();await f.nodes('button')[0].fire();await old.fire();
 a.equal(A.checks,checks);
 screen.rebind([B]);cleared(f,'B');await reload(f);
 const before=B.checks;await old.fire();f.mail.edit('0');await load.fire();
 a.equal(B.checks,before);busy('12','13');
 a.deepEqual(trace,[page('A'),...published('A'),page('B'),...published('B')]);
});
test('rebind напрямую заменяет источник при том же индексе, названии и ключе',async()=>{
 const f=fixture();f.setup();await f.load.fire();const old=f.choice();await old.fire();f.busy();
 f.screen.rebind([{...f.B,label:'A'}]);cleared(f,'A');await reload(f);
 await old.fire();f.busy('12','13');
 a.deepEqual(f.trace,[page('A'),...published('A'),page('B'),...published('B')]);
});
test('отзыв во время загрузки, выбора и чтения не возобновляет запросы',async()=>{
 for(const stage of ['page','select','view']){
  const f=fixture();f.setup();if(stage!=='page')await f.load.fire();
  const late=stage==='select'?null:pause(f.A,stage);
  const job=(f.choice()||f.load).fire();if(late)a.equal(await Promise.race([late.started.then(()=>true),job.then(()=>false)]),true);
  f.screen.revoke();cleared(f);
  const prior=stage==='view'?read('A'):stage==='select'?[proof('A')[0]]:[];
  a.deepEqual(f.trace,[page('A'),...prior]);
  f.screen.rebind([f.B]);cleared(f,'B');await reload(f);
  const fresh=f.choice(),checks=f.B.checks;late?.release();await job;
  a.equal(f.B.checks,checks);a.equal(f.choice(),fresh);f.busy('12','13');
  a.deepEqual(f.trace,[page('A'),...prior,page('B'),...published('B')]);
 }
});
test('отзыв внутри проверки привязки прерывает клик до запроса',async()=>{
 for(const action of ['load','choice']){
  const f=fixture();f.setup();await f.load.fire();const old=f.choice();await old.fire();f.busy();
  f.A.onCheck=()=>{delete f.A.onCheck;f.screen.revoke();};
  const job=(action==='load'?f.load:old).fire();cleared(f);await job;await old.fire();cleared(f);
  a.deepEqual(f.trace,[page('A'),...published('A')]);
 }
});
test('Отзыв из новой привязки имеет приоритет над внешним rebind',async()=>{
 const f=fixture();f.setup();await f.load.fire();const old=f.choice();await old.fire();f.busy();
 const prior=f.trace.slice();
 f.screen.rebind([{...f.B,get label(){f.screen.revoke();return 'B';}}]);
 cleared(f);await old.fire();await f.load.fire();a.deepEqual(f.trace,prior);
 f.screen.rebind([f.B]);await reload(f);f.busy('12','13');
});
