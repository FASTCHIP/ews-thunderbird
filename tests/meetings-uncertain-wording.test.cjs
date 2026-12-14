'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const owner='organizer@dept.invalid',id='occurrence-1',date='2030-12-09',audience='SendToNone',token='occurrence-token';
const old={start:'2030-12-09T12:00:00.000Z',end:'2030-12-09T13:00:00.000Z'};
const change={start:'2030-12-09T14:00:00.000Z',end:'2030-12-09T15:00:00.000Z'};
const uncertain='Exchange мог применить операцию для выбранного экземпляра. Ничего не повторяется автоматически. Перед любым повтором вручную проверьте состояние экземпляра чтением из Exchange.';
const generic='Не удалось выполнить операцию EWS: OccurrenceUncertain';
const slotChanged='Занятость изменилась. Выберите другое время в планировщике: приглашение не отправлено.';
const organizerUncertain='Результат операции пока не подтверждён. Повторной рассылки не будет. Используйте «Проверить без повторной отправки» и сверьтесь с календарём и отправленными сообщениями в Exchange.';
const prefix='Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. ';
const tick=()=>new Promise(resolve=>setImmediate(resolve));

class ExtensionError extends Error{
 constructor(message,code){super(message);if(code!==undefined)this.code=code;}
}

async function harness(stage,error,cancel){
 const nodes=new Map(),calls=[],journal=[],focus=[];
 const el=()=>({value:'',textContent:'',hidden:false,disabled:false,dataset:{},children:[],
  get selectedOptions(){return this.children.filter(n=>n.value===this.value).slice(0,1);},
  append(...n){this.children.push(...n);},replaceChildren(...n){this.children=n;},addEventListener(){}});
 function $(key){
  if(!nodes.has(key))nodes.set(key,Object.assign(el(),{focus:()=>focus.push(key)}));
  return nodes.get(key);
 }
 for(const key of ['orgPanel','personalForm','replyPanel','review'])$(key).hidden=true;
 const button=cancel?'occCancelPreview':'occPreview';
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  orgList:()=>({items:[{id,title:'Серия',start:old.start,type:'Exception'}],pending:[]}),
  occPending:()=>journal,refresh:()=>{},
  [button]:()=>{
   if(stage==='preview')throw error;
   return {kind:cancel?'occCancel':'occurrence',date,audience,token,owner,subject:'Серия',index:1,old,...change};
  },
  meetConfirm:()=>{throw error;}
 };
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...JSON.parse(JSON.stringify(args))]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 const ctx=vm.createContext({browser:{ewsReader:api},location:{hash:''},
  document:{getElementById:$,createElement:el,querySelectorAll:s=>s==='button'?[$('send'),$(button)]:[]},
  RosterUI:{bind(){},clear(){}},PlannerUI:{bind(){},clearResults(){},setEdit(){},invalidate(){},wallState:()=>null}});
 for(const file of ['organizer-ui.js','meetings.js'])vm.runInContext(fs.readFileSync('xpi/'+file,'utf8'),ctx,{filename:file});
 await tick();
 await $('tabOrg').onclick();
 $('orgEvent').value=id;
 $('occDate').value=date;
 $('occAudience').value=audience;
 for(const [field,instant] of [['occStart',change.start],['occEnd',change.end]])
  $(field).value=vm.runInContext(`formatLocal(new Date(${JSON.stringify(instant)}))`,ctx);
 const expected=[['inspect'],['orgList',owner],['occPending',owner],['refresh',owner],['orgList',owner],
  [button,owner,id,{scope:'occurrence',date,audience,...(cancel?{}:{change})}]];
 return {$,calls,expected,button,journal,focus};
}

const cases=[
 {name:'OccurrenceUncertain',code:'OccurrenceUncertain',message:generic,text:uncertain,noReload:true},
 // api.js может передать только текст ExtensionError, без поля code.
 {name:'OccurrenceUncertain без поля code',message:generic,text:uncertain,noReload:true,cancel:true},
 {name:'SlotChanged',code:'SlotChanged',message:slotChanged,text:slotChanged},
 {name:'OrganizerUncertain',code:'OrganizerUncertain',message:organizerUncertain,text:organizerUncertain}
];
for(const stage of ['preview','confirm'])for(const {name,code,message,text,noReload,cancel} of cases)
for(const populated of noReload?[true,false]:[false]){
 test(`${stage}: ${name}${noReload&&!populated?' (пустой журнал)':''}`,async()=>{
  const {$,calls,expected,button,journal,focus}=await harness(stage,new ExtensionError(message,code),cancel);
  if(populated)journal.push({kind:cancel?'occCancel':'occChange',id,index:1,date,title:'Серия'});
  const option=$('orgEvent').selectedOptions[0],fields=['occDate','occStart','occEnd','occAudience'];
  const draft=fields.map(key=>$(key).value);
  await $(button).onclick();
  if(stage==='preview'&&noReload)expected.push(['orgList',owner],['occPending',owner]);
  assert.deepEqual(calls,expected);
  if(stage==='confirm'){
   assert.equal($('review').hidden,false);
   assert.deepEqual(focus,['reviewHeading']);
   assert.equal($('send').disabled,false);
   $('send').onclick();
   $('send').onclick();
   expected.push(['meetConfirm',token],['orgList',owner],['occPending',owner]);
   await tick();
  }
  assert.equal($('review').hidden,true);
  assert.equal($('controls').hidden,false);
  $('send').onclick();
  await tick();
  assert.deepEqual(calls,expected);
  assert.equal($('status').textContent,stage==='preview'&&!noReload?prefix+text:text);
  assert.deepEqual(focus,stage==='preview'?[button]:['reviewHeading',button]);
  if(noReload){
   assert.equal($('orgEvent').selectedOptions[0],option);
   assert.deepEqual(fields.map(key=>$(key).value),draft);
   const rows=$('orgPending').children;
   assert.equal(rows.length,populated?1:0);
   if(populated){
    assert.equal(rows[0].textContent,`${cancel?'Отмена':'Изменение'} экземпляра ${date} «Серия» — результат не подтверждён. `);
    assert.equal(rows[0].children.length,1);
    const [recover]=rows[0].children;
    assert.equal(recover.textContent,'Проверить чтением');
    assert.equal(recover.disabled,false);
    assert.equal(typeof recover.onclick,'function');
   }
  }
 });
}
