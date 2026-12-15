'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const date='2030-12-09',owner='organizer@dept.invalid',subject='Серия';
const start=`${date}T14:00:00Z`,end=`${date}T15:00:00Z`;

async function preview(view){
 const nodes=new Map(),confirmCalls=[];
 const $=id=>{
  if(!nodes.has(id))nodes.set(id,{value:'',textContent:'',hidden:true,replaceChildren(){}});
  return nodes.get(id);
 };
 const ctx=vm.createContext({document:{getElementById:$,createElement:tag=>({tag,setAttribute(){}}),querySelectorAll:()=>[]},location:{hash:''},
  browser:{ewsReader:{inspect:async()=>({calendars:[]}),meetConfirm:async(...args)=>{confirmCalls.push(args);}}},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 vm.runInContext(source,ctx,{filename:'xpi/meetings.js'});
 await tick();
 ctx.view={owner,subject,start,end,token:'preview-token',...view};
 vm.runInContext('review(view)',ctx);
 await tick();
 assert.equal($('review').hidden,false);
 assert.equal(confirmCalls.length,0);
 return $('reviewText').textContent.split('\n');
}

test('предпросмотр изменения экземпляра описывает только область запроса',async()=>{
 const lines=await preview({kind:'occurrence',date,index:1,notify:false,
  old:{start:`${date}T12:00:00Z`,end:`${date}T13:00:00Z`}});
 assert.equal(lines.at(-1),'Запрос касается только выбранного экземпляра. Серия целиком не переписывается.');
});

test('строка ресурсов описывает запрос без подтверждения бронирования',async()=>{
 const lines=await preview({kind:'create',resources:['room@dept.invalid','equipment@dept.invalid']});
 const resourceLine=lines.find(line=>line.startsWith('Ресурсы:'));
 assert.equal(resourceLine,'Ресурсы: room@dept.invalid, equipment@dept.invalid (включены в запрос)');
 assert.doesNotMatch(resourceLine,/подтверждает/);
});
