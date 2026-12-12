// tests/meetings-attachments-ui.test.cjs — строка о вложениях в сведениях о встрече (xpi/meetings.js, DOM-проба)
'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
function harness(){
  const els=new Map();
  const el=()=>({value:'',textContent:'',hidden:false,disabled:false,open:false,checked:false,dataset:{},children:[],options:[],
    append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},reset(){},focus(){}});
  const $=id=>{if(!els.has(id))els.set(id,el());return els.get(id)};
  const document={createElement:()=>el(),querySelectorAll:()=>[],getElementById:$};
  const api={inspect:async()=>({calendars:[],cfg:null,writeWarning:''}),meetList:async()=>[],refresh:async()=>{}};
  const PlannerUI={bind(){},clearResults(){},resetOwner(){},setEdit(){},guard:()=>null,manual:()=>false,stale:()=>false,invalidate(){},wallState:()=>'ok'};
  const OrganizerUI={bind(){},reset(){},list:async()=>[],isAction:()=>false,review(){},finish:async()=>{},open:async()=>{}};
  const RosterUI={bind(){}};
  const ctx=vm.createContext({$,document,location:{hash:''},URL,Intl,browser:{ewsReader:api,runtime:{sendMessage:async()=>({})}},api,RosterUI,PlannerUI,OrganizerUI,work:fn=>fn(),tell:()=>{},setTimeout,Date,console});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meetings.js'),'utf8'),ctx);
  return {$,$,ctx,show:(info)=>ctx.showInfo(info,{kind:'calendar',id:'item-1'})};
}
const base={subject:'Встреча',organizer:'boss@example.org',start:'2026-12-15T09:00:00Z',end:'2026-12-15T10:00:00Z',owner:'me@example.org',actions:[]};
test('вложения перечисляются в сведениях: имена, счётчик и остаток',()=>{
  const h=harness();
  h.show({...base,attachments:{count:5,listed:[{name:'отчёт.pdf',tooBig:false},{name:'план.docx',tooBig:false},{name:'схема.png',tooBig:false}],omitted:2,invalid:0,unparsed:false,bytes:10}});
  const t=h.$('details').textContent;
  assert.ok(t.includes('Вложения (5): отчёт.pdf, план.docx, схема.png и ещё 2'),t);
  assert.ok(t.includes('Организатор: boss@example.org'),t);
});
test('большое вложение помечается, а не считается обычным',()=>{
  const h=harness();
  h.show({...base,attachments:{count:1,listed:[{name:'video.mp4',tooBig:true}],omitted:0,invalid:0,unparsed:false,bytes:0}});
  assert.ok(h.$('details').textContent.includes('video.mp4 (слишком большое)'),h.$('details').textContent);
});
test('«есть, но сведения не получены» не выдаётся за отсутствие вложений',()=>{
  const h=harness();
  h.show({...base,attachments:{count:0,listed:[],omitted:0,invalid:0,unparsed:true,bytes:0}});
  assert.ok(h.$('details').textContent.includes('есть, сведения о них не получены'),h.$('details').textContent);
});
test('без поля вложений сведения не меняются (совместимость со старым ответом)',()=>{
  const h=harness();
  h.show({...base});
  assert.ok(!/Вложен/i.test(h.$('details').textContent),h.$('details').textContent);
  assert.ok(h.$('details').textContent.includes('Отвечает: me@example.org'));
});