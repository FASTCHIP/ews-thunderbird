'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
const owner='box-1',row='occurrence-1',master='master-1';
const original='Старая тема',changed='Новая тема';
const listCalls=[['orgList',owner],['occPending',owner]];
const inspectCall=['orgInspect',owner,row];
const recoverCall=['orgRecover',owner,master];
const preview='orgMasterPreviewBtn';

function element(){return {value:'',textContent:'',hidden:false,disabled:false,dataset:{},children:[],
 append(node){this.children.push(node);},replaceChildren(){this.children=[];},addEventListener(){},
 setAttribute(name,value){(this.attrs??=new Map()).set(String(name),String(value));},
 getAttribute(name){return this.attrs?.get(String(name))??null;},
 removeAttribute(name){this.attrs?.delete(String(name));}};}

async function setup(reply,{recoveries=1,pageLock=false,kind='masterChange'}={}){
 const nodes=Object.fromEntries(['owner','status','writeWarning','orgEvent','orgPending','orgDetail',
  'orgAbout','orgLoad','orgMasterEdit',preview].map(id=>[id,element()]));
 const $=id=>nodes[id]??null,select=$('orgEvent');
 Object.defineProperties(select,{
  value:{get(){return this.selection??this.children[0]?.value??'';},
   set(value){this.selection=this.children.some(node=>node.value===value)?value:'';}},
  selectedOptions:{get(){return this.children.filter(node=>node.value===this.value);}}
 });
 select.replaceChildren=function(){this.children=[];this.selection=undefined;};
 $('owner').value=owner;
 const calls=[],writes={orgMasterConfirm:0,confirm:0};
 let pending=true,finishRecovery;
 const recoveryResult=new Promise(resolve=>{finishRecovery=()=>resolve(reply);});
 const item=id=>({id,type:'Occurrence',title:original,start:'2030-07-01T09:00:00Z'});
 const occurrence=kind.startsWith('occ');
 const methods={
  orgList:()=>({items:[item('other-1'),item(row)],pending:pending&&!occurrence?[{id:master,kind}]:[]}),
  occPending:()=>pending&&occurrence?[{id:master,kind,index:1,date:'2030-07-01'}]:[],
  occRecover:()=>recoveryResult,
  orgInspect:()=>({kind:'seriesReadOnly',id:master,stamp:'a'.repeat(64),owner,
   subject:!pending&&reply.verified?changed:original,canChange:!pending,...(pending?{pending:true}:{}),
   startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',
   recurrence:{type:'Daily',interval:1,range:{kind:'none',start:'2030-07-01'}},
   exceptions:{modified:0,deleted:0},roster:{addresses:[],resources:[]}}),
  async orgRecover(){const result=await recoveryResult;pending=--recoveries>0;return result;}
 };
 const api=new Proxy({}, {get(_target,name){return async(...args)=>{
  calls.push([name,...structuredClone(args)]);
  if(Object.hasOwn(writes,name))writes[name]++;
  if(Object.hasOwn(methods,name))return methods[name](...args);
  assert.fail(`Неожиданный вызов API: ${String(name)}`);
 };}});
 const ctx=vm.createContext({$,api,document:{createElement:element},work:fn=>fn(),
  tell:text=>{$('status').textContent=text;},localInstant:d=>d.toLocaleString(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 if(pageLock){
  const page=readFileSync('xpi/meetings.js','utf8');
  const start=page.indexOf('function lock(on){'),end=page.indexOf('function dates(',start);
  assert.ok(start>=0&&end>start);
  ctx.document.querySelectorAll=selector=>selector==='button'
   ?$('orgPending').children.flatMap(box=>box.children):[];
  vm.runInContext(`let busy=false,fromMessage=false,pending=null,pendingAttachmentFocus=null,personalBrowser=null,personalRecovery=null;
   function syncPersonalRecurrenceDisabled(){} function syncMeetingRecurrenceDisabled(){} function syncMeetingDates(){} function tellOccurrence(){}
   ${page.slice(start,end)}`,ctx,{filename:'meetings.js'});
 }
 vm.runInContext(source,ctx,{filename:'organizer-ui.js'});
 ctx.OrganizerUI.bind();await ctx.OrganizerUI.list();select.value=row;
 await $('orgLoad').onclick();
 return {$,calls,writes,finishRecovery};
}

for(const [name,reply,subject,text] of [
 ['retry',{applied:false,retry:true},original,
  'Изменение всей серии не применилось. Можно проверить заново без повторной отправки.'],
 ['verified',{verified:true,kind:'masterChange'},changed,
  'Изменение всей серии подтверждено чтением Exchange. Повторной отправки не было.']
])test(`Проверка из списка (${name}) один раз переоткрывает выбранный экземпляр`,async()=>{
 const {$,calls,writes,finishRecovery}=await setup(reply);
 const button=$('orgPending').children[0]?.children[0];
 assert.equal(button?.textContent,'Проверить без повторной отправки');
 assert.equal(button.disabled,false);
 assert.equal($('orgDetail').hidden,false);
 assert.equal($(preview).disabled,true);
 assert.deepEqual(calls,[...listCalls,inspectCall]);

 const first=button.onclick(),duplicate=button.onclick();
 const whileWaiting=calls.slice();
 finishRecovery();
 await Promise.all([first,duplicate]);
 assert.deepEqual(whileWaiting,[...listCalls,inspectCall,recoverCall]);
 assert.deepEqual($('orgPending').children,[]);
 await button.onclick();
 assert.deepEqual(calls,[...listCalls,inspectCall,recoverCall,...listCalls,inspectCall]);
 assert.deepEqual(writes,{orgMasterConfirm:0,confirm:0});
 assert.equal($('orgEvent').value,row);
 assert.equal($('orgDetail').hidden,false);
 assert.equal($(preview).disabled,false);
 assert.ok($('orgAbout').textContent.split('\n').includes(`Тема: ${subject}`));
 assert.equal($('status').hidden,false);
 assert.equal($('status').textContent,text);
});

test('Без ChangeKey карточка и редактор закрываются с сообщением о неопределённом результате',async t=>{
 const {$,calls,finishRecovery}=await setup({verified:false,missingChangeKey:true});
 const button=$('orgPending').children[0].children[0];
 const initial=[...listCalls,inspectCall];
 assert.deepEqual(calls,initial);
 assert.equal($('orgDetail').hidden,false);
 assert.equal($('orgMasterEdit').hidden,false);

 const check=button.onclick();
 finishRecovery();
 await check;

 assert.equal($('status').textContent,
  'Exchange не вернул ChangeKey серии — результат не подтверждён. Повторной отправки не было.');
 assert.equal($('orgDetail').hidden,true);
 assert.equal($('orgMasterEdit').hidden,true);
 assert.equal(calls.filter(([name])=>name==='orgMasterConfirm').length,0);
 assert.equal(calls.filter(([name])=>name==='orgMasterPreview').length,0);
 await t.test('Список перечитывается один раз, карточка не переоткрывается',()=>{
  // Ветка missingChangeKey идёт через reloadAndReport: reset + list + сообщение, но без orgInspect.
  assert.deepEqual(calls,[...initial,recoverCall,...listCalls]);
  assert.equal(calls.filter(([name])=>name==='orgInspect').length,1,'Карточку никто не переоткрывает');
 });
});

test('Сохранённый обработчик удалённой кнопки не начинает проверку и не закрывает карточку',async()=>{
 const {$,calls,finishRecovery}=await setup({verified:true,kind:'masterChange'});
 const check=$('orgPending').children[0].children[0].onclick;
 $('orgPending').replaceChildren();
 finishRecovery();
 await check();
 assert.deepEqual(calls,[...listCalls,inspectCall]);
 assert.equal($('orgDetail').hidden,false);
});

for(const kind of ['change','cancel','masterChange','occChange','occCancel'])
test(`Проверка ${kind}: один запрос, поздний ответ не сбрасывает заново открытую карточку`,async()=>{
 const {$,calls,finishRecovery}=await setup({verified:true,applied:true,kind},{kind});
 const check=$('orgPending').children[0].children[0].onclick;
 const first=check(),duplicate=check();
 await $('orgLoad').onclick();
 finishRecovery();
 await Promise.all([first,duplicate]);
 const read=kind.startsWith('occ')?['occRecover',owner,master,1,'2030-07-01']:recoverCall;
 assert.deepEqual(calls,[...listCalls,inspectCall,read,inspectCall]);
 assert.equal($('orgDetail').hidden,false);
 assert.equal($('orgEvent').value,row);
});

test('Повторный клик ждёт новой кнопки из обновлённого списка',async()=>{
 const {$,calls,finishRecovery}=await setup({applied:false,retry:true},{recoveries:2,pageLock:true});
 const old=$('orgPending').children[0].children[0];
 const initial=[...listCalls,inspectCall];
 const waiting=[...initial,recoverCall];
 const reopened=[...waiting,...listCalls,inspectCall];
 assert.deepEqual(calls,initial);
 assert.equal(old.disabled,false);

 const first=old.onclick();
 await old.onclick();
 assert.equal(old.disabled,true);
 assert.deepEqual(calls,waiting);
 finishRecovery();
 await first;

 const fresh=$('orgPending').children[0].children[0];
 assert.notEqual(fresh,old);
 assert.equal(old.disabled,true);
 assert.equal(fresh.disabled,false);
 assert.deepEqual(calls,reopened);
 await old.onclick();
 assert.deepEqual(calls,reopened);
 await fresh.onclick();
 assert.deepEqual(calls,[...reopened,recoverCall,...listCalls,inspectCall]);
 assert.equal(calls.filter(([name])=>name==='orgMasterConfirm').length,0);
 assert.equal(calls.filter(([name])=>name==='orgMasterPreview').length,0);
});
