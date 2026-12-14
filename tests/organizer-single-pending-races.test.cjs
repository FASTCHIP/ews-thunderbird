'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const scripts=['xpi/organizer-ui.js','xpi/meetings.js'].map(filename=>new vm.Script(readFileSync(filename,'utf8'),{filename}));
const message=readFileSync('xpi/api.js','utf8').match(/OrganizerUncertain:\s*'([^']+)'/)[1];
const owner='a@example.invalid',other='b@example.invalid',id='single-1',token='preview-1',stamp='a'.repeat(64);
const old={subject:'Планёрка',location:'Зал',start:'2030-07-01T09:00:00Z',end:'2030-07-01T10:00:00Z'};
const drafts={change:{...old,subject:'Новая тема',location:'Кабинет'},cancel:{reason:'Перенос встречи'}};
const reads=[['orgList',owner],['occPending',owner]];

function page(){
 const nodes=new Map(),buttons=[],fields=[],messages=[],focus=[];
 const get=id=>nodes.get(id)??null;
 const document={getElementById:get,activeElement:null,createElement:tag=>element(tag),
  querySelectorAll:selector=>selector==='button'?[...buttons,...get('orgPending').children.flatMap(row=>row.children)]:fields};
 function element(tag,attrs='',id){
  let disabled=false,text='';
  const attributes=new Map([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(([,k,v])=>[k,v]));
  return {id,tag,value:'',dataset:{},children:[],hidden:/\shidden\b/.test(attrs),open:/\sopen\b/.test(attrs),
   get textContent(){return text+this.children.map(node=>node.textContent).join('');},
   set textContent(value){this.children=[];text=value;if(id==='status')messages.push(value);},
   get disabled(){return disabled;},
   set disabled(value){disabled=value;if(value&&document.activeElement===this)document.activeElement=null;},
   get selectedOptions(){return this.children.filter(option=>option.value===this.value);},
   getAttribute:key=>attributes.get(key)??null,setAttribute:(key,value)=>attributes.set(key,String(value)),
   removeAttribute:key=>attributes.delete(key),addEventListener(){},
   append(...children){this.children.push(...children);},replaceChildren(...children){text='';this.children=children;},
   focus(){if(!disabled&&!this.hidden){document.activeElement=this;focus.push(id);}}
  };
 }
 for(const [,tag,attrs] of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/g)){
  const id=attrs.match(/\sid="([^"]+)"/)?.[1];if(!id)continue;
  const node=element(tag,attrs,id);nodes.set(id,node);
  if(tag==='button')buttons.push(node);
  if(['input','select','textarea'].includes(tag)&&id!=='owner')fields.push(node);
 }
 function click(id){
  const button=get(id);assert.ok(buttons.includes(button));
  assert.equal(get(id==='send'?'review':'controls').hidden,false);
  button.focus();assert.ok(document.activeElement===button,`Недоступна кнопка ${id}`);
  return button.onclick();
 }
 return {get,click,document,messages,focus};
}

async function setup(kind,stage,read){
 const ui=page(),{get,click,document}=ui;
 const calls=[],started=Promise.withResolvers(),reply=Promise.withResolvers();
 const initial={items:[{id,type:'Single',start:old.start,title:old.subject}],pending:[{kind:'change',id:'previous'}]};
 const fresh={orgList:{items:[],pending:[{kind,id,title:old.subject}]},
  occPending:[{kind:'occChange',id:'series',index:2,date:'2030-07-02',title:'Серия'}]};
 let failed=false;
 function fail(){failed=true;throw Object.assign(Error('СЕКРЕТ операции'),{code:'OrganizerUncertain'});}
 function journal(name){
  if(!failed)return name==='orgList'?initial:[];
  if(name!==read)return fresh[name];
  started.resolve(true);return reply.promise;
 }
 const recipients=['guest@example.invalid'];
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner},{key:other,mail:other}]}),
  orgList:()=>journal('orgList'),occPending:()=>journal('occPending'),
  orgInspect:()=>({id,owner,stamp,...old,complete:true,canChange:true,canCancel:true,att:[{email:recipients[0],role:'Required'}]}),
  orgPreview:()=>stage==='orgPreview'?fail():{kind,owner,old,...old,...drafts[kind],token,recipients,resources:[]},
  meetConfirm:fail
 };
 // work перехватывает исключения, поэтому учитываем и непредусмотренные вызовы.
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...structuredClone(args)]);return target[name](...args);
 };}});
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){},clear(){},start(){},draft:()=>null,changed:()=>false},
  PlannerUI:{bind(){},clearResults(){},invalidate(){},setEdit(){},wallState:()=>null,guard:()=>null}});
 for(const script of scripts)script.runInContext(ctx);
 await new Promise(resolve=>setImmediate(resolve));
 get('owner').value=owner;await click('tabOrg');
 const select=get('orgEvent'),pending=get('orgPending');
 select.value=id;await select.onchange();await click('orgLoad');
 assert.deepEqual(calls,[['inspect'],...reads,['orgInspect',owner,id]]);
 for(const field of ['orgDetail','orgEdit','orgCancelBox'])assert.equal(get(field).hidden,false);
 const previous=pending.children[0],button=previous.children[0],option=select.selectedOptions[0];
 assert.ok(option);assert.equal(button.dataset.item,'previous');
 const cancel=kind==='cancel',preview=cancel?'orgCancel':'orgChange';
 if(cancel){get('orgCancelBox').open=true;get('orgReason').value=drafts.cancel.reason;}
 else{get('orgSubject').value=drafts.change.subject;get('orgLocation').value=drafts.change.location;}
 const editor=()=>['orgSubject','orgLocation','orgStart','orgEnd','orgReason'].map(field=>get(field).value);
 const saved=editor();calls.length=0;
 if(stage==='meetConfirm'){
  await click(preview);assert.equal(get('review').hidden,false,get('status').textContent);
 }
 ui.messages.length=0;
 const action=click(stage==='meetConfirm'?'send':preview);
 const expected=[['orgPreview',owner,id,stamp,kind,drafts[kind],{}]];
 if(stage==='meetConfirm')expected.push(['meetConfirm',token]);
 expected.push(...reads.slice(0,read==='orgList'?1:2));
 assert.deepEqual(await Promise.race([started.promise,action.then(()=>false)]),true,`Не начато чтение ${read}: ${JSON.stringify(calls)}`);
 function checkEditor(){
  assert.equal(get('orgDetail').hidden,false,'Карточка встречи сброшена');
  assert.equal(get('orgEdit').hidden,false);assert.equal(get('orgCancelBox').hidden,false);
  if(cancel)assert.equal(get('orgCancelBox').open,true);
  assert.deepEqual(editor(),saved);assert.equal(select.value,id);
  assert.ok(select.selectedOptions[0]===option,'Заменён выбранный пункт');
 }
 const unchanged=()=>pending.children.length===1&&pending.children[0]===previous&&previous.children[0]===button&&previous.children.length===1;
 return {...ui,action,reply,fresh,calls,expected,pending,checkEditor,unchanged,intact:unchanged()};
}

for(const kind of ['change','cancel'])for(const stage of ['orgPreview','meetConfirm']){
 for(const scenario of ['обновление','ошибка orgList','ошибка occPending','смена ящика','режим чтения']){
  test(`${kind}, ${stage}: OrganizerUncertain — ${scenario}`,{timeout:3000},async()=>{
   const read=scenario==='ошибка orgList'?'orgList':'occPending';
   const {get,document,messages,focus,action,reply,fresh,calls,expected,pending,checkEditor,unchanged,intact}=await setup(kind,stage,read);
   const switched=scenario==='смена ящика',blocked=scenario==='режим чтения';
   const row=document.createElement('p'),button=document.createElement('button');
   if(switched){
    get('owner').value=other;get('status').textContent='Статус Б';row.append(button);pending.replaceChildren(row);
    document.activeElement=button;messages.length=0;focus.length=0;
   }
   if(blocked)get('writeWarning').textContent='В Thunderbird 163 запись в Exchange отключена.';
   if(scenario.startsWith('ошибка'))reply.reject(Error('СЕКРЕТ чтения '+read));
   else reply.resolve(fresh[read]);
   await action;
   await get('send').onclick(); // Закрытое подтверждение не может повторить отправку.
   assert.deepEqual(calls,expected);
   assert.equal(get('review').hidden,true);assert.equal(get('controls').hidden,false);
   if(switched){
    assert.deepEqual(messages,[]);assert.equal(get('status').textContent,'Статус Б');
    assert.deepEqual(focus,[]);assert.ok(document.activeElement===button);
    assert.equal(pending.children.length,1);assert.ok(pending.children[0]===row&&row.children[0]===button);
    assert.equal(row.children.length,1);assert.ok(intact,'Журнал изменён до завершения чтения');return;
   }
   checkEditor();
   assert.ok(intact,'Журнал изменён до завершения чтения');
   if(scenario==='обновление'){
    const buttons=pending.children.flatMap(row=>row.children);
    assert.equal(buttons.length,2);assert.equal(buttons[0].dataset.item,id);
    assert.equal(buttons[0].textContent,'Проверить без повторной отправки');
    assert.equal(buttons[1].textContent,'Проверить чтением');
    for(const b of buttons){assert.equal(typeof b.onclick,'function');assert.equal(b.disabled,false);}
   }else assert.ok(unchanged(),'Прежняя строка журнала или кнопка заменена');
   assert.doesNotMatch(messages.join('\n'),/СЕКРЕТ|OrganizerUncertain/);
   if(!blocked){
    assert.equal(get('status').textContent,message);assert.ok(document.activeElement===get('status'),'Нет фокуса на #status');
   }
  });
 }
}
