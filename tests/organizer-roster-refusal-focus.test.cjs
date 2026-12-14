'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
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

async function previewRoster(reply){
 const document={activeElement:null},confirmCalls=[];
 let focusedText,inspections=0;
 function el(tag,id=''){
  const attrs=new Map();let text='';
  return {tag,id,children:[],dataset:{},value:'',checked:false,hidden:false,disabled:false,
   append(...nodes){this.children.push(...nodes);},replaceChildren(){this.children=[];text='';},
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
 for(const name of ['owner','status','writeWarning','orgEvent','orgAbout','orgDetail','orgWarning'])root.append(el('div',name));
 root.append(el('button','orgLoad'));
 const $=name=>walk(root).find(n=>n.id===name)??null;
 $('owner').value=key;$('orgEvent').value=id;
 const api={orgInspect:async()=>{inspections++;return card;},
  orgMasterRosterPreview:async()=>({token,audience:{mode:'SendToChangedAndSaveCopy',
   added:[after],removed:[before],updates:[],silent:[],moved:[]}}),
  orgMasterConfirm:async(...args)=>{confirmCalls.push(args);return reply();}};
 const ctx=vm.createContext({$,api,document,work:fn=>fn(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 vm.runInContext(script,ctx,{filename:'xpi/organizer-ui.js'});
 ctx.OrganizerUI.bind();await $('orgLoad').click();
 const panel=$('orgMasterRoster');
 walk(panel).find(n=>n.tag==='textarea').value=after;
 await $('orgMasterRosterPreviewBtn').click();
 return {$,panel,document,confirmCalls,inspections:()=>inspections,focusedText:()=>focusedText};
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
