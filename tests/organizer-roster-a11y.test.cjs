'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
const note=readFileSync('xpi/meetings.js','utf8').match(/^function externalNote\(v\)\{[\s\S]{1,1500}?^\}(?=\nconst occurrenceUncertainText=)/m);
assert.ok(note,'Не найдена функция externalNote');
const unknown='Внешние адреса: статус неизвестен (список доменов организации не задан).';
const key='box',id='master',token='roster-preview';
const before='old@example.invalid',after='new@example.invalid';
const roles=['Обязательные участники','Необязательные участники','Ресурсы'];
const lists=['Приглашённые','Обновлённые / изменённые','Отменённые','Без уведомления','Перемещения между ролями'];
const checkboxName='Уведомить всех участников',previewName='Предпросмотр состава всей серии';
const card={kind:'seriesReadOnly',id,stamp:'before',canChange:true,subject:'Тема',location:'Зал',
 owner:'owner@example.invalid',startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'count',start:'2030-07-01',count:3}},
 exceptions:{modified:0,deleted:0},roster:{required:[before],optional:[],resources:[],addresses:[before]}};
const refreshed={...card,stamp:'after',roster:{...card.roster,required:[after],addresses:[after]}};
const view={token,audience:{mode:'SendToChangedAndSaveCopy',added:[after],removed:[before],updates:[],silent:[],moved:[]}};
const walk=node=>[node,...node.children.flatMap(walk)];
function deferred(){
 let resolve;
 const promise=new Promise(yes=>{resolve=yes;});
 return {promise,resolve};
}

async function harness(script=source){
 const document={activeElement:null};
 const contains=(node,target)=>walk(node).includes(target);
 function el(tag,id=''){
  const attrs=new Map(),listeners=new Map();let text='',disabled=false,hidden=false;
  const blur=node=>{if(contains(node,document.activeElement))document.activeElement=null;};
  return {tag,id,children:[],dataset:{},value:'',checked:false,
   get type(){return this.getAttribute('type')??(tag==='button'?'submit':'text');},
   set type(value){this.setAttribute('type',value);},
   get disabled(){return disabled;},set disabled(value){disabled=!!value;if(disabled)blur(this);},
   get hidden(){return hidden;},set hidden(value){hidden=!!value;if(hidden)blur(this);},
   append(...nodes){this.children.push(...nodes);},
   replaceChildren(){for(const child of this.children)blur(child);this.children=[];text='';},
   get textContent(){return text+this.children.map(n=>n.textContent).join('');},
   set textContent(value){this.replaceChildren();text=String(value);},
   setAttribute(name,value){attrs.set(name,String(value));},getAttribute(name){return attrs.get(name)??null;},
   removeAttribute(name){attrs.delete(name);},addEventListener(name,fn){listeners.set(name,fn);},
   focus(){
    if(this.disabled||walk(root).some(n=>n.hidden&&contains(n,this))||!contains(root,this))return;
    if(['button','input','textarea'].includes(tag)||this.getAttribute('tabindex')==='-1')document.activeElement=this;
   },
   click(){if(!this.disabled&&!this.hidden){this.focus();return this.onclick?.();}}
  };
 }
 const root=el('main');document.createElement=el;
 for(const name of ['owner','status','writeWarning','orgEvent','orgAbout','orgDetail','orgWarning'])root.append(el('div',name));
 root.append(el('button','orgLoad'));
 const $=name=>walk(root).find(n=>n.id===name)??null;
 $('owner').value=key;$('orgEvent').value=id;
 const previewReply=deferred(),confirmReply=deferred(),reloadReply=deferred(),reloadStarted=deferred();
 let reads=0;
 const api={orgInspect:()=>{
  if(++reads===1)return card;
  reloadStarted.resolve();return reloadReply.promise;
 },orgMasterRosterPreview:()=>previewReply.promise,orgMasterConfirm:()=>confirmReply.promise};
 const ctx=vm.createContext({$,api,document,work:fn=>fn(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 vm.runInContext('let knownDomains=null;\n'+note[0],ctx,{filename:'xpi/meetings.js'});
 vm.runInContext(script,ctx,{filename:'xpi/organizer-ui.js'});
 ctx.OrganizerUI.bind();await $('orgLoad').click();
 const panel=$('orgMasterRoster'),nodes=()=>walk(panel);
 assert.ok(panel&&!panel.hidden);
 const editors=nodes().filter(n=>n.tag==='textarea');
 editors[0].value=after;
 return {$,panel,nodes,editors,document,previewReply,confirmReply,reloadReply,reloadStarted,
  preview:()=>$('orgMasterRosterPreviewBtn'),confirm:()=>$('orgMasterRosterConfirmBtn'),message:()=>$('orgMasterRosterMessage')};
}

// Узкий расчёт имени: ARIA, связанный или оборачивающий label, текст кнопки.
function nameOf(h,node){
 const refs=node.getAttribute('aria-labelledby')?.trim();
 if(refs){
  const name=refs.split(/\s+/u).map(id=>h.$(id)?.textContent??'').join(' ').trim();
  if(name)return name;
 }
 const aria=node.getAttribute('aria-label')?.trim();
 if(aria)return aria;
 if(['input','textarea'].includes(node.tag)){
  return h.nodes().filter(n=>n.tag==='label'&&(n.getAttribute('for')===null?
   walk(n).includes(node):!!node.id&&n.getAttribute('for')===node.id)).map(n=>n.textContent).join(' ').trim();
 }
 return node.tag==='button'?node.textContent.trim():'';
}

function checkRoleName(h,index){
 assert.equal(nameOf(h,h.editors[index]),roles[index],`Имя поля роли: ${roles[index]}`);
}
function checkCheckbox(h){
 const notify=h.$('orgMasterRosterNotifyAll');
 assert.equal(notify.type,'checkbox','Тип переключателя уведомлений');
 assert.equal(nameOf(h,notify),checkboxName,'Подпись переключателя уведомлений');
}
function checkStatus(h){
 const message=h.message();
 assert.ok(h.nodes().includes(message),'Статус находится в панели состава');
 assert.equal(message.getAttribute('role'),'status','Роль сообщения');
 assert.equal(message.getAttribute('tabindex'),'-1','Фокусируемость сообщения');
}
function checkPreviewButton(h){
 assert.equal(h.preview().type,'button','Тип кнопки предпросмотра');
 assert.equal(nameOf(h,h.preview()),previewName,'Имя кнопки предпросмотра');
}
async function finishPreview(h){
 const pending=h.preview().click();h.previewReply.resolve(view);await pending;
}
function checkListName(h,index){
 const ul=h.nodes().filter(n=>n.tag==='ul');
 assert.equal(ul.length,lists.length);
 assert.equal(nameOf(h,ul[index]),lists[index],`Имя списка: ${lists[index]}`);
}
function checkButtons(h,{preview,confirm}){
 for(const [button,blocked] of [[h.preview(),preview],[h.confirm(),confirm]]){
  assert.equal(button.disabled,blocked,`disabled: ${button.id}`);
  assert.equal(button.getAttribute('aria-disabled'),blocked?'true':null,`aria-disabled: ${button.id}`);
 }
}
function checkFocus(h){
 checkStatus(h);
 assert.ok(h.document.activeElement===h.message(),'Фокус должен перейти на сообщение в панели состава');
}

test('Поля ролей, переключатель уведомлений и кнопка предпросмотра имеют доступные имена',async()=>{
 const h=await harness();
 assert.equal(h.editors.length,roles.length);
 roles.forEach((_,index)=>checkRoleName(h,index));
 checkCheckbox(h);checkPreviewButton(h);checkStatus(h);
});

test('Списки предпросмотра имеют имена своих заголовков',async()=>{
 const h=await harness();await finishPreview(h);
 lists.forEach((_,index)=>checkListName(h,index));
 const audience=h.$('orgMasterRosterAudience');
 assert.equal(h.panel.textContent.split(unknown).length,2,'Одна строка о внешних адресах');
 const line=audience.children.at(-1);
 assert.equal(line.tag,'p');assert.equal(line.textContent,unknown);
 assert.ok(h.nodes().includes(line)&&!h.nodes().some(n=>n.hidden&&walk(n).includes(line)));
});

test('После предпросмотра фокус на статусе в панели состава',async()=>{
 const h=await harness();await finishPreview(h);
 assert.match(h.message().textContent,/Предпросмотр готов/u);
 checkFocus(h);
});

test('Назад отзывает сводку состава и возвращает фокус без сброса полей',async()=>{
 const h=await harness(),back=h.$('orgMasterRosterBackBtn'),result=h.$('orgMasterRosterResult');
 const notify=h.$('orgMasterRosterNotifyAll');notify.checked=true;
 assert.ok(back&&h.nodes().includes(back));
 assert.equal(back.tag,'button');assert.equal(back.type,'button');
 assert.equal(nameOf(h,back),'Назад, не изменять состав');
 assert.ok(h.nodes().indexOf(back)<h.nodes().indexOf(h.confirm()));
 const checkReady=ready=>{
  checkStatus(h);
  assert.equal(back.hidden,!ready);assert.equal(back.disabled,!ready);
  assert.equal(back.getAttribute('aria-disabled'),ready?null:'true');
  assert.equal(result.hidden,!ready);
  assert.equal(h.message().getAttribute('aria-describedby'),ready?result.id:null);
 };
 checkReady(false);
 const pending=h.preview().click();checkReady(false);
 h.previewReply.resolve(view);await pending;checkReady(true);checkFocus(h);
 back.click();checkReady(false);
 assert.equal(result.textContent,'');assert.equal(h.message().textContent,'');
 assert.ok(h.document.activeElement===h.preview());
 assert.equal(h.editors[0].value,after);assert.equal(notify.checked,true);
 assert.equal(h.confirm().hidden,true);checkButtons(h,{preview:false,confirm:true});
});

test('На время предпросмотра, подтверждения и перечитывания кнопки заблокированы',async()=>{
 const h=await harness();
 checkButtons(h,{preview:false,confirm:true});
 const preview=h.preview().click();checkButtons(h,{preview:true,confirm:true});
 h.previewReply.resolve(view);await preview;
 checkButtons(h,{preview:false,confirm:false});
 const confirm=h.confirm().click();checkButtons(h,{preview:true,confirm:true});
 h.confirmReply.resolve({verified:true});await h.reloadStarted.promise;
 checkButtons(h,{preview:true,confirm:true});
 h.reloadReply.resolve(refreshed);await confirm;
 checkButtons(h,{preview:false,confirm:true});
 assert.equal(h.confirm().hidden,true);
});

test('Подтверждение и перерисовка переводят фокус на новый статус',async()=>{
 const h=await harness();await finishPreview(h);
 const previous=h.message(),confirm=h.confirm().click();
 h.confirmReply.resolve({verified:true});await h.reloadStarted.promise;
 h.reloadReply.resolve(refreshed);await confirm;
 assert.equal(h.$('orgMasterRoster'),h.panel);
 assert.ok(h.message()!==previous&&!h.nodes().includes(previous),'Перерисовка заменяет старое сообщение');
 assert.match(h.message().textContent,/Карточка обновлена/u);
 checkFocus(h);
});

// Каждый отрицательный контроль выполняет изменённую копию исходника только в памяти.
function mutate(from,to){
 assert.equal(source.split(from).length,2,`Однозначное место мутации: ${from}`);
 return source.replace(from,to);
}
async function kills(from,to,check,message){
 await assert.rejects(async()=>check(await harness(mutate(from,to))),{code:'ERR_ASSERTION',message});
}
for(const [index,title] of roles.entries())test(`Мутация: снятие подписи поля «${title}»`,async()=>{
 await kills(`'${title}']`,`'']`,h=>checkRoleName(h,index),/^Имя поля роли:/u);
});
for(const [index,title] of lists.entries())test(`Мутация: снятие имени списка «${title}»`,async()=>{
 const attr="ul.setAttribute('aria-label',title);";
 await kills(attr,`if(title!==${JSON.stringify(title)})${attr}`,async h=>{
  await finishPreview(h);checkListName(h,index);
 },/^Имя списка:/u);
});
for(const [title,from,to,check,message] of [
 ['связь с подписью уведомлений','notifyLabel.append(notify);fields.append(notifyLabel);',
  'fields.append(notifyLabel,notify);',checkCheckbox,/^Подпись переключателя уведомлений/u],
 ['тип переключателя',"notify.type='checkbox';",'',checkCheckbox,/^Тип переключателя уведомлений/u],
 ['тип кнопки предпросмотра',"button.type='button';button.id='orgMasterRosterPreviewBtn'", "button.id='orgMasterRosterPreviewBtn'",checkPreviewButton,/^Тип кнопки предпросмотра/u],
 ['имя кнопки предпросмотра',`elem('button','${previewName}')`,"elem('button')",checkPreviewButton,/^Имя кнопки предпросмотра/u],
 ['роль статуса',"message.setAttribute('role','status');",'',checkStatus,/^Роль сообщения/u],
 ['tabindex статуса',"message.setAttribute('tabindex','-1');",'',checkStatus,/^Фокусируемость сообщения/u],
 ['disabled кнопок','button.disabled=blocked;','void 0;',h=>{
  h.preview().click();checkButtons(h,{preview:true,confirm:true});
 },/^disabled: orgMasterRosterPreviewBtn/u],
 ['aria-disabled кнопок',"if(blocked)button.setAttribute?.('aria-disabled','true');",'if(blocked)void 0;',h=>{
  h.preview().click();checkButtons(h,{preview:true,confirm:true});
 },/^aria-disabled: orgMasterRosterPreviewBtn/u]
])test(`Мутация: снятие «${title}»`,()=>kills(from,to,check,message));

test('Мутация: удаление перевода фокуса после перерисовки',()=>kills('target.message.focus?.();','',async h=>{
 await finishPreview(h);
 const confirm=h.confirm().click();h.confirmReply.resolve({verified:true});await h.reloadStarted.promise;
 h.reloadReply.resolve(refreshed);await confirm;checkFocus(h);
},/^Фокус должен перейти/u));
