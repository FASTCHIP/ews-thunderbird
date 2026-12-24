'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('xpi/meetings.html','utf8'),js=fs.readFileSync('xpi/meetings.js','utf8');
const start='2030-03-04T10:00:00Z',end='2030-03-04T11:00:00Z';
const info={owner:'a@example.invalid',subject:'Событие',start,end,description:'Текст'};
async function page(t){
 function element(tag){return {tag,hidden:false,disabled:false,value:'',textContent:'',dataset:{},children:[],
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;this.value='';},
  setAttribute(){},removeAttribute(){},addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}};}
 const e={};for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),hidden:/\bhidden\b/.test(markup)};
 e.pAttachments.querySelector=()=>element('button');
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:q=>Object.values(e).filter(x=>q==='button'?x.tag==='button':/^(select|textarea|input)$/.test(x.tag)&&x!==e.owner)};
 const calls=[],rows=['one','two'].map(id=>({id,title:'Копия',start,end}));
 let reply;
 const api={inspect:async()=>({calendars:[{key:'a',mail:info.owner}]}),personalList:async()=>({key:'a',rows}),personalInspect:async()=>reply};
 const reader=new Proxy(api,{get(obj,key){return (...args)=>{calls.push([key,...args]);return obj[key](...args);};}});
 const ui={bind(){},clearResults(){},reset(){}};
 await vm.runInNewContext(js,{document,location:{hash:''},browser:{ewsReader:reader},PlannerUI:ui,OrganizerUI:ui,RosterUI:ui});
 e.owner.value='a';await e.owner.onchange();await e.tabPersonal.onclick();await e.pList.onclick();
 const select=id=>{e.pCandidate.value=id;e.pCandidate.onchange();};select('one');
 assert.deepEqual(calls.splice(0),[['inspect'],['personalList','a',true]]);
 t.after(()=>assert.deepEqual(calls,[]));
 function open(result){
  reply=result;const pending=e.pOpen.onclick();
  assert.deepEqual(calls.splice(0),[['personalInspect','a','one']]);
  assert.equal(e.pDetail.textContent,'');return pending;
 }
 return {detail:e.pDetail,select,open};
}
test('Карточка: количество и размер только известных файлов, без дополнительных чтений',async t=>{
 const {detail,open}=await page(t);
 const files=[0,12,7].map(size=>({name:'<b>дубль</b>',size}));
 const names='\n1. <b>дубль</b> (0 байт)\n2. <b>дубль</b> (12 байт)\n3. <b>дубль</b> (7 байт)';
 for(const [attachmentInfo,summary,label] of [
  [{files,partial:false},'Файлов: 3, общий размер: 19 байт',names],
  [{files,partial:true},'Только известные файлы: 3, общий размер: 19 байт',names+'\nсписок неполный'],
  [{files:[files[0]],partial:false},'Файлов: 1, общий размер: 0 байт','\n1. <b>дубль</b> (0 байт)'],
  [undefined,null,' нет данных'],[{files:[],partial:true},null,' список неполный'],[{files:[],partial:false},null,' нет']
 ]){
  await open({...info,attachmentInfo});assert.equal(detail.hidden,false);
  const parts=detail.textContent.split(' · ');
  assert.deepEqual(parts.slice(parts.indexOf('Категории: нет данных')+1),[
   ...(summary?[summary]:[]),'Напоминание: нет данных',`Вложения:${label}\nОписание: Текст`]);
  assert.equal(detail.innerHTML,undefined);assert.deepEqual(detail.children,[]);
 }
});
test('Запоздалая сводка не заменяет новую карточку после повторного выбора',async t=>{
 const {detail,open,select}=await page(t);
 let resolve;const late=open(new Promise(done=>{resolve=done;}));
 select('two');select('one');await open(info);
 const current=detail.textContent;assert.match(current,/Вложения: нет данных/);
 resolve({...info,attachmentInfo:{files:[{name:'старый',size:9}],partial:false}});
 await late;assert.equal(detail.textContent,current);assert.equal(detail.hidden,false);
});
