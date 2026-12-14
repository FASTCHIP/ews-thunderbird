'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const filename='xpi/organizer-ui.js';
const source=readFileSync(filename,'utf8');
function withoutListSeparation(){
 const line='for(const [name,title] of masterRosterLists)list(audience,title,a[name]);';
 assert.equal(source.split(line).length,2,'Однозначное место мутации списков');
 return source.replace(line,line.replace('a[name]','a.added'));
}
const script=process.env.MUTATE_ROSTER_TWO_MAILBOXES==='1'?withoutListSeparation():source;
const id='series'; // Одинаковый ID не заменяет ключ ящика.
const changed='SendToChangedAndSaveCopy',all='SendToAllAndSaveCopy';
const modeText={
 [changed]:'Режим уведомлений: только добавленные и исключённые адресаты.',
 [all]:'Режим уведомлений: все затронутые адресаты, включая остающихся.'
};
const labels=['Приглашённые','Обновлённые / изменённые','Отменённые','Без уведомления'];
function mailbox(key){
 const addr=name=>`${name}@${key}.example.invalid`;
 const [added,removed,updated,silent]=['added','removed','updated','silent'].map(addr);
 return {key,owner:addr('owner'),stamp:`${key}-version`,added,removed,updated,silent,
  before:{required:[removed,updated],optional:[silent],resources:[]},
  after:{required:[added,updated],optional:[silent],resources:[]}};
}
const a=mailbox('first'),b=mailbox('second');
const token=(box,notifyAll)=>`${box.key}-token-${notifyAll?'all':'changed'}`;
const walk=node=>[node,...node.children.flatMap(walk)];
function element(tag,id=''){
 const attrs=new Map(),listeners=new Map();let text='';
 return {tag,id,children:[],dataset:{},hidden:false,disabled:false,checked:false,value:'',
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;text='';},
  get textContent(){return text+this.children.map(n=>n.textContent).join('');},
  set textContent(value){this.replaceChildren();text=String(value);},
  setAttribute(name,value){attrs.set(name,String(value));},getAttribute:name=>attrs.get(name),
  removeAttribute:name=>attrs.delete(name),addEventListener(name,fn){listeners.set(name,fn);},
  fire(name){return (listeners.get(name)||this['on'+name])?.();},
  click(){assert.equal(this.disabled||this.hidden,false,id||this.id);return this.fire('click');}
 };
}
function harness(confirmReply=()=>({verified:true})){
 const root=element('main'),calls=[],saved=new Map(),issued=new Map(),boxes=new Map([[a.key,a],[b.key,b]]);
 for(const name of ['owner','status','writeWarning','orgEvent','orgAbout','orgDetail','orgWarning','orgLoad']){
  root.append(element(name==='orgLoad'?'button':'div',name));
 }
 const $=name=>walk(root).find(n=>n.id===name)??null;
 const methods={
  orgInspect(key,item){
   const box=boxes.get(key),members=saved.get(key)||box.before;
   return {id:item,stamp:saved.has(key)?`${box.stamp}-next`:box.stamp,kind:'seriesReadOnly',canChange:true,
    owner:box.owner,subject:'Тема серии',startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',
    recurrence:{type:'Daily',interval:1,range:{kind:'count',start:'2030-07-01',count:3}},
    exceptions:{modified:0,deleted:0},roster:{...members,addresses:Object.values(members).flat()}};
  },
  orgMasterRosterPreview(key,_item,_stamp,{members,notifyAll}){
   const box=boxes.get(key),previewToken=token(box,notifyAll);
   issued.set(previewToken,{key,members});
   // Синтетический ответ: одинаковые списки изолируют смену подписи от классификации в RosterWire.
   return {token:previewToken,recipients:[box.added,box.removed,box.updated],audience:{
    mode:notifyAll?all:changed,added:[box.added],removed:[box.removed],updates:[box.updated],silent:[box.silent],moved:[]}};
  },
  async orgMasterConfirm(previewToken){
   const draft=issued.get(previewToken);
   assert.ok(draft,'Подтверждается только выданный токен');
   const reply=await confirmReply();
   if(reply.verified)saved.set(draft.key,draft.members);
   return reply;
  }
 };
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const ctx=vm.createContext({$,api,document:{createElement:element},work:fn=>fn(),
  PlannerUI:{setEdit(){}},RosterUI:{clear(){}},tell(){}});
 vm.runInContext(script,ctx,{filename});ctx.OrganizerUI.bind();
 const control=suffix=>$('orgMasterRoster'+suffix);
 const editors=()=>walk(control('')).filter(n=>n.tag==='textarea');
 return {calls,control,
  async open(box){$('owner').value=box.key;$('owner').fire('change');$('orgEvent').value=id;await $('orgLoad').click();
   assert.equal(control('').hidden,false);},
  edit(box){const [required]=editors();required.value=box.after.required.join('\n');required.fire('input');},
  values:()=>editors().map(n=>n.value),
  notifyAll(){const notify=control('NotifyAll');notify.checked=true;notify.fire('change');},
  preview:()=>control('PreviewBtn').click(),confirm:()=>control('ConfirmBtn').click()};
}
const editorValues=members=>Object.values(members).map(addresses=>addresses.join('\n'));
const previewCall=(box,notifyAll=false)=>['orgMasterRosterPreview',box.key,id,box.stamp,{members:box.after,notifyAll}];
function checkAudience(h,box,other,mode){
 const audience=h.control('Audience');assert.ok(audience);
 assert.equal(h.control('Result').hidden,false);
 assert.equal(audience.children.find(n=>n.tag==='p')?.textContent,modeText[mode]);
 const headings=audience.children.filter(n=>n.tag==='h4').map(n=>n.textContent);
 assert.deepEqual(headings,labels);
 const lists=audience.children.filter(n=>n.tag==='ul').map(n=>
  [n.getAttribute('aria-label'),n.children.map(item=>item.textContent)]);
 assert.deepEqual(lists,labels.map((label,i)=>[label,[[box.added],[box.updated],[box.removed],[box.silent]][i]]),
  'Адресаты разнесены по четырём спискам');
 assert.ok(!h.control('').textContent.includes(other.added));
 assert.equal(h.control('ConfirmBtn').hidden,false);
 assert.equal(h.control('ConfirmBtn').disabled,false);
 return lists;
}

test('Два ящика: раздельные составы, смена подписи и подтверждение своим токеном',async()=>{
 const h=harness();await h.open(a);assert.deepEqual(h.values(),editorValues(a.before));
 h.edit(a);await h.preview();
 const lists=checkAudience(h,a,b,changed);
 h.notifyAll();assert.equal(h.control('ConfirmBtn').disabled,true);
 await h.preview();assert.deepEqual(checkAudience(h,a,b,all),lists);
 await h.confirm();
 assert.deepEqual(h.calls,[['orgInspect',a.key,id],previewCall(a),previewCall(a,true),
  ['orgMasterConfirm',token(a,true)],['orgInspect',a.key,id]]);
 assert.match(h.control('Message').textContent,/Карточка обновлена/u);
 assert.deepEqual(h.values(),editorValues(a.after));

 await h.open(b);assert.deepEqual(h.values(),editorValues(b.before));
 assert.equal(h.control('Result').hidden,true);
 h.edit(b);await h.preview();checkAudience(h,b,a,changed);
 await h.open(a);assert.deepEqual(h.values(),editorValues(a.after));
 assert.equal(h.control('Result').hidden,true);
 assert.deepEqual(h.calls.slice(5),[['orgInspect',b.key,id],previewCall(b),['orgInspect',a.key,id]]);
});

test('Поздний отказ подтверждения первого ящика не сбрасывает предпросмотр второго',async()=>{
 let refuse;
 const reply=new Promise((_resolve,reject)=>{refuse=reject;});
 const h=harness(()=>reply);
 await h.open(a);h.edit(a);await h.preview();checkAudience(h,a,b,changed);
 const oldConfirm=h.control('ConfirmBtn'),pending=h.confirm();
 assert.equal(oldConfirm.disabled,true);
 await h.open(b);h.edit(b);h.notifyAll();await h.preview();
 const result=h.control('Result'),message=h.control('Message').textContent;
 const lists=checkAudience(h,b,a,all);
 await oldConfirm.fire('click');
 refuse(Object.assign(Error('Stale'),{code:'Stale'}));await pending;
 assert.equal(h.control('Result'),result);
 assert.equal(h.control('Message').textContent,message);
 assert.equal(h.control('NotifyAll').checked,true);
 assert.deepEqual(h.values(),editorValues(b.after));
 assert.deepEqual(checkAudience(h,b,a,all),lists);
 assert.deepEqual(h.calls,[['orgInspect',a.key,id],previewCall(a),['orgMasterConfirm',token(a,false)],
  ['orgInspect',b.key,id],previewCall(b,true)]);
});
