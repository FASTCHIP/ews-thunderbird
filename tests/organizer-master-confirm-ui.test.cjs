'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const organizer=readFileSync('xpi/organizer-ui.js','utf8');
const meetings=readFileSync('xpi/meetings.js','utf8');
const button='orgMasterConfirmBtn',status='orgMasterConfirmMessage',previewStatus='orgMasterMessage';
const back='orgMasterBackBtn',heading='orgMasterReviewHeading';
const token='preview-token',audience='SendToNone',row='occurrence-1';
const old={subject:'Старая тема',location:'Старое место'},values={...old,subject:'Новая тема'};
const view={kind:'masterChange',token,old,values,audience};
const card={kind:'seriesReadOnly',id:'master-1',stamp:'a'.repeat(64),canChange:true,...old,
 owner:'a@example.invalid',startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',
 recurrence:{type:'Daily',interval:1,range:{kind:'count',start:'2030-07-01',count:3}},
 exceptions:{modified:0,deleted:0},roster:{addresses:[],resources:[]}};
const warning='В Thunderbird 163 запись в Exchange отключена.';

function element(tag,attrs=new Map()){
 const listeners=new Map();
 return {tag,value:'',textContent:'',hidden:attrs.has('hidden'),disabled:attrs.has('disabled'),
  checked:attrs.has('checked'),dataset:{},children:[],
  append(node){this.children.push(node);},replaceChildren(){this.children=[];},
  get selectedOptions(){return this.children.filter(node=>node.value===this.value).slice(0,1);},
  querySelectorAll(selector){return this.children.filter(node=>node.tag===selector);},
  getAttribute(name){return attrs.get(name)??null;},
  setAttribute(name,value){attrs.set(name,String(value));},removeAttribute(name){attrs.delete(name);},
  addEventListener(name,fn){listeners.set(name,fn);},
  dispatch(name){const done=this['on'+name]?.();listeners.get(name)?.();return done;}};
}

async function harness({detail=card,preview=()=>view,confirm=()=>({verified:true})}={}){
 const nodes=new Map(),calls=[],focuses=[];
 for(const [,tag,raw] of html.matchAll(/<([\w-]+)\b([^<>]*)>/g)){
  const attrs=new Map([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,value])=>[name,value??'']));
  if(attrs.has('id'))nodes.set(attrs.get('id'),element(tag,attrs));
 }
 const $=id=>nodes.get(id)??null;
 for(const [id,node] of nodes)node.focus=()=>focuses.push(id);
 const document={getElementById:$,createElement:element,querySelectorAll(selector){
  const all=[...nodes.values()];
  if(selector==='button')return all.filter(node=>node.tag==='button');
  assert.equal(selector,'#controls input,#controls select,#controls textarea');
  return all.filter(node=>node!==$('owner')&&['input','select','textarea'].includes(node.tag));
 }};
 const calendars=['a','b'].map(key=>({key,mail:`${key}@example.invalid`}));
 const methods={inspect:()=>({calendars}),orgList:()=>({items:[{id:row,type:'Occurrence',title:old.subject,start:'2030-07-01T09:00:00Z'}],pending:[]}),
  occPending:()=>[],orgInspect:()=>detail,orgMasterPreview:preview,orgMasterConfirm:confirm};
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);return fn(...args);
 }]));
 const context=vm.createContext({document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){},clear(){}},PlannerUI:{bind(){},clearResults(){},setEdit(){}}});
 const run=source=>vm.runInContext(source,context);
 run(organizer);run(meetings);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal($('status').textContent,'');
 const click=id=>$(id).onclick();
 async function changeOwner(value){$('owner').value=value;await $('owner').dispatch('change');}
 await changeOwner('a');await click('tabOrg');
 assert.equal($('orgPanel').hidden,false);
 $('orgEvent').value=row;await $('orgEvent').dispatch('change');await click('orgLoad');
 assert.equal($('orgMasterEdit').hidden,false);
 assert.equal($('status').textContent,'');
 $('orgMasterSubject').value=values.subject;$('orgMasterAudience').value=audience;
 calls.length=0;
 return {$,calls,focuses,click,changeOwner,preview:()=>click('orgMasterPreviewBtn'),confirm:()=>click(button),
  reset:()=>run('OrganizerUI.reset()'),setWarning:async()=>{
   run(`applyWriteMode({writeWarning:${JSON.stringify(warning)}})`);
   await run('OrganizerUI.list()');
   assert.match($('orgWarning').textContent,/Thunderbird 163/u);
  }};
}

function saveBack({$}){
 assert.ok($(back),back);assert.ok($(heading),heading);
 assert.equal($(back).hidden,false);assert.equal($(heading).hidden,false);
 assert.equal($(back).disabled,false);
 return $(back).onclick.bind($(back));
}

function reviewHidden({$}){
 for(const id of [button,back,heading])assert.equal($(id).hidden,true,id);
}

function cleared({$}){
 assert.equal($(button).hidden,true);
 assert.equal($(status).hidden,true);
 assert.equal($(status).textContent,'');
 assert.equal($(previewStatus).textContent,'');
}

test('Кнопка и статус подтверждения находятся в блоке серии и скрыты в разметке',()=>{
 const section=html.match(/<section id="orgMasterEdit"[^>]*>([\s\S]*?)<\/section>/u)?.[1];
 assert.ok(section);
 assert.match(section,/<button id="orgMasterConfirmBtn"(?=[^>]*\btype="button")(?=[^>]*\bhidden\b)[^>]*>Изменить серию в Exchange<\/button>/u);
 assert.match(section,/<p id="orgMasterConfirmMessage"(?=[^>]*\brole="status")(?=[^>]*\baria-live="polite")(?=[^>]*\bhidden\b)[^>]*><\/p>/u);
});

test('Подтверждение требует предпросмотра, передаёт только токен и блокирует второй клик',async()=>{
 let resolve;
 const reply=new Promise(yes=>{resolve=yes;});
 const h=await harness({confirm:()=>reply});
 cleared(h);await h.confirm();assert.deepEqual(h.calls,[]);
 await h.preview();assert.equal(h.$(button).hidden,false);assert.equal(h.$(button).disabled,false);
 const goBack=saveBack(h);
 const pending=h.confirm();assert.equal(h.$(button).disabled,true);
 assert.deepEqual(h.calls.at(-1),['orgMasterConfirm',token]);
 await goBack();
 await h.confirm();
 assert.deepEqual(h.calls,[['orgMasterPreview','a',card.id,card.stamp,{audience,subject:values.subject}],['orgMasterConfirm',token]]);
 resolve({verified:true});await pending;
 reviewHidden(h);assert.equal(h.$(previewStatus).textContent,'');
 assert.equal(h.$(status).hidden,false);
 assert.match(h.$(status).textContent,/подтверждено чтением/u);
 assert.deepEqual(h.calls.filter(([name])=>name==='orgList'||name==='orgInspect'),
  [['orgList','a'],['orgInspect','a',row]]);
 await h.confirm();assert.equal(h.calls.filter(([name])=>name==='orgMasterConfirm').length,1);
});

test('Проверенное изменение, дубликат и неопределённый результат различаются',async()=>{
 const results=[];
 for(const [reply,pattern] of [[{verified:true},/подтверждено чтением/u],
  [{duplicate:true,verified:true},/повторная операция.*не выполнялась/iu],
  [{verified:false},/не подтверждено/u],[{uncertain:true},/не подтверждено/u]]){
  const h=await harness({confirm:()=>reply});await h.preview();await h.confirm();
  assert.equal(h.$(status).hidden,false);
  const text=h.$(status).textContent;
  assert.match(text,pattern);assert.doesNotMatch(text,/достав|рассыл|письм/iu);results.push(text);
 }
 assert.equal(new Set(results).size,3);
});

for(const [label,leave] of [['вкладки',h=>h.click('tabNew')],['ящика',h=>h.changeOwner('b')],
 ['режима записи',h=>h.setWarning()],['карточки через reset()',h=>h.reset()]]){
 test(`Смена ${label} скрывает подтверждение и очищает статус`,async()=>{
  for(const confirmed of [false,true]){
   const h=await harness();await h.preview();
   assert.equal(h.$(button).hidden,false);
   if(confirmed){await h.confirm();assert.notEqual(h.$(status).textContent,'');}
   await leave(h);cleared(h);
   const calls=h.calls.slice();await h.confirm();assert.deepEqual(h.calls,calls);
  }
 });
}

for(const [field,reason] of [['stamp',/не содержит версии мастера/u],['canChange',/не разрешает изменение/u]]){
 test(`Карточка без ${field} не позволяет предпросмотр и подтверждение`,async()=>{
  const detail={...card};delete detail[field];
  const h=await harness({detail});
  assert.equal(h.$('orgMasterPreviewBtn').disabled,true);
  assert.match(h.$(previewStatus).textContent,reason);
  await h.preview();await h.confirm();
  assert.equal(h.$(button).hidden,true);assert.deepEqual(h.calls,[]);
 });
}

test('Ошибка или неполный ответ предпросмотра не оставляют доступного подтверждения',async()=>{
 for(const [failure,reason] of [[()=>{throw Error('Данные серии устарели.');},/Данные серии устарели/u],
  [()=>({...view,token:null}),/не удалось получить полный предпросмотр/iu]]){
  let first=true;
  const h=await harness({preview:()=>{if(first){first=false;return view;}return failure();}});
  await h.preview();assert.equal(h.$(button).hidden,false);
  const goBack=saveBack(h),oldConfirm=h.$(button).onclick.bind(h.$(button));
  await h.preview();reviewHidden(h);
  const error=h.$(previewStatus).textContent,calls=h.calls.slice(),focuses=h.focuses.slice();
  assert.match(error,reason);
  await goBack();reviewHidden(h);
  assert.equal(h.$(previewStatus).textContent,error);assert.deepEqual(h.focuses,focuses);
  await oldConfirm();await h.confirm();assert.deepEqual(h.calls,calls);
 }
});

test('Ответ подтверждения после reset() не восстанавливает статус',async()=>{
 let resolve;
 const reply=new Promise(yes=>{resolve=yes;});
 const h=await harness({confirm:()=>reply});await h.preview();const pending=h.confirm();
 h.reset();resolve({verified:true});await pending;cleared(h);
});

test('Правка черновика отзывает показанный предпросмотр',async()=>{
 const h=await harness();await h.preview();assert.equal(h.$(button).hidden,false);
 const subject=h.$('orgMasterSubject');subject.value='Другая тема';subject.dispatch('input');
 cleared(h);
 const calls=h.calls.slice();await h.confirm();assert.deepEqual(h.calls,calls);
});

test('BETA_READONLY объясняет отказ, не оставляя кнопки повторной отправки',async()=>{
 const h=await harness({confirm:()=>{throw Object.assign(new Error('BETA_READONLY'),{code:'BETA_READONLY'});}});
 await h.preview();await h.confirm();
 assert.equal(h.$(button).hidden,true);
 assert.match(h.$(status).textContent,/Thunderbird 163/u);
});
