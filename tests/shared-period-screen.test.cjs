'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
function scripts(scope,...names){
 for(const name of names)runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);
 return scope;
}
const {SharedPeriodPage}=scripts({},'range','panel-ui','calendar-intersection','compare-ui','period-page');
const day='2024-02-29',start=day+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const flush=()=>new Promise(resolve=>setImmediate(resolve));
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
 contains(node){return node===this||this.children.some(c=>c.contains(node));}
 focus(){if(!this.disabled)this.ownerDocument.activeElement=this;}
 fire(type){this.dispatchEvent(new Event(type));}
 change(value){this.value=value;this.fire('change');}
}
function reply(id,op,interval){
 const ns='http://schemas.microsoft.com/exchange/services/2006/';
 const el=space=>(localName,children=[],attrs={},textContent='')=>({namespaceURI:space,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const t=el(ns+'types'),m=el(ns+'messages'),s=el('http://schemas.xmlsoap.org/soap/envelope/');
 const items=interval?[t('CalendarItem',[
  t('ItemId',[],{Id:id+'-item'}),t('ParentFolderId',[],{Id:id}),
  t('Start',[],{},interval[0]),t('End',[],{},interval[1]),
  t('IsCancelled',[],{},'false'),t('LegacyFreeBusyStatus',[],{},'Busy')])]:[];
 const payload=op==='GetFolder'?m('Folders',[t('CalendarFolder',[t('FolderId',[],{Id:id}),
  t('FolderClass',[],{},'IPF.Appointment'),t('EffectiveRights',[t('Read',[],{},'true')])])]):
  m('RootFolder',[t('Items',items)],{IncludesLastItemInRange:'true',TotalItemsInView:String(items.length)});
 const msg=m(op+'ResponseMessage',[m('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
 return {documentElement:s('Envelope',[s('Body',[m(op+'Response',[m('ResponseMessages',[msg])])])])};
}
const A='ews-reader://mailbox/'+'a'.repeat(64),B='ews-reader://mailbox/'+'b'.repeat(64);
function fixture(adapt=api=>api,trusted=true){
 const root=new Element('div'),doc=root.ownerDocument,box=doc.createElement('select');box.value=A;
 const calls=[],reads=[],boxes=new Map(),gates=new Map();
 function hold(name){
  let release;gates.set(name,new Promise(resolve=>{release=resolve;}));return release;
 }
 function take(name){const gate=gates.get(name);gates.delete(name);return gate;}
 for(const name of ['a','b']){
  const service='https://ews.example/EWS/Exchange.asmx',reader=name+'@example.org';
  const visible=['x','y'].map(key=>({key,label:name+'-'+key}));
  const rows=visible.map(({key})=>({key,service,reader,owner:key+'@example.org',id:name+key,gen:7}));
  const sources=rows.map(({key,...live})=>{
   const send=op=>async()=>{reads.push([name,key,op]);await take('read');return `<${op}/>`;};
   return {binding:()=>live,evidence:()=>({...live,allowed:true}),getFolder:send('GetFolder'),
    findItem:send('FindItem'),parser:{parseFromString:xml=>reply(live.id,xml.slice(1,-2))}};
  });
  boxes.set(name==='a'?A:B,{service,reader,generation:1,catalog:{generation:1,rows},visible,sources});
 }
 const ExtensionCommon={ExtensionAPI:class{},EventManager:class{api(){return {};}}};
 const scope={URL,ChromeUtils:{importESModule:()=>({ExtensionCommon})},resolveBox:key=>boxes.get(key),
  Services:{appinfo:{version:'162.0'},vc:{compare:(a,b)=>parseFloat(a)-parseFloat(b)}}};
 let src=readFileSync('xpi/api.js','utf8');
 if(src.includes('/* @ews:static-helpers */')){
  scripts(scope,'range','folder-query','folder-response','folder-guard','calendar-query','calendar-response',
   'calendar-union','calendar-read','period-action','compare-action','period-boundary','compare-boundary',
   'period-port','period-host','period-context');
  Object.assign(scope,{Ews:{},OrganizerController:class{},OccurrenceController:class{}});
 }
 if(trusted)src=src.replace('const resolveSharedPeriod=calendarDirectory;','const resolveSharedPeriod=resolveBox;');
 runInNewContext(src,scope);
 const parent=new scope.ewsReader();parent.ensure=()=>{reads.push('ensure');throw Error();};
 const reader=parent.getAPI({callOnClose(){}}).ewsReader,api={};
 for(const method of ['select','list','load','cancel','close']){
  const id='shared'+method[0].toUpperCase()+method.slice(1);
  api[id]=async(...args)=>{
   const copy=structuredClone(args);calls.push([method,...copy]);const pause=take(method);
   if(method==='close')await pause;
   const value=structuredClone(await reader[id](...copy));
   if(method!=='close')await pause;
   return value;
  };
 }
 const screen=SharedPeriodPage.mount(root,adapt(api),box);
 const [mode,panel]=root.children;
 const fields=tag=>panel.children.filter(n=>n.tag===tag);
 function prepare(){
  for(const [i,s] of fields('select').entries()){s.selectedIndex=i;s.fire('change');}
  for(const d of fields('input'))d.change(day);
  const button=fields('button').find(n=>n.textContent==='Загрузить');
  assert.equal(button.disabled,false);return button;
 }
 return {screen,root,mode,panel,box,doc,fields,prepare,hold,calls,reads,reader,boxes};
}
test('медленный select А не запрашивает список Б и не закрывает его',async()=>{
 const f=fixture(),release=f.hold('select'),old=f.screen.refresh();
 await flush();f.box.focus();f.box.change(B);await flush();
 assert.match(f.root.textContent,/b-x/);
 release();assert.equal(await old,false);
 assert.deepEqual(f.calls,[['select',A,'single'],['select',B,'single'],['list']]);
 assert.equal(f.doc.activeElement,f.box);assert.deepEqual(f.reads,[]);
});
test('короткие подписи и полные доступные имена режимов, переключение без чтений',async()=>{
 const f=fixture();
 assert.deepEqual(f.root.children.map(el=>el.tag),['select','div','p']);
 assert.equal(f.root.children[2].getAttribute('role'),'note');
 assert.equal(f.root.children[2].hidden,true);
 assert.match(f.root.children[2].textContent,/^Только занятость\./);
 assert.equal(f.mode.getAttribute('aria-label'),'Режим просмотра общих календарей');
 assert.equal(f.mode.disabled,false);assert.equal(f.mode.value,'single');
 assert.deepEqual(f.mode.children.map(o=>[o.tag,o.value,o.textContent,o.getAttribute('aria-label')]),[
  ['option','single','Один','Один календарь'],
  ['option','compare','Сравнить','Сравнить два календаря']
 ]);
 assert.equal(await f.screen.refresh(),true);
 for(const option of [...f.mode.children].reverse()){
  f.fields('select')[0].focus();f.mode.change(option.value);await flush();
  assert.equal(f.doc.activeElement,f.mode);
  assert.equal(f.fields('select').length,option.value==='compare'?2:1);
 }
 assert.deepEqual(f.calls,[['select',A,'single'],['list'],['select',A,'compare'],['list'],['select',A,'single'],['list']]);
 assert.deepEqual(f.reads,[]);
});
test('один переключатель, две панели: только явное чтение с точными аргументами',async()=>{
 const f=fixture();assert.deepEqual(f.calls,[]);
 assert.equal(await f.screen.refresh(),true);
 const trace=key=>['GetFolder','FindItem','GetFolder'].map(op=>['a',key,op]);
 for(const compare of [false,true]){
  if(compare){f.mode.focus();f.mode.change('compare');await flush();assert.equal(f.doc.activeElement,f.mode);}
  assert.equal(f.fields('select').length,compare?2:1);
  const button=f.prepare();f.screen.recheck();assert.deepEqual(f.reads,[]);
  button.focus();button.fire('click');await flush();
  assert.equal(f.doc.activeElement.getAttribute('role'),'status');
  assert.match(f.panel.textContent,compare?/нет пересечений/:/нет интервалов/);
  assert.deepEqual(f.calls.splice(0),[['select',A,compare?'compare':'single'],['list'],
   ['load',compare?2:1,1,'x',compare?'y':'',start,end],['list']]);
  assert.deepEqual(f.reads.splice(0),compare?[...trace('x'),...trace('y')]:trace('x'));
 }
 await f.screen.destroy();assert.equal(f.doc.activeElement,f.box);
 f.box.change(B);f.mode.change('single');assert.equal(await f.screen.refresh(),false);
 assert.deepEqual(f.calls,[['close']]);assert.equal(f.root.textContent,'');
});
for(const method of ['select','list'])test(`закрытие при ожидании ${method} и повторное открытие`,async()=>{
 const f=fixture(),release=f.hold(method),old=f.screen.refresh();await flush();
 const finish=f.hold('close'),closing=f.screen.close();
 f.box.change(B);const next=f.screen.refresh();await flush();
 assert.equal(f.calls.at(-1)[0],'close');assert.equal(f.panel.textContent,'');
 finish();await closing;assert.equal(await next,true);
 const button=f.prepare();button.focus();const before=f.calls.slice();
 release();assert.equal(await old,false);
 assert.deepEqual(f.calls,before);assert.equal(f.doc.activeElement,button);
 assert.match(f.panel.textContent,/b-x/);assert.doesNotMatch(f.panel.textContent,/a-x/);
 assert.equal((await f.reader.sharedList()).opening,2);assert.deepEqual(f.reads,[]);
});
test('поздний список не заменяет сравнение и не возвращает фокус',async()=>{
 const f=fixture(),release=f.hold('list'),old=f.screen.refresh();await flush();
 f.mode.focus();f.mode.change('compare');await flush();
 const button=f.prepare();button.focus();release();assert.equal(await old,false);
 assert.equal(f.doc.activeElement,button);assert.equal(f.fields('select').length,2);
 assert.deepEqual(f.calls,[['select',A,'single'],['list'],['select',A,'compare'],['list']]);
 assert.deepEqual(f.reads,[]);
});
for(const change of ['box','mode','close'])test(`отмена во время GetFolder: ${change}`,async()=>{
 const f=fixture();f.mode.value='compare';await f.screen.refresh();
 const release=f.hold('read'),button=f.prepare();button.focus();button.fire('click');await flush();
 if(change==='close')await f.screen.close();
 else f[change].change(change==='box'?B:'single');
 await flush();release();await flush();button.fire('click');await flush();
 assert.equal(f.doc.activeElement,f.mode);
 assert.deepEqual(f.calls.slice(3),[['cancel',1,1],...change==='close'?[['close']]:
  [['select',f.box.value,f.mode.value],['list']]]);
 assert.deepEqual(f.reads,[['a','x','GetFolder']]);
 assert.doesNotMatch(f.panel.textContent,/Загрузка|нет пересечений/);
});
for(const edit of ['input','recheck'])test(`возврат конечной даты до ответа второго календаря: ${edit}`,async()=>{
 const loads=[],cancels=[];
 const f=fixture(api=>({...api,
  sharedLoad(...args){const result=api.sharedLoad(...args);loads.push(result);return result;},
  sharedCancel(...args){const result=api.sharedCancel(...args);cancels.push(result);return result;}
 }));
 const sources=f.boxes.get(A).sources;
 let interval=[day+'T09:00:00.000Z',day+'T10:00:00.000Z'];
 for(const source of sources)source.parser.parseFromString=xml=>reply(source.binding().id,xml.slice(1,-2),interval);
 let signal,release;
 const started=new Promise(resolve=>{signal=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 const getFolder=sources[1].getFolder;
 sources[1].getFolder=async(...args)=>{
  const response=await getFolder(...args);signal();await gate;return response;
 };
 assert.equal(await f.screen.refresh(),true);
 f.mode.change('compare');await flush();
 const button=f.prepare(),last=f.fields('input')[1],output=f.fields('ul')[0];
 const status=f.fields('p').find(el=>el.getAttribute('role')==='status');
 const trace=key=>['GetFolder','FindItem','GetFolder'].map(op=>['a',key,op]);
 const four=[...trace('x'),['a','y','GetFolder']];
 const calls=[['select',A,'single'],['list'],['select',A,'compare'],['list'],['load',2,1,'x','y',start,end]];
 function setEnd(value){
  last.value=value;
  if(edit==='input')last.fire('input');else f.screen.recheck();
 }
 function ready(){
  assert.equal(output.children.length,0);assert.equal(output.textContent,'');
  assert.equal(status.textContent,'Нажмите «Загрузить»');assert.equal(button.disabled,false);
 }
 button.fire('click');
 try{
  assert.equal(loads.length,1);
  await Promise.race([started,loads[0].then(()=>assert.fail('Загрузка завершилась до четвёртого чтения'))]);
  assert.deepEqual(f.reads,four);assert.deepEqual(f.calls,calls);
  assert.equal(status.textContent,'Загрузка…');
  setEnd('2024-03-01');
  calls.push(['cancel',2,1]);assert.deepEqual(f.calls,calls);
  setEnd(day);ready();
  assert.deepEqual(await Promise.all(cancels),[true]);
 }finally{release();}
 assert.equal(await loads[0],null);await flush();
 assert.deepEqual(f.reads,four);assert.deepEqual(f.calls,calls);ready();
 interval=[day+'T12:00:00.000Z',day+'T13:00:00.000Z'];
 button.fire('click');assert.equal(loads.length,2);await loads[1];await flush();
 assert.deepEqual(f.calls,[...calls,['load',2,2,'x','y',start,end],['list']]);
 assert.deepEqual(f.reads,[...four,...trace('x'),...trace('y')]);
 assert.equal(status.textContent,'Пересечения (UTC)');
 assert.deepEqual(output.children.map(row=>row.textContent),[interval.join(' — ')]);
});
for(const method of ['load','list'])test(`смена ящика после чтения: задержан ответ ${method}`,async()=>{
 const f=fixture();await f.screen.refresh();
 const release=f.hold(method);f.prepare().fire('click');await flush();
 assert.equal(f.reads.length,3);
 f.box.focus();f.box.change(B);await flush();
 const button=f.prepare(),before=f.calls.slice();release();await flush();
 assert.deepEqual(f.calls,before);assert.equal(f.reads.length,3);
 assert.equal(f.doc.activeElement,f.box);assert.equal(button.disabled,false);
 assert.match(f.panel.textContent,/b-x/);assert.doesNotMatch(f.panel.textContent,/нет интервалов/);
 assert.equal((await f.reader.sharedList()).opening,2);
});
test('нет API или отсутствует один из методов: нет частичного доступа',async()=>{
 for(const adapt of [()=>undefined,api=>({...api,sharedCancel:null})]){
  const f=fixture(adapt);assert.equal(await f.screen.refresh(),false);
  assert.equal(f.mode.disabled,true);assert.match(f.panel.textContent,/Доступ не настроен/);
  f.box.change(B);await f.screen.destroy();assert.deepEqual(f.calls,[]);
 }
});
test('снятие выбора закрывает контекст, следующий выбор открывает новый',async()=>{
 const f=fixture();await f.screen.refresh();f.box.change('');await flush();
 assert.equal(await f.reader.sharedList(),null);f.box.change(B);await flush();
 assert.match(f.panel.textContent,/b-x/);assert.deepEqual(f.reads,[]);
});
test('штатный родитель без источника: нет каталога и чтений',async()=>{
 const f=fixture(undefined,false);assert.equal(await f.screen.refresh(),false);
 assert.match(f.panel.textContent,/Доступ не настроен/);
 assert.deepEqual(f.calls,[['select',A,'single']]);assert.deepEqual(f.reads,[]);
});
