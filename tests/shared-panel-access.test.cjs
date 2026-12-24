'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const context=vm.createContext({});
for(const name of ['shared-range','shared-panel-ui']){
 vm.runInContext(require('node:fs').readFileSync(`xpi/${name}.js`,'utf8'),context);
}
class Element extends EventTarget{
 constructor(tag,doc){
  super();this.tag=tag;this.ownerDocument=doc;this.attrs={};this.style={};this.children=[];this.text='';
 }
 get firstChild(){return this.children[0]||null;}
 set innerHTML(_){assert.fail('Ожидался текст');}
 set textContent(value){this.replaceChildren();this.text=value;}
 get textContent(){return this.text+this.children.map(c=>c.textContent).join('');}
 setAttribute(k,v){this.attrs[k]=String(v);}
 getAttribute(k){return this.attrs[k];}
 contains(node){return this===node||this.children.some(c=>c.contains(node));}
 replaceChildren(...children){
  const doc=this.ownerDocument;
  if(this.children.some(c=>c.contains(doc.activeElement)))doc.activeElement=null;
  this.children=children;this.text='';
 }
 appendChild(child){this.children.push(child);}
 focus(){if(!this.disabled)this.ownerDocument.activeElement=this;}
 fire(type){this.dispatchEvent(new Event(type));}
}
const rows=[{key:'opaque',label:'Календарь '+ 'Подразделение'.repeat(40)}];
function fixture(){
 const doc={createElement:tag=>new Element(tag,doc)};
 const outside=doc.createElement('button');outside.focus();
 function mount(method,load=()=>assert.fail('Лишний запрос')){
  const root=doc.createElement('div'),panel=context.SharedPanelUI[method](root,load);
  panel.setCatalog(rows);
  return {root,panel,all:tag=>root.children.filter(c=>c.tag===tag)};
 }
 return {doc,outside,mount};
}

test('видимые подписи двух панелей, длинное имя и границы периода',()=>{
 const {doc,outside,mount}=fixture(),ids=new Set();
 for(const method of ['mount','mountPeriod']){
  const {all}=mount(method),[select]=all('select'),dates=all('input');
  assert.equal(select.firstChild.textContent,rows[0].label);
  assert.equal(dates.length,method==='mount'?0:2);
  for(const control of [select,...dates]){
   const id=control.getAttribute('id');
   assert.ok(id&&!ids.has(id));ids.add(id);
   const labels=all('label').filter(l=>l.getAttribute('for')===id);
   assert.equal(labels.length,1);
   assert.equal(labels[0].textContent,control.getAttribute('aria-label'));
  }
  for(const date of dates){
   const hint=all('p').find(p=>p.getAttribute('id')===date.getAttribute('aria-describedby'));
   assert.match(hint.textContent,/UTC/);
   assert.match(hint.textContent,/обе даты включительно/iu);
   assert.match(hint.textContent,/конец интервала не включён/iu);
  }
 }
 assert.equal(doc.activeElement,outside);
});

test('перерисовка возвращает фокус только внутри своей панели',()=>{
 const {doc,mount}=fixture(),a=mount('mount'),b=mount('mountPeriod');
 const [other]=a.all('select');other.focus();b.panel.reset();b.panel.setCatalog(rows);
 assert.equal(doc.activeElement,other);
 a.panel.setCatalog(rows);assert.ok(doc.activeElement===a.all('select')[0]);
 b.all('input')[1].focus();b.panel.setCatalog([]);
 assert.equal(doc.activeElement?.getAttribute('role'),'status');
 b.panel.setCatalog(rows);assert.ok(doc.activeElement===b.all('select')[0]);
});

test('отзыв во время загрузки: фокус на статусе, старая кнопка и поздний ответ без эффекта',async()=>{
 let resolve,calls=0;
 const {doc,mount}=fixture();
 const {panel,all,root}=mount('mountPeriod',()=>{calls++;return new Promise(r=>{resolve=r;});});
 const [select]=all('select'),[button]=all('button');
 select.selectedIndex=0;select.fire('change');
 for(const date of all('input')){date.value='2024-02-01';date.fire('input');}
 assert.equal(calls,0);button.focus();button.fire('click');panel.reset();
 const status=all('p').find(p=>p.getAttribute('role')==='status');
 assert.equal(status.getAttribute('tabindex'),'-1');assert.ok(doc.activeElement===status);
 assert.equal(status.textContent,'Доступ не настроен');
 const before=root.textContent;
 button.disabled=false;button.fire('click');assert.equal(calls,1);
 const start='2024-02-01T00:00:00.000Z',end='2024-02-02T00:00:00.000Z';
 resolve({key:rows[0].key,start,end,complete:true,intervals:[[start,end]]});
 await new Promise(r=>setImmediate(r));
 assert.equal(root.textContent,before);assert.ok(doc.activeElement===status);
});
