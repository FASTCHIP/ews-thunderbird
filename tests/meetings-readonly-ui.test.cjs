'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const markup=readFileSync('xpi/meetings.html','utf8');
const warning='Запись в Exchange в этой версии отключена.';
const actions=['accept','tentative','decline'];
const boxes=['box-a','box-b'];
const info={subject:'Встреча',organizer:'sender@example.invalid',start:'2030-07-01T09:00:00Z',end:'2030-07-01T10:00:00Z',actions,proposable:true};

function el(tag,attrs=new Map()){
 return {tag,value:'',textContent:'',disabled:attrs.has('disabled'),hidden:attrs.has('hidden'),
  readOnly:attrs.has('readonly'),checked:attrs.has('checked'),dataset:{},children:[],
  append(node){this.children.push(node);},replaceChildren(){this.children=[];},
  querySelectorAll(selector){return this.children.filter(n=>n.tag===selector);},
  getAttribute(name){return attrs.get(name)??null;},setAttribute(name,value){attrs.set(name,value);},
  removeAttribute(name){attrs.delete(name);}};
}
async function harness({describe=()=>({writeWarning:warning}),keys=boxes.slice(0,1),omit=[]}={}){
 const nodes=new Map(),calls=[];
 for(const [,tag,raw] of markup.matchAll(/<([\w-]+)\b([^<>]*)>/g)){
  const attrs=new Map([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,value])=>[name,value??'']));
  const id=attrs.get('id');if(id&&!omit.includes(id))nodes.set(id,el(tag,attrs));
 }
 const $=id=>nodes.get(id)??null;
 const replyButtons=()=>$('verbs')?.children||[];
 const document={getElementById:$,createElement:tag=>el(tag),querySelectorAll(selector){
  const elements=[...nodes.values(),...replyButtons()];
  if(selector==='button')return elements.filter(n=>n.tag==='button');
  assert.equal(selector,'#controls input,#controls select,#controls textarea');
  return elements.filter(n=>['input','select','textarea'].includes(n.tag)&&n!==$('owner'));
 }};
 const preview=(kind,owner,v)=>({...v,kind,owner,token:'preview'});
 const methods={inspect:()=>({calendars:keys.map(key=>({key,mail:key})),...describe($('owner').value)}),
  meetList:()=>[{id:'meeting',start:info.start,title:info.subject,organizer:info.organizer}],
  meetInspect:owner=>({...info,owner}),meetCreate:(key,v)=>preview('create',key,v),
  personalCreate:(key,v)=>preview('personal',key,v),meetReply:(key,s,action)=>preview('reply',key,{...info,action})};
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...args]);assert.ok(Object.hasOwn(target,name),String(name));return target[name](...args);
 };}});
 vm.runInNewContext(source,{document,browser:{ewsReader:api},location:{hash:''},
  RosterUI:{bind(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false},
  PlannerUI:{bind(){},clearResults(){},wallState:()=>'',guard:()=>null,manual:()=>false,stale:()=>false}},
 {filename:'xpi/meetings.js'});
 await new Promise(resolve=>setImmediate(resolve));
 return {$,calls,replyButtons,reasonNodes:()=>[...nodes].filter(([,n])=>!n.hidden&&n.textContent.includes(warning)).map(([id])=>id),
  async loadInvite(){await $('tabReply').onclick();$('event').value='meeting';await $('loadEvent').onclick();},
  async selectOwner(key){$('owner').value=key;await $('owner').onchange();},
  assertMode(readonly){
   for(const button of [$('previewCreate'),$('pPreview'),...replyButtons()].filter(Boolean)){
    assert.equal(button.disabled,readonly);assert.equal(button.getAttribute('aria-disabled'),readonly?'true':null);
    assert.equal(button.hidden,false);
   }
  }};
}

// Нативный disabled не даёт нажать кнопку. Обходим его, чтобы проверить сам обработчик,
// в том числе отправку формы с клавиатуры или синтетическим submit.
async function submit(h,form){
 let prevented=false;
 await h.$(form).onsubmit({preventDefault(){prevented=true;}});
 assert.equal(prevented,true);
}
function editable(h,ids){
 for(const id of ids){assert.equal(h.$(id).disabled,false,id);assert.equal(h.$(id).readOnly,false,id);}
}
function fill(h,personal=false){
 const [subject,start,end]=personal?['pSubject','pStart','pEnd']:['subject','start','end'];
 h.$(subject).value='Черновик';h.$(start).value='2030-07-01T09:00';h.$(end).value='2030-07-01T10:00';
}

test('режим чтения отключает предпросмотры и все ответы, но не поля; причина показана один раз',async()=>{
 const h=await harness();
 h.assertMode(true);assert.deepEqual(h.reasonNodes(),['writeWarning']);
 const startCalls=h.calls.slice();
 assert.equal(h.$('newForm').hidden,false);
 editable(h,['subject','body','location','start','end','required','optional','resources','reminder','busy','sensitivity','categories']);
 fill(h);await submit(h,'newForm');assert.equal(h.$('subject').value,'Черновик');
 await h.$('tabPersonal').onclick();
 assert.equal(h.$('personalForm').hidden,false);
 editable(h,['pSubject','pBody','pLocation','pStart','pEnd','pAllDay','pReminder','pBusy','pSensitivity','pCategories']);
 fill(h,true);await submit(h,'personalForm');assert.equal(h.$('pSubject').value,'Черновик');
 assert.deepEqual(h.calls,startCalls);
 await h.loadInvite();assert.equal(h.$('replyPanel').hidden,false);
 assert.deepEqual(h.replyButtons().map(b=>b.dataset.action),actions);
 assert.equal(h.$('proposeBox').hidden,false);
 editable(h,['replyComment','proposeOn','proposeStart','proposeEnd','proposeComment']);
 h.$('replyComment').value='Текст ответа';
 h.assertMode(true);const before=h.calls.slice();
 for(const button of h.replyButtons())await button.onclick();
 await h.$('send').onclick();
 assert.deepEqual(h.calls,before);assert.equal(h.$('replyComment').value,'Текст ответа');
 assert.equal(h.$('review').hidden,true);assert.equal(h.$('status').textContent,'');
 assert.deepEqual(h.reasonNodes(),['writeWarning']);
});

for(const description of [{writeWarning:''},{}]){
 test(`предпросмотры работают ${Object.hasOwn(description,'writeWarning')?'при пустом предупреждении':'без поля writeWarning'}`,async()=>{
  const h=await harness({describe:()=>description});
  h.assertMode(false);assert.equal(h.$('writeWarning').hidden,true);
  fill(h);await submit(h,'newForm');assert.equal(h.$('review').hidden,false);
  h.$('cancel').onclick();await h.$('tabPersonal').onclick();
  fill(h,true);await submit(h,'personalForm');assert.equal(h.$('review').hidden,false);
  h.$('cancel').onclick();await h.loadInvite();h.assertMode(false);
  assert.deepEqual(h.replyButtons().map(b=>b.dataset.action),actions);
  for(const button of h.replyButtons()){
   await button.onclick();assert.equal(h.$('review').hidden,false);h.$('cancel').onclick();
  }
  assert.deepEqual(h.calls.map(([name])=>name),['inspect','meetCreate','personalCreate','meetList','meetInspect',...actions.map(()=> 'meetReply')]);
  assert.deepEqual(h.calls.filter(([name])=>name==='meetReply').map(call=>call[3]),actions);
 });
}

test('без баннера и отдельных кнопок режим чтения продолжает блокировать обработчики',async()=>{
 const h=await harness({omit:['writeWarning','previewCreate','pPreview']});
 await submit(h,'newForm');await h.$('tabPersonal').onclick();await submit(h,'personalForm');
 await h.loadInvite();assert.deepEqual(h.replyButtons().map(b=>b.dataset.action),actions);h.assertMode(true);
 for(const button of h.replyButtons())await button.onclick();
 assert.equal(h.$('status').textContent,'');
 assert.deepEqual(h.calls.map(([name])=>name),['inspect','meetList','meetInspect']);
});

test('без контейнера кнопок приглашение открывается без ошибки',async()=>{
 const h=await harness({omit:['verbs']});
 await h.loadInvite();h.assertMode(true);
 assert.match(h.$('details').textContent,/Встреча/);assert.equal(h.$('status').textContent,'');
 assert.deepEqual(h.calls.map(([name])=>name),['inspect','meetList','meetInspect']);
});

test('смена ящика обновляет режим в обе стороны, непустой черновик ждёт подтверждения',async()=>{
 const inspected=[];
 const h=await harness({keys:boxes,describe:key=>{inspected.push(key);return key===boxes[1]?{}:{writeWarning:warning};}});
 await h.selectOwner(boxes[0]);h.assertMode(true);
 fill(h);await h.selectOwner(boxes[1]);
 assert.equal(h.$('switchNotice').hidden,false);assert.deepEqual(inspected,['',boxes[0]]);h.assertMode(true);
 await h.$('switchConfirm').onclick();h.assertMode(false);
 assert.equal(h.$('writeWarning').hidden,true);assert.equal(h.$('writeWarning').textContent,'');
 await h.loadInvite();h.assertMode(false);
 await h.selectOwner(boxes[0]);await h.loadInvite();h.assertMode(true);
 assert.deepEqual(inspected,['',...boxes,boxes[0]]);assert.deepEqual(h.reasonNodes(),['writeWarning']);
});

test('пустой список ящиков не вызывает повторный inspect или чтение встреч',async()=>{
 const h=await harness({keys:[]});
 await h.selectOwner('');await h.$('tabReply').onclick();await h.$('tabNew').onclick();
 assert.deepEqual(h.calls,[['inspect']]);h.assertMode(true);
});
