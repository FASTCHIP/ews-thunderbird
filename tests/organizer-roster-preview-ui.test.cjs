'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
const [anna,ben,room,eve]=['anna','ben','room','eve'].map(name=>`${name}@example.invalid`);
const key='box',occurrence='occurrence-1',id='master-1',stamp='master-stamp',token='private-preview-token';
const warning='В Thunderbird 163 запись в Exchange отключена.';
const values={subject:'Тема серии',location:'Зал'};
const before={required:[anna],optional:[ben],resources:[room]};
const after={required:[ben,eve],optional:[],resources:[room]};
const view={token,kind:'masterRosterChange',id,stamp,before,after,values,
 audience:{mode:'SendToAllAndSaveCopy',added:[eve],removed:[anna],updates:[ben,room],silent:[],
  moved:[{email:ben,from:'Optional',to:'Required'}]},recipients:[eve,anna,ben,room],resources:[room]};
const card={kind:'seriesReadOnly',id,stamp,canChange:true,...values,owner:'owner@example.invalid',
 startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'count',start:'2030-07-01',count:3}},
 exceptions:{modified:0,deleted:0},roster:{...before,addresses:[anna,ben,room]}};

function el(tag,id=''){
 const attrs=new Map(),listeners=new Map();let text='';
 return {tag,id,children:[],dataset:{},disabled:false,hidden:false,value:'',checked:false,
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;text='';},
  get textContent(){return text+this.children.map(n=>n.textContent).join('');},
  set textContent(value){text=String(value);this.children=[];},
  get selectedOptions(){return this.children.filter(n=>n.value===this.value).slice(0,1);},
  setAttribute(name,value){attrs.set(name,String(value));},getAttribute(name){return attrs.get(name)??null;},
  removeAttribute(name){attrs.delete(name);},addEventListener(name,fn){listeners.set(name,fn);},
  fire(name){listeners.get(name)?.();return this['on'+name]?.();}};
}
const walk=node=>[node,...node.children.flatMap(walk)];
async function harness({writeWarning='',preview=()=>view,detail=card,confirm}={}){
 const root=el('main'),calls=[],notes=[];
 for(const name of ['owner','status','writeWarning','orgEvent','orgPending','orgLoad','orgRefresh','orgAbout','orgDetail',
  'orgRoster','orgWarning','orgEdit','orgCancelBox','orgChange','orgCancel','orgReason','occBox','occDate',
  'occPreview','occCancelPreview','orgMasterEdit','orgMasterSubject','orgMasterLocation','orgMasterAudience',
  'orgMasterPreviewBtn','orgMasterClearLocationBtn','orgMasterMessage','orgMasterConfirmBtn','orgMasterConfirmMessage']){
  const tag=/Btn$|^org(?:Load|Change|Cancel)$|^occ.*Preview$/.test(name)?'button':'div';
  root.append(el(tag,name));
 }
 const $=name=>walk(root).find(n=>n.id===name)??null;
 $('owner').value=key;$('writeWarning').textContent=writeWarning;
 $('orgEvent').value=occurrence;$('orgMasterConfirmBtn').hidden=true;
 const methods={orgInspect:(_key,selected)=>selected===occurrence?detail:{id:selected,stamp,...values,
  owner:card.owner,start:'2030-07-01T09:00:00Z',end:'2030-07-01T10:00:00Z',att:[],complete:true,
  canChange:true,canCancel:true},orgMasterRosterPreview:preview,
  orgMasterPreview:()=>({token,old:values,values,audience:'SendToNone'}),
  orgList:()=>({items:[],pending:[{id:'pending-id',kind:'masterChange'}]}),occPending:()=>[],
  orgRecover:()=>({verified:true})};
 if(confirm)methods.orgMasterConfirm=confirm;
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const ctx=vm.createContext({$,api,document:{createElement:tag=>el(tag)},work:fn=>fn(),tell:()=>{},
  externalNote(...args){notes.push(structuredClone(args));return '\nВнешние получатели';},
  RosterUI:{clear(){},start(){}},PlannerUI:{setEdit(){}},timedInvitationRange:()=>'',formatLocal:d=>d.toISOString()});
 vm.runInContext(source,ctx,{filename:'xpi/organizer-ui.js'});
 const ui=ctx.OrganizerUI;ui.bind();await ui.list();await $('orgLoad').onclick();
 const panel=$('orgMasterRoster'),find=(tag)=>walk(panel).filter(n=>n.tag===tag);
 const button=$('orgMasterRosterPreviewBtn'),notify=$('orgMasterRosterNotifyAll');
 calls.length=0;
 return {$,ui,calls,notes,panel,find,button,notify,click:()=>button.onclick(),ctx};
}
const lists=panel=>walk(panel).filter(n=>n.tag==='ul').map(n=>n.children.map(item=>item.textContent));

test('Без диалога повторное открытие не теряет правку состава серии',async()=>{
 const h=await harness(),field=h.find('textarea')[0];
 field.value=eve;field.fire('input');
 await h.$('orgLoad').onclick();
 assert.equal(h.find('textarea')[0].value,eve);
 assert.deepEqual(h.calls,[]);
});

test('Каждая роль сравнивается без нормализации, возврат исходных строк и флажка разрешает открытие',async()=>{
 const h=await harness({detail:{...card,roster:{...card.roster,addresses:[anna,eve,ben,room],required:[anna,eve]}}});
 assert.equal(h.find('textarea')[0].value,`${anna}\n${eve}`);
 assert.equal(h.ui.unsavedEdit(),null);
 for(const field of h.find('textarea')){
  const original=field.value;
  for(const raw of ['',original+' ']){
   field.value=raw;field.fire('input');
   assert.match(h.ui.unsavedEdit(),/^series:\d+$/);
   h.$('orgEvent').value='single';await h.$('orgEvent').onchange();
   assert.equal(h.$('orgEvent').value,occurrence);assert.equal(field.value,raw);
  }
  field.value=original;field.fire('input');assert.equal(h.ui.unsavedEdit(),null);
 }
 h.notify.checked=true;h.notify.fire('change');assert.match(h.ui.unsavedEdit(),/^series:\d+$/);
 await h.$('orgRefresh').onclick();await walk(h.$('orgPending')).find(n=>n.tag==='button').onclick();
 assert.equal(h.notify.checked,true);assert.deepEqual(h.calls,[]);
 h.notify.checked=false;h.notify.fire('change');assert.equal(h.ui.unsavedEdit(),null);
 await h.$('orgLoad').onclick();assert.deepEqual(h.calls,[['orgInspect',key,occurrence]]);
});

test('При изменённой теме правка с возвратом и новый предпросмотр меняют ревизию; переход отзывает токен',async()=>{
 const h=await harness({confirm:()=>({verified:true})}),field=h.find('textarea')[1];
 h.$('orgMasterSubject').value='Другая тема';const first=h.ui.unsavedEdit();
 field.value='';field.fire('input');field.value=ben;field.fire('input');
 const reverted=h.ui.unsavedEdit();assert.notEqual(reverted,first);
 field.value=eve;const mixed=h.ui.unsavedEdit();assert.notEqual(mixed,reverted);
 await h.click();assert.notEqual(h.ui.unsavedEdit(),mixed);
 const confirm=h.$('orgMasterRosterConfirmBtn');assert.equal(confirm.disabled,false);
 await h.$('orgLoad').onclick();await confirm.onclick();
 assert.equal(confirm.hidden,true);assert.equal(h.$('orgMasterRosterResult').hidden,true);
 assert.equal(field.value,eve);assert.equal(h.$('orgMasterSubject').value,'Другая тема');
 assert.deepEqual(h.calls.map(([name])=>name),['orgMasterRosterPreview']);
});

test('При откате строки или ящика занятый редактор не принимает поздний предпросмотр',async()=>{
 for(const name of ['orgEvent','owner']){
  let resolve;
  const h=await harness({preview:()=>new Promise(yes=>{resolve=yes;})});
  h.notify.checked=true;h.notify.fire('change');const request=h.click();
  h.ctx.busy=true;h.ctx.bound=key+'|manage';
  const select=h.$(name);select.value='other';await select.fire('change');
  if(name==='owner')select.value=key;
  assert.equal(h.$('orgEvent').value,occurrence);
  resolve(view);await request;h.ctx.busy=false;
  assert.equal(h.$('orgMasterRosterResult').hidden,true);assert.equal(h.notify.checked,true);
  assert.match(h.ui.unsavedEdit(),/^series:/);
 }
});

test('Откат выбора не отменяет подтверждение состава и последующее чтение мастера',async()=>{
 const confirmation=Promise.withResolvers(),refresh=Promise.withResolvers(),started=Promise.withResolvers();
 const h=await harness({confirm:()=>confirmation.promise});
 h.ctx.api.orgInspect=(...args)=>{started.resolve(args);return refresh.promise;};
 h.find('textarea')[0].value=eve;await h.click();
 const pending=h.$('orgMasterRosterConfirmBtn').onclick();h.ctx.busy=true;
 h.$('orgEvent').value='single';await h.$('orgEvent').onchange();
 assert.equal(h.$('orgEvent').value,occurrence);
 confirmation.resolve({verified:true});assert.deepEqual(await started.promise,[key,id]);
 await h.$('orgLoad').onclick();
 refresh.resolve({...card,roster:{...card.roster,required:[eve]}});await pending;
 assert.match(h.$('orgMasterRosterMessage').textContent,/Карточка обновлена/u);
 assert.equal(h.find('textarea')[0].value,eve);assert.equal(h.ui.unsavedEdit(),null);
});

test('Без прав и в режиме чтения недоступный состав не препятствует открытию',async()=>{
 for(const options of [{detail:{...card,canChange:false}},{writeWarning:warning},
  {preview:()=>{throw Error('BETA_READONLY');}}]){
  const h=await harness(options);h.find('textarea')[2].value='';h.notify.checked=true;
  if(options.preview)await h.click();
  assert.equal(h.button.disabled,true);assert.equal(h.ui.unsavedEdit(),null);
  await h.$('orgLoad').onclick();assert.deepEqual(h.calls.at(-1),['orgInspect',key,occurrence]);
 }
});

test('Карточка мастера подписывает роли и показывает отдельные списки предпросмотра без отправки',async()=>{
 const h=await harness();
 assert.ok(h.$('orgDetail').children.includes(h.panel));
 const fields=h.find('textarea');
 assert.deepEqual(fields.map(n=>n.value),[anna,ben,room]);
 for(const [field,title] of fields.map((n,i)=>[n,['Обязательные участники','Необязательные участники','Ресурсы'][i]])){
  const label=h.find('label').find(n=>n.children.includes(field));
  assert.match(label.textContent,new RegExp(title,'u'));
 }
 assert.equal(h.notify.checked,false);
 fields[0].value=` ${ben};\n${eve} `;fields[1].value='';
 h.notify.checked=true;h.notify.fire('change');await h.click();
 assert.deepEqual(h.calls,[['orgMasterRosterPreview',key,id,stamp,{members:after,notifyAll:true}]]);
 const result=h.$('orgMasterRosterResult');
 assert.equal(result.hidden,false);
 assert.deepEqual(lists(result).slice(0,4),[[eve],[ben,room],[anna],['—']]);
 const captions=walk(result).filter(n=>n.tag==='h4').map(n=>n.textContent);
 assert.deepEqual(captions.slice(0,4),['Приглашённые','Обновлённые / изменённые','Отменённые','Без уведомления']);
 assert.deepEqual(lists(result).slice(4),[[`${ben} · Необязательный → Обязательный`]]);
 assert.doesNotMatch(h.panel.textContent,new RegExp(token,'u'));
 assert.deepEqual(h.find('button'),[h.button]);
 fields[0].fire('input');assert.equal(result.hidden,true);
});

test('Из старой карточки адрес без известной роли не становится обязательным; notifyAll передаётся как false',async()=>{
 const h=await harness({detail:{...card,roster:{addresses:[anna,ben,room],resources:[room],complete:false}},
  preview:()=>({...view,audience:{mode:'SendToChangedAndSaveCopy',added:[eve],removed:[],updates:[],silent:[anna,ben,room],moved:[]}})});
 const fields=h.find('textarea');assert.deepEqual(fields.map(n=>n.value),['','',room]);
 assert.match(h.panel.textContent,new RegExp(`Роли не указаны: ${anna}, ${ben}`,'u'));
 fields[0].value=`${anna}, ${eve}`;fields[1].value=ben;await h.click();
 assert.deepEqual(h.calls,[['orgMasterRosterPreview',key,id,stamp,
  {members:{required:[anna,eve],optional:[ben],resources:[room]},notifyAll:false}]]);
 assert.deepEqual(lists(h.$('orgMasterRosterResult')).slice(0,4),[[eve],['—'],['—'],[anna,ben,room]]);
});

for(const [audience,recipients] of [
 [{...view.audience,updates:[ben]},[eve,anna,ben]],
 [{mode:'SendToChangedAndSaveCopy',added:[eve],removed:[anna],updates:[],silent:[ben],moved:[]},[eve,anna]]
])test(`Сводка внешних получателей учитывает только уведомления серии: ${audience.mode}`,async()=>{
 const h=await harness({preview:()=>({...view,audience,recipients:[room,ben]})});
 h.notify.checked=audience.mode==='SendToAllAndSaveCopy';await h.click();
 assert.deepEqual(h.notes,[[{recipients}]]);
 const section=h.$('orgMasterRosterAudience');
 assert.deepEqual(section.children.slice(-2).map(n=>n.tag),['ul','p']);
 assert.deepEqual(section.children.filter(n=>n.textContent==='Внешние получатели'),[section.children.at(-1)]);
});

test('Неполный предпросмотр состава серии не даёт сводки и подтверждения',async()=>{
 const h=await harness({preview:()=>({...view,audience:{...view.audience,silent:undefined}}),confirm:()=>({verified:true})});
 await h.click();
 assert.match(h.$('orgMasterRosterMessage').textContent,/полный предпросмотр/u);
 assert.deepEqual(h.notes,[]);
 assert.equal(h.$('orgMasterRosterResult').hidden,true);
 const confirm=h.$('orgMasterRosterConfirmBtn');
 assert.equal(confirm.hidden,true);await confirm.onclick();
 assert.deepEqual(h.calls.map(([name])=>name),['orgMasterRosterPreview']);
});

test('TB163: есть понятная причина, прямой вызов кнопки не вызывает API',async()=>{
 const h=await harness({writeWarning:warning});
 assert.equal(h.button.disabled,true);
 assert.equal(h.button.getAttribute('aria-disabled'),'true');
 assert.match(h.panel.textContent,/предпросмотр состава недоступен.*Thunderbird 163/iu);
 await h.click();assert.deepEqual(h.calls,[]);
 assert.equal(h.$('orgMasterRosterResult').hidden,true);
});

test('Stale после успешного предпросмотра убирает результат и не показывает детали ошибки',async()=>{
 let first=true;
 const h=await harness({preview:()=>{if(first){first=false;return view;}throw Object.assign(Error(token),{code:'Stale'});}});
 await h.click();await h.click();
 assert.equal(h.calls.length,2);
 assert.match(h.panel.textContent,/устарел.*откройте.*заново/iu);
 assert.doesNotMatch(h.panel.textContent,new RegExp(token,'u'));
 assert.equal(h.$('orgMasterRosterResult').hidden,true);
});

test('Отказы контроллера показывают только короткие подсказки, в том числе при передаче ошибки строкой',async()=>{
 const cases=[['OrganizerRights',/нет прав/iu],['NotOrganizer',/только организатор/iu],
  ['WrongFolder',/не в календаре/iu],['OrganizerUncertain',/проверьте её/iu],
  ['RosterInvalid',/проверьте адреса и роли/iu],['RosterNotifyAllRequired',/уведомить всех/iu],
  ['NoChange',/состав не изменился/iu]];
 let failure;
 const h=await harness({preview:()=>{throw failure;}});
 const message=h.$('orgMasterRosterMessage');
 for(const [code,text] of cases){
  failure=Object.assign(Error(token),{code});await h.click();
  assert.match(message.textContent,text);
  assert.doesNotMatch(message.textContent,new RegExp(token,'u'));
  assert.equal(h.$('orgMasterRosterResult').hidden,true);
 }
 failure=Error('Не удалось выполнить операцию EWS: RosterNotifyAllRequired');await h.click();
 assert.match(message.textContent,/уведомить всех/iu);
});

test('При смене режима незавершённый предпросмотр не возвращает результат',async()=>{
 let resolve;
 const h=await harness({preview:()=>new Promise(yes=>{resolve=yes;})});
 const pending=h.click();await h.click();assert.equal(h.calls.length,1);
 h.$('writeWarning').textContent=warning;await h.ui.list();
 resolve(view);await pending;
 assert.equal(h.$('orgMasterRosterResult').hidden,true);
 assert.match(h.$('orgMasterRosterMessage').textContent,/Thunderbird 163/u);
 assert.equal(h.button.disabled,true);
 await h.click();assert.equal(h.calls.filter(([name])=>name==='orgMasterRosterPreview').length,1);
});

test('Сохранены отдельные кнопки темы и места, экземпляра, отмены и восстановления',async()=>{
 const h=await harness();
 assert.match(h.$('orgAbout').textContent,/Мастер серии.*Тема серии/su);
 assert.equal(h.$('orgMasterEdit').hidden,false);
 for(const control of ['orgMasterPreviewBtn','orgMasterClearLocationBtn','orgMasterConfirmBtn','orgChange','orgCancel']){
  assert.equal(typeof h.$(control).onclick,'function',control);
 }
 for(const control of ['occPreview','occCancelPreview'])assert.equal(h.$(control).disabled,false);
 h.$('orgMasterSubject').value='Новая тема';h.$('orgMasterAudience').value='SendToNone';
 await h.$('orgMasterPreviewBtn').onclick();
 assert.deepEqual(h.calls,[['orgMasterPreview',key,id,stamp,{audience:'SendToNone',subject:'Новая тема'}]]);
 assert.equal(h.$('orgMasterConfirmBtn').hidden,false);
 // Без диалога meetings.js смена строки не должна молча сбросить правки мастера.
 h.$('orgEvent').value='single';await h.$('orgEvent').onchange();
 assert.equal(h.$('orgEvent').value,occurrence);assert.equal(h.panel.hidden,false);
 assert.equal(h.$('orgMasterConfirmBtn').hidden,true);
 assert.equal(h.$('orgMasterSubject').value,'Новая тема');assert.equal(h.$('orgMasterAudience').value,'SendToNone');
 assert.equal(h.calls.length,1);
 for(const field of ['orgMasterSubject','orgMasterAudience']){h.$(field).value='';h.$(field).fire('input');}
 h.$('orgEvent').value='single';await h.$('orgEvent').onchange();await h.$('orgLoad').onclick();
 assert.deepEqual(h.calls.slice(1),[['orgInspect',key,'single']]);
 assert.equal(h.panel.hidden,true);assert.equal(h.$('orgCancelBox').hidden,false);
 const recovery=walk(h.$('orgPending')).find(n=>n.tag==='button');
 assert.match(recovery.textContent,/без повторной отправки/u);
 await recovery.onclick();assert.deepEqual(h.calls.find(([method])=>method==='orgRecover'),['orgRecover',key,'pending-id']);
});
