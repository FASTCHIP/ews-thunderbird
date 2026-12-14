'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
const note=readFileSync('xpi/meetings.js','utf8').match(/^function externalNote\(v\)\{[^]{1,1500}?^\}(?=\nconst occurrenceUncertainText=)/m);
assert.ok(note,'Не найдена функция externalNote');
const key='box',id='master-1',stamp='master-stamp',token='private-preview-token';
const [added,removed,updated,room]=['added','removed','updated','room'].map(name=>`${name}@example.invalid`);
const before={required:[removed,updated],optional:[],resources:[room]};
const after={required:[added,updated],optional:[],resources:[room]};
const warning='В Thunderbird 163 запись в Exchange отключена.';
const card={kind:'seriesReadOnly',id,stamp,canChange:true,subject:'Тема серии',location:'Зал',
 owner:'owner@example.invalid',startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'count',start:'2030-07-01',count:3}},
 exceptions:{modified:0,deleted:0},roster:{...before,addresses:[removed,updated,room]}};
function view(notifyAll){
 const updates=notifyAll?[updated,room]:[],silent=notifyAll?[]:[updated,room];
 return {token,kind:'masterRosterChange',id,stamp,before,after,resources:[room],recipients:[added,removed,...updates],
  audience:{mode:notifyAll?'SendToAllAndSaveCopy':'SendToChangedAndSaveCopy',added:[added],removed:[removed],updates,silent,moved:[]}};
}
function el(tag,id=''){
 const attrs=new Map(),listeners=new Map();let text='';
 return {tag,id,children:[],dataset:{},disabled:false,hidden:false,value:'',checked:false,
  append(node){this.children.push(node);},replaceChildren(){this.children=[];text='';},
  get textContent(){return text+this.children.map(n=>n.textContent).join('');},
  set textContent(value){text=String(value);this.children=[];},
  get selectedOptions(){return this.children.filter(n=>n.value===this.value).slice(0,1);},
  setAttribute(name,value){attrs.set(name,String(value));},getAttribute(name){return attrs.get(name)??null;},
  removeAttribute(name){attrs.delete(name);},addEventListener(name,fn){listeners.set(name,fn);},
  fire(name){listeners.get(name)?.();return this['on'+name]?.();}};
}
const walk=node=>[node,...node.children.flatMap(walk)];
const controls=['orgLoad','orgChange','orgCancel','occPreview','occCancelPreview','orgMasterPreviewBtn',
 'orgMasterClearLocationBtn','orgMasterConfirmBtn'];
const confirmId='orgMasterRosterConfirmBtn',previewId='orgMasterRosterPreviewBtn',messageId='orgMasterRosterMessage';
const deny=(code,message=token)=>Object.assign(Error(message),{code});
async function harness({writeWarning='',preview=(_key,_id,_stamp,draft)=>view(draft.notifyAll),
 confirm=()=>({verified:true}),rowId=id,pending=()=>[],recover=()=>({verified:true})}={}){
 const root=el('main'),calls=[],prompts=[];
 const document={activeElement:null,createElement:tag=>Object.assign(el(tag),{
  focus(){document.activeElement=this;}})};
 for(const name of controls)root.append(el('button',name));
 for(const name of ['owner','status','writeWarning','orgEvent','orgPending','orgAbout','orgDetail','orgWarning',
  'orgRoster','orgEdit','orgCancelBox','occBox','orgMasterEdit','orgMasterSubject','orgMasterLocation',
  'orgMasterAudience','orgMasterMessage','orgMasterConfirmMessage'])root.append(el('div',name));
 const $=name=>walk(root).find(n=>n.id===name)??null;
 $('owner').value=key;$('writeWarning').textContent=writeWarning;
 const methods={orgInspect:()=>card,orgMasterRosterPreview:preview,orgMasterConfirm:confirm,
  orgMasterPreview:()=>({token,old:card,values:{...card,subject:'Новая тема'},audience:'SendToNone'}),
  orgList:()=>({items:[{id:rowId,title:card.subject,start:'2030-07-01T09:00:00Z',
   type:rowId===id?undefined:'Occurrence'}],pending:pending()}),occPending:()=>[],orgRecover:recover};
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const ctx=vm.createContext({$,api,document,work:fn=>fn(),tell:text=>{$('status').textContent=text;},
  bound:key,epoch:1,warnSwitch:(request,text)=>prompts.push({request,text}),
  localInstant:d=>d.toLocaleString(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 ctx.knownDomains=new Set(['internal.invalid']);
 vm.runInContext(note[0],ctx,{filename:'xpi/meetings.js'});
 vm.runInContext(source,ctx,{filename:'xpi/organizer-ui.js'});
 const ui=ctx.OrganizerUI;ui.bind();await ui.list();$('orgEvent').value=rowId;await $('orgLoad').onclick();
 const panel=$('orgMasterRoster'),editor=walk(panel).find(n=>n.tag==='textarea');
 editor.value=after.required.join('\n');calls.length=0;
 const click=name=>$(name).onclick();
 return {$,ui,calls,panel,editor,document,prompts,notify:$('orgMasterRosterNotifyAll'),preview:()=>click(previewId),
  confirm:()=>click(confirmId),confirms:()=>calls.filter(([name])=>name==='orgMasterConfirm')};
}
const backId='orgMasterRosterBackBtn';
function saveBack(h){
 const button=h.$(backId);
 assert.ok(button,backId);assert.equal(button.hidden,false);assert.equal(button.disabled,false);
 assert.equal(typeof button.onclick,'function');return button.onclick.bind(button);
}
function cleared(h){
 const back=h.$(backId);assert.ok(!back||back.hidden&&back.disabled,backId);
 assert.equal(h.$(confirmId).disabled,true);
 assert.equal(h.$(confirmId).hidden,true);
 assert.equal(h.$('orgMasterRosterResult').hidden,true);
 assert.equal(h.$('orgMasterRosterAudience'),null);
 assert.doesNotMatch(h.panel.textContent,/Внешние адреса/u);
 assert.equal(h.$('orgMasterRosterConfirmText'),null);
}

test('Предпросмотр → явное подтверждение только токеном → очистка без повторного запроса',async()=>{
 let resolve;
 const reply=new Promise(yes=>{resolve=yes;});
 const h=await harness({confirm:()=>reply});
 cleared(h);await h.confirm();assert.deepEqual(h.calls,[]);
 await h.preview();
 assert.deepEqual(h.calls,[['orgMasterRosterPreview',key,id,stamp,{members:after,notifyAll:false}]]);
 assert.equal(h.$(confirmId).textContent,'Подтвердить изменение состава серии');
 assert.equal(h.$(confirmId).disabled,false);assert.equal(h.$(confirmId).hidden,false);
 assert.match(h.$('orgMasterRosterConfirmText').textContent,/Подтвердите изменение состава всей серии/u);
 assert.ok(!h.panel.textContent.includes(token));
 const back=saveBack(h),pending=h.confirm();
 for(const name of [confirmId,previewId])assert.equal(h.$(name).disabled,true,name);
 assert.equal(walk(h.panel).find(n=>n.tag==='fieldset').disabled,true);
 const progress=h.$(messageId).textContent;
 await back();await h.confirm();await h.preview();
 assert.equal(h.$(messageId).textContent,progress);
 assert.deepEqual(h.confirms(),[['orgMasterConfirm',token]]);assert.equal(h.calls.length,2);
 resolve({verified:true});await pending;cleared(h);
 assert.equal(h.$(previewId).disabled,false);
 assert.match(h.$(messageId).textContent,/подтверждено чтением Exchange/u);
 await h.confirm();assert.equal(h.confirms().length,1);
 assert.deepEqual(h.calls,[['orgMasterRosterPreview',key,id,stamp,{members:after,notifyAll:false}],
  ['orgMasterConfirm',token],['orgInspect',key,id]]);
 assert.match(h.$(messageId).textContent,/Карточка обновлена/u);
 assert.equal(h.document.activeElement,h.$(messageId));
 assert.ok(!walk(h.panel).includes(h.editor));
});

test('Назад относится только к своему предпросмотру даже при совпадении токена',async()=>{
 const h=await harness();h.notify.checked=true;h.notify.fire('change');
 await h.preview();const stale=saveBack(h);
 await h.preview();const summary=h.$('orgMasterRosterAudience'),text=h.panel.textContent;
 assert.match(summary.textContent,/все затронутые адресаты/u);
 h.$(confirmId).focus();await stale();
 assert.equal(h.document.activeElement,h.$(confirmId));assert.equal(h.panel.textContent,text);
 assert.equal(h.$('orgMasterRosterAudience'),summary);assert.equal(h.$('orgMasterRosterResult').hidden,false);
 const back=saveBack(h),subject=h.$('orgMasterSubject');subject.value='Новая тема';subject.fire('input');
 assert.equal(h.$(confirmId).disabled,false);await back();cleared(h);await h.confirm();
 assert.equal(h.$('orgMasterSubject').value,'Новая тема');assert.equal(h.$('orgMasterRosterNotifyAll').checked,true);
 assert.deepEqual(walk(h.panel).filter(n=>n.tag==='textarea').map(n=>n.value),[after.required.join('\n'),'',room]);
 const request=['orgMasterRosterPreview',key,id,stamp,{members:after,notifyAll:true}];
 assert.deepEqual(h.calls,[request,request]);
});

for(const incomplete of [false,true]){
 test(`Устаревшая кнопка Назад сохраняет отказ: ${incomplete?'неполный ответ':'ошибка предпросмотра'}`,async()=>{
  let first=true;
  const h=await harness({preview:()=>{
   if(first){first=false;return view(false);}
   if(incomplete)return {...view(false),token:''};
   throw deny('RosterInvalid');
  }});
  await h.preview();const stale=saveBack(h);await h.preview();cleared(h);
  const refusal=h.$(messageId).textContent;
  assert.match(refusal,incomplete?/полный предпросмотр/u:/проверьте адреса и роли/iu);
  h.$(messageId).focus();await stale();await h.confirm();cleared(h);
  assert.equal(h.$(messageId).textContent,refusal);assert.equal(h.document.activeElement,h.$(messageId));
  const request=['orgMasterRosterPreview',key,id,stamp,{members:after,notifyAll:false}];
  assert.deepEqual(h.calls,[request,request]);
 });
}

test('Блок уведомлений точно разделяет адресатов в обоих режимах',async()=>{
 const h=await harness();
 for(const notifyAll of [false,true]){
  h.notify.checked=notifyAll;h.notify.fire('change');await h.preview();
  const audience=h.$('orgMasterRosterAudience');
  assert.match(audience.textContent,/Кому уйдёт уведомление/u);
  assert.match(audience.textContent,notifyAll?/все затронутые адресаты, включая остающихся/u:/только добавленные и исключённые адресаты/u);
  assert.deepEqual(walk(audience).filter(n=>n.tag==='h4').map(n=>n.textContent),
   ['Приглашённые','Обновлённые / изменённые','Отменённые','Без уведомления']);
  assert.deepEqual(walk(audience).filter(n=>n.tag==='ul').map(n=>n.children.map(item=>item.textContent)),
   [[added],notifyAll?[updated,room]:['—'],[removed],notifyAll?['—']:[updated,room]]);
  const recipients=notifyAll?[added,removed,updated,room]:[added,removed];
  assert.deepEqual(audience.children.filter(n=>n.tag==='p').slice(1).map(n=>n.textContent),
   ['Внешние адреса (вне доменов организации): '+recipients.join(', ')]);
  assert.equal(audience.children.at(-1).tag,'p');
 }
 assert.deepEqual(h.confirms(),[]);
});

test('Непустой writeWarning блокирует подтверждение до и после предпросмотра',async()=>{
 const denied=await harness({writeWarning:warning});
 cleared(denied);await denied.preview();await denied.confirm();assert.deepEqual(denied.calls,[]);
 assert.match(denied.$(messageId).textContent,/Thunderbird 163/u);
 const h=await harness();await h.preview();
 h.$('writeWarning').textContent=warning;await h.ui.list();h.$('orgEvent').value=id;
 cleared(h);await h.confirm();assert.deepEqual(h.confirms(),[]);
 assert.match(h.$(messageId).textContent,/Thunderbird 163/u);
});

test('Адреса и notifyAll отзывают предпросмотр, включая ответ на начатый запрос',async()=>{
 let resolve;
 const reply=new Promise(yes=>{resolve=yes;});let first=true;
 const h=await harness({preview:(_key,_id,_stamp,draft)=>{if(first){first=false;return reply;}return view(draft.notifyAll);}});
 const pending=h.preview();h.editor.value=before.required.join('\n');h.editor.fire('input');
 await h.preview();assert.equal(h.calls.length,1);
 resolve(view(false));await pending;cleared(h);
 await h.preview();assert.equal(h.$(confirmId).disabled,false);
 h.editor.value=after.required.join('\n');h.editor.fire('input');cleared(h);await h.confirm();
 await h.preview();assert.equal(h.$(confirmId).disabled,false);
 h.notify.checked=true;h.notify.fire('change');cleared(h);await h.confirm();assert.deepEqual(h.confirms(),[]);
 await h.preview();assert.equal(h.calls.at(-1)[4].notifyAll,true);assert.equal(h.$(confirmId).disabled,false);
});

test('Отказы контроллера очищают подтверждение и не показывают исходную ошибку',async()=>{
 const cases=[[deny('OrganizerUncertain'),/проверьте её без повторной отправки/iu],
  [Error('Сервер уже изменил эту версию встречи. '+token),/серии устарели/iu],
  [deny('ErrorStaleObject'),/серии устарели/iu],[deny('NoChange'),/состав не изменился/iu],
  [deny('NotOrganizer'),/только организатор/iu],[deny('OrganizerRights'),/нет прав/iu],
  [deny('RosterInvalid'),/проверьте адреса и роли/iu],
  [Error('Не удалось выполнить операцию EWS: RosterNotifyAllRequired'),/уведомить всех/iu],
  [Error(token),/не подтверждено/iu]];
 for(const [failure,pattern] of cases){
  const h=await harness({confirm:()=>{throw failure;}});await h.preview();await h.confirm();
  cleared(h);assert.match(h.$(messageId).textContent,pattern);assert.ok(!h.panel.textContent.includes(token));
  await h.confirm();assert.deepEqual(h.confirms(),[['orgMasterConfirm',token]]);
 }
});

test('BETA_READONLY на предпросмотре или подтверждении оставляет понятный режим чтения',async()=>{
 const denied=await harness({preview:()=>{throw deny('BETA_READONLY');}});
 await denied.preview();cleared(denied);await denied.confirm();assert.deepEqual(denied.confirms(),[]);
 assert.match(denied.$(messageId).textContent,/Thunderbird 163.*Подтверждение.*недоступно/u);
 const h=await harness({confirm:()=>{throw Error(warning+' '+token);}});
 await h.preview();await h.confirm();cleared(h);
 assert.match(h.$(messageId).textContent,/Thunderbird 163.*Подтверждение.*недоступно/u);
 assert.ok(!h.panel.textContent.includes(token));assert.equal(h.$(previewId).disabled,true);
 await h.preview();await h.confirm();assert.equal(h.calls.length,2);
});

const rowId='occurrence-1';
const unrelated={id:'other-master',kind:'masterRosterChange',title:'Другая серия'};
const rosterPending={id,kind:'masterRosterChange',title:'Серия из журнала'};
const buttons=h=>walk(h.$('orgPending')).filter(n=>n.tag==='button');
async function checkRecovery(h){
 const matches=buttons(h).filter(b=>b.dataset.item===id);
 assert.equal(matches.length,1);
 const [button]=matches;
 assert.match(button.textContent,/Проверить без повторной отправки/iu);
 assert.equal(button.hidden,false);assert.equal(button.disabled,false);
 assert.ok(buttons(h).some(b=>b.dataset.item===unrelated.id));
 const start=h.calls.length;
 assert.equal(h.prompts.length,0);
 await button.onclick();
 assert.equal(h.calls.length,start);assert.equal(h.prompts.length,1);
 const {request,text}=h.prompts[0];
 assert.match(text,/отбросить несохранённые изменения серии/iu);
 assert.equal(h.editor.value,after.required.join('\n'));
 await request.navigate();
 assert.deepEqual(h.calls.slice(start),[['orgRecover',key,id],['orgList',key],['occPending',key],['orgInspect',key,rowId]]);
 assert.equal(h.$('orgEvent').value,rowId);
}

test('Проверка из журнала требует согласия на сброс правок и использует мастер, а не экземпляр',async()=>{
 let rows=[unrelated,rosterPending];
 const h=await harness({rowId,pending:()=>rows,recover:()=>{rows=[unrelated];return {verified:true};}});
 await checkRecovery(h);
});

for(const stage of ['preview','confirm']){
 const requests=[['orgMasterRosterPreview',key,id,stamp,{members:after,notifyAll:false}]];
 if(stage==='confirm')requests.push(['orgMasterConfirm',token]);
 async function reject(failure,rows){
  let pending=[];
  const h=await harness({rowId,pending:()=>pending,[stage]:()=>{pending=rows;throw failure;},
   recover:()=>{pending=[unrelated];return {verified:true};}});
  assert.equal(buttons(h).length,0);
  h.editor.fire('input');
  if(stage==='confirm')await h.preview();
  h.editor.focus();await h[stage]();cleared(h);
  return h;
 }
 for(const [form,error] of [['код',deny('OrganizerUncertain')],
  ['старое сообщение',Error('Результат операции пока не подтверждён. Повторной рассылки не будет.')],
  ['строка EWS',Error('Не удалось выполнить операцию EWS: OrganizerUncertain')],
  ['пустой журнал',deny('OrganizerUncertain')]]){
  test(`${stage}: OrganizerUncertain (${form}) — чтение журнала без повторной отправки`,async()=>{
   const empty=form==='пустой журнал';
   const h=await reject(error,empty?[]:[unrelated,rosterPending]);
   assert.deepEqual(h.calls,[...requests,['orgList',key],['occPending',key]]);
   assert.equal(h.$('orgEvent').selectedOptions[0]?.value,rowId);
   assert.equal(h.$('orgMasterRoster'),h.panel);
   assert.ok(walk(h.panel).includes(h.editor));assert.equal(h.editor.value,after.required.join('\n'));
   const message=h.$(messageId);
   assert.equal(h.document.activeElement,message);
   assert.match(message.textContent,/неподтвержд|не подтвержд|без повторной отправки/iu);
   assert.doesNotMatch(message.textContent+' '+h.$('status').textContent,/подтверждено чтением|успешно|private-preview-token/iu);
   if(empty){assert.equal(buttons(h).length,0);return;}
   assert.ok(h.$('orgPending').textContent.includes(rosterPending.title));
   await checkRecovery(h);
  });
 }
 test(`${stage}: Stale и BETA_READONLY не запрашивают журнал`,async()=>{
  for(const code of ['Stale','BETA_READONLY']){
   const h=await reject(deny(code),[rosterPending]);
   assert.deepEqual(h.calls,requests,code);assert.equal(buttons(h).length,0);
  }
 });
}

test('Ответ без токена не разрешает отправку; прежние кнопки сохраняются',async()=>{
 const h=await harness({preview:()=>({...view(false),token:''})});
 await h.preview();cleared(h);await h.confirm();assert.deepEqual(h.confirms(),[]);
 assert.match(h.$(messageId).textContent,/полный предпросмотр/u);
 for(const name of controls){
  assert.equal(h.$(name).disabled,name==='orgMasterConfirmBtn',name);
  if(!name.startsWith('occ'))assert.equal(typeof h.$(name).onclick,'function',name);
 }
 h.$('orgMasterSubject').value='Новая тема';h.$('orgMasterAudience').value='SendToNone';
 await h.$('orgMasterPreviewBtn').onclick();
 assert.deepEqual(h.calls.at(-1),['orgMasterPreview',key,id,stamp,{subject:'Новая тема',audience:'SendToNone'}]);
 assert.equal(h.$('orgMasterConfirmBtn').disabled,false);assert.deepEqual(h.confirms(),[]);
});
