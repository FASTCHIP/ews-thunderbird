'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const organizer='xpi/organizer-ui.js',planner='xpi/planner-ui.js';
const source=readFileSync(organizer,'utf8');
const note=readFileSync('xpi/meetings.js','utf8').match(/^function externalNote\(v\)\{[\s\S]{1,1500}?^\}(?=\nconst occurrenceUncertainText=)/m);
assert.ok(note,'Не найдена функция externalNote');
const unknown='Внешние адреса: статус неизвестен (список доменов организации не задан).';
function withoutRefusalReset(){
 const line='   if(card.needsFreshSlot)PlannerUI.invalidate?.();\n';
 assert.equal(source.split(line).length,2,'Однозначное место мутации сброса');
 return source.replace(line,'');
}
const script=process.env.MUTATE_ROSTER_REFUSAL_SLOT==='1'?withoutRefusalReset():source;
const plannerSource=readFileSync(planner,'utf8');
const owner='owner@example.invalid',old='old@example.invalid',added='new@example.invalid';
const day='2030-07-01',start=`${day}T09:00`,end=`${day}T10:00`;
const card={kind:'seriesReadOnly',id:'master',stamp:'version',canChange:true,subject:'Тема',location:'Зал',
 owner,startLocal:start,endLocal:end,startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'none',start:day}},
 exceptions:{modified:0,deleted:0},roster:{required:[old],optional:[],resources:[],addresses:[old]}};
const token=n=>`00000000-0000-4000-8000-00000000000${n}`;
const walk=node=>[node,...node.children.flatMap(walk)];
const code=name=>Object.assign(Error(token(1)),{code:name});
const uncertain='Изменение состава серии не подтверждено. Проверьте состояние серии без повторной отправки.';
const readOnly='В Thunderbird 163 запись в Exchange отключена. Подтверждение состава недоступно.';
const recheck=/проверьте занятость заново/iu;

async function setup(firstReply,firstPost=false){
 const calls=[],posts=[],document={activeElement:null};
 function el(tag,id=''){
  const listeners=new Map(),attrs=new Map();let text='';
  return {tag,id,children:[],dataset:{},value:'',checked:false,hidden:false,disabled:false,classList:{toggle(){}},
   append(...nodes){this.children.push(...nodes);},
   replaceChildren(...nodes){if(this.children.some(n=>walk(n).includes(document.activeElement)))document.activeElement=null;
    this.children=nodes;text='';},
   get textContent(){return text+this.children.map(n=>n.textContent).join('');},
   set textContent(value){this.replaceChildren();text=String(value);},
   setAttribute(name,value){attrs.set(name,String(value));},getAttribute:name=>attrs.get(name)??null,
   removeAttribute:name=>attrs.delete(name),addEventListener(name,fn){listeners.set(name,fn);},
   querySelectorAll(selector){
    const match={'button[data-index]':n=>n.tag==='button'&&'index' in n.dataset,'[data-slot]':n=>'slot' in n.dataset}[selector];
    assert.ok(match,selector);return this.children.flatMap(walk).filter(match);
   },
   contains(node){return walk(this).includes(node);},get isConnected(){return walk(root).includes(this);},
   scrollIntoView(){},focus(){
    if(this.disabled||!this.isConnected||walk(root).some(n=>n.hidden&&n.contains(this)))return;
    if(tag==='button'||this.getAttribute('tabindex')==='-1'){document.activeElement=this;this.focusedText=this.textContent;}
   },
   fire(name){return (listeners.get(name)||this['on'+name])?.();},
   click(){assert.equal(this.disabled||this.hidden,false,id||this.textContent);this.focus();return this.fire('click');}
  };
 }
 const root=el('main');document.body=root;document.createElement=el;
 const add=(parent,ids,tag='div')=>parent.append(...ids.split(' ').map(id=>el(tag,id)));
 add(root,'owner status writeWarning orgEvent orgAbout orgDetail orgWarning addressPickersHome plannerHome required optional resources start end');
 add(root,'orgLoad','button');
 const $=id=>walk(root).find(n=>n.id===id)??null;
 add($('plannerHome'),'plannerPanel');add($('addressPickersHome'),'addressPickers');
 add($('plannerPanel'),'planDate planFrom planUntil planDuration includeOptional planLegend timeline planChoices planMessage planSelection planTimeGate');
 add($('plannerPanel'),'planCheck planManualTime','button');
 add($('addressPickers'),'roomHits roomGroup roomMessage directoryQuery directoryHits directoryMessage directoryPanel roomsPanel directoryFind directorySourceContacts directorySourceGal roomLoad roomFind');
 for(const id of ['plannerHome','addressPickersHome'])$(id).append=function(...nodes){
  this.children=this.children.filter(child=>!nodes.includes(child));this.children.push(...nodes);
 };
 Object.assign($('owner'),{value:owner});$('orgEvent').value=card.id;
 let previews=0,confirms=0;
 const methods={
  orgInspect:()=>card,
  availability:(_key,p)=>({start:p.start,count:4,rows:[{email:owner,role:'Organizer',slots:'0000'}],
   choices:[{index:0,start:p.start,end:p.end,optionalConflicts:[]}]}),
  orgMasterRosterPreview:(_key,_id,_stamp,{notifyAll})=>({token:token(++previews),audience:{
   mode:notifyAll?'SendToAllAndSaveCopy':'SendToChangedAndSaveCopy',added:[added],removed:[],updates:[],silent:[],moved:[]}}),
  orgMasterConfirm:t=>{
   if(++confirms===1){if(firstPost)posts.push(['UpdateItem',t]);return firstReply();}
   posts.push(['UpdateItem',t]);return {verified:true,duplicate:false};
  },
  orgSubmit:()=>assert.fail('Панель не должна вызывать orgSubmit напрямую')
 };
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const formatLocal=d=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
 const ctx=vm.createContext({$,api,document,formatLocal,addresses:value=>value.split(',').filter(Boolean),
  RosterUI:{clear(){}},tell:text=>{$('status').textContent=text;},work:fn=>fn()});
 vm.runInContext('let knownDomains=null;\n'+note[0],ctx,{filename:'xpi/meetings.js'});
 vm.runInContext(plannerSource,ctx,{filename:planner});vm.runInContext(script,ctx,{filename:organizer});
 ctx.PlannerUI.bind();ctx.OrganizerUI.bind();await $('orgLoad').click();
 const control=name=>$('orgMasterRoster'+name);
 const editor=walk(control('')).find(n=>n.tag==='textarea');editor.value=`${old}\n${added}`;await editor.fire('input');
 for(const [id,value] of Object.entries({start,end,required:`${old},${added}`,planDate:day,planFrom:'09:00',planUntil:'10:00',planDuration:'60'}))$(id).value=value;
 const check=()=>$('planCheck').click();
 async function pick(){const choice=$('planChoices').children[0];assert.ok(choice);await choice.click();
  assert.ok(ctx.PlannerUI.guard());assert.equal($('planSelection').hidden,false);}
 await check();await pick();
 const preview=()=>control('PreviewBtn').click(),confirm=()=>control('ConfirmBtn').click();
 await preview();
 return {$,control,editor,calls,posts,document,check,pick,preview,confirm,ui:ctx.PlannerUI};
}

const cases=[
 ['SlotChanged',()=>{throw code('SlotChanged');},uncertain,false],
 ['OrganizerUncertain',()=>{throw code('OrganizerUncertain');},'Есть неподтверждённая операция. Сначала проверьте её без повторной отправки.',true],
 ['BETA_READONLY',()=>{throw code('BETA_READONLY');},readOnly,false],
 ['непроверенный повтор',()=>({duplicate:true,verified:false}),'Повторное изменение состава серии не выполнялось. '+uncertain,false],
 ['неопределённый ответ',()=>({verified:true,uncertain:true}),uncertain,true]
];
async function blocked(h){
 const from=h.calls.length;
 await h.preview();await h.control('ConfirmBtn').fire('click');
 assert.deepEqual(h.calls.slice(from),[]);
 assert.match(h.control('Message').textContent,recheck);
 assert.equal(h.control('Result').hidden,true);
}
for(const [name,reply,text,posted] of cases)test(`Отказ состава (${name}) отзывает выбор времени и токен`,async()=>{
 const h=await setup(reply,posted),message=h.control('Message'),button=h.control('ConfirmBtn');
 const pending=h.confirm();
 assert.notEqual(h.document.activeElement,message,'Фокус предпросмотра не должен маскировать фокус отказа');
 await button.fire('click');await pending;
 assert.equal(h.document.activeElement,message);
 assert.equal(message.getAttribute('role'),'status');assert.equal(message.getAttribute('tabindex'),'-1');
 assert.equal(message.textContent,text);assert.equal(message.focusedText,text);
 assert.equal(h.ui.guard(),null,'Подтверждённый слот должен быть сброшен при отказе');
 assert.equal(h.ui.stale(),true);assert.equal(h.ui.manual(),false);
 assert.equal(h.$('planSelection').hidden,true);assert.deepEqual(h.$('planChoices').children,[]);
 assert.match(h.$('planMessage').textContent,recheck);
 assert.equal(button.hidden,true);assert.equal(button.disabled,true);
 assert.equal(h.control('Result').hidden,true);assert.ok(!h.document.body.textContent.includes(token(1)));
 assert.ok(!h.control('').textContent.includes(unknown));
 await button.fire('click');
 assert.deepEqual(h.calls.map(([name])=>name),['orgInspect','availability','orgMasterRosterPreview','orgMasterConfirm']);
 assert.deepEqual(h.calls.at(-1),['orgMasterConfirm',token(1)]);
 assert.deepEqual(h.posts,posted?[['UpdateItem',token(1)]]:[]);
 if(name==='BETA_READONLY'){
  await h.control('PreviewBtn').fire('click');await button.fire('click');
  assert.equal(h.calls.length,4);assert.equal(h.control('PreviewBtn').disabled,true);
  assert.equal(message.textContent,readOnly);return;
 }
 await blocked(h);
 if(name!=='SlotChanged')return; // При неопределённом результате пользователь сначала сверяет состояние серии.
 await h.$('planManualTime').click();await blocked(h);
 const from=h.calls.length;
 await h.check();await blocked(h);await h.pick();await h.preview();await h.confirm();
 assert.deepEqual(h.calls.slice(from).map(([name])=>name),['availability','orgMasterRosterPreview','orgMasterConfirm','orgInspect']);
 assert.deepEqual(h.calls[from+2],['orgMasterConfirm',token(2)]);
 assert.deepEqual(h.posts,[['UpdateItem',token(2)]]);
 assert.match(h.control('Message').textContent,/подтверждено чтением Exchange/iu);
});

for(const edit of ['адреса','notifyAll'])test(`После отказа правка «${edit}» требует заново проверить и выбрать время`,async()=>{
 const h=await setup(()=>{throw code('SlotChanged');});await h.confirm();
 await h.check();await h.pick();await h.preview();
 const audience=h.control('Audience');
 assert.equal(h.control('').textContent.split(unknown).length,2,'Одна строка о внешних адресах');
 const line=audience.children.at(-1);
 assert.equal(line.tag,'p');assert.equal(line.textContent,unknown);
 assert.ok(line.isConnected&&!walk(h.document.body).some(n=>n.hidden&&n.contains(line)));
 if(edit==='адреса'){h.editor.value=added;await h.editor.fire('input');}
 else{const notify=h.control('NotifyAll');notify.checked=true;await notify.fire('change');}
 assert.equal(line.isConnected,false);
 assert.ok(!h.control('').textContent.includes(unknown));
 assert.equal(h.ui.guard(),null);await blocked(h);
 const from=h.calls.length;
 await h.check();await h.pick();await h.preview();await h.confirm();
 assert.deepEqual(h.calls.slice(from).map(([name])=>name),['availability','orgMasterRosterPreview','orgMasterConfirm','orgInspect']);
 assert.deepEqual(h.calls[from+1][4],{members:{required:edit==='адреса'?[added]:[old,added],optional:[],resources:[]},notifyAll:edit==='notifyAll'});
 assert.deepEqual(h.posts,[['UpdateItem',token(3)]]);
});
