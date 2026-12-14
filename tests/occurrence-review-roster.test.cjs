'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const script=readFileSync('xpi/meetings.js','utf8');
const owner='organizer@dept.invalid',date='2030-12-09',subject='Серия';
const old=Object.freeze({start:'2030-12-10T12:00:00.000Z',end:'2030-12-10T13:00:00.000Z'});
const change={start:'2030-12-10T14:00:00.000Z',end:'2030-12-10T15:00:00.000Z'};
const recipients=Object.freeze(['occurrence@dept.invalid','room@dept.invalid']);
const masterRoster=Object.freeze({label:'Состав мастера серии',addresses:Object.freeze(['master@dept.invalid','master-room@dept.invalid'])});
const mail='Письма: occurrence@dept.invalid, room@dept.invalid';
const noMail='Письма: не отправляются (явно выбрано «никому»).';
const unchanged='Запрос касается только выбранного экземпляра. Серия целиком не переписывается.';
const format=({start,end})=>new Date(start).toLocaleString()+' — '+new Date(end).toLocaleString();
const details=[`Ящик организатора: ${owner}`,`Тема: ${subject}`,`Экземпляр: ${date} (номер 1 в серии)`];
const changeLines=['Изменение только этого экземпляра серии',...details,`Было: ${format(old)}`,`Будет: ${format(change)}`];
const cancelLines=['Отмена только этого экземпляра серии',...details,`Время: ${format(old)}`];
const reference=['','Состав мастера серии: master@dept.invalid, master-room@dept.invalid','Справочно: это не список рассылки.',''];

async function harness(){
 const nodes=new Map(Array.from(html.matchAll(/\bid="([^"]+)"/g),([,id])=>[id,{
  value:'',textContent:'',hidden:false,append(){},replaceChildren(){}
 }]));
 const ui={bind(){}};
 const ctx=vm.createContext({document:{getElementById:id=>nodes.get(id)??null,querySelectorAll:()=>[]},
  location:{hash:''},browser:{ewsReader:{inspect:async()=>({calendars:[]})}},
  RosterUI:ui,PlannerUI:{...ui,clearResults(){}},OrganizerUI:{...ui,reset(){}}});
 vm.runInContext(script,ctx,{filename:'xpi/meetings.js'});
 await new Promise(resolve=>setImmediate(resolve));
 return (kind,extra)=>{
  ctx.view=Object.freeze({kind,owner,subject,date,index:1,old,...change,notify:true,recipients,...extra});
  vm.runInContext('review(view)',ctx);
  return nodes.get('reviewText')?.textContent;
 };
}

test('изменение экземпляра показывает состав мастера отдельно от получателей',async()=>{
 const render=await harness();
 assert.equal(render('occurrence',{masterRoster}),[...changeLines,mail,...reference,unchanged].join('\n'));
 assert.equal(render('occurrence',{masterRoster,notify:false}),[...changeLines,noMail,...reference,unchanged].join('\n'));
});

test('отсутствующий или пустой состав мастера не меняет текст предпросмотра',async()=>{
 const render=await harness();
 for(const extra of [{},{masterRoster:null},{masterRoster:{label:masterRoster.label}},
  {masterRoster:{label:masterRoster.label,addresses:null}},{masterRoster:{label:masterRoster.label,addresses:[]}}]){
  assert.equal(render('occurrence',extra),[...changeLines,mail,unchanged].join('\n'));
  assert.equal(render('occurrence',{...extra,notify:false}),[...changeLines,noMail,unchanged].join('\n'));
 }
});

test('отмена экземпляра показывает состав мастера отдельно от получателей',async()=>{
 const render=await harness();
 assert.equal(render('occCancel',{masterRoster}),[...cancelLines,mail,...reference,unchanged].join('\n'));
});
