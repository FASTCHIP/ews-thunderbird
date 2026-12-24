'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const backend={URL},ui={};
function scripts(scope,...names){
 for(const name of names)runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
}
scripts(backend,'range','folder-query','folder-response','folder-guard','calendar-query','calendar-response',
 'calendar-union','calendar-read','period-action','compare-action','compare-boundary','period-port');
scripts(ui,'range','calendar-intersection','compare-ui','period-page');
const day='2024-02-29',start=day+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const time=hour=>`${day}T${hour}:00:00.000Z`,line=`${time('10')} — ${time('11')}`;
const rows=['x7','p3','__proto__'].map((key,i)=>({key,service:'https://ews.example/EWS/Exchange.asmx',
 reader:'r@example.org',owner:`o${i}@example.org`,id:`Cal&${i}`,gen:7+i}));
const args=['__proto__','x7',start,end];
const trace=[2,0].flatMap(i=>{
 const {service,reader,id,gen}=rows[i],get=[i,'GetFolder',service,reader,gen,backend.SharedFolderQuery.byId(id)];
 return [get,[i,'FindItem',service,reader,gen,backend.SharedCalendarQuery.byId(id,day,day)],get];
});
function reply(i,op){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const el=space=>(localName,children=[],attrs={},textContent='')=>({namespaceURI:space,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=el(ns+'types'),m=el(ns+'messages'),s=el('http://schemas.xmlsoap.org/soap/envelope/');
 const text=(name,value)=>t(name,[],{},value),folder={Id:rows[i].id};
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],folder),
  text('FolderClass','IPF.Appointment'),t('EffectiveRights',[text('Read','true')])])]):
  m('RootFolder',[t('Items',[t('CalendarItem',[
   t('ItemId',[],{Id:'private',ChangeKey:'hidden'}),t('ParentFolderId',[],folder),
   text('Start',time(i===2?'09':'10')),text('End',time(i===2?'11':'12')),
   text('IsCancelled','false'),text('LegacyFreeBusyStatus','Busy')
  ])])],{IncludesLastItemInRange:'true',TotalItemsInView:'1'});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
class Element{
 constructor(tag,doc){
  this.tag=tag;this.ownerDocument=doc??{createElement:t=>new Element(t,this.ownerDocument)};
  this.attrs={};this.handlers={};this.value='';this.replaceChildren();
 }
 set textContent(value){this.replaceChildren();this.text=value;}
 get textContent(){return this.text+this.children.map(c=>c.textContent).join('');}
 setAttribute(k,v){this.attrs[k]=v;}
 replaceChildren(...children){this.children=children;this.text='';}
 appendChild(child){this.children.push(child);}
 addEventListener(type,fn){this.handlers[type]=fn;}
 removeEventListener(type,fn){if(this.handlers[type]===fn)delete this.handlers[type];}
 fire(type){return this.handlers[type]();}
}
function gate(){
 let release,signal;
 const wait=new Promise(resolve=>{release=resolve;});
 const started=new Promise(resolve=>{signal=resolve;});
 return {release,stop(){signal(true);return wait;},async check(done){
  assert.equal(await Promise.race([started,done.then(()=>false)]),true);
 }};
}
async function fixture(){
 const {host,page}=backend.SharedPeriodPort.createCompare(),root=new Element('div');
 const f={calls:[],loads:[],cancels:[],lists:0,root};
 const sources=rows.map(({key,...live},i)=>{
  const send=op=>async(...params)=>{
   f.calls.push([i,op,...params]);
   if(f.calls.length===4&&f.fourth)await f.fourth.stop();
   return `<${op}/>`;
  };
  return {binding:()=>live,evidence:()=>({...live,allowed:i!==f.denied}),getFolder:send('GetFolder'),
   findItem:send('FindItem'),parser:{parseFromString:xml=>reply(i,xml.slice(1,-2))}};
 });
 f.open=label=>assert.equal(host.open({generation:1,rows},rows.map(({key},i)=>({key,label:label+i})),...sources),true);
 const call=async(method,params)=>structuredClone(await page[method](...structuredClone(params)));
 f.view=ui.SharedPeriodPage.mountCompare(root,{
  async list(...params){
   f.lists++;
   const pause=f.listPause;f.listPause=null;
   const value=await call('list',params);
   if(pause)await pause.stop();
   return value;
  },
  load(...params){f.loads.push(params);return call('load',params);},
  cancel(...params){f.cancels.push(params);return call('cancel',params);}
 });
 const all=tag=>root.children.filter(c=>c.tag===tag);
 f.selects=all('select');f.dates=all('input');f.output=all('ul')[0];
 f.pick=()=>{
  f.selects.forEach((field,i)=>{field.selectedIndex=[2,0][i];field.fire('change');});
  for(const date of f.dates){date.value=day;date.fire('input');}
 };
 f.click=()=>{const button=all('button')[0];assert.equal(button.disabled,false);return button.fire('click');};
 f.hold=async()=>{
  const pause=f.fourth=gate(),done=f.click();await pause.check(done);
  assert.deepEqual(f.calls,trace.slice(0,4));
  return ()=>{pause.release();return done;};
 };
 f.cleared=()=>{
  assert.deepEqual(f.selects.map(s=>s.children.length),[0,0]);
  assert.deepEqual(f.dates.map(d=>d.value),['','']);
  assert.equal(f.output.textContent,'');assert.doesNotMatch(root.textContent,/А[012]/);
 };
 f.open('А');assert.equal(await f.view.refresh(),true);f.pick();
 return f;
}
test('выбор 3 → 1: только явный клик, шесть чтений и видимое пересечение UTC',async()=>{
 const f=await fixture();assert.deepEqual(f.calls,[]);assert.deepEqual(f.loads,[]);
 await f.click();assert.deepEqual(f.loads,[[1,1,...args]]);assert.deepEqual(f.calls,trace);
 assert.equal(f.output.textContent,line);assert.match(f.root.textContent,/Пересечения \(UTC\)/);
 assert.deepEqual(f.selects.map(s=>s.selectedIndex),[2,0]);assert.deepEqual(f.dates.map(d=>d.value),[day,day]);
 f.view.close();f.cleared();assert.deepEqual(f.cancels,[]);
});
for(const index of [0,1])test(`четвёртое чтение: сброс и возврат даты (${index?'конец':'начало'}), повтор`,async()=>{
 const f=await fixture(),finish=await f.hold(),date=f.dates[index];
 date.value='';date.fire('input');assert.deepEqual(f.cancels,[[1,1]]);
 date.value=day;date.fire('input');await finish();
 assert.deepEqual(f.calls,trace.slice(0,4));assert.equal(f.output.textContent,'');
 await f.click();assert.deepEqual(f.loads,[[1,1,...args],[1,2,...args]]);
 assert.deepEqual(f.calls,trace.slice(0,4).concat(trace));assert.equal(f.output.textContent,line);
 assert.deepEqual(f.cancels,[[1,1]]);
});
for(const field of ['input','select'])test(`четвёртое чтение: тихий сброс и возврат ${field} с двумя сверками`,async()=>{
 const f=await fixture(),finish=await f.hold(),date=field==='input';
 const control=date?f.dates[1]:f.selects[1],prop=date?'value':'selectedIndex';
 const status=f.root.children.find(c=>c.attrs.role==='status');
 const buttons=f.root.children.filter(c=>c.tag==='button').concat(f.root.children.find(c=>c.attrs.role==='group').children);
 control[prop]=date?'':-1;f.view.recheck();
 assert.deepEqual(f.cancels,[[1,1]]);assert.ok(buttons.every(b=>b.disabled));
 assert.equal(status.textContent,date?'Укажите период от 1 до 31 дня':'Выберите два разных календаря');
 control[prop]=date?day:0;f.view.recheck();
 assert.deepEqual(buttons.map(b=>b.disabled),[false,false,false]);
 assert.equal(status.textContent,'Нажмите «Загрузить»');
 await finish();assert.equal(f.output.textContent,'');assert.equal(status.textContent,'Нажмите «Загрузить»');
 assert.deepEqual(f.calls,trace.slice(0,4));assert.equal(f.lists,1);
 await f.click();assert.deepEqual(f.calls,trace.slice(0,4).concat(trace));assert.deepEqual(f.cancels,[[1,1]]);
 f.root.ownerDocument.activeElement=control;f.view.recheck();
 assert.equal(f.root.ownerDocument.activeElement,control);assert.equal(f.output.textContent,line);
});
test('сверка без загрузки не затирает вложенный отзыв',async()=>{
 const f=await fixture(),button=f.root.children.find(c=>c.tag==='button');
 Object.defineProperty(button,'disabled',{set(value){
  delete button.disabled;button.disabled=value;if(value)f.view.close();
 }});
 f.dates[0].value='';f.view.recheck();
 assert.match(f.root.textContent,/Доступ отозван/);f.cleared();
 assert.deepEqual(f.loads,[]);assert.deepEqual(f.cancels,[]);
});
test('четвёртое чтение: явная сверка тихой смены выбора до его возврата',async()=>{
 const f=await fixture(),finish=await f.hold(),right=f.selects[1];
 f.view.recheck();assert.equal(right.selectedIndex,0);assert.deepEqual(f.cancels,[]);
 right.selectedIndex=1;assert.deepEqual(f.cancels,[]);
 f.view.recheck();assert.deepEqual(f.cancels,[[1,1]]);
 right.selectedIndex=0;await finish();
 assert.deepEqual(f.calls,trace.slice(0,4));assert.equal(f.output.textContent,'');
 await f.click();assert.deepEqual(f.calls,trace.slice(0,4).concat(trace));
 assert.equal(f.output.textContent,line);assert.deepEqual(f.cancels,[[1,1]]);
});
test('после показа только явная сверка замечает тихую правку даты',async()=>{
 const f=await fixture();await f.click();const lists=f.lists;
 f.view.recheck();assert.deepEqual(f.dates.map(d=>d.value),[day,day]);
 f.dates[1].value='2024-03-01';assert.equal(f.output.textContent,line);
 f.view.recheck();assert.equal(f.output.textContent,'');
 assert.equal(f.lists,lists);assert.deepEqual(f.loads,[[1,1,...args]]);
 assert.deepEqual(f.calls,trace);assert.deepEqual(f.cancels,[]);
});
test('потеря подтверждения слева при первом чтении справа снимает оба выбора',async()=>{
 const f=await fixture(),finish=await f.hold();f.denied=2;await finish();
 assert.deepEqual(f.calls,trace.slice(0,4));f.cleared();
});
test('поздняя сверка после загрузки не закрывает новое открытие',async()=>{
 const f=await fixture(),pause=f.listPause=gate(),done=f.click();await pause.check(done);
 assert.equal(f.output.textContent,'');f.open('Б');assert.equal(await f.view.refresh(),true);
 f.pick();await f.click();pause.release();await done;
 assert.deepEqual(f.selects.map(s=>s.textContent),['Б0Б1Б2','Б0Б1Б2']);assert.equal(f.output.textContent,line);
});
for(const method of ['refresh','close','destroy'])test(`${method}: поздний list не возвращает старые строки`,async()=>{
 const f=await fixture(),pause=f.listPause=gate(),old=f.view.refresh();await pause.check(old);
 f.open('Б');await f.view[method]();pause.release();assert.equal(await old,false);
 if(method==='destroy')assert.equal(f.root.children.length,0);
 else if(method==='close')f.cleared();
 else assert.deepEqual(f.selects.map(s=>s.textContent),['Б0Б1Б2','Б0Б1Б2']);
 assert.deepEqual(f.calls,[]);
});
