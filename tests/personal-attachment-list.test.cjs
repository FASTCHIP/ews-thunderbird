'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const event={owner:'a@example.invalid',subject:'Запись',start:'2030-03-04T10:00:00Z',end:'2030-03-04T11:00:00Z',description:'Текст\n<b>описание</b>'};
async function page(t){
 function element(tag){return {tag,hidden:false,disabled:false,value:'',textContent:'',dataset:{},children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;this.value='';},
  setAttribute(){},removeAttribute(){},addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}};}
 const e={};for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),hidden:/\bhidden\b/.test(markup)};
 e.pAttachments.querySelector=()=>element('button');
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:q=>Object.values(e).filter(x=>q==='button'?x.tag==='button':/^(select|textarea|input)$/.test(x.tag)&&x!==e.owner)};
 const calls=[],rows=['one','two'].map(id=>({id,title:event.subject,start:event.start,end:event.end}));
 let reply;
 const api={inspect:async()=>({calendars:[{key:'a',mail:event.owner}]}),personalList:async()=>({key:'a',rows}),personalInspect:async()=>reply};
 const reader=new Proxy(api,{get(obj,key){return (...args)=>{calls.push([key,...args]);return obj[key](...args);};}});
 const ui={bind(){},clearResults(){},reset(){}};
 await vm.runInNewContext(js,{document,location:{hash:''},browser:{ewsReader:reader},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui});
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 assert.deepEqual(calls.splice(0),[['inspect'],['personalList','a',true]]);
 t.after(()=>assert.deepEqual(calls,[]));
 function select(id){e.pCandidate.value=id;e.pCandidate.onchange();assert.equal(e.pDetail.textContent,'');}
 function open(result){
  reply=result;const pending=e.pOpen.onclick();
  assert.deepEqual(calls.splice(0),[['personalInspect','a',e.pCandidate.value]]);
  assert.equal(e.pDetail.textContent,'');return pending;
 }
 select('one');return {detail:e.pDetail,select,open};
}
const duplicate={name:'<b>"А & Б", отчёт</b>.txt',size:7};
const files=Array.from({length:24},(_,i)=>i===1||i===20?{...duplicate}:{name:`Файл ${i}.txt`,size:i});
files[9].name='длинное'.repeat(30)+'.pdf';
test('Карточка: полные строки в исходном порядке, включая одинаковые файлы',async t=>{
 const {detail,open}=await page(t);
 const rows=files.map(({name,size},i)=>`${i+1}. ${name} (${size} байт)`);
 const total=files.reduce((sum,f)=>sum+f.size,0);
 for(const partial of [false,true]){
  await open({...event,attachmentInfo:{files,partial}});
  assert.equal(detail.hidden,false);assert.equal(detail.innerHTML,undefined);assert.deepEqual(detail.children,[]);
  const summary=`${partial?'Только известные файлы':'Файлов'}: ${files.length}, общий размер: ${total} байт`;
  const [header,...lines]=detail.textContent.split('\n');
  assert.ok(header.endsWith(` · ${summary} · Напоминание: нет данных · Вложения:`));
  assert.deepEqual(lines,[...rows,...(partial?['список неполный']:[]),'Описание: Текст','<b>описание</b>']);
 }
});
test('Смена события очищает строки, поздний ответ их не возвращает',async t=>{
 const {detail,select,open}=await page(t);
 const old={...event,attachmentInfo:{files,partial:true}};
 await open(old);assert.ok(detail.textContent.includes(duplicate.name));
 select('two');select('one');
 let resolve;const late=open(new Promise(done=>{resolve=done;}));
 select('two');await open(event);
 const current=detail.textContent;
 assert.ok(current.endsWith(`Вложения: нет данных\nОписание: ${event.description}`));
 assert.ok(!current.includes(duplicate.name));
 resolve(old);await late;assert.equal(detail.textContent,current);
 for(const [partial,label] of [[true,'список неполный'],[false,'нет']]){
  await open({...event,attachmentInfo:{files:[],partial}});
  assert.ok(detail.textContent.endsWith(`Вложения: ${label}\nОписание: ${event.description}`));
 }
});
