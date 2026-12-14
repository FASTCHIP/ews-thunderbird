'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {setImmediate:settle}=require('node:timers/promises');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const filename='xpi/meetings.js';
const script=new vm.Script(readFileSync(filename,'utf8'),{filename});
const organizerFile='xpi/organizer-ui.js';
const organizer=new vm.Script(readFileSync(organizerFile,'utf8'),{filename:organizerFile});
const owner='calendar@example.invalid', account='account-a', header={id:42};
const date='2030-07-01', start=`${date}T09:00:00Z`, id='occurrence-a', audience='SendToNone';
const seriesText='Ответы на серии и отдельные экземпляры пока не поддерживаются.';
const ewsPrefix='Не удалось выполнить операцию EWS: ';
const coded=(code,message)=>Object.assign(new Error(message),{code});
const changedSeriesError=coded('SeriesUnsupported','Ответ на это приглашение не поддерживается.');

class Element {
 constructor(tag,attrs=''){
  this.tag=tag;this.attrs=attrs;this.hidden=/(?:^|\s)hidden(?:\s|$)/.test(attrs);
  this.value=this.getAttribute('value')??'';this.textContent='';this.checked=false;
  this.disabled=false;this.dataset={};this.children=[];
 }
 get selectedOptions(){return this.children.filter(node=>node.value===this.value).slice(0,1);}
 getAttribute(name){return new RegExp(`\\b${name}="([^"]*)"`).exec(this.attrs)?.[1]??null;}
 append(...nodes){this.children.push(...nodes);}
 replaceChildren(...nodes){this.children=nodes;}
 querySelectorAll(tag){return this.children.filter(node=>node.tag===tag);}
 addEventListener(name,fn){this[`on${name}`]=fn;}
}

async function open({mailError,occurrenceError,seriesClassifier}={}){
 const nodes=new Map(),calls=[];
 for(const [,tag,attrs,name] of html.matchAll(/<([\w-]+)([^>]*\bid="([^"]+)"[^>]*)>/g)){
  nodes.set(name,new Element(tag,attrs));
 }
 const $=name=>nodes.get(name)??null;
 const methods={
  inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  meetMail:()=>{throw mailError;},
  meetProposalMail:()=>null,
  refresh:()=>{},
  orgList:()=>({items:[{id,start,title:'Серия',type:'Occurrence'}],pending:[]}),
  occPending:()=>[],
  occCancelPreview:()=>{throw occurrenceError;}
 };
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный запрос API: ${String(name)}`);
  return target[name](...args);
 };}});
 const document={getElementById:$,createElement:tag=>new Element(tag),querySelectorAll:tag=>
  tag==='button'?[...nodes.values()].filter(node=>node.tag===tag):[]};
 const ctx=vm.createContext({document,location:{hash:mailError?'#mail-test':''},browser:{ewsReader:api,
  runtime:{async sendMessage(message){calls.push(['sendMessage',structuredClone(message)]);return {account,header};}}},
  RosterUI:{bind(){},clear(){}},PlannerUI:{bind(){},clearResults(){},setEdit(){}}});
 organizer.runInContext(ctx);
 script.runInContext(ctx);
 // Пока init() ждёт inspect(), подменяем только классификатор в отдельной VM.
 if(seriesClassifier)ctx.isSeriesUnsupportedError=seriesClassifier;
 await settle();
 return {$,calls,ctx};
}

const mailCalls=[['inspect'],['sendMessage',{type:'exchange-mail-context',key:'test'}],['meetMail',account,header]];
function assertSeriesRefusal({$,calls},error){
 assert.equal($('status').textContent,error.message);
 assert.equal($('review').hidden,true);
 assert.deepEqual(calls,mailCalls,'Приглашение-серия не передаётся в meetProposalMail');
}

for(const [name,error] of [
 ['код с изменённым текстом',changedSeriesError],
 ['код с обёрткой EWS',coded('SeriesUnsupported',ewsPrefix+seriesText)],
 ['прежний текст без кода',new Error(seriesText)]
]){
 test(`SeriesUnsupported: ${name}`,async()=>{
  const h=await open({mailError:error});
  await h.$('send').onclick();
  assertSeriesRefusal(h,error);
 });
}

test('SeriesUnsupported: сравнение только по тексту не проходит проверку изменённого текста',async()=>{
 const h=await open({mailError:changedSeriesError,seriesClassifier:e=>e?.message===seriesText});
 assert.deepEqual(h.calls,[...mailCalls,['meetProposalMail',account,header]]);
 assert.throws(()=>assertSeriesRefusal(h,changedSeriesError),{
  code:'ERR_ASSERTION',message:/Приглашение-серия не передаётся в meetProposalMail/
 });
});

for(const [name,error] of [
 ['посторонняя ошибка',coded('OtherError','Ошибка чтения приглашения.')],
 ['чужой код со старым текстом серии',coded('OtherError',seriesText)]
]){
 test(`#mail-: ${name} не маскируется как отказ для серии`,async()=>{
  const {$,calls}=await open({mailError:error});
  await $('send').onclick();
  assert.equal($('status').textContent,error.message);
  assert.equal($('review').hidden,true);
  assert.deepEqual(calls,[...mailCalls,['meetProposalMail',account,header]]);
 });
}

const occurrenceText=ewsPrefix+'OccurrenceUncertain';
const journalCalls=[['orgList',owner],['occPending',owner]];
for(const [name,error,uncertain] of [
 ['только код',{code:'OccurrenceUncertain'},true],
 ['код с изменённым текстом',coded('OccurrenceUncertain','Новый текст ошибки экземпляра.'),true],
 ['прежний текст без кода',new Error(occurrenceText),true],
 ['чужой код с прежним текстом',coded('OtherError',occurrenceText),false],
 ['неточный текст без кода',new Error(occurrenceText+'.'),false]
]){
 test(`OccurrenceUncertain: ${name}`,async()=>{
  const {$,calls}=await open({occurrenceError:error});
  await $('tabOrg').onclick();
  $('orgEvent').value=id;
  const [option]=$('orgEvent').selectedOptions;
  assert.equal(option?.dataset.start,start);
  assert.deepEqual(calls,[['inspect'],...journalCalls]);
  $('occDate').value=date;
  $('occAudience').value=audience;
  await $('occCancelPreview').onclick();
  await $('send').onclick();
  if(uncertain)assert.match($('occMessage').textContent,/Exchange мог применить операцию для выбранного экземпляра\. Ничего не повторяется автоматически\./);
  else assert.equal($('occMessage').textContent,'Предпросмотр экземпляра не получен. Проверьте выбранную встречу и исходную дату экземпляра. '+error.message);
  assert.equal($('review').hidden,true);
  assert.strictEqual($('orgEvent').selectedOptions[0],option);
  assert.equal($('orgPending').children.length,0);
  assert.equal($('orgPending').textContent,'');
  assert.deepEqual(calls,[['inspect'],...journalCalls,['refresh',owner],['orgList',owner],
   ['occCancelPreview',owner,id,{scope:'occurrence',date,audience}],...(uncertain?journalCalls:[])]);
 });
}

test('AttachmentUnavailable: код и обе прежние формы, но не чужой код',async()=>{
 const {ctx}=await open();
 for(const error of [coded('AttachmentUnavailable','Новый текст ошибки вложения.'),
  new Error('AttachmentUnavailable'),new Error(ewsPrefix+'AttachmentUnavailable')]){
  assert.equal(ctx.isAttachmentUnavailable(error),true);
 }
 assert.equal(ctx.isAttachmentUnavailable(coded('OtherError','AttachmentUnavailable')),false);
});
