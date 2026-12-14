'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

// meetings.js подключает общий экран подтверждения, блокировку и отправку.
const scripts=['xpi/organizer-ui.js','xpi/meetings.js'].map(filename=>
 new vm.Script(readFileSync(filename,'utf8'),{filename}));
const owner='box@example.invalid',guest='guest@example.invalid',extra='new@example.invalid';
const previewOwner='preview@example.invalid',ownerLine=`Ящик организатора: ${previewOwner}`;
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

function expectedBound(instant){
 const date=new Date(instant),minutes=-date.getTimezoneOffset();
 const pad=n=>String(n).padStart(2,'0');
 return `${date.toLocaleString()} UTC${minutes<0?'-':'+'}${pad(Math.floor(Math.abs(minutes)/60))}:${pad(Math.abs(minutes)%60)}`;
}
const expectedRange=(from,to)=>`${expectedBound(from)} — ${expectedBound(to)}`;

async function harness({modify=true,slotRefusal,cancelBounds,singleValues=old,domains,masterDelivery,roster,rosterView}={}){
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
 const rowStart=cancelBounds?.start??`${day}T11:00:00.000Z`;
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}],...(domains&&{cfg:{domains}})}),
  orgList:()=>({items:[{id:single,title:singleValues.subject,start:singleValues.start},
   {id:master,title:old.subject,start,type:'RecurringMaster',startTz:'UTC'},
   {id:occ,title:old.subject,start:rowStart,type:'Occurrence',startTz:'UTC'}],pending:[]}),
  occPending:()=>[],refresh:()=>{},
  orgInspect:(_key,id)=>({id,owner,stamp,...old,canChange:modify,canCancel:modify,complete:true,att:[],
   ...(id===single?singleValues:{...masterValues,kind:'seriesReadOnly',id:master,startLocal:`${day} 09:00`,endLocal:`${day} 10:00`,startTz:'UTC',
    recurrence:{type:'Daily',interval:1,range:{kind:'none',start:day}},exceptions:{modified:0,deleted:0},
    roster:roster??{addresses:[guest],required:[guest],resources:[]}})}),
  orgMasterPreview:(_key,_id,_stamp,{audience,...values})=>{
   stagedMaster={token:`master-${++previewNumber}`,owner:previewOwner,audience,old,values:{...old,...values},...masterDelivery};
   return stagedMaster;
  },
  orgMasterRosterPreview:()=>rosterView??({token:'roster-1',owner:previewOwner,audience:{mode:'SendToChangedAndSaveCopy',
   added:[extra],removed:[],updates:[],silent:[guest],moved:[]}}),
  orgMasterConfirm:token=>{
   assert.equal(token,stagedMaster.token);
   trace.push(['UpdateItem',master,token,stagedMaster.audience,stagedMaster.values]);
   masterValues=stagedMaster.values;
   return {verified:true};
  },
  // API намеренно не повторяет проверку прав: тестируем защиту самой формы.
  orgPreview:(_key,_id,_stamp,kind,draft)=>({kind,token:`${kind}-1`,owner,old:singleValues,...draft,recipients:[guest],resources:[]}),
  occPreview:(_key,_id,{date,audience,change})=>{
   if(slotRefusal==='preview')throw fault();
   return {token:'occ-1',kind:'occurrence',date,audience,subject:old.subject,owner,index:2,
    old:{start:rowStart,end:`${day}T12:00:00.000Z`},...change,notify:false};
  },
  occCancelPreview:(_key,_id,{date,audience})=>({token:'occ-cancel-1',kind:'occCancel',date,audience,
   subject:old.subject,owner,index:125,old:cancelBounds,notify:audience===all,recipients:[guest]}),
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
  local:instant=>ctx.formatLocal(new Date(instant))};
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
 assert.equal($('orgMasterMessage').textContent,`${ownerLine}\nТема: Планёрка → Новая тема\nМесто: Зал → Зал\nУведомления: всех участников с сохранением копии.\n${noWrite}`);
 const topic=masterPreview({audience:all,subject:'Новая тема'});
 assert.deepEqual(trace,[inspected(master),topic]);
 input('orgMasterAudience',none);
 assert.equal($('orgMasterConfirmBtn').hidden,true);
 await $('orgMasterConfirmBtn').onclick();
 assert.deepEqual(trace,[inspected(master),topic]);
 await $('orgMasterClearLocationBtn').onclick();
 assert.equal($('orgMasterSubject').value,'Новая тема');
 assert.equal($('orgMasterMessage').textContent,`${ownerLine}\nТема: Планёрка → Планёрка\nМесто: Зал → не указано\nУведомления: никого не уведомлять.\n${noWrite}`);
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

const externalGuest='guest@outside.invalid',room='room@outside.invalid',silent='silent@outside.invalid';
const domains=['ExAmPlE.InVaLiD'];
const externalLine=`Внешние адреса (вне доменов организации): ${externalGuest}, ${room}`;
for(const [name,clear,audience,known,expected] of [
 ['тема',false,all,domains,externalLine],
 ['очистка места',true,all,domains,externalLine],
 ['без доменов',false,all,undefined,'Внешние адреса: статус неизвестен (список доменов организации не задан).'],
 ['без писем',true,none,domains,'Внешние адреса: получателей нет.']
])test(`Внешние адреса в предпросмотре всей серии: ${name}`,async()=>{
 const notified=[guest,externalGuest,room],recipients=[...notified,silent];
 const masterDelivery={recipients,resources:[room,silent],audienceGroups:audience===none?
  {notified:[],silent:recipients}:{notified,silent:[silent]}};
 const {$,open,input,trace}=await harness({domains:known,masterDelivery});
 await open(master);
 input('orgMasterSubject','Новая тема');
 input('orgMasterAudience',audience);
 await $(clear?'orgMasterClearLocationBtn':'orgMasterPreviewBtn').onclick();
 const lines=$('orgMasterMessage').textContent.split('\n');
 assert.equal($('orgMasterConfirmBtn').hidden,false);
 input('orgMasterAudience',audience===all?none:all);
 assert.equal($('orgMasterMessage').textContent,'');
 assert.equal($('orgMasterConfirmBtn').hidden,true);
 assert.equal($('orgMasterConfirmBtn').disabled,true);
 await $('orgMasterConfirmBtn').onclick();
 assert.deepEqual(trace,[inspected(master),masterPreview(clear?{audience,location:''}:{audience,subject:'Новая тема'})]);
 assert.deepEqual(lines.filter(line=>line.startsWith('Внешн')),[expected]);
 assert.equal(lines[0],ownerLine);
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

const removed='removed@outside.invalid';
const changedLine=`Внешние адреса (вне доменов организации): ${externalGuest}, ${removed}`;
for(const [name,notifyAll,known,expected] of [
 ['только изменения',false,domains,changedLine],
 ['уведомить всех',true,domains,`${changedLine}, ${room}`],
 ['без доменов',false,undefined,'Внешние адреса: статус неизвестен (список доменов организации не задан).']
])test(`Внешние адреса при изменении состава всей серии: ${name}`,async()=>{
 const roster={addresses:[removed,room],required:[removed],resources:[room]};
 const members={required:[extra,externalGuest],optional:[],resources:[room]};
 const rosterView={token:'roster-1',owner:previewOwner,recipients:[extra,externalGuest,room,silent],resources:[room,silent],
  audience:{mode:notifyAll?all:'SendToChangedAndSaveCopy',added:[extra,externalGuest],removed:[removed],
   updates:notifyAll?[room]:[],silent:notifyAll?[]:[room],moved:[]}};
 const {$,open,trace}=await harness({domains:known,roster,rosterView});
 await open(master);
 const required=walk($('orgMasterRoster')).find(n=>n.tag==='textarea');
 required.value=members.required.join('\n');required.fire('input');
 const notify=$('orgMasterRosterNotifyAll'),confirm=$('orgMasterRosterConfirmBtn');
 notify.checked=notifyAll;notify.fire('change');
 await $('orgMasterRosterPreviewBtn').onclick();
 const audience=$('orgMasterRosterAudience'),result=$('orgMasterRosterResult');
 const [mailbox,next]=result.children;
 const lines=audience.children.filter(n=>n.textContent.startsWith('Внешн'));
 assert.equal(confirm.hidden,false);
 notify.checked=!notifyAll;notify.fire('change');
 assert.equal(result.children.length,0);
 assert.equal(confirm.hidden,true);
 assert.equal(confirm.disabled,true);
 await confirm.onclick();
 assert.deepEqual(trace,[inspected(master),['orgMasterRosterPreview',owner,master,stamp,{members,notifyAll}]]);
 assert.deepEqual(lines.map(n=>[n.tag,n.textContent]),[['p',expected]]);
 assert.equal(audience.children.at(-2).tag,'ul');
 assert.equal(audience.children.at(-1),lines[0]);
 assert.equal(mailbox.tag,'p');
 assert.equal(mailbox.textContent,ownerLine);
 assert.equal(next,audience);
});

for(const stage of ['preview','confirm'])test(`SlotChanged (${stage}): подтверждение закрыто, подпись экземпляра остаётся`,async()=>{
 const {$,open,trace,local}=await harness({slotRefusal:stage});
 await open(occ);
 const change={start:`${day}T13:00:00.000Z`,end:`${day}T14:00:00.000Z`};
 Object.assign($('occDate'),{value:day});$('occAudience').value=none;
 $('occStart').value=local(change.start);$('occEnd').value=local(change.end);
 await $('occPreview').onclick();
 const expected=[inspected(occ),['refresh',owner],['orgList',owner],
  ['occPreview',owner,occ,{scope:'occurrence',date:day,audience:none,change}]];
 assert.deepEqual(trace,expected);
 const heading=['Изменение только этого экземпляра серии',`Ящик организатора: ${owner}`,'Тема: Планёрка',
  `Экземпляр: ${day} (номер 2 в серии)`,`Часовой пояс компьютера: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
  `Было: ${expectedRange(`${day}T11:00:00.000Z`,`${day}T12:00:00.000Z`)}`,
  `Будет: ${expectedRange(change.start,change.end)}`,'Письма: не отправляются (явно выбрано «никому»).',
  'Внешние адреса: получателей нет.',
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

test('Отмена перенесённого экземпляра: два разных смещения для повторяющегося часа',async()=>{
 const previous=process.env.TZ,originalZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
 try{
  process.env.TZ='America/New_York';
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,'America/New_York');
  // Обе границы приходят из Exchange, а не из полей местного времени.
  const date='2030-11-02',bounds={start:'2030-11-03T05:30:00.000Z',end:'2030-11-03T06:30:00.000Z'};
  const {$,open,trace}=await harness({cancelBounds:bounds});
  await open(occ);
  $('occDate').value=date;$('occAudience').value=all;
  await $('occCancelPreview').onclick();
  const expected=[inspected(occ),['refresh',owner],['orgList',owner],
   ['occCancelPreview',owner,occ,{scope:'occurrence',date,audience:all}]];
  assert.deepEqual(trace,expected);
  assert.equal($('review').hidden,false);
  assert.equal($('send').textContent,'Отменить этот экземпляр');
  const text=$('reviewText').textContent;
  await $('cancel').onclick();await $('send').onclick();
  assert.equal($('review').hidden,true);
  assert.deepEqual(trace,expected);
  assert.equal(text,['Отмена только этого экземпляра серии',`Ящик организатора: ${owner}`,'Тема: Планёрка',
   'Экземпляр: 2030-11-02 (номер 125 в серии)','Часовой пояс компьютера: America/New_York',
   `Время: ${new Date(bounds.start).toLocaleString()} UTC-04:00 — ${new Date(bounds.end).toLocaleString()} UTC-05:00`,
   `Письма: ${guest}`,'Внешние адреса: статус неизвестен (список доменов организации не задан).',
   'Запрос касается только выбранного экземпляра. Серия целиком не переписывается.'].join('\n'));
 }finally{
  process.env.TZ=previous??originalZone;
  if(previous===undefined)delete process.env.TZ;
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,originalZone);
 }
});

test('Перенос обычной встречи через повторяющийся час: смещение каждой границы до и после правки',async()=>{
 const previous=process.env.TZ,originalZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
 try{
  process.env.TZ='America/New_York';
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,'America/New_York');
  // Вторая граница исходной встречи — второе 01:45 из Exchange.
  const before={...old,start:'2030-11-03T05:15:00.000Z',end:'2030-11-03T06:45:00.000Z'};
  const after={...old,subject:'Новая тема',start:'2030-11-03T07:10:00.000Z',end:'2030-11-03T07:50:00.000Z'};
  const {$,open,input,trace}=await harness({singleValues:before});
  await open(single);
  input('orgSubject',after.subject);
  input('orgStart','2030-11-03T02:10');input('orgEnd','2030-11-03T02:50');
  await $('orgChange').onclick();
  const expected=[inspected(single),['orgPreview',owner,single,stamp,'change',after,{}]];
  assert.deepEqual(trace,expected);
  assert.equal($('review').hidden,false);
  const text=$('reviewText').textContent;
  await $('cancel').onclick();await $('send').onclick();
  assert.equal($('review').hidden,true);
  assert.deepEqual(trace,expected);
  assert.equal(text,['Обновление существующей встречи',`Ящик организатора: ${owner}`,
   'Тема: Новая тема','Прежняя тема: Планёрка','Часовой пояс компьютера: America/New_York',
   `Было: ${new Date(before.start).toLocaleString()} UTC-04:00 — ${new Date(before.end).toLocaleString()} UTC-05:00`,
   `Будет: ${new Date(after.start).toLocaleString()} UTC-05:00 — ${new Date(after.end).toLocaleString()} UTC-05:00`,
   `Получатели: ${guest}`,
   'Внешние адреса: статус неизвестен (список доменов организации не задан).'].join('\n'));
 }finally{
  process.env.TZ=previous??originalZone;
  if(previous===undefined)delete process.env.TZ;
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,originalZone);
 }
});

test('Правка только места в обычной встрече показывает получателей, но не отправляет',async()=>{
 const {$,open,trace}=await harness();
 await open(single);
 $('orgLocation').value='';
 await $('orgChange').onclick();
 assert.equal($('review').hidden,false);
 assert.equal($('reviewText').textContent,[`Обновление существующей встречи`,`Ящик организатора: ${owner}`,
  'Тема: Планёрка',`Часовой пояс компьютера: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
  expectedRange(start,end),'Место: Зал → не указано',`Получатели: ${guest}`,
   'Внешние адреса: статус неизвестен (список доменов организации не задан).'].join('\n'));
 assert.equal($('send').textContent,'Отправить обновление всем');
 assert.deepEqual(trace,[inspected(single),['orgPreview',owner,single,stamp,'change',{...old,location:''},{}]]);
});

test('Отмена для всех требует отдельного подтверждения; повторный клик не отправляет второй запрос',async()=>{
 const {$,open,trace}=await harness();
 await open(single);
 assert.equal($('orgCancelBox').hidden,false);
 const reason='Перенос';$('orgReason').value=reason;
 const preview=['orgPreview',owner,single,stamp,'cancel',{reason},{}];
 await $('orgCancel').onclick();
 assert.deepEqual(trace,[inspected(single),preview]);
 assert.equal($('review').hidden,false);
 assert.equal($('reviewText').textContent,['Отмена встречи для всех участников',`Ящик организатора: ${owner}`,
  'Тема: Планёрка',`Часовой пояс компьютера: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
  expectedRange(start,end),`Причина: ${reason}`,`Получатели: ${guest}`,
   'Внешние адреса: статус неизвестен (список доменов организации не задан).'].join('\n'));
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
