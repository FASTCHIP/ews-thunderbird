'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

// meetings.js подключает общий экран подтверждения, блокировку и отправку.
const scripts=['xpi/organizer-ui.js','xpi/meetings.js'].map(filename=>
 new vm.Script(readFileSync(filename,'utf8'),{filename}));
const owner='box@example.invalid',guest='guest@example.invalid',extra='new@example.invalid';
const day='2030-07-01',start=`${day}T09:00:00.000Z`,end=`${day}T10:00:00.000Z`;
const old={subject:'Планёрка',location:'Зал',start,end};
const stamp='версия-1',master='master',single='single',occ='occurrence';
const none='SendToNone',all='SendToAllAndSaveCopy';
const noWrite='Ничего не сохранено и не отправлено.';
const noRights='Предпросмотр недоступен: карточка не разрешает изменение серии.';
const slotText='Занятость изменилась. Выберите другое время в планировщике: приглашение не отправлено.';
const occHint='Серия целиком не изменяется: действие затрагивает только выбранный экземпляр. Выберите встречу серии в списке выше и укажите исходную дату экземпляра в часовом поясе серии.';
const fault=()=>Object.assign(Error(slotText),{code:'SlotChanged'});
const walk=node=>[node,...node.children.flatMap(walk)];

async function harness({modify=true,slotRefusal}={}){
 const nodes=new Map(),buttons=new Set(),trace=[];
 const staticButtons=new Set('orgChange orgCancel orgLoad orgMasterPreviewBtn orgMasterClearLocationBtn orgMasterConfirmBtn send cancel occPreview occCancelPreview'.split(' '));
 function el(tag,id=''){
  const attrs=new Map(),listeners=new Map();let text='';
  const node={tag,id,value:'',hidden:false,disabled:false,dataset:{},children:[],
   get textContent(){return text+this.children.map(n=>n.textContent).join('');},
   set textContent(value){this.replaceChildren();text=value;},
   get selectedOptions(){return this.children.filter(n=>n.value===this.value).slice(0,1);},
   append(...children){this.children.push(...children);},
   replaceChildren(...children){this.children=children;text='';},
   setAttribute:(name,value)=>attrs.set(name,value),getAttribute:name=>attrs.get(name)??null,
   removeAttribute:name=>attrs.delete(name),addEventListener:(name,fn)=>listeners.set(name,fn),
   fire(name){return (listeners.get(name)||this['on'+name])?.();}};
  if(tag==='button')buttons.add(node);
  return node;
 }
 function $(id){
  if(!nodes.has(id)){
   const dynamic=nodes.get('orgDetail')&&walk(nodes.get('orgDetail')).find(n=>n.id===id);
   if(dynamic)return dynamic;
   nodes.set(id,el(staticButtons.has(id)?'button':'div',id));
  }
  return nodes.get(id);
 }
 for(const id of ['orgPanel','personalForm','replyPanel','review'])$(id).hidden=true;
 $('occHint').textContent=occHint;
 $('occMessage').setAttribute('role','status');
 $('orgMasterConfirmBtn').textContent='Изменить серию в Exchange';
 let previewNumber=0,stagedMaster,masterValues=old;
 const rowStart=`${day}T11:00:00.000Z`;
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  orgList:()=>({items:[{id:single,title:old.subject,start},
   {id:master,title:old.subject,start,type:'RecurringMaster',startTz:'UTC'},
   {id:occ,title:old.subject,start:rowStart,type:'Occurrence',startTz:'UTC'}],pending:[]}),
  occPending:()=>[],refresh:()=>{},
  orgInspect:(_key,id)=>({id,owner,stamp,...old,canChange:modify,canCancel:modify,complete:true,att:[],
   ...(id===single?{}:{...masterValues,kind:'seriesReadOnly',id:master,startLocal:`${day} 09:00`,endLocal:`${day} 10:00`,startTz:'UTC',
    recurrence:{type:'Daily',interval:1,range:{kind:'none',start:day}},exceptions:{modified:0,deleted:0},
    roster:{addresses:[guest],required:[guest],resources:[]}})}),
  orgMasterPreview:(_key,_id,_stamp,{audience,...values})=>{
   stagedMaster={token:`master-${++previewNumber}`,audience,old,values:{...old,...values}};
   return stagedMaster;
  },
  orgMasterRosterPreview:()=>({token:'roster-1',audience:{mode:'SendToChangedAndSaveCopy',
   added:[extra],removed:[],updates:[],silent:[guest],moved:[]}}),
  orgMasterConfirm:token=>{
   assert.equal(token,stagedMaster.token);
   trace.push(['UpdateItem',master,token,stagedMaster.audience,stagedMaster.values]);
   masterValues=stagedMaster.values;
   return {verified:true};
  },
  // API намеренно не повторяет проверку прав: тестируем защиту самой формы.
  orgPreview:(_key,_id,_stamp,kind,draft)=>({kind,token:`${kind}-1`,owner,old,...draft,recipients:[guest],resources:[]}),
  occPreview:(_key,_id,{date,audience,change})=>{
   if(slotRefusal==='preview')throw fault();
   return {token:'occ-1',kind:'occurrence',date,audience,subject:old.subject,owner,index:2,
    old:{start:rowStart,end:`${day}T12:00:00.000Z`},...change,notify:false};
  },
  meetConfirm:token=>{
   if(token==='occ-1')throw fault();
   assert.equal(token,'cancel-1');
   trace.push(['CreateItem',single,'CancelCalendarItem',token]);
   return {accepted:true,verified:true,slotStatus:'verified'};
  }
 };
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  trace.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 const ctx=vm.createContext({browser:{ewsReader:api},location:{hash:''},
  document:{getElementById:$,createElement:el,querySelectorAll:s=>s==='button'?[...buttons]:[]},
  RosterUI:{bind(){},clear(){},start(){},draft:()=>null,changed:()=>false},
  PlannerUI:{bind(){},clearResults(){},setEdit(){},invalidate(){},guard:()=>null,wallState:()=>null}});
 for(const script of scripts)script.runInContext(ctx);
 await new Promise(resolve=>setImmediate(resolve));
 await $('tabOrg').onclick();
 assert.deepEqual(trace,[['inspect'],['orgList',owner],['occPending',owner]]);
 trace.length=0;
 return {$,trace,async open(id){$('orgEvent').value=id;await $('orgEvent').onchange();await $('orgLoad').onclick();},
  input(id,value){$(id).value=value;$(id).fire('input');},
  local:instant=>ctx.formatLocal(new Date(instant)),dates:ctx.dates};
}

const inspected=id=>['orgInspect',owner,id];
const masterPreview=draft=>['orgMasterPreview',owner,master,stamp,draft];
const reloaded=[['orgList',owner],['occPending',owner]];

test('Modify=false: карточки не разрешают правку и отмену, даже при прямом вызове обработчиков',async()=>{
 const {$,open,trace}=await harness({modify:false});
 await open(single);
 assert.equal($('orgEdit').hidden,true);
 assert.equal($('orgCancelBox').hidden,true);
 assert.equal($('orgWarning').textContent,'Некоторые операции недоступны для этой встречи или учётной записи.');
 await $('orgChange').onclick();await $('orgCancel').onclick();await $('send').onclick();
 assert.equal($('review').hidden,true);
 assert.deepEqual(trace,[inspected(single)]);
 await open(master);
 assert.equal($('orgAbout').textContent.split('\n')[0],'Мастер серии — только чтение');
 assert.equal($('orgWarning').textContent,'Состав серии может быть неполным. Это не список рассылки.');
 assert.equal($('orgMasterMessage').textContent,noRights);
 assert.equal($('orgMasterRosterMessage').textContent,noRights);
 for(const id of ['orgMasterPreviewBtn','orgMasterClearLocationBtn','orgMasterRosterPreviewBtn','orgMasterConfirmBtn','orgMasterRosterConfirmBtn']){
  assert.equal($(id).disabled,true,id);
  await $(id).onclick();
 }
 assert.deepEqual(trace,[inspected(single),inspected(master)]);
});

test('Тема и очистка места — отдельные предпросмотры с явной аудиторией; пишет только подтверждение',async()=>{
 const {$,open,input,trace}=await harness();
 await open(master);
 assert.equal($('orgAbout').textContent.split('\n')[0],'Мастер серии — изменение темы и места');
 assert.equal($('orgEdit').hidden,true);
 assert.equal($('orgCancelBox').hidden,true);
 input('orgMasterSubject','Новая тема');
 await $('orgMasterPreviewBtn').onclick();
 assert.equal($('orgMasterMessage').textContent,'Явно выберите, кого уведомить при изменении серии.');
 assert.equal($('orgMasterConfirmBtn').hidden,true);
 assert.deepEqual(trace,[inspected(master)]);
 input('orgMasterAudience',all);
 const preview=$('orgMasterPreviewBtn').onclick();
 await $('orgMasterPreviewBtn').onclick();await preview;
 assert.equal($('orgMasterConfirmBtn').hidden,false);
 assert.equal($('orgMasterMessage').textContent,`Тема: Планёрка → Новая тема\nМесто: Зал → Зал\nУведомления: всех участников с сохранением копии.\n${noWrite}`);
 const topic=masterPreview({audience:all,subject:'Новая тема'});
 assert.deepEqual(trace,[inspected(master),topic]);
 input('orgMasterAudience',none);
 assert.equal($('orgMasterConfirmBtn').hidden,true);
 await $('orgMasterConfirmBtn').onclick();
 assert.deepEqual(trace,[inspected(master),topic]);
 await $('orgMasterClearLocationBtn').onclick();
 assert.equal($('orgMasterSubject').value,'Новая тема');
 assert.equal($('orgMasterMessage').textContent,`Тема: Планёрка → Планёрка\nМесто: Зал → не указано\nУведомления: никого не уведомлять.\n${noWrite}`);
 const clear=masterPreview({audience:none,location:''});
 assert.deepEqual(trace,[inspected(master),topic,clear]);
 assert.equal($('orgMasterConfirmBtn').hidden,false);
 assert.equal($('orgMasterConfirmBtn').textContent,'Изменить серию в Exchange');
 const confirm=$('orgMasterConfirmBtn').onclick();
 await $('orgMasterConfirmBtn').onclick();await confirm;await $('orgMasterConfirmBtn').onclick();
 assert.deepEqual(trace,[inspected(master),topic,clear,['orgMasterConfirm','master-2'],
  ['UpdateItem',master,'master-2',none,{...old,location:''}],...reloaded,inspected(master)]);
 assert.equal($('orgMasterConfirmBtn').hidden,true);
 assert.equal($('orgMasterConfirmMessage').textContent,'Изменение серии подтверждено чтением Exchange.');
});

test('Предпросмотр состава показывает фактические группы, а не справочные адреса карточки',async()=>{
 const {$,open,trace}=await harness();
 await open(master);
 const required=walk($('orgMasterRoster')).find(n=>n.tag==='textarea');
 required.value=`${guest}\n${extra}`;required.fire('input');
 await $('orgMasterRosterPreviewBtn').onclick();
 assert.deepEqual(trace,[inspected(master),['orgMasterRosterPreview',owner,master,stamp,
  {members:{required:[guest,extra],optional:[],resources:[]},notifyAll:false}]]);
 const audience=$('orgMasterRosterAudience');
 assert.deepEqual(Array.from(audience.children.slice(0,2),n=>n.textContent),[
  'Кому уйдёт уведомление','Режим уведомлений: только добавленные и исключённые адресаты.']);
 assert.deepEqual(Array.from(audience.children).filter(n=>n.tag==='ul').map(n=>[n.getAttribute('aria-label'),n.textContent]),[
  ['Приглашённые',extra],['Обновлённые / изменённые','—'],['Отменённые','—'],['Без уведомления',guest]]);
 assert.equal($('orgMasterRosterMessage').textContent,`Предпросмотр готов. ${noWrite}`);
 assert.equal($('orgMasterRosterConfirmBtn').hidden,false);
 assert.equal($('orgMasterRosterConfirmText').textContent,'Подтвердите изменение состава всей серии и отправку указанных уведомлений.');
});

for(const stage of ['preview','confirm'])test(`SlotChanged (${stage}): подтверждение закрыто, подпись экземпляра остаётся`,async()=>{
 const {$,open,trace,local,dates}=await harness({slotRefusal:stage});
 await open(occ);
 const change={start:`${day}T13:00:00.000Z`,end:`${day}T14:00:00.000Z`};
 Object.assign($('occDate'),{value:day});$('occAudience').value=none;
 $('occStart').value=local(change.start);$('occEnd').value=local(change.end);
 await $('occPreview').onclick();
 const expected=[inspected(occ),['refresh',owner],['orgList',owner],
  ['occPreview',owner,occ,{scope:'occurrence',date:day,audience:none,change}]];
 assert.deepEqual(trace,expected);
 const heading=['Изменение только этого экземпляра серии',`Ящик организатора: ${owner}`,'Тема: Планёрка',
  `Экземпляр: ${day} (номер 2 в серии)`,`Было: ${dates(`${day}T11:00:00.000Z`,`${day}T12:00:00.000Z`)}`,
  `Будет: ${dates(change.start,change.end)}`,'Письма: не отправляются (явно выбрано «никому»).',
  'Запрос касается только выбранного экземпляра. Серия целиком не переписывается.'].join('\n');
 if(stage==='confirm'){
  assert.equal($('review').hidden,false);
  assert.equal($('reviewText').textContent,heading);
  assert.equal($('send').textContent,'Изменить этот экземпляр');
  const confirm=$('send').onclick();await $('send').onclick();await confirm;
  expected.push(['meetConfirm','occ-1'],...reloaded);
  assert.equal($('send').textContent,'Изменить этот экземпляр');
  assert.equal($('reviewText').textContent,heading);
 }
 await $('send').onclick();
 assert.equal($('review').hidden,true);
 assert.equal($('controls').hidden,false);
 assert.equal($('occHint').textContent,stage==='confirm'?occHint:occHint+' Не удалось подтвердить место экземпляра в серии.');
 assert.equal($('occMessage').textContent,stage==='confirm'?slotText:
  'Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. '+slotText);
 assert.deepEqual(trace,expected);
});

test('Правка только места в обычной встрече показывает получателей, но не отправляет',async()=>{
 const {$,open,trace,dates}=await harness();
 await open(single);
 $('orgLocation').value='';
 await $('orgChange').onclick();
 assert.equal($('review').hidden,false);
 assert.equal($('reviewText').textContent,[`Обновление существующей встречи`,`Ящик организатора: ${owner}`,
  'Тема: Планёрка',dates(start,end),'Место: Зал → не указано',`Получатели: ${guest}`].join('\n'));
 assert.equal($('send').textContent,'Отправить обновление всем');
 assert.deepEqual(trace,[inspected(single),['orgPreview',owner,single,stamp,'change',{...old,location:''},{}]]);
});

test('Отмена для всех требует отдельного подтверждения; повторный клик не отправляет второй запрос',async()=>{
 const {$,open,trace,dates}=await harness();
 await open(single);
 assert.equal($('orgCancelBox').hidden,false);
 const reason='Перенос';$('orgReason').value=reason;
 const preview=['orgPreview',owner,single,stamp,'cancel',{reason},{}];
 await $('orgCancel').onclick();
 assert.deepEqual(trace,[inspected(single),preview]);
 assert.equal($('review').hidden,false);
 assert.equal($('reviewText').textContent,['Отмена встречи для всех участников',`Ящик организатора: ${owner}`,
  'Тема: Планёрка',dates(start,end),`Причина: ${reason}`,`Получатели: ${guest}`].join('\n'));
 assert.equal($('send').textContent,'Отменить встречу и уведомить всех');
 await $('cancel').onclick();await $('send').onclick();
 assert.equal($('review').hidden,true);
 assert.equal($('status').textContent,'Ничего не отправлено.');
 assert.deepEqual(trace,[inspected(single),preview]);
 await $('orgCancel').onclick();
 assert.deepEqual(trace,[inspected(single),preview,preview]);
 const confirm=$('send').onclick();await $('send').onclick();await confirm;await $('send').onclick();
 assert.equal($('review').hidden,true);
 assert.equal($('status').textContent,'Exchange принял отмену. Встреча больше не активна в календаре организатора. Отмена адресована всем участникам.');
 assert.deepEqual(trace,[inspected(single),preview,preview,['meetConfirm','cancel-1'],
  ['CreateItem',single,'CancelCalendarItem','cancel-1'],...reloaded]);
});
