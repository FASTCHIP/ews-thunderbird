'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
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
 confirm=()=>({verified:true})}={}){
 const root=el('main'),calls=[];
 for(const name of controls)root.append(el('button',name));
 for(const name of ['owner','status','writeWarning','orgEvent','orgPending','orgAbout','orgDetail','orgWarning',
  'orgRoster','orgEdit','orgCancelBox','occBox','orgMasterEdit','orgMasterSubject','orgMasterLocation',
  'orgMasterAudience','orgMasterMessage','orgMasterConfirmMessage'])root.append(el('div',name));
 const $=name=>walk(root).find(n=>n.id===name)??null;
 $('owner').value=key;$('writeWarning').textContent=writeWarning;
 const methods={orgInspect:()=>card,orgMasterRosterPreview:preview,orgMasterConfirm:confirm,
  orgMasterPreview:()=>({token,old:card,values:{...card,subject:'Новая тема'},audience:'SendToNone'}),
  orgList:()=>({items:[{id,title:card.subject,start:'2030-07-01T09:00:00Z'}],pending:[]}),occPending:()=>[]};
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const ctx=vm.createContext({$,api,document:{createElement:tag=>el(tag)},work:fn=>fn(),tell:()=>{},
  RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 vm.runInContext(source,ctx,{filename:'xpi/organizer-ui.js'});
 const ui=ctx.OrganizerUI;ui.bind();await ui.list();$('orgEvent').value=id;await $('orgLoad').onclick();
 const panel=$('orgMasterRoster'),editor=walk(panel).find(n=>n.tag==='textarea');
 editor.value=after.required.join('\n');calls.length=0;
 const click=name=>$(name).onclick();
 return {$,ui,calls,panel,editor,notify:$('orgMasterRosterNotifyAll'),preview:()=>click(previewId),
  confirm:()=>click(confirmId),confirms:()=>calls.filter(([name])=>name==='orgMasterConfirm')};
}
function cleared(h){
 assert.equal(h.$(confirmId).disabled,true);
 assert.equal(h.$(confirmId).hidden,true);
 assert.equal(h.$('orgMasterRosterResult').hidden,true);
 assert.equal(h.$('orgMasterRosterAudience'),null);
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
 const pending=h.confirm();
 for(const name of [confirmId,previewId])assert.equal(h.$(name).disabled,true,name);
 assert.equal(walk(h.panel).find(n=>n.tag==='fieldset').disabled,true);
 await h.confirm();await h.preview();
 assert.deepEqual(h.confirms(),[['orgMasterConfirm',token]]);assert.equal(h.calls.length,2);
 resolve({verified:true});await pending;cleared(h);
 assert.equal(h.$(previewId).disabled,false);
 assert.match(h.$(messageId).textContent,/подтверждено чтением Exchange/u);
 await h.confirm();assert.equal(h.confirms().length,1);
});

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
