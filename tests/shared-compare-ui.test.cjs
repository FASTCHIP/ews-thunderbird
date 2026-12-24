'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const scope={};
for(const name of ['range','calendar-intersection','compare-ui'])
 runInNewContext(readFileSync(`xpi/shared-${name}.js`,'utf8'),scope);

function element(tag,doc={activeElement:null,createElement:name=>element(name,doc)}){
 const attrs={},events={};
 let text='',disabled=false;
 return {tag,ownerDocument:doc,children:[],value:'',
  focus(){
   if(!disabled&&doc.activeElement!==this&&(['button','input','select'].includes(tag)||attrs.tabindex==='-1')){
    doc.activeElement=this;this.fire('focus');
   }
  },
  get disabled(){return disabled;},
  set disabled(v){
   disabled=v;
   if(v&&doc.activeElement===this){doc.activeElement=null;this.fire('blur');}
  },
  get firstChild(){return this.children[0];},
  set textContent(v){doc.record?.(this,v);text=v;this.children=[];},
  get textContent(){return text+this.children.map(c=>c.textContent).join('');},
  setAttribute(k,v){attrs[k]=v;},getAttribute(k){return attrs[k];},
  replaceChildren(...nodes){text='';this.children=nodes;},
  appendChild(node){this.children.push(node);},
  addEventListener(type,fn){(events[type]??=new Set()).add(fn);},
  removeEventListener(type,fn){events[type]?.delete(fn);},
  fire(type){for(const fn of events[type]||[])fn({target:this});},
  edit(v){this[tag==='select'?'selectedIndex':'value']=v;this.fire(tag==='select'?'change':'input');}
 };
}
const catalog=['А','Б','В'].map((label,i)=>({key:'opaque'+i,label}));
const day='2024-02-29',start=day+'T00:00:00.000Z',end='2024-03-01T00:00:00.000Z';
const a=day+'T10:00:00.000Z',b=day+'T11:00:00.000Z';
const left={key:'opaque0',start,end,complete:true,intervals:[[start,b]]};
const right={key:'opaque1',start,end,complete:true,intervals:[[a,end]]};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(onCancel){
 const root=element('div'),calls=[];
 const ui=scope.SharedCompareUI.mount(root,(...args)=>new Promise((resolve,reject)=>calls.push({args,resolve,reject})),onCancel);
 ui.setCatalog(catalog);
 const all=tag=>root.children.filter(n=>n.tag===tag);
 const fields=[...all('select'),...all('input')],button=all('button')[0];
 const status=root.children.find(n=>n.getAttribute('role')==='status');
 const ready=()=>fields.forEach((f,i)=>f.edit([0,1,day,day][i]));
 return {root,ui,calls,fields,button,status,ready,click:()=>button.fire('click'),list:all('ul')[0]};
}

test('сравнение: ровно одна отмена незавершённой загрузки без аргументов',async()=>{
 const edits=[2,2,'2024-02-28','2024-03-01'];
 for(const interrupt of [
  ...edits.map((v,i)=>f=>{f.fields[i].edit(v);f.ready();}),
  ...edits.map((v,i)=>f=>{f.fields[i][i<2?'selectedIndex':'value']=v;f.ui.isLoadCurrent();}),
  ...[0,1].map(i=>f=>f.root.children.find(n=>n.getAttribute('role')==='group').children[i].fire('click')),
  f=>f.ui.setCatalog(catalog),f=>f.ui.revoke(),f=>f.ui.destroy()
 ]){
  const signals=[],f=fixture((...args)=>signals.push(args));
  f.ready();f.click();assert.deepEqual(signals,[]);
  assert.deepEqual(f.calls[0].args,['opaque0','opaque1',start,end]);
  interrupt(f);assert.deepEqual(signals,[[]]);assert.equal(f.ui.isLoadCurrent(),false);
  const screen=f.root.textContent;
  f.calls[0].resolve([left,right]);await tick();assert.equal(f.root.textContent,screen);
  f.ui.destroy();assert.deepEqual(signals,[[]]);
 }
});

test('сравнение: нет отмены до отправки и после ответа или ошибки, включая тихую правку',async()=>{
 for(const silent of [true,false])for(const reply of [c=>c.resolve([left,right]),c=>c.resolve(null),c=>c.reject(Error())]){
  const signals=[],f=fixture(()=>signals.push('отмена'));
  f.ready();f.button.focus();f.status.addEventListener('focus',()=>f.fields[0].edit(2));
  f.click();assert.equal(f.calls.length,0);
  f.ready();f.click();if(silent)f.fields[1].selectedIndex=2;
  reply(f.calls[0]);await tick();f.fields[0].edit(2);f.ui.destroy();
  assert.deepEqual(signals,[]);
 }
});

test('сравнение: синхронный отзыв из отмены не возвращает подписи, статус и фокус',async()=>{
 for(const interrupt of [f=>f.fields[1].edit(2),f=>f.ui.setCatalog(catalog),f=>f.ui.revoke()]){
  const signals=[],writes=[],f=fixture(()=>{
   signals.push(f.ui.isLoadCurrent());f.ui.revoke();outside.focus();
   doc.record=(_,value)=>writes.push(value);
  });
  const doc=f.root.ownerDocument,outside=doc.createElement('button');
  f.ready();f.button.focus();f.click();interrupt(f);
  f.calls[0].resolve([left,right]);await tick();
  assert.deepEqual(signals,[false]);assert.deepEqual(writes,[]);
  assert.equal(doc.activeElement,outside);assert.equal(f.status.textContent,'Доступ отозван');
  assert.ok(f.fields.slice(0,2).every(field=>!field.children.length));
  assert.equal(f.calls.length,1);
 }
});

test('сравнение: исключение при отмене и поздний ответ не снимают новый запрос',async()=>{
 let count=0;
 const f=fixture(()=>{count++;throw Error('private');});
 f.ready();f.click();f.fields[1].edit(2);f.click();
 assert.equal(count,1);assert.equal(f.calls.length,2);
 f.calls[0].resolve([left,right]);await tick();
 assert.equal(f.ui.isLoadCurrent(),true);assert.equal(f.status.textContent,'Загрузка…');
 f.calls[1].resolve([left,{...right,key:'opaque2'}]);await tick();
 assert.equal(f.list.textContent,`${a} — ${b}`);f.ui.destroy();assert.equal(count,1);
});

test('подписи, разные календари, одно окно UTC и один вызов по кнопке',async()=>{
 const {root,fields,button,status,ready,calls,click,list}=fixture();
 assert.equal(fields.length,4);
 assert.equal(new Set(fields.map(f=>f.getAttribute('id'))).size,4);
 for(const field of fields)assert.ok(root.children.some(n=>n.tag==='label'&&n.textContent&&n.getAttribute('for')===field.getAttribute('id')));
 assert.equal(button.type,'button');assert.match(button.textContent,/Загрузить/);
 assert.ok(button.disabled);click();ready();fields[1].edit(0);click();
 ready();fields[3].edit('2024-04-01');click();ready();
 assert.equal(calls.length,0);assert.equal(button.disabled,false);
 click();assert.deepEqual(calls.map(c=>c.args),[['opaque0','opaque1',start,end]]);
 assert.match(status.textContent,/Загруз/);
 calls[0].resolve([left,right]);await tick();
 assert.deepEqual(list.children.map(n=>n.textContent),[`${a} — ${b}`]);
 assert.doesNotMatch(root.textContent,/opaque|00:00:00|свобод/i);
});

test('сравнение: навигация до границы и обратно сохраняет фокус и пару без загрузки',async()=>{
 for(const [i,from,mid,edge,until] of [[0,'0001-01-03','0001-01-02','0001-01-01','0001-01-03'],
  [1,'9999-12-28','9999-12-29','9999-12-30','9999-12-30']]){
  const {root,fields,ready,button,click,calls}=fixture(),doc=root.ownerDocument;
  const nav=root.children.find(n=>n.getAttribute('role')==='group')?.children;
  assert.deepEqual(nav?.map(n=>n.textContent),['Предыдущий период','Следующий период']);
  const move=nav[i],back=nav[1-i];
  ready();fields[0].edit(2);fields[2].edit(from);fields[3].edit(from);
  move.focus();move.fire('click');assert.equal(doc.activeElement,move);
  assert.deepEqual(fields.slice(2).map(n=>n.value),[mid,mid]);
  move.fire('click');assert.ok(doc.activeElement===back);assert.ok(move.disabled&&!back.disabled);
  assert.deepEqual(fields.slice(2).map(n=>n.value),[edge,edge]);
  const live=root.children.find(n=>n.getAttribute('aria-live')==='polite');
  assert.ok(live.textContent.includes(edge));assert.match(live.textContent,/UTC/);
  back.fire('click');assert.equal(doc.activeElement,back);assert.ok(live.textContent.includes(mid));
  assert.deepEqual(fields.slice(0,2).map(n=>n.selectedIndex),[2,1]);assert.equal(button.disabled,false);
  assert.equal(calls.length,0);click();
  assert.deepEqual(calls.map(c=>c.args),[['opaque2','opaque1',mid+'T00:00:00.000Z',until+'T00:00:00.000Z']]);
  const outside=doc.createElement('button');outside.focus();move.fire('click');assert.equal(doc.activeElement,outside);
  back.fire('click');move.addEventListener('blur',()=>outside.focus());move.focus();move.fire('click');
  calls[0].resolve(null);await tick();assert.equal(doc.activeElement,outside);assert.equal(calls.length,1);
  assert.equal(button.disabled,false);assert.ok(live.textContent.includes(edge));
 }
});

test('сравнение: blur на границе не перезаписывает отзыв или новый выбор',async()=>{
 for(const [i,date] of [[0,'0001-01-02'],[1,'9999-12-29']])
 for(const external of [false,true])for(const revoke of [true,false]){
  const {root,ui,fields,ready,button,click,status,list,calls}=fixture(),doc=root.ownerDocument;
  const nav=root.children.find(n=>n.getAttribute('role')==='group').children;
  const live=root.children.find(n=>n.getAttribute('aria-live')==='polite');
  const move=nav[i],outside=doc.createElement('button'),statuses=[],periods=[],fresh=catalog.slice(1);
  ready();fields[2].edit(date);fields[3].edit(date);
  move.addEventListener('blur',()=>{
   (external?outside:fields[1]).focus();
   doc.record=(node,value)=>{
    if(node===status)statuses.push(value);
    if(node===live)periods.push(value);
   };
   if(revoke)ui.revoke();else ui.setCatalog(fresh);
  });
  move.focus();move.fire('click');await tick();
  const message=revoke?'Доступ отозван':'Выберите два разных календаря';
  assert.deepEqual(statuses,[message]);assert.deepEqual(periods,['']);
  assert.equal(status.textContent,message);assert.equal(doc.activeElement,external?outside:revoke?status:fields[0]);
  assert.equal(live.textContent,'');assert.equal(list.children.length,0);
  assert.ok(button.disabled&&nav.every(n=>n.disabled));assert.equal(calls.length,0);
  if(revoke)ui.setCatalog(fresh);
  ready();assert.equal(calls.length,0);click();
  assert.deepEqual(calls.map(c=>c.args),[['opaque1','opaque2',start,end]]);
  calls[0].resolve(fresh.map(({key})=>({...left,key,intervals:[]})));await tick();
  assert.equal(status.textContent,'В выбранном периоде нет пересечений');
  assert.equal(list.children.length,0);assert.equal(calls.length,1);
 }
});

for(const invalid of ['выбор','дата'])test(`сравнение: blur «Загрузить», причина — ${invalid}`,async()=>{
 for(const revoke of [true,false])for(const external of [false,true])for(const silent of [false,true]){
  const {root,ui,fields,ready,button,click,status,list,calls}=fixture(),doc=root.ownerDocument;
  const nav=root.children.find(n=>n.getAttribute('role')==='group').children;
  const live=root.children.find(n=>n.getAttribute('aria-live')==='polite');
  const outside=doc.createElement('button'),statuses=[],periods=[],fresh=catalog.slice(1);
  function prepare(){
   fields[0].selectedIndex=0;fields[1].selectedIndex=1;
   fields[2].value='2024-02-28';fields[3].edit('2024-02-28');nav[1].fire('click');
  }
  ready();nav[1].fire('click');
  button.addEventListener('blur',()=>{
   (external?outside:fields[1]).focus();
   doc.record=(node,value)=>{
    if(node===status)statuses.push(value);
    if(node===live)periods.push(value);
   };
   if(revoke)ui.revoke();else{ui.setCatalog(fresh);prepare();}
  });
  button.focus();
  if(invalid==='выбор')fields[1].selectedIndex=0;else fields[3].value='';
  if(silent)click();else if(invalid==='выбор')fields[1].fire('change');else fields[3].fire('input');
  await tick();
  const prompt='Нажмите «Загрузить»',period=`Период (UTC): ${day} — ${day} включительно.`;
  assert.deepEqual(statuses,revoke?['Доступ отозван']:['Выберите два разных календаря',prompt,prompt]);
  assert.deepEqual(periods,revoke?['']:['','','',period]);
  assert.equal(status.textContent,revoke?'Доступ отозван':prompt);assert.equal(live.textContent,revoke?'':period);
  assert.equal(doc.activeElement,external?outside:revoke?status:fields[0]);
  assert.equal(list.children.length,0);assert.equal(calls.length,0);
  assert.ok([button,...nav].every(n=>n.disabled===revoke));
  if(revoke){ui.setCatalog(fresh);prepare();}
  assert.equal(calls.length,0);click();
  assert.deepEqual(calls.map(c=>c.args),[['opaque1','opaque2',start,end]]);
  calls[0].resolve([{...left,key:fresh[0].key},{...right,key:fresh[1].key}]);await tick();
  assert.deepEqual(list.children.map(n=>n.textContent),[`${a} — ${b}`]);
 }
});

for(const revoke of [true,false])test(`сравнение: setCatalog, blur «Загрузить» — ${revoke?'отзыв':'новый каталог'}`,async()=>{
 for(const external of [false,true]){
  const {root,ui,fields,ready,button,click,status,calls,list}=fixture(),doc=root.ownerDocument;
  const outside=doc.createElement('button'),statuses=[],labels=[],periods=[],fresh=catalog.slice(1);
  const nav=root.children.find(n=>n.getAttribute('role')==='group').children;
  const descriptions=fields.slice(0,2).map(field=>root.children.find(n=>n.getAttribute('id')===field.getAttribute('aria-describedby')));
  function prepare(){
   fields[0].selectedIndex=0;fields[1].selectedIndex=1;fields[2].value=day;fields[3].edit(day);
  }
  ready();button.addEventListener('blur',()=>{
   (external?outside:fields[1]).focus();
   doc.record=(node,value)=>{
    if(node===status)statuses.push(value);
    if(node.getAttribute('aria-live')==='polite')periods.push(value);
    if(descriptions.includes(node)||node.tag==='option')labels.push(value);
   };
   if(revoke)ui.revoke();else{ui.setCatalog(fresh);prepare();}
  });
  button.focus();ui.setCatalog(catalog);await tick();
  assert.deepEqual(statuses,revoke?['Доступ отозван']:['Выберите два разных календаря','Нажмите «Загрузить»']);
  assert.deepEqual(labels,revoke?['','']:['','','Б','В','Б','В','Б','В']);
  assert.deepEqual(periods,revoke?['']:['','']);assert.equal(ui.isLoadCurrent(),false);
  assert.equal(doc.activeElement,external?outside:revoke?status:fields[0]);
  assert.deepEqual(descriptions.map(n=>n.textContent),revoke?['','']:['Б','В']);
  for(const field of fields.slice(0,2))assert.deepEqual(field.children.map(n=>n.textContent),revoke?[]:['Б','В']);
  assert.deepEqual(fields.slice(0,2).map(n=>n.selectedIndex),revoke?[-1,-1]:[0,1]);
  assert.ok([...fields,button,...nav].every(n=>n.disabled===revoke));
  if(revoke){
   ready();click();assert.equal(status.textContent,'Доступ отозван');assert.equal(calls.length,0);
   ui.setCatalog(fresh);prepare();
  }
  fields[1].edit(0);assert.ok(button.disabled);fields[1].edit(1);assert.equal(button.disabled,false);
  assert.equal(calls.length,0);click();
  assert.deepEqual(calls.map(c=>c.args),[['opaque1','opaque2',start,end]]);
  calls[0].resolve([{...left,key:fresh[0].key},{...right,key:fresh[1].key}]);await tick();
  assert.deepEqual(list.children.map(n=>n.textContent),[`${a} — ${b}`]);
 }
});

test('фокус при загрузке, замене каталога и отзыве не меняется от позднего ответа',async()=>{
 for(const action of ['ответ','замена','отзыв']){
  const {root,ui,fields,ready,button,click,status,calls}=fixture(),doc=root.ownerDocument;
  assert.equal(doc.activeElement,null);
  ready();button.focus();click();
  assert.ok(button.disabled);
  assert.equal(doc.activeElement,status);
  if(action==='замена')ui.setCatalog(catalog.slice(1));
  if(action==='отзыв')ui.revoke();
  const target=action==='замена'?fields[0]:status;
  assert.equal(doc.activeElement,target);
  calls[0].resolve([left,right]);await tick();
  assert.equal(doc.activeElement,target);
  fields[1].focus();ui.revoke();assert.equal(doc.activeElement,status);
 }
});

test('изменение даты в status.focus отменяет отправку до следующего клика',()=>{
 const {fields,ready,button,click,status,calls}=fixture();
 const focus=status.focus;
 status.focus=function(){
  focus.call(this);
  fields[2].edit('2024-02-28');
 };
 ready();button.focus();click();
 assert.equal(calls.length,0);
 assert.equal(status.textContent,'Нажмите «Загрузить»');
 assert.equal(button.disabled,false);
 click();
 assert.deepEqual(calls.map(c=>c.args),[['opaque0','opaque1','2024-02-28T00:00:00.000Z',end]]);
});

for(const event of ['focus','blur'])test(`${event}: смена состояния до отправки отменяет старый вызов`,()=>{
 for(const [change,message] of [
  [f=>f.fields[1].edit(0),'Выберите два разных календаря'],
  [f=>{f.fields[0].edit(2);f.fields[0].edit(0);},'Нажмите «Загрузить»'],
  [f=>{f.fields[3].value='';},'Укажите период от 1 до 31 дня'],
  [f=>f.ui.setCatalog(catalog.slice(1)),'Выберите два разных календаря'],
  [f=>f.ui.revoke(),'Доступ отозван']
 ]){
  const f=fixture(),{button,status,calls,click}=f;
  (event==='blur'?button:status).addEventListener(event,()=>change(f));
  f.ready();button.focus();click();
  assert.equal(calls.length,0);
  assert.equal(status.textContent,message);
  assert.equal(button.disabled,message!=='Нажмите «Загрузить»');
  if(button.disabled){f.ui.setCatalog(catalog);f.ready();}
  click();
  assert.deepEqual(calls.map(c=>c.args),[['opaque0','opaque1',start,end]]);
 }
});

test('blur при отключении кнопки оставляет фокус снаружи',()=>{
 const {root,ready,button,click,calls}=fixture(),doc=root.ownerDocument;
 const outside=doc.createElement('button');
 button.addEventListener('blur',()=>outside.focus());
 ready();button.focus();click();
 assert.equal(doc.activeElement,outside);
 assert.equal(calls.length,1);
});

test('Tab наружу во время загрузки: ни переход, ни ответ не забирают фокус',async()=>{
 for(const action of ['ответ','замена','отзыв']){
  const {root,ui,ready,button,click,calls}=fixture(),doc=root.ownerDocument;
  const outside=doc.createElement('button');
  ready();button.focus();click();outside.focus();
  if(action==='замена')ui.setCatalog(catalog.slice(1));
  if(action==='отзыв')ui.revoke();
  assert.equal(doc.activeElement,outside);
  calls[0].resolve([left,right]);await tick();
  assert.equal(doc.activeElement,outside);
 }
});

test('полные подписи обоих выборов не возвращаются после замены и отзыва',async()=>{
 const {root,ui,fields,ready,click,calls}=fixture();
 const prefix='ДлиннаяПодпись'.repeat(40),labels=catalog.map(r=>prefix+' <'+r.label+'>');
 ui.setCatalog(catalog.map(({key},i)=>({key,label:labels[i]})));
 const ids=fields.map(f=>f.getAttribute('aria-describedby'));
 assert.ok(ids.every(Boolean));
 assert.equal(new Set(ids.slice(0,3)).size,3);
 const descriptions=ids.slice(0,2).map(id=>{
  const matches=root.children.filter(n=>n.getAttribute('id')===id);
  assert.equal(matches.length,1);
  return matches[0];
 });
 function check(...expected){
  assert.deepEqual(descriptions.map(n=>n.textContent),expected);
  assert.doesNotMatch(root.textContent,/opaque/);
 }
 check('','');
 fields[0].edit(2);check(labels[2],'');
 ready();check(labels[0],labels[1]);click();
 fields[1].edit(2);check(labels[0],labels[2]);
 ui.setCatalog(catalog);check('','');
 assert.ok(!root.textContent.includes(prefix));
 ready();calls[0].resolve([left,right]);await tick();check('А','Б');
 click();ui.revoke();check('','');
 calls[1].resolve([left,right]);await tick();check('','');
 assert.ok(!root.textContent.includes(prefix));
});

test('узкий контейнер: DOM-контракт ширины, переноса и порядка полей',async()=>{
 const {root,ui,fields,button,status,ready,click,calls,list}=fixture();
 const labels=['Календарь  отдела планирования и согласования '.repeat(12).trim(),'БезПробелов'.repeat(60)];
 ui.setCatalog(labels.map((label,i)=>({key:catalog[i].key,label})));
 ready();button.focus();click();calls[0].resolve([left,right]);await tick();
 assert.equal(root.ownerDocument.activeElement,status);
 assert.equal(status.getAttribute('tabindex'),'-1');
 const controls=root.children.filter(n=>['select','input','button'].includes(n.tag));
 assert.deepEqual(controls,[...fields,button]);
 for(const field of controls)assert.equal(field.getAttribute('tabindex'),undefined);
 for(const [i,select] of fields.slice(0,2).entries()){
  assert.deepEqual(select.children.map(n=>n.textContent),labels);
  const description=root.children.find(n=>n.getAttribute('id')===select.getAttribute('aria-describedby'));
  assert.equal(description.textContent,labels[i]);
  assert.match(description.getAttribute('style'),/white-space:pre-wrap/);
 }
 assert.equal(list.textContent,`${a} — ${b}`);
 for(const el of [...root.children,...list.children]){
  const style=el.getAttribute('style')||'';
  assert.match(style,/box-sizing:border-box/,el.tag);
  assert.match(style,/min-width:0(?:;|$)/,el.tag);
  assert.match(style,/max-width:100%/,el.tag);
  assert.doesNotMatch(style,/(?:^|;)(?:color|background|outline|overflow|text-overflow):|nowrap/);
  if(el.tag==='label')assert.match(style,/display:block/);
  if(!['select','input'].includes(el.tag)){
   assert.match(style,/white-space:(?:normal|pre-wrap)/,el.tag);
   assert.match(style,/overflow-wrap:anywhere/,el.tag);
  }
 }
});

test('обе границы каждого интервала переносятся перед T без изменения текста UTC',async()=>{
 const {ui,fields,ready,click,calls,list,status}=fixture();
 const intervals=[[start,a],[day+'T23:59:59.987Z',end]];
 const pair=[{...left,intervals},{...right,intervals:[[start,end]]}];
 ready();click();calls[0].resolve(pair);await tick();
 const lines=intervals.map(row=>row.join(' — '));
 assert.deepEqual(list.children.map(n=>n.textContent),lines);
 for(const [i,item] of list.children.entries()){
  assert.equal(item.tag,'li');
  const [from,to]=intervals[i];
  assert.deepEqual(item.children.map(n=>n.textContent),[from.slice(0,10),from.slice(10),' — ',to.slice(0,10),to.slice(10)]);
  for(const part of item.children){
   assert.equal(part.tag,'span');
   assert.equal(part.getAttribute('aria-hidden'),undefined);
   assert.equal(part.getAttribute('tabindex'),undefined);
   if(part.textContent===' — ')continue;
   const style=part.getAttribute('style');
   assert.match(style,/display:inline-block/);
   assert.match(style,/max-width:100%/);
   assert.match(style,/overflow-wrap:anywhere/);
   assert.doesNotMatch(style,/nowrap|overflow:hidden/);
  }
 }
 fields[3].edit('');assert.equal(list.children.length,0);
 ready();click();calls[1].resolve(pair);await tick();
 assert.equal(list.textContent,lines.join(''));
 ui.revoke();assert.equal(list.children.length,0);
 assert.equal(status.textContent,'Доступ отозван');
});

test('DOM пакета без вычисляемого textContent сохраняет строку интервала',async()=>{
 const {root,ready,click,calls,list}=fixture(),doc=root.ownerDocument;
 const create=doc.createElement;
 doc.createElement=tag=>tag==='li'?{
  setAttribute(){},replaceChildren(...nodes){this.children=nodes;}
 }:create(tag);
 ready();click();calls[0].resolve([left,right]);await tick();
 assert.deepEqual(list.children.map(n=>n.textContent),[`${a} — ${b}`]);
});

test('неверный период без события исключает старый результат',async()=>{
 const f=fixture();
 f.ready();f.click();f.fields[2].value='2024-03-01';f.calls[0].resolve([left,right]);await tick();
 assert.equal(f.list.textContent,'');
 assert.equal(f.status.textContent,'Укажите период от 1 до 31 дня');
 assert.equal(f.button.disabled,true);
});

test('смена выбора или даты без события: ответ и отказ не меняют фокус и не скрывают подсказку',async()=>{
 for(const reject of [false,true])for(const i of [0,1,2,3]){
  const f=fixture(),field=f.fields[i];
  f.ready();f.click();field.focus();
  if(i<2)field.selectedIndex=2;
  else field.value=i===2?'2024-02-28':'2024-03-01';
  if(reject)f.calls[0].reject(Error('private'));
  else f.calls[0].resolve([left,right]);
  await tick();
  assert.equal(f.list.textContent,'');
  assert.equal(f.status.textContent,'Нажмите «Загрузить»');
  assert.equal(f.button.disabled,false);
  assert.equal(f.root.ownerDocument.activeElement,field);
  if(i<2){
   const id=field.getAttribute('aria-describedby');
   assert.equal(f.root.children.find(n=>n.getAttribute('id')===id).textContent,'В');
  }
 }
});

test('локальная сверка обновляет подсказку, поздний ответ сохраняет новую загрузку и фокус',async()=>{
 const f=fixture(),field=f.fields[1];
 f.ready();assert.equal(f.ui.isLoadCurrent(),false);
 f.click();field.focus();assert.equal(f.ui.isLoadCurrent(),true);
 field.selectedIndex=2;assert.equal(f.ui.isLoadCurrent(),false);
 assert.equal(f.status.textContent,'Нажмите «Загрузить»');assert.equal(f.button.disabled,false);
 assert.equal(f.root.children.find(n=>n.getAttribute('id')===field.getAttribute('aria-describedby')).textContent,'В');
 f.click();f.calls[0].resolve([left,right]);await tick();
 assert.equal(f.ui.isLoadCurrent(),true);assert.ok(f.button.disabled);
 assert.equal(f.status.textContent,'Загрузка…');assert.equal(f.root.ownerDocument.activeElement,field);
 f.calls[1].resolve([left,{...right,key:'opaque2'}]);await tick();
 assert.equal(f.ui.isLoadCurrent(),false);assert.equal(f.list.textContent,`${a} — ${b}`);
});

test('сверка опубликованного результата и пустого пересечения учитывает все четыре поля',async()=>{
 for(const empty of [false,true])for(const i of [0,1,2,3]){
  const f=fixture(),field=f.fields[i];
  f.ready();f.click();field.focus();
  f.calls[0].resolve([left,empty?{...right,intervals:[]}:right]);await tick();
  assert.equal(f.ui.isLoadCurrent(),false);
  assert.equal(f.list.textContent,empty?'':`${a} — ${b}`);
  assert.equal(f.status.textContent,empty?'В выбранном периоде нет пересечений':'Пересечения (UTC)');
  const args=['opaque0','opaque1',start,end];
  if(i<2){field.selectedIndex=2;args[i]='opaque2';}
  else{
   field.value=i===2?'2024-02-28':'2024-03-01';
   args[i]=i===2?'2024-02-28T00:00:00.000Z':'2024-03-02T00:00:00.000Z';
  }
  assert.equal(f.ui.isLoadCurrent(),false);
  assert.equal(f.list.children.length,0);assert.equal(f.calls.length,1);
  assert.equal(f.status.textContent,'Нажмите «Загрузить»');assert.equal(f.button.disabled,false);
  assert.equal(f.root.ownerDocument.activeElement,field);
  f.click();assert.deepEqual(f.calls[1].args,args);
  f.calls[1].resolve([{...left,key:args[0],start:args[2],end:args[3]},
   {...right,key:args[1],start:args[2],end:args[3]}]);await tick();
  assert.equal(f.list.textContent,`${a} — ${b}`);
 }
});

for(const reject of [false,true]){
 const message=reject?'Ошибка загрузки':'Данные не подтверждены';
 test(`${message}: сверка сохраняет диагностику только для исходных полей`,async()=>{
  for(const i of [2,3,0,1]){
   const {root,ui,fields,ready,click,calls,status,button,list}=fixture(),field=fields[i];
   ready();click();field.focus();
   if(reject)calls[0].reject(Error('private'));else calls[0].resolve(null);
   await tick();
   assert.equal(ui.isLoadCurrent(),false);
   assert.equal(status.textContent,message);assert.equal(button.disabled,false);
   assert.equal(root.ownerDocument.activeElement,field);
   if(i<2)field.selectedIndex=2;else field.value=i===2?'2024-03-01':'2024-02-28';
   assert.equal(ui.isLoadCurrent(),false);
   assert.equal(status.textContent,i<2?'Нажмите «Загрузить»':'Укажите период от 1 до 31 дня');
   assert.equal(button.disabled,i>=2);assert.equal(calls.length,1);
   assert.equal(root.ownerDocument.activeElement,field);assert.equal(list.textContent,'');
   if(i>=2){click();assert.equal(calls.length,1);field.edit(day);fields[1].edit(2);}
   const labels=fields.slice(0,2).map(f=>root.children.find(n=>n.getAttribute('id')===f.getAttribute('aria-describedby')).textContent);
   assert.deepEqual(labels,i===0?['В','Б']:['А','В']);
   const x=i===0?{...left,key:'opaque2'}:left,y=i===0?right:{...right,key:'opaque2'};
   click();assert.deepEqual(calls[1].args,[x.key,y.key,start,end]);
   calls[1].resolve([x,y]);await tick();
   assert.equal(list.textContent,`${a} — ${b}`);assert.equal(root.ownerDocument.activeElement,field);
  }
 });
}

test('неверный выбор или период после публикации блокирует повторный клик',async()=>{
 for(const i of [0,2]){
  const f=fixture();f.ready();f.click();f.calls[0].resolve([left,right]);await tick();
  if(i===0)f.fields[i].selectedIndex=1;else f.fields[i].value='';
  f.ui.isLoadCurrent();
  assert.equal(f.status.textContent,i===0?'Выберите два разных календаря':'Укажите период от 1 до 31 дня');
  assert.equal(f.list.textContent,'');assert.ok(f.button.disabled);f.click();assert.equal(f.calls.length,1);
 }
});

test('поздний ответ или отказ не разблокирует кнопку нового запроса',async()=>{
 for(const reject of [false,true]){
  const f=fixture();f.ready();f.click();
  f.fields[1].edit(2);f.click();
  if(reject)f.calls[0].reject(Error('private'));
  else f.calls[0].resolve([left,right]);
  await tick();
  assert.equal(f.status.textContent,'Загрузка…');
  assert.equal(f.button.disabled,true);
  assert.equal(f.list.textContent,'');
  f.calls[1].resolve([left,{...right,key:'opaque2'}]);await tick();
  assert.equal(f.list.textContent,`${a} — ${b}`);
  assert.equal(f.button.disabled,false);
 }
});

test('чужая сторона, неполное окно и ошибка не дают частичных данных',async()=>{
 const {ready,click,calls,list,status}=fixture();ready();
 for(const pair of [[right,left],[left], [left,right,right], [left,{...right,key:'opaque2'}],
  [{...left,key:'opaque2'},right],[left,{...right,complete:false}],[{...left,start:a},right],
  [left,{...right,end:b}],[left,{...right,intervals:[[a,end],[b,b]]}]]){
  click();calls.at(-1).resolve(pair);await tick();
  assert.equal(list.textContent,'');assert.match(status.textContent,/не подтверждены/);
 }
 click();calls.at(-1).reject(Error('private'));await tick();assert.match(status.textContent,/Ошибка/);
 click();calls.at(-1).resolve([left,{...right,intervals:[[b,end]]}]);await tick();
 assert.equal(list.textContent,'');assert.match(status.textContent,/нет пересечений/i);
});

test('оба выбора, даты, каталог и отзыв: очистка и защита от возврата A→B→A',async()=>{
 for(const change of [f=>f.fields[0].edit(2),f=>f.fields[1].edit(2),f=>f.fields[2].edit('2024-02-28'),
  f=>f.fields[3].edit('2024-03-01'),f=>f.ui.setCatalog(catalog.slice(1)),
  f=>f.ui.revoke(left.key),f=>f.ui.revoke(right.key)]){
  const f=fixture();f.ready();f.click();f.calls[0].resolve([left,right]);await tick();
  assert.ok(f.list.textContent);change(f);assert.equal(f.list.textContent,'');
  f.ui.setCatalog(catalog);f.ready();f.click();change(f);
  if(f.fields[0].children.length!==catalog.length)f.ui.setCatalog(catalog);
  f.ready();f.click();assert.equal(f.calls.length,3);
  assert.deepEqual(f.calls[2].args,f.calls[1].args);
  f.calls[2].resolve([left,{...right,intervals:[]}]);await tick();
  f.calls[1].resolve([left,right]);await tick();
  assert.equal(f.list.textContent,'');assert.match(f.status.textContent,/нет пересечений/i);
  f.click();change(f);
  const message=f.status.textContent;
  f.calls[3].resolve([left,right]);await tick();
  assert.equal(f.list.textContent,'');assert.equal(f.status.textContent,message);
 }
});
