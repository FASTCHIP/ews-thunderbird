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
 'calendar-union','calendar-read','period-action','period-boundary','period-port');
scripts(ui,'range','panel-ui','period-page');
const key='x7',day='2024-02-29',start=day+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const from=day+'T09:00:00.000Z',to=day+'T10:00:00.000Z',line=`${from} — ${to}`;
const trace=['GetFolder','FindItem','GetFolder'];
const selection={service:'https://ews.example/EWS/Exchange.asmx',reader:'r@example.org',owner:'o@example.org',id:'Cal&1',gen:7};
function reply(op){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const el=space=>(localName,children=[],attrs={},textContent='')=>({namespaceURI:space,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=el(ns+'types'),m=el(ns+'messages'),s=el('http://schemas.xmlsoap.org/soap/envelope/');
 const text=(name,value)=>t(name,[],{},value),folder={Id:selection.id};
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],folder),
  text('FolderClass','IPF.Appointment'),t('EffectiveRights',[text('Read','true')])])]):
  m('RootFolder',[t('Items',[t('CalendarItem',[
   t('ItemId',[],{Id:'private',ChangeKey:'hidden'}),t('ParentFolderId',[],folder),
   text('Start',from),text('End',to),text('IsCancelled','false'),text('LegacyFreeBusyStatus','Busy')
  ])])],{IncludesLastItemInRange:'true',TotalItemsInView:'1'});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
class Element extends EventTarget{
 constructor(tag,doc){
  super();this.tag=tag;this.ownerDocument=doc??{createElement:t=>new Element(t,this.ownerDocument)};
  this.attrs={};this.value='';this.replaceChildren();
 }
 set textContent(value){this.replaceChildren();this.text=value;}
 get textContent(){return this.text+this.children.map(c=>c.textContent).join('');}
 setAttribute(k,v){this.attrs[k]=v;}
 getAttribute(k){return this.attrs[k];}
 replaceChildren(...children){this.children=children;this.text='';}
 appendChild(child){this.children.push(child);}
 fire(type){this.dispatchEvent(new Event(type));}
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function gate(){
 let release,signal;
 const wait=new Promise(resolve=>{release=resolve;});
 const started=new Promise(resolve=>{signal=resolve;});
 return {release,stop(){signal(true);return wait;},async check(done){
  assert.equal(await Promise.race([started,done.then(()=>false)]),true);
 }};
}
async function fixture(){
 const {host,page}=backend.SharedPeriodPort.create(),root=new Element('div');
 const f={calls:[],loads:[],cancels:[],lists:0,root};
 const send=op=>async()=>{
  f.calls.push(op);
  if(f.first){const pause=f.first;f.first=null;await pause.stop();}
  return `<${op}/>`;
 };
 const source={binding:()=>selection,evidence:()=>f.denied?null:{...selection,allowed:true},
  getFolder:send('GetFolder'),findItem:send('FindItem'),parser:{parseFromString:xml=>reply(xml.slice(1,-2))}};
 f.open=label=>assert.equal(host.open({generation:1,rows:[{key,...selection}]},[{key,label}],source),true);
 const call=async(method,args)=>structuredClone(await page[method](...structuredClone(args)));
 f.view=ui.SharedPeriodPage.mount(root,{
  async list(...args){
   f.lists++;
   const pause=f.listPause;f.listPause=null;
   const value=await call('list',args);
   if(pause)await pause.stop();
   return value;
  },
  load(...args){
   f.loads.push(args);
   const pause=f.replyPause;f.replyPause=null;
   return f.done=call('load',args).then(async value=>{if(pause)await pause.stop();return value;});
  },
  cancel(...args){f.cancels.push(args);return call('cancel',args);}
 });
 f.get=tag=>root.children.find(c=>c.tag===tag);
 f.pick=()=>{
  const select=f.get('select');select.selectedIndex=0;select.fire('change');
  for(const date of root.children.filter(c=>c.tag==='input')){date.value=day;date.fire('input');}
 };
 f.click=()=>{
  const previous=f.done;f.get('button').fire('click');assert.notEqual(f.done,previous);
  return f.done.then(flush);
 };
 f.hold=async()=>{
  const pause=f.first=gate(),done=f.click();await pause.check(done);
  return ()=>{pause.release();return done;};
 };
 f.open('А');assert.equal(await f.view.refresh(),true);f.pick();
 return f;
}
test('только явный клик; интервал показан, выбор и даты сохранены',async()=>{
 const f=await fixture();assert.deepEqual(f.calls,[]);assert.deepEqual(f.loads,[]);
 await f.click();assert.deepEqual(f.loads,[[1,1,key,start,end]]);assert.deepEqual(f.calls,trace);
 assert.equal(f.get('ul').textContent,line);assert.equal(f.get('select').selectedIndex,0);
 assert.deepEqual(f.root.children.filter(c=>c.tag==='input').map(c=>c.value),[day,day]);
 assert.deepEqual(f.cancels,[]);
});
for(const index of [0,1])test(`сброс и возврат даты (${index?'конец':'начало'}) до ответа GetFolder немедленно отменяют действие`,async()=>{
 const f=await fixture(),finish=await f.hold(),date=f.root.children.filter(c=>c.tag==='input')[index];
 date.value='';date.fire('input');assert.deepEqual(f.cancels,[[1,1]]);
 date.value=day;date.fire('input');await finish();
 assert.deepEqual(f.calls,['GetFolder']);assert.equal(f.get('ul').textContent,'');
 await f.click();assert.deepEqual(f.calls,['GetFolder',...trace]);assert.equal(f.get('ul').textContent,line);
});
for(const field of ['input','select'])test(`первый GetFolder: тихий сброс и возврат ${field} с двумя сверками`,async()=>{
 const f=await fixture(),finish=await f.hold(),control=f.get(field),date=field==='input';
 const prop=date?'value':'selectedIndex',buttons=f.root.children.filter(c=>c.tag==='button');
 const status=f.root.children.find(c=>c.attrs.role==='status');
 control[prop]=date?'':-1;f.view.recheck();
 assert.deepEqual(f.cancels,[[1,1]]);assert.ok(buttons.every(b=>b.disabled));
 assert.equal(status.textContent,date?'Укажите период от 1 до 31 дня включительно (UTC)':'Выберите календарь');
 control[prop]=date?day:0;f.view.recheck();
 assert.deepEqual(buttons.map(b=>b.disabled),[false,false,false]);
 assert.equal(status.textContent,'Нажмите «Загрузить»');
 await finish();assert.equal(f.get('ul').textContent,'');assert.equal(status.textContent,'Нажмите «Загрузить»');
 assert.deepEqual(f.calls,['GetFolder']);assert.equal(f.lists,1);
 await f.click();assert.deepEqual(f.calls,['GetFolder',...trace]);assert.deepEqual(f.cancels,[[1,1]]);
 f.root.ownerDocument.activeElement=control;f.view.recheck();
 assert.equal(f.root.ownerDocument.activeElement,control);assert.equal(f.get('ul').textContent,line);
});
test('сверка без загрузки не затирает вложенный отзыв',async()=>{
 const f=await fixture(),button=f.get('button');
 Object.defineProperty(button,'disabled',{set(value){
  delete button.disabled;button.disabled=value;if(value)f.view.close();
 }});
 f.get('input').value='';f.view.recheck();
 assert.match(f.root.textContent,/Доступ отозван/);assert.equal(f.get('select').children.length,0);
 assert.deepEqual(f.loads,[]);assert.deepEqual(f.cancels,[]);
});
test('первый GetFolder: явная сверка тихой правки даты до её возврата',async()=>{
 const f=await fixture(),finish=await f.hold(),date=f.get('input');
 f.view.recheck();assert.equal(date.value,day);assert.deepEqual(f.cancels,[]);
 date.value='2024-02-28';assert.deepEqual(f.cancels,[]);
 f.view.recheck();assert.deepEqual(f.cancels,[[1,1]]);
 date.value=day;await finish();
 assert.deepEqual(f.calls,['GetFolder']);assert.equal(f.get('ul').textContent,'');
 await f.click();assert.deepEqual(f.calls,['GetFolder',...trace]);
 assert.equal(f.get('ul').textContent,line);assert.deepEqual(f.cancels,[[1,1]]);
});
test('после показа только явная сверка замечает тихое снятие выбора',async()=>{
 const f=await fixture();await f.click();const lists=f.lists;
 f.view.recheck();assert.equal(f.get('select').selectedIndex,0);
 f.get('select').selectedIndex=-1;assert.equal(f.get('ul').textContent,line);
 f.view.recheck();assert.equal(f.get('ul').textContent,'');
 assert.equal(f.lists,lists);assert.deepEqual(f.loads,[[1,1,key,start,end]]);
 assert.deepEqual(f.calls,trace);assert.deepEqual(f.cancels,[]);
});
test('повторный клик отменяет только первое действие',async()=>{
 const f=await fixture(),finish=await f.hold();await f.click();await finish();
 assert.deepEqual(f.loads,[[1,1,key,start,end],[1,2,key,start,end]]);
 assert.deepEqual(f.cancels,[[1,1]]);assert.deepEqual(f.calls,['GetFolder',...trace]);
 assert.equal(f.get('ul').textContent,line);
});
test('отзыв во время чтения убирает строки',async()=>{
 const f=await fixture(),finish=await f.hold();f.denied=true;await finish();
 assert.equal(f.get('select').children.length,0);assert.equal(f.get('ul').textContent,'');
});
test('А → Б → А после готового ответа: старое открытие больше не действует',async()=>{
 const f=await fixture(),pause=f.replyPause=gate(),done=f.click();await pause.check(done);
 f.open('Б');f.open('А');pause.release();await done;
 assert.equal(f.get('select').children.length,0);assert.equal(f.get('ul').textContent,'');
 await f.view.refresh();f.pick();const finish=await f.hold();f.view.close();
 assert.deepEqual(f.cancels,[[3,f.loads[1][1]]]);await finish();
});
test('поздняя сверка после загрузки не снимает новый выбор',async()=>{
 const f=await fixture(),pause=f.listPause=gate(),done=f.click();await pause.check(done);
 f.open('Б');await f.view.refresh();f.pick();await f.click();pause.release();await done;
 assert.equal(f.get('select').textContent,'Б');assert.equal(f.get('ul').textContent,line);
});
for(const method of ['refresh','close','destroy']){
 test(`${method}: отмена при чтении и защита от позднего списка`,async()=>{
  const f=await fixture(),finish=await f.hold();
  await f.view[method]();assert.deepEqual(f.cancels,[[1,1]]);await finish();
  assert.deepEqual(f.calls,['GetFolder']);assert.ok(!f.root.textContent.includes(line));
  if(method==='destroy')return;
  const pause=f.listPause=gate(),old=f.view.refresh();await pause.check(old);
  f.open('Б');await f.view[method]();pause.release();assert.equal(await old,false);
  assert.equal(f.get('select').textContent,method==='refresh'?'Б':'');
 });
}
