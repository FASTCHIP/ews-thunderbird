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
const localCopy='Список из локальной копии: новых данных нет';
const noPublication=()=>{throw Object.assign(Error('Снимок не изменился'),{code:'NoPublication'});};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

async function boot({older=false}={}){
 const nodes=new Map(),calls=[],next={refresh:noPublication,list:()=>rows};
 const element=()=>({value:'',textContent:'',hidden:false,children:[],dataset:{},
  append(node){this.children.push(node);},replaceChildren(){this.children=[];},setAttribute(){},removeAttribute(){}});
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
  meetList:async key=>{calls.push(['meetList',key]);return next.list();},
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
 assert.equal($('status').textContent,'');
 return {$,calls,next,note,options,openList,selectOwner,refresh:()=>$('refresh').onclick()};
}

test('NoPublication: прежние встречи с пометкой о локальной копии',async()=>{
 const h=await boot(),before=h.options();
 await h.refresh();
 assert.equal(h.note(),localCopy);
 assert.deepEqual(h.options(),before);
 assert.equal(h.$('status').textContent,'');
 assert.deepEqual(h.calls,[['meetList',owner],['refresh',owner],['meetList',owner]]);
});

test('публикация убирает пометку и показывает новый список',async()=>{
 const h=await boot();
 await h.refresh();
 assert.equal(h.note(),localCopy);
 h.next.refresh=()=>{};
 h.next.list=()=>[{...rows[0],id:'new'}];
 await h.refresh();
 assert.equal(h.note(),'');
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
 assert.deepEqual(h.calls,[['meetList',owner],['refresh',owner],['meetList',owner],['refresh',owner]]);
});

test('в старом документе без места для пометки список всё равно загружается',async()=>{
 const h=await boot({older:true}),before=h.options();
 await h.refresh();
 assert.equal(h.note(),'');
 assert.equal(h.$('status').textContent,'');
 assert.deepEqual(h.options(),before);
 assert.deepEqual(h.calls,[['meetList',owner],['refresh',owner],['meetList',owner]]);
});

test('обычное успешное чтение убирает пометку',async()=>{
 const h=await boot();
 await h.refresh();
 assert.equal(h.note(),localCopy);
 await h.openList();
 assert.equal(h.note(),'');
});

test('при смене ящика пометка очищается даже если список не прочитан',async()=>{
 const h=await boot();
 await h.refresh();
 assert.equal(h.note(),localCopy);
 h.next.list=()=>{throw Error('Список недоступен');};
 await h.selectOwner(other);
 assert.equal(h.note(),'');
 assert.equal(h.$('status').textContent,'Список недоступен');
 assert.deepEqual(h.calls.at(-1),['meetList',other]);
});

test('пометка не заменяет сообщение о пустом списке или ошибке чтения',async()=>{
 const h=await boot();
 h.next.list=()=>[];
 await h.refresh();
 assert.deepEqual(h.options(),[]);
 assert.match(h.$('status').textContent,/В выбранном календаре нет входящих встреч/);
 assert.equal(h.note(),localCopy);
 h.next.list=()=>{throw Error('Список недоступен');};
 await h.refresh();
 assert.equal(h.$('status').textContent,'Список недоступен');
 assert.equal(h.note(),'');
});
