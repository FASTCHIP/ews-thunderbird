'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs');
const source=name=>readFileSync(`xpi/${name}`,'utf8');
const start='2030-03-04T10:00:00Z',end='2030-03-04T11:00:00Z';
async function screen(t,onRevoke){
 const e={},calls=[],reply=Promise.withResolvers();
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 function element(tag){return {tag,ownerDocument:document,hidden:false,value:'',textContent:'',dataset:{},children:[],
  append(...nodes){for(const node of nodes)node.remove=()=>{this.children=this.children.filter(x=>x!==node);};this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=[];this.append(...nodes);},focus(){document.activeElement=this;},click(){return this.onclick();},
  setAttribute(name,value){this[name]=value;},removeAttribute(name){delete this[name];},addEventListener(){},querySelector(){return null;},querySelectorAll(){return [];}};}
 for(const [markup,tag,id] of source('meetings.html').matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),id,hidden:/\bhidden\b/.test(markup)};
 e.pAttachments.querySelector=()=>element('button');
 const api={inspect:async()=>({calendars:['a','b'].map(key=>({key,mail:key+'@example.invalid'}))}),
  personalList:async()=>({key:'a',rows:['one','two'].map(id=>({id,start,end,title:id}))}),
  personalInspect:async(key,id)=>{calls.push(id);return {owner:'a@example.invalid',subject:id,start,end,revision:'v'};}};
 const unexpected=[],reader=new Proxy(api,{get(obj,key){return obj[key]??(()=>{unexpected.push(key);throw Error(key);});}});
 t.after(()=>assert.deepEqual(unexpected,[]));
 const stub={bind(){},clearResults(){},reset(){}};
 const ctx=vm.createContext({document,structuredClone,location:{hash:''},browser:{ewsReader:reader},PlannerUI:stub,OrganizerUI:stub,RosterUI:stub});
 vm.runInContext(source('personal-file-panel.js'),ctx);
 ctx.adapter={mount:ctx.PersonalFilePanel,create(){
  calls.push('create');
  const port={open(){calls.push('open');return {opening:1,files:[{name:'План',size:3}]};},
   watch(){calls.push('watch');return true;},compare(){calls.push('compare');return reply.promise;},
   revoke(){calls.push('revoke');onRevoke?.(e);}};
  return {inspect(){calls.push('inspect');return port;},revoke(){calls.push('owner');}};
 }};
 await vm.runInContext(source('meetings.js').replace('const personalBrowser=bindPersonalBrowser();',
  'const personalBrowser=bindPersonalBrowser(...Array(11),adapter);'),ctx);
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 async function show(id){
  e.pCandidate.value=id;e.pCandidate.onchange();await e.pOpen.onclick();
  const root=e.pBrowse.children.find(n=>n.children[0]?.textContent==='Открыть файлы');
  const [open]=root.children;await open.click();
  const [section]=root.children,[close,list]=section.children,[compare,status]=list.children;
  assert.match(compare.textContent,/План/);assert.equal(close.textContent,'Закрыть файлы');
  return {root,open,section,close,list,compare,status};
 }
 return {e,document,calls,reply,show,...await show('one')};
}
const opened=['one','create','inspect','open','watch'];
function escape(section){
 const events=[];
 section.onkeydown({key:'Escape',preventDefault(){events.push('prevent');},stopPropagation(){events.push('stop');}});
 return events;
}
for(const field of ['owner','pCandidate'])for(const before of [true,false])for(const fail of [false,true])
 test(`Закрыть файлы: ${field} ${before?'до':'внутри'} revoke, ${fail?'ошибка':'успех'}`,async t=>{
  const other=field==='owner'?'b':'two';
  let previous,cleared;
  const {e,document,calls,reply,root,open,section,close,list,compare,status}=await screen(t,fields=>{
   cleared=list.children.length===0;
   fields[field].value=before?previous:other;
   if(fail)throw Error('Ошибка хоста');
  });
  const pending=compare.click(),draft=e.pNewSubject;
  draft.value='Черновик';draft.oninput();draft.focus();previous=e[field].value;
  if(before)e[field].value=other;
  if(field==='owner')assert.deepEqual(escape(section),['prevent','stop']);else close.click();
  assert.equal(cleared,true);assert.equal(root.children.length,0);assert.ok(!e.pBrowse.children.includes(root));
  assert.ok(e.pDetail.hidden);assert.equal(e.pDetail.textContent,'');assert.equal(document.activeElement,draft);
  e[field].value=previous;reply.resolve(true);await pending;
  close.click();assert.deepEqual(escape(section),[]);compare.disabled=false;await compare.click();await open.click();
  assert.equal(list.children.length,0);assert.equal(root.children.length,0);assert.equal(status.textContent,'№1: сравнение…');
  assert.equal(draft.value,'Черновик');assert.equal(document.activeElement,draft);
  assert.deepEqual(calls,[...opened,'compare','revoke']);
 });

test('Штатное закрытие и поздний ответ старой карточки не мешают новой',async t=>{
 const {e,document,calls,reply,show,root,open,section,close,compare}=await screen(t);
 const pending=compare.click();close.click();
 assert.equal(root.children[0],open);assert.equal(document.activeElement,open);assert.ok(!e.pDetail.hidden);
 const fresh=await show('two'),detail=e.pDetail.textContent;
 close.click();assert.deepEqual(escape(section),[]);await open.click();reply.resolve(true);await pending;
 assert.equal(document.activeElement,fresh.close);assert.equal(e.pDetail.textContent,detail);
 assert.equal(fresh.root.children[0],fresh.section);assert.equal(fresh.status.textContent,'');
 assert.deepEqual(calls,[...opened,'compare','revoke','two',...opened.slice(1)]);
});
