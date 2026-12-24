'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const context=vm.createContext({});
for(const name of ['shared-range','shared-panel-ui']){
 vm.runInContext(require('node:fs').readFileSync(`xpi/${name}.js`,'utf8'),context);
}
function documentStub(){
 const doc={createElement(tag){
  const attrs={},events={};
  return {tag,ownerDocument:doc,events,children:[],text:'',value:'',
   get firstChild(){return this.children[0];},
   set textContent(value){this.replaceChildren();this.text=value;},
   get textContent(){return this.text+this.children.map(c=>c.textContent).join('');},
   replaceChildren(...children){
    if(this.children.some(c=>c.contains(doc.activeElement)))doc.activeElement=null;
    this.text='';this.children=children;
   },
   appendChild(child){this.children.push(child);},
   setAttribute(k,v){attrs[k]=v;},getAttribute(k){return attrs[k];},
   addEventListener(type,fn){events[type]=fn;},removeEventListener(type){delete events[type];},
   focus(){if(!this.disabled)doc.activeElement=this;},
   contains(node){return this===node||this.children.some(c=>c.contains(node));}
  };
 }};
 return doc;
}
const catalog=[{key:'a',label:'Отдел'}];
const request=['a','2024-02-01T00:00:00.000Z','2024-02-02T00:00:00.000Z'];
const line=`${request[1]} — ${request[2]}`;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
for(const [signal,message] of [['revoke','Доступ отозван'],['stale','Данные устарели']]){
 for(const pending of [false,true])test(`${signal}: ${pending?'в ожидании':'после результата'} и повторная выдача`,async()=>{
  const doc=documentStub(),root=doc.createElement('div'),outside=doc.createElement('button');
  const trace=[],reply=[];
  const panel=context.SharedPanelUI.mountPeriod(root,(...args)=>new Promise(resolve=>{
   trace.push(args);
   const [key,start,end]=args;
   reply.push(()=>resolve({key,start,end,complete:true,intervals:[[start,end]]}));
  }));
  const all=tag=>root.children.filter(c=>c.tag===tag);
  const controls=()=>[...all('select'),...all('input'),...all('button')];
  const status=()=>all('p').find(p=>p.getAttribute('role')==='status');
  function choose(){
   panel.setCatalog(catalog);
   const [select,first,last,load]=controls();
   assert.equal(select.selectedIndex,-1);assert.ok(load.disabled);
   select.selectedIndex=0;select.events.change();
   first.value=last.value='2024-02-01';last.events.input();
   assert.ok(controls().every(c=>!c.disabled));
   assert.ok(all('p').some(p=>p.textContent==='Отдел'));
   return load;
  }
  const load=choose(),old=controls(),list=all('ul')[0];
  const handlers=old.flatMap(c=>Object.values(c.events));
  assert.deepEqual(trace,[]);load.events.click();
  assert.deepEqual(trace,[request]);assert.equal(status().textContent,'Проверка…');
  if(!pending){reply[0]();await tick();assert.equal(list.textContent,line);}
  (pending?load:outside).focus();
  panel[signal]();
  assert.equal(status().textContent,message);
  assert.ok(doc.activeElement===(pending?status():outside));
  assert.equal(list.textContent,'');assert.equal(old[0].children.length,0);
  assert.doesNotMatch(root.textContent,/Отдел|2024-02/);
  assert.equal(controls().length,6);assert.ok(controls().every(c=>c.disabled));
  assert.equal(all('select')[0].children.length,0);
  for(const c of old){assert.deepEqual(c.events,{});c.disabled=false;}
  old[0].selectedIndex=0;
  for(const fn of handlers)fn();
  assert.equal(status().textContent,message);
  const fresh=choose();
  assert.deepEqual(trace,[request]);fresh.events.click();
  for(const fn of handlers)fn();
  if(pending){reply[0]();await tick();}
  assert.equal(status().textContent,'Проверка…');assert.equal(list.textContent,'');
  assert.equal(all('ul')[0].textContent,'');
  reply[1]();await tick();assert.equal(all('ul')[0].textContent,line);
  const late=fresh.events.click;late();panel.destroy();outside.focus();
  panel.revoke();panel.stale();panel.setCatalog(catalog);panel.reset();late();
  reply[2]();await tick();
  assert.equal(root.children.length,0);assert.ok(doc.activeElement===outside);
  assert.deepEqual(trace,[request,request,request]);
 });
}

test('обычный выбор без сигналов периода',()=>{
 const panel=context.SharedPanelUI.mount(documentStub().createElement('div'),()=>{});
 assert.equal(panel.revoke,undefined);assert.equal(panel.stale,undefined);
});
