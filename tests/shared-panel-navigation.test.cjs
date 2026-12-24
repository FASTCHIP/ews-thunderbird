'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const context=vm.createContext({});
for(const name of ['shared-range','shared-panel-ui']){
 vm.runInContext(require('node:fs').readFileSync(`xpi/${name}.js`,'utf8'),context);
}
function fixture(){
 const doc={createElement(tag){
  const attrs={},events={};
  return {tag,ownerDocument:doc,events,children:[],text:'',value:'',
   get firstChild(){return this.children[0];},
   set textContent(value){this.replaceChildren();this.text=value;},
   get textContent(){return this.text+this.children.map(c=>c.textContent).join('');},
   replaceChildren(...children){this.text='';this.children=children;},
   appendChild(child){this.children.push(child);},
   setAttribute(k,v){attrs[k]=v;},getAttribute(k){return attrs[k];},
   addEventListener(type,fn){events[type]=fn;},removeEventListener(type){delete events[type];},
   fire(type){events[type]?.();},focus(){if(!this.disabled)doc.activeElement=this;},
   contains(node){return this===node||this.children.some(c=>c.contains(node));}
  };
 }};
 const root=doc.createElement('div'),calls=[],replies=[];
 const panel=context.SharedPanelUI.mountPeriod(root,(key,start,end)=>new Promise(resolve=>{
  calls.push([key,start,end]);
  replies.push(()=>resolve({key,start,end,complete:true,intervals:[[start,end]]}));
 }));
 panel.setCatalog([{key:'a',label:'Отдел'},{key:'b',label:'Группа'}]);
 const all=tag=>root.children.filter(c=>c.tag===tag),[select]=all('select');
 const buttons=all('button'),[load,prev,next]=buttons;
 assert.deepEqual(buttons.map(b=>b.textContent),['Загрузить','Предыдущий период','Следующий период']);
 assert.ok(buttons.every(b=>b.type==='button'));
 const [first,last]=all('input'),status=all('p').find(p=>p.getAttribute('role')==='status');
 function dates(a,b){first.value=a;last.value=b;last.fire('input');}
 function pick(){select.selectedIndex=1;select.fire('change');}
 return {root,doc,panel,select,buttons,load,prev,next,status,calls,replies,dates,pick,
  values:()=>[first.value,last.value],list:all('ul')[0]};
}

test('через 29 февраля и обратно: фокус, явная загрузка, очистка и поздний ответ',async()=>{
 const {root,doc,select,load,prev,next,status,calls,replies,dates,pick,values,list}=fixture();
 pick();dates('2024-02-28','2024-02-29');
 const ready='Нажмите «Загрузить»';
 function move(button,a,b){
  assert.equal(button.disabled,false);button.focus();button.fire('click');
  assert.deepEqual(values(),[a,b]);assert.ok(doc.activeElement===button&&root.contains(button));
  assert.equal(select.selectedIndex,1);assert.ok(root.children.some(c=>c.tag==='p'&&c.textContent==='Группа'));
  assert.equal(status.textContent,ready);assert.equal(list.textContent,'');
 }
 move(next,'2024-03-01','2024-03-02');assert.deepEqual(calls,[]);
 const start='2024-03-01T00:00:00.000Z',end='2024-03-03T00:00:00.000Z';
 load.fire('click');assert.deepEqual(calls,[['b',start,end]]);assert.equal(status.textContent,'Проверка…');
 replies[0]();await new Promise(r=>setImmediate(r));
 assert.equal(list.textContent,`${start} — ${end}`);assert.equal(status.textContent,'Подтверждённые интервалы (UTC)');
 move(prev,'2024-02-28','2024-02-29');assert.equal(calls.length,1);
 load.fire('click');assert.deepEqual(calls[1],['b','2024-02-28T00:00:00.000Z',start]);
 move(next,'2024-03-01','2024-03-02');move(prev,'2024-02-28','2024-02-29');
 replies[1]();await new Promise(r=>setImmediate(r));
 assert.equal(calls.length,2);assert.equal(status.textContent,ready);assert.equal(list.textContent,'');
});

test('без выбора, неверный период, границы и старые обработчики после сброса',()=>{
 const {doc,panel,buttons,prev,next,status,calls,dates,pick,values}=fixture();
 function check(a,b,disabled){
  dates(a,b);assert.deepEqual(buttons.map(c=>c.disabled),disabled);
  for(const c of buttons)if(c.disabled)c.fire('click');
  assert.deepEqual(values(),[a,b]);
 }
 check('2024-02-28','2024-02-29',[true,true,true]);assert.equal(status.textContent,'Выберите календарь');
 pick();check('2024-02-28','2024-02-30',[true,true,true]);assert.match(status.textContent,/Укажите период/);
 check('0001-01-01','0001-01-02',[false,true,false]);
 check('9999-12-29','9999-12-30',[false,false,true]);
 dates('2024-02-28','2024-02-29');prev.focus();
 const stale=[prev.events.click,next.events.click];panel.reset();
 for(const c of [prev,next]){assert.ok(c.disabled);assert.equal(c.events.click,undefined);c.disabled=false;}
 for(const click of stale)click();
 assert.deepEqual(values(),['2024-02-28','2024-02-29']);assert.deepEqual(calls,[]);
 assert.equal(status.textContent,'Доступ не настроен');assert.ok(doc.activeElement===status);
});
