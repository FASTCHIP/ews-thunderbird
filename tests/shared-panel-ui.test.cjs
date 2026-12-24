'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=require('node:fs').readFileSync('xpi/shared-panel-ui.js','utf8');
const context={};
vm.runInNewContext(source,context);
const {SharedPanelUI}=context;

function element(tag){
 const attrs={},events={};
 let text='';
 return {tag,ownerDocument:{createElement:element},children:[],selectedIndex:-1,
  get firstChild(){return this.children[0]||null;},
  set innerHTML(_){assert.fail('Ожидался текст');},
  set textContent(value){text=value;this.children=[];},
  get textContent(){return text+this.children.map(c=>c.textContent).join('');},
  setAttribute(k,v){attrs[k]=v;},getAttribute(k){return attrs[k];},
  replaceChildren(...children){text='';this.children=children;},
  appendChild(child){this.children.push(child);if(tag==='select'&&this.selectedIndex<0)this.selectedIndex=0;},
  addEventListener(type,fn){(events[type]??=new Set()).add(fn);},
  removeEventListener(type,fn){events[type]?.delete(fn);},
  fire(type){for(const fn of [...events[type]||[]])fn({target:this});}
 };
}
function fixture(){
 const root=element('div'),calls=[];
 const panel=SharedPanelUI.mount(root,(...args)=>calls.push(args));
 function controls(){
  const select=root.children.find(c=>c.tag==='select');
  const button=root.children.find(c=>c.tag==='button');
  const status=root.children.find(c=>c.getAttribute('role')==='status');
  return {select,button,status,pick(i){select.selectedIndex=i;select.fire('change');}};
 }
 return {root,calls,panel,controls};
}
const row={key:'opaque-A',label:'Отдел'};

test('пустой выделенный контейнер, доступные имена и запрет по умолчанию',()=>{
 const {root,controls,calls}=fixture();
 const {select,button,status}=controls();
 assert.ok(select.getAttribute('aria-label'));
 assert.ok(button.textContent);
 assert.equal(button.type,'button');
 assert.equal(status.textContent,'Доступ не настроен');
 assert.ok(select.disabled&&button.disabled);
 button.fire('click');
 assert.deepEqual(calls,[]);
 const before=root.textContent;
 assert.throws(()=>SharedPanelUI.mount(root,()=>{}));
 assert.equal(root.textContent,before);
});

test('только явный клик и только ключ из снимка по индексу',()=>{
 const {panel,controls,calls,root}=fixture();
 const rows=[row,{key:'opaque-B',label:'<b>Группа</b>'}];
 panel.setCatalog(rows);
 const {select,button,pick}=controls();
 assert.equal(select.disabled,false);
 assert.equal(select.children[1].textContent,'<b>Группа</b>');
 assert.doesNotMatch(root.textContent,/opaque/);
 assert.doesNotMatch(String(select.children[1].value),/opaque/);
 rows[1].key='other';rows.reverse();
 for(const i of [-1,2,0.5,'1']){pick(i);button.fire('click');}
 pick(1);
 assert.equal(button.disabled,false);
 select.children[1].value='spoof@dept.invalid';
 select.children[1].textContent='FolderId';
 assert.deepEqual(calls,[]);
 button.fire('click');
 assert.deepEqual(calls,[['opaque-B']]);
 pick(0);button.fire('click');
 assert.deepEqual(calls,[['opaque-B'],['opaque-A']]);
});

test('пустой каталог отличим от отказа; ошибка отвергает весь каталог без чтения геттеров',()=>{
 const {panel,controls,calls}=fixture();
 panel.setCatalog([]);
 const empty=controls().status.textContent;
 assert.ok(empty&&empty!=='Доступ не настроен');
 assert.ok(controls().button.disabled);
 let reads=0;
 for(const bad of [null,{},Array(1),[null],[row,{...row,label:'Другое'}],
  [{...row,key:''}],[{...row,key:'a b'}],[{...row,key:1}],[{...row,label:' '}],
  [{...row,label:null}],[{...row,FolderId:'x'}],[Object.create(row)],
  [{get key(){reads++;return 'x';},label:'Имя'}]]){
  panel.setCatalog([row]);
  const old=controls();old.pick(0);
  panel.setCatalog(bad);
  const {select,button,status}=controls();
  assert.equal(status.textContent,'Доступ не настроен');
  assert.equal(select.children.length,0);
  assert.ok(button.disabled&&select.disabled);
  old.button.fire('click');button.fire('click');
 }
 assert.equal(reads,0);assert.deepEqual(calls,[]);
});

test('замена, отзыв и уничтожение гасят старые кнопки и очищают экран',()=>{
 const {panel,controls,calls,root}=fixture();
 panel.setCatalog([row]);
 const first=controls();first.pick(0);
 panel.setCatalog([{key:'next',label:'Группа'}]);
 assert.doesNotMatch(root.textContent,/Отдел/);
 const second=controls();second.pick(0);first.button.fire('click');second.button.fire('click');
 panel.reset();second.button.fire('click');
 assert.doesNotMatch(root.textContent,/Группа/);
 assert.equal(controls().status.textContent,'Доступ не настроен');
 panel.setCatalog([row]);
 const last=controls();last.pick(0);
 panel.destroy();last.button.fire('click');
 assert.equal(root.firstChild,null);
 root.textContent='Другой экран';
 panel.setCatalog([row]);panel.reset();panel.destroy();
 assert.equal(root.textContent,'Другой экран');
 assert.deepEqual(calls,[['next']]);
});
