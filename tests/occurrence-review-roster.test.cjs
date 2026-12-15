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
const external='Внешние адреса: статус неизвестен (список доменов организации не задан).';
const noRecipients='Внешние адреса: получателей нет.';
const unchanged='Запрос касается только выбранного экземпляра. Серия целиком не переписывается.';
const offsetFormat=new Intl.DateTimeFormat('en-US',{timeZoneName:'longOffset'});
const local=value=>new Date(value).toLocaleString();
function format({start,end}){
 return [start,end].map(value=>{
  const offset=offsetFormat.formatToParts(new Date(value)).find(p=>p.type==='timeZoneName').value.slice(3);
  return `${local(value)} UTC${offset||'+00:00'}`;
 }).join(' — ');
}
const heading=(day,zone)=>[`Ящик организатора: ${owner}`,`Тема: ${subject}`,`Экземпляр: ${day} (номер 1 в серии)`,`Часовой пояс компьютера: ${zone}`];
const details=heading(date,Intl.DateTimeFormat().resolvedOptions().timeZone);
const changeLines=['Изменение только этого экземпляра серии',...details,`Было: ${format(old)}`,`Будет: ${format(change)}`];
const cancelLines=['Отмена только этого экземпляра серии',...details,`Время: ${format(old)}`];
const reference=['','Состав мастера серии: master@dept.invalid, master-room@dept.invalid','Справочно: это не список рассылки.',''];

async function inZone(zone,check){
 const previous=process.env.TZ,originalZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
 try{
  process.env.TZ=zone;
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,zone);
  await check(await harness());
 }finally{
  process.env.TZ=previous??originalZone;
  if(previous===undefined)delete process.env.TZ;
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,originalZone);
 }
}

const first={start:'2026-11-01T05:10:00Z',end:'2026-11-01T05:40:00Z'};
const second={start:'2026-11-01T06:10:00Z',end:'2026-11-01T06:40:00Z'};
test('повторный час различим в предпросмотре изменения',()=>inZone('America/New_York',render=>{
 const text=render('occurrence',{date:'2026-11-01',old:first,...second});
 const [before,after]=text.split('\n').filter(line=>/^(Было|Будет): /.test(line));
 assert.notEqual(before.slice(6),after.slice(7));
 assert.equal(text,['Изменение только этого экземпляра серии',...heading('2026-11-01','America/New_York'),
  `Было: ${local(first.start)} UTC-04:00 — ${local(first.end)} UTC-04:00`,
  `Будет: ${local(second.start)} UTC-05:00 — ${local(second.end)} UTC-05:00`,mail,external,unchanged].join('\n'));
}));

test('отмена показывает разные смещения на границах перевода часов',()=>inZone('America/New_York',render=>{
 const span={start:first.start,end:second.end};
 assert.equal(render('occCancel',{date:'2026-11-01',old:span}),['Отмена только этого экземпляра серии',
  ...heading('2026-11-01','America/New_York'),
  `Время: ${local(span.start)} UTC-04:00 — ${local(span.end)} UTC-05:00`,mail,external,unchanged].join('\n'));
}));

test('предпросмотр сохраняет минуты смещения',()=>inZone('Australia/Darwin',render=>{
 assert.equal(render('occurrence'),['Изменение только этого экземпляра серии',...heading(date,'Australia/Darwin'),
  `Было: ${local(old.start)} UTC+09:30 — ${local(old.end)} UTC+09:30`,
  `Будет: ${local(change.start)} UTC+09:30 — ${local(change.end)} UTC+09:30`,mail,external,unchanged].join('\n'));
}));

async function harness(){
 const nodes=new Map(Array.from(html.matchAll(/\bid="([^"]+)"/g),([,id])=>[id,{
  value:'',textContent:'',hidden:false,append(){},replaceChildren(){}
 }]));
 const ui={bind(){}};
 const ctx=vm.createContext({document:{getElementById:id=>nodes.get(id)??null,createElement:tag=>({tag,setAttribute(){}}),querySelectorAll:()=>[]},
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
 assert.equal(render('occurrence',{masterRoster}),[...changeLines,mail,external,...reference,unchanged].join('\n'));
 assert.equal(render('occurrence',{masterRoster,notify:false,recipients}),[...changeLines,noMail,noRecipients,...reference,unchanged].join('\n'));
});

test('отсутствующий или пустой состав мастера не меняет текст предпросмотра',async()=>{
 const render=await harness();
 for(const extra of [{},{masterRoster:null},{masterRoster:{label:masterRoster.label}},
  {masterRoster:{label:masterRoster.label,addresses:null}},{masterRoster:{label:masterRoster.label,addresses:[]}}]){
  assert.equal(render('occurrence',extra),[...changeLines,mail,external,unchanged].join('\n'));
  assert.equal(render('occurrence',{...extra,notify:false}),[...changeLines,noMail,noRecipients,unchanged].join('\n'));
 }
});

test('отмена экземпляра показывает состав мастера отдельно от получателей',async()=>{
 const render=await harness();
 assert.equal(render('occCancel',{masterRoster}),[...cancelLines,mail,external,...reference,unchanged].join('\n'));
 assert.equal(render('occCancel',{masterRoster,notify:false,recipients}),[...cancelLines,noMail,noRecipients,...reference,unchanged].join('\n'));
});
