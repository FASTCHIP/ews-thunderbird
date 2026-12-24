'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const context=vm.createContext({});
for(const name of ['shared-range','shared-panel-ui']){
 vm.runInContext(require('node:fs').readFileSync(`xpi/${name}.js`,'utf8'),context);
}
const rows=[{key:'a',label:'Календарь <отдела> '+ 'Подразделение'.repeat(40)},{key:'b',label:'Группа'}];
function fixture(method){
 const writes=[],requests=[];
 const doc={createElement(tag){
  const attrs={},events={};
  return {tag,ownerDocument:doc,style:{},children:[],text:'',
   get firstChild(){return this.children[0];},
   set innerHTML(_){assert.fail('Ожидался текст');},
   set textContent(value){writes.push(value);this.replaceChildren();this.text=value;},
   get textContent(){return this.text+this.children.map(c=>c.textContent).join('');},
   replaceChildren(...children){this.text='';this.children=children;},
   appendChild(child){this.children.push(child);},
   setAttribute(k,v){attrs[k]=v;},getAttribute(k){return attrs[k];},
   addEventListener(type,fn){events[type]=fn;},removeEventListener(type){delete events[type];},
   fire(type){events[type]?.();},focus(){doc.activeElement=this;},
   contains(node){return this===node||this.children.some(c=>c.contains(node));}
  };
 }};
 const root=doc.createElement('div');root.style.width='10em';
 const panel=context.SharedPanelUI[method](root,(key,start,end)=>new Promise(resolve=>{
  requests.push(()=>resolve({key,start,end,complete:true,intervals:[[start,end]]}));
 }));
 panel.setCatalog(rows);
 const get=tag=>root.children.find(c=>c.tag===tag),select=get('select');
 select.focus();
 function pick(i,event='change'){select.selectedIndex=i;select.fire(event);}
 return {root,doc,panel,get,select,pick,writes,requests};
}
function wraps(node){
 assert.equal(node.style.whiteSpace,'normal');
 assert.equal(node.style.overflowWrap,'anywhere');
}
for(const method of ['mount','mountPeriod']){
 test(method+': полное имя вне списка, смена без запроса и очистка',()=>{
  for(const clear of [p=>p.reset(),p=>p.setCatalog([]),p=>p.destroy()]){
   const {root,doc,panel,select,pick,writes,requests}=fixture(method);
   const outside=()=>root.children.filter(c=>c!==select).map(c=>c.textContent).join('');
   assert.ok(!outside().includes(rows[0].label));
   pick(0);
   const name=root.children.find(c=>c!==select&&c.textContent===rows[0].label);
   assert.ok(name,'Нет отдельного полного имени');wraps(name);
   writes.length=0;pick(1,'input');
   assert.equal(name.textContent,rows[1].label);assert.ok(!outside().includes(rows[0].label));
   assert.ok(!writes.some(v=>v.includes(rows[0].label)));
   assert.ok(doc.activeElement===select&&root.children.includes(select));
   pick(-1);assert.equal(name.textContent,'');pick(0);clear(panel);
   assert.equal(name.textContent,'');assert.ok(!root.textContent.includes(rows[0].label));
   assert.equal(requests.length,0);
  }
 });
}
test('перенос интервала, немедленная очистка и отсутствие записей от позднего ответа',async()=>{
 const {root,panel,get,pick,writes,requests}=fixture('mountPeriod');
 pick(0);
 for(const date of root.children.filter(c=>c.tag==='input')){date.value='2024-02-01';date.fire('input');}
 assert.equal(requests.length,0);
 const list=get('ul'),click=()=>get('button').fire('click');
 click();requests[0]();await new Promise(r=>setImmediate(r));
 assert.equal(list.firstChild.textContent,'2024-02-01T00:00:00.000Z — 2024-02-02T00:00:00.000Z');
 wraps(list.firstChild);
 pick(1,'input');assert.equal(list.textContent,'');
 for(const change of [()=>pick(0),()=>panel.reset()]){
  click();const reply=requests.at(-1);change();writes.length=0;
  reply();await new Promise(r=>setImmediate(r));
  assert.deepEqual(writes,[]);assert.equal(list.textContent,'');
 }
 assert.equal(requests.length,3);
});
