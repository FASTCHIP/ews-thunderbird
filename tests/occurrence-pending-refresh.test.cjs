'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const scripts=['xpi/organizer-ui.js','xpi/meetings.js'].map(file=>[file,readFileSync(file,'utf8')]);
const owner='a@example.invalid',other='b@example.invalid',id='occ-1',token='preview-1';
const date='2030-02-01',audience='SendToAllAndSaveCopy';
const old={start:`${date}T09:00:00Z`,end:`${date}T10:00:00Z`};
const draft={occDate:date,occStart:`${date}T13:00`,occEnd:`${date}T14:00`,occAudience:audience};
const uncertain='Exchange мог применить операцию для выбранного экземпляра. Ничего не повторяется автоматически. Перед любым повтором вручную проверьте состояние экземпляра чтением из Exchange.';
const warning='В Thunderbird 163 запись в Exchange отключена.';

function page(){
 const nodes=new Map(),buttons=[],fields=[],messages=[],mutations=[];
 const get=id=>nodes.get(id)??null;
 const document={activeElement:null,getElementById:get,createElement:tag=>element(tag),
  querySelectorAll:selector=>selector==='button'?[...buttons,...get('orgPending').children.flatMap(row=>row.children)]:fields};
 function visible(id){
  if(get(id)?.hidden)return false;
  if(id==='send'||id==='reviewHeading')return !get('review').hidden;
  if(id?.startsWith('occ'))return !get('controls').hidden&&!get('orgPanel').hidden&&!get('occBox').hidden&&get('occBox').open;
  return true;
 }
 function element(tag,attrs='',id){
  let disabled=false,text='';
  const changed=()=>{if(id==='orgPending'||id==='orgEvent')mutations.push(id);};
  return {tag,value:'',dataset:{},children:[],hidden:/\shidden\b/.test(attrs),open:/\sopen\b/.test(attrs),
   get textContent(){return text+this.children.map(node=>node.textContent).join('');},
   set textContent(value){
    changed();this.children=[];text=value;
    if(value&&['status','occMessage'].includes(id))messages.push([id,value,visible(id)]);
   },
   get disabled(){return disabled;},
   set disabled(value){disabled=value;if(value&&document.activeElement===this)document.activeElement=null;},
   getAttribute:name=>attrs.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]??null,
   get selectedOptions(){return this.children.filter(option=>option.value===this.value).slice(0,1);},
   append(...children){changed();this.children.push(...children);},
   replaceChildren(...children){changed();text='';this.children=children;},addEventListener(){},
   focus(){if(!disabled&&visible(id))document.activeElement=this;}
  };
 }
 for(const [,tag,attrs] of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/g)){
  const id=attrs.match(/\sid="([^"]+)"/)?.[1];if(!id)continue;
  const node=element(tag,attrs,id);nodes.set(id,node);
  if(tag==='button')buttons.push(node);
  if(['input','select','textarea'].includes(tag)&&id!=='owner')fields.push(node);
 }
 function click(id){
  const button=get(id);button.focus();assert.ok(document.activeElement===button,`Недоступна кнопка ${id}`);
  return button.onclick();
 }
 return {get,document,click,messages,mutations};
}

async function setup(kind,stage,scenario){
 const ui=page(),{get,document,click,messages,mutations}=ui;
 const cancel=kind==='occCancel',preview=cancel?'occCancelPreview':'occPreview';
 const calls=[],started=Promise.withResolvers(),reply=Promise.withResolvers();
 let failed=false;
 function fail(){
  failed=true;
  if(stage==='preview')throw Object.assign(Error('Служебные данные'),{code:'OccurrenceUncertain'});
  throw Error('Не удалось выполнить операцию EWS: OccurrenceUncertain');
 }
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),refresh:()=>{},
  orgList(){
   if(!failed)return {items:[{id,start:old.start,title:'Серия',type:'Exception',startTz:'UTC'}],
    pending:[{kind:'change',id:'previous',title:'Прежняя встреча'}]};
   if(scenario==='orgList')throw Error('Сбой чтения orgList');
   return {items:[],pending:[{kind:'cancel',id:'new',title:'Другая встреча'}]};
  },
  occPending(){
   if(!failed)return [];
   if(scenario==='occPending')throw Error('Сбой чтения occPending');
   started.resolve(true);return reply.promise;
  },
  [preview](key,item,input){
   if(stage==='preview')fail();
   return {kind:cancel?'occCancel':'occurrence',owner:key,subject:'Серия',old,date,audience,index:1,notify:true,recipients:['guest@example.invalid'],token,...input.change};
  },
  meetConfirm:fail
 };
 // Записываем и непредусмотренные вызовы: work может перехватить исключение API.
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...structuredClone(args)]);return target[name](...args);
 };}});
 const ctx=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){},clear(){}},PlannerUI:{bind(){},clearResults(){},invalidate(){},setEdit(){},wallState:()=>null}});
 for(const [file,code] of scripts)vm.runInContext(code,ctx,{filename:file});
 await new Promise(resolve=>setImmediate(resolve));
 await get('tabOrg').onclick();
 const select=get('orgEvent'),journal=get('orgPending');
 select.value=id;select.onchange();
 assert.equal(get('occDate').value,date);
 for(const [field,value] of Object.entries(draft))get(field).value=value;
 const option=select.selectedOptions[0],previous=journal.children[0],button=previous.children[0];
 assert.ok(option);assert.equal(button.dataset.item,'previous');
 assert.deepEqual(calls,[['inspect'],['orgList',owner],['occPending',owner]]);
 calls.length=0;mutations.length=0;
 get('status').textContent='Статус А';messages.length=0;
 if(stage==='meetConfirm'){
  await click(preview);assert.equal(get('review').hidden,false);
  assert.ok(document.activeElement===get('reviewHeading'));
  assert.equal(get('send').disabled,false);
 }
 const action=click(stage==='preview'?preview:'send');
 return {...ui,action,started,reply,preview,calls,option,previous,button,journal,select};
}

for(const kind of ['occChange','occCancel'])for(const stage of ['preview','meetConfirm']){
 for(const scenario of ['актуально','orgList','occPending','ящик','предупреждение']){
  test(`${kind}, ${stage}: журнал после OccurrenceUncertain — ${scenario}`,{timeout:3000},async()=>{
   const {get,document,messages,mutations,action,started,reply,preview,calls,option,previous,button,journal,select}=await setup(kind,stage,scenario);
   const switched=scenario==='ящик',blocked=scenario==='предупреждение';
   let savedRow=previous,savedButton=button;
   const deferred=switched||blocked||scenario==='актуально';
   let reading=false;
   if(deferred){
    reading=await Promise.race([started.promise,action.then(()=>false)]);
    if(reading){
     assert.deepEqual(mutations,[],'До завершения обоих чтений журнал неизменен');
     assert.ok(journal.children[0]===previous&&previous.children[0]===button);
     if(switched){
      get('owner').value=other;
      get('status').textContent='Статус Б';get('occMessage').textContent='Экземпляр Б';
      savedRow=document.createElement('p');savedRow.textContent='Журнал Б';
      savedButton=document.createElement('button');savedRow.append(savedButton);
      journal.replaceChildren(savedRow);mutations.length=0;messages.length=0;
     }
     if(blocked)get('writeWarning').textContent=warning;
     reply.resolve([{kind,id:'master-1',index:1,date,title:'Серия'}]);
    }
   }
   await action;
   await get('send').onclick(); // Закрытый просмотр не должен повторно использовать токен.
   const expected=[['refresh',owner],['orgList',owner],[preview,owner,id]];
   if(stage==='meetConfirm')expected.push(['meetConfirm',token]);
   expected.push(['orgList',owner]);
   if(scenario!=='orgList')expected.push(['occPending',owner]);
   const trace=calls.map(call=>call[0]===preview?call.slice(0,3):call);

   const input=calls[2][3];
   assert.deepEqual([input.scope,input.date,input.audience],['occurrence',date,audience]);
   assert.equal(get('review').hidden,true);
   if(switched&&reading){
    assert.equal(get('owner').value,other);assert.equal(get('status').textContent,'Статус Б');
    assert.equal(get('occMessage').textContent,'Экземпляр Б');assert.deepEqual(messages,[]);
    assert.equal(journal.textContent,'Журнал Б');
   }else{
    assert.equal(select.value,id);assert.ok(select.selectedOptions[0]===option);
    assert.ok(!mutations.includes('orgEvent'));
    for(const [field,value] of Object.entries(draft))assert.equal(get(field).value,value,field);
    assert.equal(get('status').textContent,'Статус А');
    if(blocked&&reading)assert.equal(get('writeWarning').textContent,warning);
    else{
     assert.equal(get('occMessage').textContent,uncertain);
     assert.deepEqual(messages,[['occMessage',uncertain,true]]);
     assert.ok(document.activeElement===get(preview),'Фокус возвращён к исходной кнопке');
    }
   }
   assert.doesNotMatch([journal.textContent,...messages.map(entry=>entry[1])].join(' '),/Сбой чтения|Служебные данные|OccurrenceUncertain/);
   assert.ok(trace.length===expected.length,`Ожидалось: ${expected.map(c=>c[0]).join(' → ')}; получено: ${trace.map(c=>c[0]).join(' → ')}`);
   assert.deepEqual(trace,expected);
   if(deferred)assert.ok(reading,'Действие завершилось до начала occPending');
   if(scenario==='актуально'){
    assert.equal(journal.children.length,2);
    const org=journal.children.find(row=>row.children[0]?.dataset.item==='new');
    assert.ok(org);assert.match(org.textContent,/Другая встреча/);
    const row=journal.children.find(row=>row!==org);
    assert.ok(row.textContent.includes(`${kind==='occCancel'?'Отмена':'Изменение'} экземпляра ${date} «Серия»`));
    assert.equal(row.children.length,1);
    const check=row.children[0];assert.equal(check.tag,'button');assert.equal(check.type,'button');
    assert.equal(check.textContent,'Проверить чтением');assert.equal(check.disabled,false);
    assert.equal(typeof check.onclick,'function');
   }else{
    assert.deepEqual(mutations,[]);assert.equal(journal.children.length,1);
    assert.ok(journal.children[0]===savedRow);assert.equal(savedRow.children.length,1);
    assert.ok(savedRow.children[0]===savedButton);
    if(!switched)assert.match(savedRow.textContent,/Прежняя встреча/);
   }
  });
 }
}
