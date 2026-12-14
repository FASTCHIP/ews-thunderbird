'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const scripts=['xpi/planner-ui.js','xpi/meetings.js'].map(filename=>({filename,source:readFileSync(filename,'utf8')}));
const mail=name=>`${name}@example.invalid`;
const owner='fixture-mailbox';
const groups=[{name:'Север',email:mail('north')},{name:'Юг',email:mail('south')}];
const rooms=[{name:'Кедр',email:mail('cedar')},{name:'Липа',email:mail('linden')}];
const result=(items,complete=true)=>({items,complete});
const expired='Обновите список переговорных и выберите группу заново.';
const roster={required:mail('required'),optional:mail('optional'),resources:mail('projector')};
const day='2030-07-01';
const descendants=node=>node.children.flatMap(child=>[child,...descendants(child)]);

async function setup({list=result(groups),search=()=>result(rooms)}={}){
 const elements=new Map(),calls=[];
 const document={getElementById:$,createElement:element,
  querySelectorAll:selector=>selector==='button'?allNodes().filter(n=>n.tag==='button'):
   selector==='#controls input,#controls select,#controls textarea'?[roomGroup]:[]};
 const allNodes=()=>[...elements.values()].flatMap(n=>[n,...descendants(n)]);
 function element(tag){
  const listeners=new Map(),attrs=new Map();
  let value='';
  return {tag,children:[],dataset:{},textContent:'',hidden:false,checked:false,
   get selectedOptions(){return this.children.filter(n=>n.tag==='option'&&n.value===value);},
   get value(){return value;},set value(v){value=String(v);},
   append(...nodes){
    const empty=!this.children.length;
    this.children.push(...nodes);
    if(this.tag==='select'&&empty&&nodes[0]?.tag==='option')value=nodes[0].value;
   },
   replaceChildren(...nodes){this.children=[];if(this.tag==='select')value='';this.append(...nodes);},
   addEventListener(name,fn){listeners.set(name,fn);},
   async fire(name,event){
    if(this.disabled&&(name==='click'||name==='change'))return;
    await listeners.get(name)?.(event);
    return this['on'+name]?.(event);
   },
   contains(node){return descendants(this).includes(node);},
   querySelectorAll(selector){
    const match={button:n=>n.tag==='button','button[data-index]':n=>n.tag==='button'&&'index' in n.dataset,
     '[data-slot]':n=>'slot' in n.dataset}[selector];
    return match?descendants(this).filter(match):[];
   },
   classList:{toggle(){}},setAttribute(key,v){attrs.set(key,String(v));},
   getAttribute:key=>attrs.get(key)??null,removeAttribute:key=>attrs.delete(key),
   get isConnected(){return allNodes().includes(this);},
   focus(){document.activeElement=this;},scrollIntoView(){}};
 }
 function $(id){
  if(!elements.has(id))elements.set(id,element(
   ['roomGroup','owner'].includes(id)?'select':
    ['roomLoad','roomFind','planCheck','send'].includes(id)?'button':id));
  return elements.get(id);
 }
 const roomGroup=$('roomGroup'),hits=$('roomHits'),message=$('roomMessage'),status=$('status');
 const methods={inspect:()=>({calendars:[{key:owner,mail:mail('owner')}]}),
  roomLists:()=>list,roomSearch:search,
  availability:(_key,p)=>({start:p.start,count:4,rows:[{email:mail('owner'),role:'Organizer',slots:'0000'}],
   choices:[{index:0,start:p.start,end:p.end,optionalConflicts:[]}]})};
 const api=new Proxy(methods,{get(target,name){
  return async(...args)=>{
   calls.push([name,...structuredClone(args)]);
   assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
   return target[name](...args);
  };
 }});
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){}},OrganizerUI:{bind(){},reset(){}}});
 for(const {filename,source} of scripts)vm.runInContext(source,ctx,{filename});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls.splice(0),[['inspect']]);
 assert.equal(status.textContent,'');
 assert.equal($('newForm').hidden,false);
 for(const [id,value] of Object.entries({...roster,subject:'Встреча',start:`${day}T09:00`,end:`${day}T10:00`,
  planDate:day,planFrom:'09:00',planUntil:'10:00',planDuration:'60'}))$(id).value=value;
 const draftRoster=()=>Object.fromEntries(Object.keys(roster).map(id=>[id,$(id).value]));
 const load=()=>$('roomLoad').fire('click'),find=()=>$('roomFind').fire('click');
 async function select(group){roomGroup.value=group.email;await roomGroup.fire('change');}
 async function pick(){
  await $('planCheck').fire('click');
  const button=$('planChoices').children[0];
  assert.ok(button,status.textContent);
  await button.fire('click');
  assert.ok(ctx.PlannerUI.guard());
  assert.equal($('planSelection').hidden,false);
 }
 const submit=()=>$('newForm').fire('submit',{preventDefault(){}});
 return {$,calls,draftRoster,roomGroup,hits,message,status,load,find,select,pick,submit,ui:ctx.PlannerUI};
}

const listsCall=['roomLists',owner];
const searchCall=(group=groups[0])=>['roomSearch',owner,group.email];

test('загрузка групп записывает SMTP-адреса в значения опций и показывает число групп',async()=>{
 const h=await setup();
 await h.load();
 assert.deepEqual(h.roomGroup.children.map(o=>[o.tag,o.value]),groups.map(g=>['option',g.email]));
 assert.equal(h.message.textContent,'Групп: 2. Выберите группу.');
 assert.equal(h.status.textContent,'');
 assert.deepEqual(h.calls,[listsCall]);
});

test('пустой список групп предлагает указать адрес вручную и не сообщает об ошибке',async()=>{
 const h=await setup({list:result([])});
 await h.load();
 assert.deepEqual(h.roomGroup.children,[]);
 assert.match(h.message.textContent,/указать известный адрес ресурса вручную/iu);
 assert.equal(h.status.textContent,'');
 assert.deepEqual(h.draftRoster(),roster);
 assert.deepEqual(h.calls,[listsCall]);
});

test('неполный список групп дополняет счётчик оговоркой про первые 200',async()=>{
 const h=await setup({list:result(groups,false)});
 await h.load();
 assert.equal(h.message.textContent,'Групп: 2. Выберите группу. Список ограничен первыми 200 группами.');
 assert.equal(h.status.textContent,'');
 assert.deepEqual(h.calls,[listsCall]);
});

test('поиск без выбранной группы отклоняется без вызова API',async()=>{
 const h=await setup();
 await h.find();
 assert.match(h.status.textContent,/выберите группу переговорных/iu);
 assert.deepEqual(h.hits.children,[]);
 assert.deepEqual(h.calls,[]);
});

test('повторный успешный поиск заменяет прежние попадания кнопками новых комнат и показывает число',async()=>{
 const old={name:'Архив',email:mail('archive')};
 let items=[old];
 const h=await setup({search:()=>result(items)});
 await h.load();await h.find();
 assert.deepEqual(h.hits.children.map(n=>n.dataset.email),[old.email]);
 items=rooms;
 await h.find();
 assert.deepEqual(h.hits.children.map(n=>n.dataset.email),rooms.map(r=>r.email));
 for(const row of h.hits.children){
  assert.deepEqual(row.querySelectorAll('button').map(b=>[b.type,b.textContent]),
   [['button','Добавить переговорную']]);
 }
 assert.equal(h.message.textContent,'Переговорных: 2.');
 assert.equal(h.status.textContent,'');
 assert.deepEqual(h.calls,[listsCall,searchCall(),searchCall()]);
});

test('пустой результат поиска сообщает, что в группе нет переговорных с SMTP-адресом',async()=>{
 const h=await setup({search:()=>result([])});
 await h.load();await h.find();
 assert.deepEqual(h.hits.children,[]);
 assert.match(h.message.textContent,/нет переговорных с SMTP-адресом/iu);
 assert.equal(h.status.textContent,'');
 assert.deepEqual(h.calls,[listsCall,searchCall()]);
});

test('добавление комнаты сохраняет состав, сбрасывает проверенный слот и блокирует отправку без новой проверки',async()=>{
 const h=await setup();
 await h.load();await h.find();await h.pick();
 const button=h.hits.children[0].querySelectorAll('button')[0];
 const before=h.calls.length;
 await button.fire('click');
 assert.deepEqual(h.draftRoster(),{...roster,resources:`${roster.resources}, ${rooms[0].email}`});
 assert.equal(h.ui.guard(),null);
 assert.equal(h.$('planSelection').hidden,true);
 assert.equal(h.$('planTimeGate').hidden,false);
 await h.submit();
 assert.match(h.status.textContent,/время больше не проверено/iu);
 assert.equal(h.$('review').hidden,true);
 await h.$('send').fire('click');
 assert.deepEqual(h.calls.slice(before),[]);
 assert.deepEqual(h.calls.map(([name])=>name),['roomLists','roomSearch','availability']);
});

test('смена группы удаляет кнопки прежней группы и очищает сообщение',async()=>{
 const h=await setup();
 await h.load();await h.find();
 const old=h.hits.children[0].querySelectorAll('button')[0];
 assert.equal(old.isConnected,true);
 await h.select(groups[1]);
 assert.deepEqual(h.hits.children,[]);
 assert.equal(old.isConnected,false);
 assert.equal(h.message.textContent,'');
 assert.deepEqual(h.draftRoster(),roster);
 assert.deepEqual(h.calls,[listsCall,searchCall()]);
});

test('RoomListExpired виден пользователю, убирает прежние попадания, но не меняет состав и ничего не отправляет',async()=>{
 let fail=false;
 const h=await setup({search:()=>{
  if(fail)throw Object.assign(new Error(expired),{code:'RoomListExpired'});
  return result(rooms);
 }});
 await h.load();await h.select(groups[1]);await h.find();
 assert.equal(h.hits.children.length,2);
 fail=true;
 await h.find();
 assert.equal(h.status.textContent,expired);
 assert.deepEqual(h.hits.children,[]);
 assert.deepEqual(h.draftRoster(),roster);
 assert.equal(h.$('review').hidden,true);
 assert.deepEqual(h.calls,[listsCall,searchCall(groups[1]),searchCall(groups[1])]);
});
