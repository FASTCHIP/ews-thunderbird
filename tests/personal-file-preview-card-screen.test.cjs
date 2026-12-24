'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs');
const {join}=require('node:path');
const xpiDir=process.env.EWS_PREVIEW_XPI_DIR;
if(xpiDir!==undefined)assert.ok(xpiDir.trim(),'Не задан каталог EWS_PREVIEW_XPI_DIR');
const read=name=>readFileSync(join(xpiDir===undefined?'xpi':xpiDir,name),'utf8');
const js=read('meetings.js'),html=read('meetings.html');
function unique(source,anchor,file){
 const index=source.indexOf(anchor);
 assert.ok(index>=0&&index===source.lastIndexOf(anchor),`В ${file} ожидается ровно один якорь: ${anchor}`);
 return index;
}
function loadPreview(host){
 if(xpiDir===undefined){
  for(const name of ['personal-file-check.js','personal-file-preview.js'])
   vm.runInContext(read(name),host,{filename:name});
 }else{
  const api=read('api.js');
  const start=unique(api,'function makeEwsRuntime(URL){','api.js');
  const end=unique(api,'return {Ews,OrganizerController,OccurrenceController:ReaderMeetingController,cacheSync,createSharedPeriod};','api.js');
  assert.ok(start<end,'Неверный порядок якорей makeEwsRuntime');
  // Меняем возврат фабрики только в тестовой VM, не запуская Thunderbird.
  const runtime=api.slice(start,end)+'return {PersonalFileCheck,PersonalFilePreview};\n}';
  Object.assign(host,vm.runInContext(`(${runtime})()`,host,{filename:'api.js'}));
 }
 vm.runInContext(read('personal-file-preview-ui.js'),host,{filename:'personal-file-preview-ui.js'});
}
const start='2030-03-04T10:00:00Z',end='2030-03-04T11:00:00Z';
const title='Предпросмотр изменений файлов';
const before=['№1: План.txt (1 Б)','№2: План.txt (2 Б)'];

async function screen(t,enabled=true,onCancel,{empty=false,canAdd=true,local=false,partial=false,denyOpen,name='План.txt',beforeList}={}){
 const e={},document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 function element(tag){return {tag,ownerDocument:document,hidden:false,disabled:false,value:'',textContent:'',dataset:{},children:[],
  append(...nodes){for(const node of nodes)node.remove=()=>{this.children=this.children.filter(x=>x!==node);};this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=[];this.append(...nodes);},focus(){document.activeElement=this;document.onFocus?.(this);},click(){return this.onclick();},
  setAttribute(name,value){this[name]=value;},removeAttribute(name){delete this[name];},addEventListener(){},querySelector(){return null;},querySelectorAll(){return [];}};}
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),id,hidden:/\bhidden\b/.test(markup)};
 e.pAttachments.querySelector=()=>element('button');
 const close=[],window={addEventListener(name,fn){if(name==='pagehide')close.push(fn);}};
 const host=vm.createContext({});
 loadPreview(host);
 const attachments=(empty?[]:[1,2]).map(size=>({id:'hidden-'+size,name,size,kind:'file',inline:false,type:'text/plain'}));
 const snapshot={personal:true,complete:true,mailboxKey:'a',itemId:'one',changeKey:'v',attachments};
 const proof={...snapshot,generation:1,canRead:true,canModify:true,snapshot};
 const original=structuredClone(snapshot),detailFiles=attachments.map(({name,size})=>({name,size}));
 const events=[],calls=[];
 const adapter={mount:host.PersonalFilePreviewUI,open(key,id,owner){
  events.push([key,id,owner]);
  if(denyOpen?.())return null;
  const session=host.PersonalFilePreview(proof,()=>proof);
  if(!session)return null;
  beforeList?.(proof,session);
  const files=session.list();
  if(files===null)return null;
  const operations={files,remove(index){events.push(index);return session.remove(index);},
   addLocal(){events.push('add');return session.add({kind:'file',inline:false,type:'text/plain',name:'Новый.txt',bytes:Uint8Array.of(1,2,3)});},
   view:session.view,cancel(){events.push('cancel');session.cancel();onCancel?.();}};
  if(!canAdd)delete operations.addLocal;
  return operations;
 }};
 const api={inspect:async()=>({calendars:['a','b'].map(key=>({key,mail:key+'@example.invalid'}))}),
  personalList:async key=>({key,rows:['one','two'].map(id=>({id,start,end,title:id}))}),
  personalInspect:async()=>({owner:'a@example.invalid',subject:'Встреча',start,end,attachmentInfo:{partial,files:detailFiles},...(local?{revision:'9'.repeat(64),description:'Старое'}:{})})};
 const listeners=[];if(local)api.onBindingsChanged={addListener(fn){listeners.push(fn);}};
 const reader=new Proxy(api,{get(obj,key){if(key==='onBindingsChanged')return obj[key];return (...args)=>{calls.push([key,...args]);return obj[key](...args);};}});
 const stub={bind(){},clearResults(){},reset(){}};
 const ctx=vm.createContext({window,document,structuredClone,location:{hash:''},browser:{ewsReader:reader},PlannerUI:stub,OrganizerUI:stub,RosterUI:stub});
 const objects=[],links=[],revoked=[];
 if(local){
  const old=document.createElement;
  document.createElement=tag=>{const el=old(tag);if(tag==='a')el.click=()=>links.push(el);return el;};
  ctx.SharedPeriodPage={mount(){return {close(){},refresh(){}};}};
  Object.assign(ctx,{Blob,URL:{createObjectURL(blob){objects.push(blob);return 'blob:local-'+objects.length;},revokeObjectURL(url){revoked.push(url);}},setTimeout,clearTimeout});
 }
 if(enabled)ctx.adapter=adapter;
 const init='const personalBrowser=bindPersonalBrowser();';
 unique(js,init,'meetings.js');
 await vm.runInContext(enabled?js.replace(init,'const personalBrowser=bindPersonalBrowser(...Array(13),adapter);'):js,ctx);
 const expected=[['inspect']];
 async function owner(value){
  assert.deepEqual(calls,expected);
  e.owner.value=value;await e.owner.onchange();
  expected.push(['inspect']); // Штатная проверка ящика, в том числе без адаптера.
  assert.deepEqual(calls,expected);
 }
 function select(value){e.pCandidate.value=value;return e.pCandidate.onchange();}
 await owner('a');await e.tabPersonal.onclick();await e.pList.onclick();select('one');await e.pOpen.onclick();
 assert.equal(e.pDetail.hidden,false);assert.match(e.pDetail.textContent,/Тема: Встреча/);
 assert.deepEqual(events,[]);
 expected.push(['personalList','a',true],['personalInspect','a','one']);
 assert.deepEqual(calls,expected);
 t.after(()=>{assert.deepEqual(snapshot,original);assert.deepEqual(calls,expected);});
 const root=e.pBrowse.children.find(n=>n.children[0]?.textContent===title);
 if(enabled)assert.ok(root,'В проверенной карточке нет предпросмотра');
 async function reopen(){
  select('one');await e.pOpen.onclick();expected.push(['personalInspect','a','one']);
  return e.pBrowse.children.find(n=>n.children[0]?.textContent===title);
 }
 return {e,document,events,root,owner,select,reopen,objects,links,revoked,bindings:()=>listeners.forEach(fn=>fn()),hide:()=>close.forEach(fn=>fn())};
}
function comparison(root,after){
 const [first,last,cancel]=root.children[0].children;
 assert.deepEqual([first,last].map(n=>[n['aria-label'],n.children[1].children.map(row=>row.textContent)]),[['До',before],['После',after]]);
 assert.equal(cancel.textContent,'Отмена');return cancel;
}
const binding=['a','one','a@example.invalid'];
test('Карточка D25: потеря права перед list требует нового открытия',async t=>{
 let old,rights;
 const {root,document,events,e}=await screen(t,true,undefined,{beforeList(proof,session){
  if(old)return;
  old=session;rights=proof;proof.canModify=false;
 }});
 const [open]=root.children,detail=e.pDetail.textContent;
 open.click();
 const [panel]=root.children,[status,cancel]=panel.children;
 assert.deepEqual(panel.children.map(n=>n.textContent),['Предпросмотр недоступен.','Отмена']);
 assert.equal(status.role,'status');assert.equal(cancel.tag,'button');
 assert.equal(document.activeElement,cancel);assert.equal(cancel['aria-description'],undefined);
 rights.canModify=true;
 assert.equal(old.list(),null);assert.equal(old.remove(1),null);
 open.click();assert.equal(root.children[0],panel);assert.deepEqual(events,[binding]);
 cancel.click();assert.equal(document.activeElement,open);
 open.click();
 const second=root.children[0].children[2];
 assert.equal(second.tag,'button');assert.equal(second.textContent,'Удалить '+before[1]);
 second.click();comparison(root,[before[0]]);
 assert.equal(old.list(),null);assert.deepEqual(events,[binding,binding,1]);
 assert.equal(e.pDetail.textContent,detail);assert.equal(e.pDetail.hidden,false);
});
test('Карточка D25: одна подпись на кнопках, в До и при фокусе после выбора №2',async t=>{
 const {root,document,events}=await screen(t,true,undefined,{name:'hidden-dir/Пл\u200bан.txt'});
 root.children[0].click();
 const actions=root.children[0].children.filter(n=>n.tag==='button'),heard=[];
 assert.deepEqual(actions.map(n=>n.textContent),[...before.map(s=>'Удалить '+s),'Добавить тестовый файл','Отмена']);
 assert.equal(document.activeElement,actions[0]);
 document.onFocus=n=>heard.push([n===actions.at(-1),n['aria-description']]);
 actions[1].click();
 assert.deepEqual(events,[binding,1]);
 assert.equal(document.activeElement,comparison(root,[before[0]]));
 assert.deepEqual(heard,[[true,`Только предпросмотр. Выбрано: удаление файла ${before[1]}. Файлов до: 2, после: 1. Изменения не сохраняются.`]]);
});
for(const canAdd of [false,true])
test(`Карточка D22: пустой список, затем отказ открытия, добавление ${canAdd?'есть':'недоступно'}`,async t=>{
 let denied=false;
 const {root,document,events,e}=await screen(t,true,undefined,{empty:true,canAdd,denyOpen:()=>denied});
 const [open]=root.children,detail=e.pDetail.textContent;
 const message='Нет файлов для удаления.'+(canAdd?'':' Добавление файлов недоступно.');
 for(const close of ['Отмена','Escape','отказ']){
  denied=close==='отказ';open.click();
  const [panel]=root.children,buttons=panel.children.filter(n=>n.tag==='button');
  assert.deepEqual(panel.children.filter(n=>n.role==='status'&&!n.hidden).map(n=>n.textContent),
   [denied?'Предпросмотр недоступен.':message]);
  assert.deepEqual(buttons.map(n=>n.textContent),canAdd&&!denied?['Добавить тестовый файл','Отмена']:['Отмена']);
  assert.equal(document.activeElement,buttons[0]);
  assert.equal(buttons[0]['aria-description'],denied?undefined:message);
  if(close==='Отмена')buttons.at(-1).click();else escape(panel);
  assert.equal(buttons[0]['aria-description'],undefined);
  assert.deepEqual(root.children,[open]);assert.equal(document.activeElement,open);
  assert.equal(e.pDetail.textContent,detail);assert.equal(e.pDetail.hidden,false);
 }
 assert.deepEqual(events,[binding,'cancel',binding,'cancel',binding]);
});
for(const canAdd of [false,true])for(const empty of [false,true])
test(`Карточка: ${canAdd?'полный хост':'только удаление'}, ${empty?'без файлов':'с файлами'}`,async t=>{
 const {root,document,events,e,select}=await screen(t,true,undefined,{empty,canAdd});
 const [open]=root.children;open.click();
 const [panel]=root.children,actions=panel.children.filter(n=>n.tag==='button');
 const labels=empty?[]:before.map(s=>'Удалить '+s);
 if(canAdd)labels.push('Добавить тестовый файл');
 assert.deepEqual(actions.map(n=>n.textContent),[...labels,'Отмена']);
 if(!empty)assert.deepEqual(panel.children.map(n=>n.textContent),['Только предпросмотр. Изменения не сохраняются.',...labels,'Отмена']);
 assert.equal(document.activeElement,actions[0]);
 assert.deepEqual(events,[binding]);
 if(!empty){
  const heard=[];
  document.onFocus=n=>heard.push([n===actions.at(-1),n['aria-description']]);
  actions[1].click();assert.equal(document.activeElement,comparison(root,[before[0]]));
  assert.deepEqual(heard,[[true,'Только предпросмотр. Выбрано: удаление файла №2: План.txt (2 Б). Файлов до: 2, после: 1. Изменения не сохраняются.']]);
  assert.deepEqual(panel.children.map(n=>n.tag),['section','section','button','p']);
  assert.equal(panel.children[3].textContent,'Выбрано: удаление файла №2. Ничего не сохранено.');
 }
 else if(canAdd){
  actions[0].click();
  assert.ok(!panel.children.some(n=>n.role==='status'));
  assert.equal(panel.children[1].children[1].children[0].textContent,'№1: Новый.txt (3 Б)');
  assert.equal(document.activeElement,actions.at(-1));
 }
 escape(panel);
 assert.equal(actions.at(-1)['aria-description'],undefined);
 assert.equal(e.pDetail.hidden,false);assert.deepEqual(root.children,[open]);assert.equal(document.activeElement,open);
 open.click();const stale=root.children[0].children.filter(n=>n.tag==='button');
 select('two');stale.forEach(b=>b.click());open.click();
 assert.deepEqual(root.children,[]);assert.ok(!e.pBrowse.children.includes(root));
 assert.deepEqual(events,[binding,...(empty?(canAdd?['add']:[]):[1]),'cancel',binding,'cancel']);
});
test('Контрпример: №2 оставляет первый одноимённый файл; добавление и отмена сохраняют черновик',async t=>{
 const {e,document,events,root,select}=await screen(t),[open]=root.children;
 const draft=e.pNewSubject,detail=e.pDetail.textContent;
 draft.value='Черновик';draft.oninput();open.click();
 const panel=root.children[0],second=panel.children[2];
 assert.equal(second.textContent,'Удалить '+before[1]);second.click();
 const cancel=comparison(root,[before[0]]);
 select('two');const stay=e.pBrowse.children.at(-1).children[1];
 assert.equal(stay.textContent,'Остаться');stay.click();
 assert.equal(e.pCandidate.value,'one');assert.equal(root.children[0],panel);
 cancel.click();assert.equal(document.activeElement,open);assert.deepEqual(root.children,[open]);
 open.click();const add=root.children[0].children[3];assert.equal(add.textContent,'Добавить тестовый файл');add.click();
 comparison(root,[...before,'№3: Новый.txt (3 Б)']).click();
 assert.deepEqual(events,[binding,1,'cancel',binding,'add','cancel']);
 assert.equal(draft.value,'Черновик');assert.equal(e.pDetail.textContent,detail);
});

test('Без адаптера доступна только штатная карточка',async t=>{
 const {root,e,owner}=await screen(t,false);assert.equal(root,undefined);assert.match(e.pDetail.textContent,/2\. План.txt/);
 await owner('b');assert.ok(e.pDetail.hidden);
});

for(const action of ['выбор','ящик','закрытие'])test(`Очистка сеанса: ${action}`,async t=>{
 const {root,e,events,owner,select,hide}=await screen(t),[open]=root.children;
 open.click();const [,first,second,add,cancel]=root.children[0].children;
 if(action==='выбор')select('two');else if(action==='ящик')await owner('b');else hide();
 assert.ok(!e.pBrowse.children.includes(root));assert.deepEqual(root.children,[]);
 for(const button of [first,second,add,cancel,open])button.click();
 assert.deepEqual(events,[binding,'cancel']);assert.deepEqual(root.children,[]);
});

for(const action of ['открытие','удаление','добавление'])test(`Смена выбора без события до действия: ${action}`,async t=>{
 const {root,e,events}=await screen(t),[open]=root.children;
 if(action!=='открытие')open.click();
 e.pCandidate.value='two';
 if(action==='открытие')open.click();else root.children[0].children[action==='удаление'?2:3].click();
 assert.deepEqual(events,action==='открытие'?[]:[binding,'cancel']);
});

function escape(panel){
 const events=[];
 panel.onkeydown({key:'Escape',preventDefault(){events.push('prevent');},stopPropagation(){events.push('stop');}});
 assert.deepEqual(events,['prevent','stop']);
}
for(const field of ['owner','pCandidate'])for(const when of ['до','внутри'])for(const action of ['Отмена','Escape'])
test(`До/После: тихая смена ${field} ${when} cancel, ${action}`,async t=>{
 const other=field==='owner'?'b':'two';
 const {e,document,events,root}=await screen(t,true,()=>{
  e[field].value=when==='до'?previous:other;
  if(action==='Escape')throw Error('Ошибка хоста');
 });
 const previous=e[field].value,draft=e.pNewSubject,[open]=root.children;
 draft.value='Черновик';draft.oninput();open.click();
 const [panel]=root.children,second=panel.children[2];second.click();
 const cancel=comparison(root,[before[0]]);draft.focus();
 if(when==='до')e[field].value=other;
 if(action==='Escape')escape(panel);else cancel.click();
 assert.equal(document.activeElement===draft,true);
 assert.equal(e.pDetail.hidden,true);assert.equal(e.pDetail.textContent,'');
 assert.ok(!e.pBrowse.children.includes(root));assert.deepEqual(root.children,[]);
 assert.equal(cancel['aria-description'],undefined);
 e[field].value=previous;cancel.click();second.click();open.click();
 assert.deepEqual(events,[binding,1,'cancel']);assert.deepEqual(root.children,[]);
 assert.equal(draft.value,'Черновик');assert.equal(document.activeElement,draft);
});

test('Вложенный отзыв при отмене не затрагивает повторно открытую запись',async t=>{
 const {e,document,events,root,select,reopen}=await screen(t,true,()=>select('two'));
 const [open]=root.children;open.click();
 const [panel]=root.children,second=panel.children[2];second.click();
 const cancel=comparison(root,[before[0]]);escape(panel);
 assert.deepEqual(root.children,[]);assert.ok(!e.pBrowse.children.includes(root));
 const fresh=await reopen(),detail=e.pDetail.textContent;
 fresh.children[0].click();const [current]=fresh.children;
 cancel.click();second.click();open.click();
 assert.equal(document.activeElement,current.children[1]);assert.equal(e.pDetail.textContent,detail);
 current.children[2].click();comparison(fresh,[before[0]]);
 assert.deepEqual(events,[binding,1,'cancel',binding,1]);
});

function findNode(node,match){
 if(match(node))return node;
 for(const c of node.children??[]){const result=findNode(c,match);if(result)return result;}
}
test('Без адаптера: локальная примерка файла, одинаковые имена, отмена и отзыв',async t=>{
 const {e,events,select}=await screen(t,false,null,{local:true});
 const find=match=>findNode(e.pBrowse,match);
 const opener=find(n=>n.textContent==='Сравнить список файлов локально');assert.ok(opener);
 opener.click();const picker=find(n=>n.type==='file'),preview=find(n=>n['aria-label']==='Локальный результат');
 assert.ok(picker);const choose=(name,size)=>{picker.files=[{name,size,arrayBuffer(){assert.fail('содержимое для списка не нужно');}}];picker.onchange();};
 choose('План.txt',77);assert.match(preview.textContent,/имя/);
 choose('unsafe.exe',52428801);assert.match(preview.textContent,/50 МиБ/);
 choose('Новый.txt',10);assert.match(preview.textContent,/3\. Новый.txt \(10 Б\)/);assert.match(preview.textContent,/13 Б/);
 const remove=find(n=>n.textContent==='Исключить из примера №2');remove.click();
 assert.match(preview.textContent,/1\. План.txt \(1 Б\)/);assert.equal(preview.textContent,'До: 2 шт., 3 Б\n1. План.txt (1 Б)\n2. План.txt (2 Б)\nПосле: 1 шт., 1 Б\n1. План.txt (1 Б)');
 find(n=>n.textContent==='Закрыть сравнение').click();assert.equal(preview.textContent,'');
 opener.click();const revived=find(n=>n.type==='file');assert.ok(revived&&revived!==picker);
 select('two');assert.equal(e.pDetail.hidden,true);remove.click();assert.equal(preview.textContent,'');assert.deepEqual(events,[]);
});
test('Без адаптера: неполный список не даёт ложного сравнения',async t=>{
 const {e}=await screen(t,false,null,{local:true,partial:true});
 assert.equal(findNode(e.pBrowse,n=>n.textContent==='Сравнить список файлов локально'),undefined);
});
test('Локальный черновик: сохранение только нового текста UTF-8 по явному действию',async t=>{
 const {e,links,objects,revoked,hide}=await screen(t,false,null,{local:true});
 const find=match=>findNode(e.pBrowse,match);
 const edit=find(n=>n.id==='pEditDescription'),save=find(n=>n.textContent==='Скачать черновик .txt');
 assert.ok(edit&&save);assert.equal(links.length,0);edit.value='Перенос встречи\nПятница';edit.oninput();save.click();
 assert.equal(links.length,1);assert.equal(links[0].download,'description.txt');
 assert.equal(await objects[0].text(),edit.value);assert.equal(objects[0].type,'text/plain;charset=utf-8');
 assert.deepEqual(revoked,[]);hide();assert.deepEqual(revoked,['blob:local-1']);
 save.click();assert.equal(links.length,1);
});

test('Смена привязки без смены строки: локальные сравнение и ссылка отозваны, черновик не стёрт',async t=>{
 const {e,links,revoked,bindings,hide}=await screen(t,false,null,{local:true});
 try{
  const find=match=>findNode(e.pBrowse,match);
  const edit=find(n=>n.id==='pEditDescription'),save=find(n=>n.textContent==='Скачать черновик .txt');
  edit.value='Черновик';edit.oninput();save.click();assert.equal(links.length,1);
  const opener=find(n=>n.textContent==='Сравнить список файлов локально');opener.click();
  const omit=find(n=>n.textContent==='Исключить из примера №2');omit.click();
  const preview=find(n=>n['aria-label']==='Локальный результат');assert.match(preview.textContent,/План/);
  bindings();assert.equal(preview.textContent,'');assert.equal(edit.value,'Черновик');
  assert.deepEqual(revoked,['blob:local-1']);assert.equal(save.disabled,true);
  save.click();omit.click();assert.equal(links.length,1);assert.equal(preview.textContent,'');
  assert.equal(find(n=>n.type==='file'),undefined);
 }finally{hide();}
});
