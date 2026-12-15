'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const before='  <b>Текст</b>\n\n\tконец ',creation='Для нового события';
async function page(fields){
 function element(tag){return {tag,value:'',textContent:'',dataset:{},children:[],append(...nodes){this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(){},setAttribute(k,v){this[k]=v;},removeAttribute(){},querySelectorAll(){return [];}};}
 const e={},calls=[],times={start:'2030-03-04T10:00:00Z',end:'2030-03-04T11:00:00Z'};
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),id,hidden:/\bhidden\b/.test(markup)};
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 const api={inspect:()=>({calendars:['a','b'].map(key=>({key,mail:key+'@example.invalid'}))}),
  personalList:key=>({key,rows:['one','two'].map(id=>({id,...times,description:'Кэш'}))}),
  personalInspect:(key,id)=>({...times,owner:key+'@example.invalid',location:'Зал',revision:'a'.repeat(64),...id==='one'?fields:{description:'Второе'}}),
  personalLocationPreview:(key,id,before,after)=>({owner:key+'@example.invalid',before,after})};
 const reader=new Proxy(api,{get(obj,key){return (...args)=>{calls.push(key);return obj[key](...args);};}});
 const ui={bind(){},clearResults(){},reset(){}},ctx={document,location:{hash:''},browser:{ewsReader:reader},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui};
 await vm.runInNewContext(js,ctx);
 const owner=value=>{e.owner.value=value;return e.owner.onchange();};
 await owner('a');await e.tabPersonal.onclick();e.pBody.value=creation;await e.pList.onclick();
 const open=id=>{e.pCandidate.value=id;e.pCandidate.onchange();return e.pOpen.onclick();};
 await open('one');assert.equal(e.pDetail.hidden,false);calls.length=0;
 const box=()=>e.pBrowse.children.find(n=>!n.hidden&&n.id==='pDescriptionDraft');
 function controls(){
  assert.ok(box(),'Локальное описание в открытой карточке');
  const nodes=box().children,edit=nodes.find(n=>n.tag==='textarea'),diff=nodes.find(n=>n.role==='status');
  const buttons=nodes.filter(n=>n.tag==='button');assert.equal(buttons.length,2);
  for(const b of buttons)assert.equal(b.type,'button');
  assert.ok(edit.name&&edit.id&&nodes.some(n=>n.tag==='label'&&n.htmlFor===edit.id&&/описание/i.test(n.textContent)));
  return {edit,diff,compare:buttons.find(n=>/сравнить/i.test(n.textContent)).onclick,reset:buttons.find(n=>/сбросить/i.test(n.textContent)).onclick,
   change(value){edit.value=value;edit.oninput();},text:()=>diff.textContent};
 }
 return {box,controls,owner,open,e,calls,ctx};
}
test('Только строка из карточки, включая пустую, без обязательной ревизии',async()=>{
 for(const fields of [{},{description:null},{description:42}])assert.equal((await page(fields)).box(),undefined);
 const p=await page({description:'',revision:undefined}),c=p.controls();assert.equal(c.edit.value,'');
 c.change('  ');c.compare();assert.match(c.text(),/Стало:\n  \n/);assert.deepEqual(p.calls,[]);
});
test('Явное сравнение, очистка и сброс не затрагивают создание и проверку места',async()=>{
 const p=await page({description:before}),{e}=p,c=p.controls(),detail=e.pDetail.textContent;
 assert.match(p.box().children.map(n=>n.textContent).join(' '),/текстовое представление.*исходный формат не проверен/i);
 assert.equal(c.edit.value,before);assert.equal(c.text(),'');c.compare();assert.match(c.text(),/нет изменений/i);
 const after='\t<x> &\n\n ';c.change(after);assert.equal(c.text(),'');c.compare();
 assert.ok(c.text().includes(`Было:\n${before}\nСтало:\n${after}\n`));assert.match(c.text(),/Ничего не сохранено/);
 assert.equal(c.diff.innerHTML,undefined);assert.deepEqual(c.diff.children,[]);assert.deepEqual(p.calls,[]);
 e.pNewLocation.value='Дом';e.pNewLocation.oninput();await e.pCheckLocation.onclick();assert.equal(c.edit.value,after);
 c.change('');c.compare();assert.match(c.text(),/очистить описание/i);c.reset();assert.equal(c.edit.value,before);assert.equal(c.text(),'');
 assert.equal(e.pBody.value,creation);assert.equal(e.pDetail.textContent,detail);assert.deepEqual(p.calls,['personalLocationPreview']);
});
test('Ограничение UTF-16, управляющие символы, XML и направление текста',async()=>{
 const p=await page({description:before}),c=p.controls(),full='😀'.repeat(8000);
 c.change(full);c.compare();assert.ok(c.text().includes(full));
 for(const ch of ['\r','\0','\v','\x1f','\x7f','\x85','\u2028','\u2029','\u061c','\u200e','\u202e','\u2069','\ufffe','\uffff','\ud800','\udfff',full]){
  c.change('я'+ch);c.compare();assert.doesNotMatch(c.text(),/Было:|Стало:/);assert.match(c.text(),/Ничего не сохранено/);
 }
 assert.deepEqual(p.calls,[]);
});
test('Блокировка, смена карточки и ящика: старые обработчики не оживляют сводку',async()=>{
 const p=await page({description:before}),old=p.controls(),input=old.edit.oninput;
 old.change('Правка');p.ctx.lock(true);old.compare();old.reset();assert.equal(old.text(),'');assert.equal(old.edit.value,'Правка');
 p.ctx.lock(false);old.compare();assert.ok(old.text());const original=old.text();
 const {pCandidate:select,pBrowse:panel,pOpen:open}=p.e;
 select.value='two';select.onchange();
 assert.equal(select.value,'one');assert.equal(old.text(),original);assert.equal(old.edit.value,'Правка');assert.deepEqual(p.calls,[]);
 const discard=panel.children.filter(n=>!n.hidden).flatMap(n=>n.children).find(n=>n.id==='pDescriptionDrop');
 assert.ok(discard&&!discard.disabled);await discard.onclick();assert.equal(old.text(),'');
 assert.equal(select.value,'two');assert.deepEqual(p.calls,[]);await open.onclick();assert.deepEqual(p.calls,['personalInspect']);
 const next=p.controls();assert.equal(next.edit.value,'Второе');next.change('Другое');next.compare();const summary=next.text();assert.ok(summary);
 input();old.reset();old.compare();assert.equal(next.text(),summary);assert.equal(next.edit.value,'Другое');assert.equal(old.text(),'');
 await p.owner('b');assert.equal(p.e.owner.value,'a');assert.equal(p.e.switchNotice.hidden,false);
 assert.equal(next.text(),summary);assert.equal(next.edit.value,'Другое');assert.equal(p.e.pBody.value,creation);
 assert.deepEqual(p.calls,['personalInspect']);await p.e.switchConfirm.onclick();assert.equal(p.e.owner.value,'b');
 next.compare();assert.equal(next.text(),'');assert.equal(p.box(),undefined);assert.equal(p.e.pBody.value,'');
 await p.owner('a');assert.equal(p.e.pBody.value,creation);assert.deepEqual(p.calls,['personalInspect','inspect','inspect']);
});
