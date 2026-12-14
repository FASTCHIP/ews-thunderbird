'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const owner='organizer@dept.invalid',date='2030-02-01';
const row={id:'occurrence-1',title:'Планёрка',start:`${date}T09:00:00Z`};
const other={id:'occurrence-2',title:'Другая встреча',start:`${date}T11:00:00Z`};
const listing=(items=[row,other])=>({items,pending:[]});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const reads=[['orgList',owner],['refresh',owner],['orgList',owner]];
const sources=['organizer-ui.js','meetings.js'].map(file=>[file,fs.readFileSync('xpi/'+file,'utf8')]);

async function harness({afterRefresh=listing,refresh=()=>{}}={}){
 const nodes=new Map(),calls=[];
 const element=()=>({value:'',textContent:'',dataset:{},children:[],
  get selectedOptions(){return this.children.filter(n=>n.value===this.value).slice(0,1);},
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},addEventListener(){}});
 function $(id){if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);}
 $('review').hidden=true;
 $('orgRoster').tBodies=[element()];
 const api={
  inspect:async()=>({calendars:[{key:owner,mail:owner}]}),
  occPending:async()=>[],
  refresh:async key=>{calls.push(['refresh',key]);await refresh();},
  orgList:async key=>{calls.push(['orgList',key]);return calls.length===1?listing():afterRefresh();},
  occPreview:async(key,id,input)=>{
   calls.push(['occPreview',key,id]);
   return {kind:'occurrence',owner:key,subject:row.title,old:{start:row.start,end:`${date}T10:00:00Z`},
    date:input.date,audience:input.audience,index:1,notify:false,token:'preview-token',...input.change};
  },
  meetConfirm:async token=>{calls.push(['meetConfirm',token]);},
 };
 const document={getElementById:$,createElement:element,querySelectorAll:()=>[]};
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){},clear(){}},PlannerUI:{bind(){},clearResults(){},setEdit(){},wallState:()=> 'valid'}});
 for(const [filename,source] of sources)vm.runInContext(source,ctx,{filename});
 await tick();
 await $('tabOrg').onclick();
 $('orgEvent').value=row.id;
 assert.equal($('orgEvent').selectedOptions[0].dataset.start,row.start);
 $('occDate').value=date;
 $('occAudience').value='SendToNone';
 $('occStart').value=`${date}T13:00`;
 $('occEnd').value=`${date}T14:00`;
 return {$,calls,click:()=>$('occPreview').onclick()};
}

async function assertRefused({$,calls}){
 assert.match($('status').textContent,/Не удалось сопоставить экземпляр со строкой списка/);
 assert.equal($('review').hidden,true);
 await $('send').onclick();
 assert.deepEqual(calls,reads); // Ни предпросмотра, ни токена для подтверждения.
}

for(const [name,items] of [
 ['начало строки изменилось',[{...row,start:`${date}T09:30:00Z`},other]],
 ['строка исчезла',[other]],
 ['идентификатор строки продублирован',[row,other,{...row}]],
])test(name,async()=>{
 const h=await harness({afterRefresh:()=>listing(items)});
 await h.click();
 await assertRefused(h);
});

test('повторное чтение списка недоступно',async()=>{
 for(const afterRefresh of [()=>{throw Error('Список недоступен');},()=>({items:null,pending:[]})]){
  const h=await harness({afterRefresh});
  await h.click();
  await assertRefused(h);
 }
});

test('выбор изменился во время обновления или повторного чтения',async()=>{
 for(const phase of ['refresh','afterRefresh']){
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const h=await harness({[phase]:async()=>{await gate;return listing();}});
  const click=h.click();
  await tick();
  assert.deepEqual(h.calls,phase==='refresh'?reads.slice(0,2):reads);
  h.$('orgEvent').value=other.id;
  release();
  await click;
  await assertRefused(h);
 }
});

test('неизменная строка даёт ровно один предпросмотр',async()=>{
 const h=await harness();
 await h.click();
 assert.deepEqual(h.calls,[...reads,['occPreview',owner,row.id]]);
 assert.equal(h.$('review').hidden,false);
});
