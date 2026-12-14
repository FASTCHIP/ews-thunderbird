'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const scripts=['xpi/organizer-ui.js','xpi/meetings.js'].map(file=>[file,readFileSync(file,'utf8')]);
const owner='organizer@dept.invalid',id='occ-1',date='2030-02-01',token='occ-token';
const old={start:`${date}T09:00:00Z`,end:`${date}T10:00:00Z`};

async function harness({previewError,confirm}={}){
 const nodes=new Map(),announcements=[],calls=[];
 const get=id=>nodes.get(id)??null;
 const buttons=[],inputs=[];
 const document={activeElement:null,getElementById:get,createElement:()=>element(),
  querySelectorAll:selector=>selector==='button'?buttons:inputs};
 function element(attrs='',id){
  let disabled=false,textContent='';
  return {value:'',dataset:{},children:[],hidden:/\shidden\b/.test(attrs),open:/\sopen\b/.test(attrs),
   get textContent(){return textContent;},
   set textContent(text){
    textContent=text;
    if(text&&(id==='occMessage'||id==='status'))announcements.push([id,text,!hidden(id)]);
   },
   get disabled(){return disabled;},
   set disabled(value){disabled=value;if(value&&document.activeElement===this)document.activeElement=null;},
   getAttribute:name=>attrs.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]??null,
   get selectedOptions(){return this.children.filter(option=>option.value===this.value).slice(0,1);},
   append(...children){this.children.push(...children);},replaceChildren(){this.children=[];},addEventListener(){},
   focus(){if(!this.disabled&&!hidden(id))document.activeElement=this;},
  };
 }
 function hidden(id){
  if(id.startsWith('occ')&&id!=='occBox')return get('occBox').hidden||!get('occBox').open||hidden('orgEvent');
  if(id==='orgEvent'||id==='occBox')return get('orgPanel').hidden||get('controls').hidden;
  if(id==='send'||id==='cancel')return get('review').hidden;
  return get(id).hidden;
 }
 for(const [,tag,attrs] of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/g)){
  const id=attrs.match(/\sid="([^"]+)"/)?.[1];
  if(!id)continue;
  const node=element(attrs,id);nodes.set(id,node);
  if(tag==='button')buttons.push(node);
  else if(['input','select','textarea'].includes(tag)&&id!=='owner')inputs.push(node);
 }
 const api={
  inspect:async()=>({calendars:[{key:owner,mail:owner}]}),
  orgList:async()=>({items:calls.some(([method])=>method==='meetConfirm')?[]:
   [{id,start:old.start,title:'Серия',type:'Exception',startTz:'UTC'}],pending:[]}),
  occPending:async()=>[],refresh:async()=>{},
  occPreview:preview('occPreview','occurrence'),occCancelPreview:preview('occCancelPreview','occCancel'),
  meetConfirm:async value=>{calls.push(['meetConfirm',value]);return confirm();},
 };
 function preview(method,kind){return async (key,item,input)=>{
  calls.push([method,key,item,input.scope,input.date,input.audience]);
  if(previewError)throw previewError;
  return {kind,owner:key,subject:'Серия',old,date:input.date,audience:input.audience,index:1,notify:false,token,...input.change};
 };}
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){},clear(){}},PlannerUI:{bind(){},clearResults(){},invalidate(){},setEdit(){},wallState:()=>null}});
 for(const [file,code] of scripts)vm.runInContext(code,ctx,{filename:file});
 await new Promise(resolve=>setImmediate(resolve));
 await get('tabOrg').onclick();
 get('orgEvent').value=id;
 get('orgEvent').onchange();
 assert.equal(document.activeElement,get('occDate'));
 assert.equal(get('occDate').value,date);
 get('occAudience').value='SendToAllAndSaveCopy';
 get('occStart').value=`${date}T13:00`;
 get('occEnd').value=`${date}T14:00`;
 return {get,document,calls,announcements,async click(id){
  const node=get(id);assert.ok(!hidden(id)&&!node.disabled);
  node.focus();await node.onclick();
 }};
}

for(const [button,caption] of [['occPreview','Изменить этот экземпляр'],['occCancelPreview','Отменить этот экземпляр']]){
 test(`${button}: фокус на подтверждении и возврат на исходную кнопку`,async()=>{
  const {get,click,document,calls}=await harness();
  await click(button);
  assert.equal(get('review').hidden,false);
  assert.equal(get('send').textContent,caption);
  assert.equal(document.activeElement,get('send'));
  assert.equal(get('occMessage').textContent,'');
  assert.equal(get('status').textContent,'');
  await click('cancel');
  assert.equal(get('review').hidden,true);
  assert.equal(document.activeElement,get(button));
  assert.deepEqual(calls,[[button,owner,id,'occurrence',date,'SendToAllAndSaveCopy']]);
 });
}

test('ошибка предпросмотра объявляется только в открытой секции экземпляра',async()=>{
 const message='Организатор или Exchange изменил встречу. Откройте её заново.';
 const {get,click,announcements}=await harness({previewError:Error(message)});
 await click('occPreview');
 const status=get('occMessage');
 assert.equal(status.getAttribute('role'),'status');
 assert.equal(status.getAttribute('aria-live')??'polite','polite');
 assert.equal(status.textContent,'Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. '+message);
 assert.equal(get('review').hidden,true);
 assert.equal(get('status').textContent,'');
 assert.deepEqual(announcements,[['occMessage',status.textContent,true]]);
});

for(const [name,confirm,expected] of [
 ['отказ',()=>{throw Error('Токен устарел.');},/^Токен устарел\.$/],
 ['неопределённый результат',()=>{throw Error('Не удалось выполнить операцию EWS: OccurrenceUncertain');},/^Exchange мог применить операцию для выбранного экземпляра\./],
 ['другой слот',()=>({accepted:true,slotStatus:'different-slot'}),/^Внимание: ответ Exchange не подтверждает/],
 ['неизвестный ответ',()=>null,/^Результат отправки неизвестен\./],
]){
 test(`подтверждение: ${name} объявляется только после возврата в секцию экземпляра`,async()=>{
  const {get,click,announcements,calls}=await harness({confirm});
  await click('occCancelPreview');
  await click('send');
  assert.deepEqual(calls.at(-1),['meetConfirm',token]);
  assert.equal(get('review').hidden,true);
  assert.match(get('occMessage').textContent,expected);
  assert.equal(get('status').textContent,'');
  assert.deepEqual(announcements,[['occMessage',get('occMessage').textContent,true]]);
 });
}
