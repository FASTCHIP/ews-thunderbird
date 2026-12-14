'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const source=fs.readFileSync('xpi/meetings.js','utf8');
const owner='a@dept.invalid',other='b@dept.invalid';
const rows=[
 {id:'one',title:'Планёрка',organizer:other,start:'2030-02-01T09:00:00Z'},
 {id:'two',title:'Другая встреча',organizer:other,start:'2030-02-01T11:00:00Z'},
];
const unknown='Период копии неизвестен · Время публикации неизвестно · Полнота неизвестна';
const unchanged='Показана локальная копия: новый снимок не опубликован · ';
const localCopy=unchanged+unknown;
const empty='В локальной копии нет входящих встреч. Можно также открыть письмо-приглашение и нажать «Ответить через Exchange».';
const noPublication=()=>{throw Object.assign(Error('Снимок не изменился'),{code:'NoPublication'});};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

async function boot({older=false}={}){
 const nodes=new Map(),calls=[],next={refresh:noPublication,list:()=>rows};
 const element=()=>({value:'',textContent:'',hidden:false,children:[],dataset:{},
  append(node){this.children.push(node);},replaceChildren(){this.children=[];},setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];}});
 const ids=Array.from(fs.readFileSync('xpi/meetings.html','utf8').matchAll(/\bid="([^"]+)"/g),m=>m[1]);
 for(const id of ids)if(!older||id!=='picker')nodes.set(id,element());
 const $=id=>nodes.get(id)??null;
 const besidePicker=[];
 if($('picker'))$('picker').after=node=>{besidePicker.push(node);nodes.set(node.id,node);};
 const note=()=>besidePicker.find(node=>!node.hidden)?.textContent||'';
 const options=()=> $('event').children.map(node=>[node.value,node.textContent]);
 const document={getElementById:$,createElement:element,querySelectorAll:()=>[]};
 const api={
  inspect:async()=>({calendars:[owner,other].map(key=>({key,mail:key}))}),
  refresh:async key=>{calls.push(['refresh',key]);return next.refresh();},
  meetList:async (...args)=>{calls.push(['meetList',...args]);return next.list();},
 };
 vm.runInNewContext(source,{document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){}}},
 {filename:'xpi/meetings.js'});
 await tick();
 const selectOwner=async key=>{$('owner').value=key;$('owner').onchange();await tick();};
 await selectOwner(owner);
 const openList=()=>$('tabReply').onclick();
 await openList();
 assert.deepEqual(options().map(([id])=>id),rows.map(row=>row.id));
 assert.equal(note(),older?'':unknown);
 if(!older)assert.equal($('meetingListFreshness').role,'status');
 assert.equal($('status').textContent,'');
 return {$,calls,next,note,options,openList,selectOwner,refresh:()=>$('refresh').onclick()};
}

test('NoPublication: прежние встречи с пометкой о локальной копии',async()=>{
 const h=await boot(),before=h.options();
 await h.refresh();
 assert.equal(h.note(),localCopy);
 assert.deepEqual(h.options(),before);
 assert.equal(h.$('status').textContent,'');
 assert.deepEqual(h.calls,[['meetList',owner,true],['refresh',owner],['meetList',owner,true]]);
});

test('публикация убирает пометку и показывает новый список',async()=>{
 const h=await boot();
 await h.refresh();
 assert.equal(h.note(),localCopy);
 h.next.refresh=()=>{};
 h.next.list=()=>[{...rows[0],id:'new'}];
 await h.refresh();
 assert.equal(h.note(),unknown);
 assert.deepEqual(h.options().map(([id])=>id),['new']);
});

test('ошибка обновления остаётся в статусе без чтения списка и пометки',async()=>{
 const h=await boot(),before=h.options();
 await h.refresh();
 assert.equal(h.note(),localCopy);
 h.next.refresh=()=>{throw Error('Сеть недоступна');};
 await h.refresh();
 assert.equal(h.note(),'');
 assert.equal(h.$('status').textContent,'Сеть недоступна');
 assert.deepEqual(h.options(),before);
 assert.deepEqual(h.calls,[['meetList',owner,true],['refresh',owner],['meetList',owner,true],['refresh',owner]]);
});

test('в старом документе без места для пометки список всё равно загружается',async()=>{
 const h=await boot({older:true}),before=h.options();
 await h.refresh();
 assert.equal(h.note(),'');
 assert.equal(h.$('status').textContent,'');
 assert.deepEqual(h.options(),before);
 assert.deepEqual(h.calls,[['meetList',owner,true],['refresh',owner],['meetList',owner,true]]);
});

test('обычное успешное чтение убирает пометку',async()=>{
 const h=await boot();
 await h.refresh();
 assert.equal(h.note(),localCopy);
 await h.openList();
 assert.equal(h.note(),unknown);
});

test('при смене ящика пометка очищается даже если список не прочитан',async()=>{
 const h=await boot();
 await h.refresh();
 assert.equal(h.note(),localCopy);
 h.next.list=()=>{throw Error('Список недоступен');};
 await h.selectOwner(other);
 assert.equal(h.note(),'');
 assert.equal(h.$('status').textContent,'Список недоступен');
 assert.deepEqual(h.calls.at(-1),['meetList',other,true]);
});

test('пометка не заменяет сообщение о пустом списке или ошибке чтения',async()=>{
 const h=await boot();
 h.next.list=()=>[];
 await h.refresh();
 assert.deepEqual(h.options(),[]);
 assert.equal(h.$('status').textContent,empty);
 assert.equal(h.note(),localCopy);
 h.next.list=()=>{throw Error('Список недоступен');};
 await h.refresh();
 assert.equal(h.$('status').textContent,'Список недоступен');
 assert.equal(h.note(),'');
});

const from=new Date(2024,0,15,12),to=new Date(2024,0,15,13);
const copy={from:+from,to:+to,last:+from,state:'complete',stale:false};
const offset=new Intl.DateTimeFormat('en-US',{timeZoneName:'longOffset'}).formatToParts(from)
 .find(p=>p.type==='timeZoneName').value.replace(/^GMT$/,'GMT+00:00').replace('GMT','UTC');
const published=`Период копии: с 15.01.2024 12:00:00 ${offset} до 15.01.2024 13:00:00 ${offset} (не включая) · Публикация: ${from.toLocaleString()} ${offset} · `;
for(const [metadata,text] of [
 [copy,published+'Период загружен полностью'],
 [{from:null,to:null,last:null,state:'unknown',stale:false},unknown],
 [{...copy,state:'partial'},published+'Копия неполная'],
 [{...copy,stale:true},published+'Полнота неизвестна · Копия устарела'],
])test(`Входящие с записями и без: ${metadata.state}, устарела: ${metadata.stale}`,async()=>{
 const h=await boot(),before=h.options();
 for(const items of [[...rows].reverse(),[]]){
  h.next.list=()=>({key:owner,rows:items,copy:metadata});
  for(const refresh of [false,true]){
   if(refresh)await h.refresh();else await h.openList();
   assert.equal(h.note(),(refresh?unchanged:'')+text);
   assert.equal(h.$('status').textContent,items.length?'':empty);
   assert.deepEqual(h.options(),items.length?[...before].reverse():[]);
   assert.deepEqual(h.calls.at(-1),['meetList',owner,true]);
  }
 }
});

test('Чужой ящик или неверный ответ: даже первая строка и период не показаны',async()=>{
 const h=await boot();
 for(const result of [null,{key:other,rows,copy},{rows,copy},{key:owner,rows:null,copy},
  {key:owner,rows},{key:owner,rows,copy:[]},{key:owner,rows:[rows[0],null],copy}]){
  h.next.list=()=>result;await h.refresh();
  assert.deepEqual(h.options(),[]);assert.equal(h.note(),'');
  assert.equal(h.$('status').textContent,'Не удалось прочитать список входящих встреч из локальной копии.');
 }
});

test('A→B: во время чтения нет старой пометки, после чтения видна только копия B',async()=>{
 const h=await boot();await h.refresh();
 let finish;h.next.list=()=>new Promise(resolve=>{finish=resolve;});
 const switching=h.selectOwner(other);assert.equal(h.note(),'');await switching;
 assert.deepEqual(h.options(),[]);assert.equal(h.note(),'');
 finish({key:other,rows:[rows[1]],copy});await tick();
 assert.deepEqual(h.options().map(([id])=>id),['two']);assert.equal(h.note(),published+'Период загружен полностью');
 assert.deepEqual(h.calls.at(-1),['meetList',other,true]);
 await h.$('tabNew').onclick();assert.equal(h.note(),'');
});

for(const phase of ['refresh','list'])for(const fail of [false,true])test(`A→B: поздний ${phase}, ошибка: ${fail}`,async()=>{
 const h=await boot(),before=h.options();let finish;
 h.next[phase]=()=>new Promise((resolve,reject)=>{finish=()=>fail?reject(Error('Ошибка A')):resolve({key:owner,rows:[],copy});});
 const loading=h.refresh();await tick();assert.equal(h.note(),'');
 h.$('owner').value=other;finish();await loading;
 assert.equal(h.note(),'');assert.equal(h.$('status').textContent,'');
 assert.deepEqual(h.options(),phase==='refresh'?before:[]);
 assert.deepEqual(h.calls.at(-1),phase==='refresh'?['refresh',owner]:['meetList',owner,true]);
});
