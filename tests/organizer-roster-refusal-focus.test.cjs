'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
const note=readFileSync('xpi/meetings.js','utf8').match(/^function externalNote\(v\)\{[\s\S]{1,1500}?^\}(?=\nconst occurrenceUncertainText=)/m);
assert.ok(note,'Не найдена функция externalNote');
const unknown='Внешние адреса: статус неизвестен (список доменов организации не задан).';
function withoutRefusalFocus(){
 const line='   card.message.textContent=failed?masterRosterError(card,error,uncertain):duplicate+uncertain;';
 const from=line+'\n   card.message.focus?.();';
 assert.equal(source.split(from).length,2,'Однозначное место мутации фокуса');
 return source.replace(from,line);
}
const script=process.env.MUTATE_ROSTER_REFUSAL_FOCUS==='1'?withoutRefusalFocus():source;
const key='box',id='master',token='roster-preview';
const before='old@example.invalid',after='new@example.invalid';
const card={kind:'seriesReadOnly',id,stamp:'before',canChange:true,subject:'Тема',location:'Зал',
 owner:'owner@example.invalid',startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'none',start:'2030-07-01'}},
 exceptions:{modified:0,deleted:0},roster:{required:[before],optional:[],resources:[],addresses:[before]}};
const walk=node=>[node,...node.children.flatMap(walk)];

const occurrence='occurrence-A',other='box-B';
function rows(owner,confirmed=true){
 const a=owner===key,start='2030-07-01T09:00:00Z';
 return {items:[{id:'first-'+owner,start,title:'Другая встреча',type:'Single'},
  {id:a?occurrence:'event-B',start,title:a?card.subject:'Встреча Б',type:'Occurrence'}],
  pending:confirmed?[{kind:'masterRosterChange',id:a?id:'master-B',title:a?'Серия А':'Серия Б'}]:[]};
}
async function previewRoster(reply,refresh=rows){
 const document={activeElement:null},confirmCalls=[],calls=[];
 let focusedText,inspections=0;
 function el(tag,id=''){
  const attrs=new Map();let text='';
  return {tag,id,children:[],dataset:{},value:'',checked:false,hidden:false,disabled:false,
   get isConnected(){return walk(root).includes(this);},
   append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=[];text='';this.append(...nodes);},
   get textContent(){return text+this.children.map(n=>n.textContent).join('');},
   set textContent(value){this.replaceChildren();text=String(value);},
   setAttribute(name,value){attrs.set(name,String(value));},getAttribute(name){return attrs.get(name)??null;},
   removeAttribute(name){attrs.delete(name);},addEventListener(){},
   focus(){
    const nodes=walk(root);
    if(this.disabled||!nodes.includes(this)||nodes.some(n=>n.hidden&&walk(n).includes(this)))return;
    if(tag==='button'||this.getAttribute('tabindex')==='-1'){
     document.activeElement=this;focusedText=this.textContent;
    }
   },
   click(){if(!this.disabled&&!this.hidden){this.focus();return this.onclick?.();}}
  };
 }
 const root=el('main');document.createElement=el;
 for(const name of ['owner','status','writeWarning','orgPending','orgAbout','orgDetail','orgWarning'])root.append(el('div',name));
 const select=el('select','orgEvent');
 root.append(Object.assign(select,{selectedIndex:-1,
  append(...nodes){this.children.push(...nodes);if(this.selectedIndex<0&&this.children.length)this.selectedIndex=0;},
  replaceChildren(...nodes){this.children=[];this.selectedIndex=-1;this.append(...nodes);}
 }));
 Object.defineProperties(select,{
  options:{get(){return this.children;}},
  selectedOptions:{get(){const option=this.options[this.selectedIndex];return option?[option]:[];}},
  value:{get(){return this.selectedOptions[0]?.value??'';},set(value){this.selectedIndex=this.options.findIndex(o=>o.value===value);}}
 });
 root.append(el('button','orgLoad'));
 const $=name=>walk(root).find(n=>n.id===name)??null;
 $('owner').value=key;
 const api={orgInspect:async(owner,event)=>{inspections++;assert.equal(owner,key);assert.equal(event,occurrence);return card;},
  orgList:async owner=>{
   calls.push(['orgList',owner]);
   return owner===key&&confirmCalls.length?refresh(owner):rows(owner,owner===other);
  },
  occPending:async owner=>{
   calls.push(['occPending',owner]);
   return confirmCalls.length?[{kind:'occCancel',id:'series-'+owner,index:2,date:'2030-07-02',
    title:owner===key?'Экземпляр А':'Экземпляр Б'}]:[];
  },
  orgMasterRosterPreview:async()=>({token,audience:{mode:'SendToChangedAndSaveCopy',
   added:[after],removed:[before],updates:[],silent:[],moved:[]}}),
  orgMasterConfirm:async(...args)=>{calls.push(['orgMasterConfirm',...args]);confirmCalls.push(args);return reply();}};
 const ctx=vm.createContext({$,api,document,work:fn=>fn(),tell:text=>{$('status').textContent=text;},
  localInstant:date=>date.toISOString(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 vm.runInContext('let knownDomains=null;\n'+note[0],ctx,{filename:'xpi/meetings.js'});
 vm.runInContext(script,ctx,{filename:'xpi/organizer-ui.js'});
 const ui=ctx.OrganizerUI;
 ui.bind();await ui.list();select.value=occurrence;
 await $('orgLoad').click();
 const panel=$('orgMasterRoster');
 walk(panel).find(n=>n.tag==='textarea').value=after;
 await $('orgMasterRosterPreviewBtn').click();
 calls.length=0;
 return {$,panel,document,confirmCalls,calls,ui,select,inspections:()=>inspections,focusedText:()=>focusedText};
}

const uncertain='Изменение состава серии не подтверждено. Проверьте состояние серии без повторной отправки.';
for(const [name,reply,text] of [
 ['ошибка контроллера',()=>{throw Object.assign(Error('Внутренняя ошибка'),{code:'Stale'});},
  'Данные серии устарели. Откройте карточку заново.'],
 ['verified=false',()=>({verified:false}),uncertain],
 ['verified=false, uncertain=true',()=>({verified:false,uncertain:true}),uncertain]
])test(`Подтверждение состава: ${name} — фокус на статусе без повторной отправки`,async()=>{
 const h=await previewRoster(reply);
 const button=h.$('orgMasterRosterConfirmBtn'),message=h.$('orgMasterRosterMessage');
 assert.equal(button.hidden,false);
 assert.equal(button.disabled,false);
 const pending=button.click();
 assert.notEqual(h.document.activeElement,message,'Фокус предпросмотра не должен маскировать отсутствие нового фокуса');
 await button.onclick(token);
 await pending;
 assert.ok(walk(h.panel).includes(message));
 assert.equal(message.getAttribute('role'),'status');
 assert.equal(message.getAttribute('tabindex'),'-1');
 assert.equal(message.textContent,text);
 assert.ok(h.document.activeElement===message,'Фокус должен перейти на сообщение в панели состава');
 assert.equal(h.focusedText(),text,'Сообщение должно быть записано до перевода фокуса');
 assert.equal(button.hidden,true);
 assert.equal(button.disabled,true);
 await button.click();
 await button.onclick(token);
 assert.deepEqual(h.confirmCalls,[[token]],'Старый токен должен отправляться только один раз');
 assert.equal(h.inspections(),1,'Карточка не перечитывается при отказе');
});

const unverified=()=>({verified:false,uncertain:true});
test('При отказе исчезает строка о внешних адресах',async()=>{
 const h=await previewRoster(unverified),audience=h.$('orgMasterRosterAudience');
 assert.equal(h.panel.textContent.split(unknown).length,2,'Одна строка о внешних адресах');
 const line=audience.children.at(-1);
 assert.equal(line.tag,'p');assert.equal(line.textContent,unknown);
 assert.ok(line.isConnected&&!walk(h.panel).some(n=>n.hidden&&walk(n).includes(line)));
 await h.$('orgMasterRosterConfirmBtn').click();
 assert.equal(line.isConnected,false);
 assert.ok(!h.panel.textContent.includes(unknown));
});
const attempted=[['orgMasterConfirm',token],['orgList',key]];
async function replay(h,button){
 await button.onclick(token);
 assert.deepEqual(h.confirmCalls,[[token]],'Повторная отправка старого подтверждения запрещена');
 assert.equal(h.inspections(),1);
}

for(const fail of [false,true])test(`Состав серии: ${fail?'ошибка orgList':'обновление только ожидающих операций'} после неопределённого результата`,async()=>{
 const h=await previewRoster(unverified,fail?()=>{throw Error('Сбой чтения А');}:rows);
 const button=h.$('orgMasterRosterConfirmBtn'),message=h.$('orgMasterRosterMessage');
 const option=h.select.selectedOptions[0];
 assert.equal(option.value,occurrence);
 await assert.doesNotReject(async()=>{await button.click();});
 await replay(h,button);
 assert.deepEqual(h.calls,fail?attempted:[...attempted,['occPending',key]]);
 assert.equal(h.select.value,occurrence);
 assert.ok(h.select.selectedOptions[0]===option,'Строка экземпляра не должна пересоздаваться');
 assert.ok(message.isConnected&&h.$('orgMasterRosterMessage')===message);
 assert.equal(message.hidden,false);
 assert.equal(message.textContent,uncertain);
 assert.ok(h.document.activeElement===message);
 assert.equal(h.focusedText(),uncertain);
 assert.equal(h.$('status').textContent,'');
 const pending=h.$('orgPending');
 if(fail)assert.equal(pending.textContent,'');
 else{
  assert.match(pending.textContent,/Серия А/);
  assert.match(pending.textContent,/Экземпляр А/);
  assert.ok(walk(pending).some(n=>n.tag==='button'&&n.dataset.item===id));
 }
});

test('Состав серии: запоздалый orgList ящика А не меняет ящик Б',async()=>{
 let resolve;
 const delayed=new Promise(done=>{resolve=done;});
 const h=await previewRoster(unverified,()=>delayed);
 const button=h.$('orgMasterRosterConfirmBtn');
 const confirmation=button.click();
 // Не ждём бесконечно, если обновление вообще не запущено.
 await new Promise(done=>setImmediate(done));
 const beforeSwitch=h.calls.slice();
 await replay(h,button);
 h.$('owner').value=other;
 h.ui.reset();
 await h.ui.list();
 h.select.value='event-B';
 const option=h.select.selectedOptions[0],pending=h.$('orgPending'),text=pending.textContent;
 assert.equal(option.value,'event-B');
 assert.match(text,/Серия Б/);
 assert.match(text,/Экземпляр Б/);
 const focus=walk(pending).find(n=>n.tag==='button'&&n.dataset.item==='master-B');
 h.$('status').textContent='Выбран ящик Б';
 focus.focus();
 assert.ok(h.document.activeElement===focus);
 resolve(rows(key));
 await confirmation;
 await replay(h,button);
 assert.deepEqual(beforeSwitch,attempted);
 assert.deepEqual(h.calls,[...attempted,['orgList',other],['occPending',other]]);
 assert.equal(h.$('owner').value,other);
 assert.deepEqual(h.select.options.map(o=>o.value),['first-'+other,'event-B']);
 assert.ok(h.select.selectedOptions[0]===option);
 assert.equal(h.$('orgPending').textContent,text);
 assert.equal(h.$('status').textContent,'Выбран ящик Б');
 assert.ok(focus.isConnected&&h.document.activeElement===focus);
});
