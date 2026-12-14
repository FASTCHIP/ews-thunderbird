'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
const owner='box-1',meeting='meeting-1',otherMeeting='meeting-2';
const errorText='Не удалось прочитать встречу.';
const newerStatus='Список встреч обновлён.';

function harness(){
 const apiCalls=[],journalWrites=[],statusWrites=[],messages=[];
 let resolve,reject,text='';
 const response=new Promise((yes,no)=>{resolve=yes;reject=no;});
 const nodes={owner:{value:owner},orgEvent:{value:meeting},orgLoad:{},
  orgDetail:{hidden:true},orgAbout:{textContent:''},
  status:{get textContent(){return text;},set textContent(value){statusWrites.push(value);text=value;}}};
 const $=id=>nodes[id]??null;
 function tell(value){messages.push(value);$('status').textContent=value;}
 // Общий work очищает статус при запуске и один раз сообщает об отказе.
 async function work(fn){tell('');try{await fn();}catch(e){tell(e.message||'Ошибка EWS');}}
 const saveJournal=(...args)=>{journalWrites.push(args);};
 const api=new Proxy({orgInspect:()=>response,saveJournal},{get(target,name){return (...args)=>{
  apiCalls.push([name,...args]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный вызов API: ${String(name)}`);
  return target[name](...args);
 };}});
 const ctx=vm.createContext({$,tell,work,api,saveJournal,RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 vm.runInContext(source,ctx,{filename:'organizer-ui.js'});
 ctx.OrganizerUI.bind();
 const opened=$('orgLoad').onclick();
 assert.deepEqual(apiCalls,[['orgInspect',owner,meeting]]);
 return {$,opened,resolve,reject,reset:()=>ctx.OrganizerUI.reset(),check(expected,status,writes=expected){
  assert.deepEqual(apiCalls,[['orgInspect',owner,meeting]]);
  assert.deepEqual(journalWrites,[]);
  assert.equal($('orgDetail').hidden,true);
  assert.equal($('orgAbout').textContent,'');
  assert.deepEqual(messages,expected,'общий tell');
  assert.deepEqual(statusWrites,writes,'записи в #status');
  assert.equal($('status').textContent,status);
 }};
}

async function staysSilent(h,settle){
 h.$('status').textContent=newerStatus;
 settle();
 await h.opened;
 h.check([''],newerStatus,['',newerStatus]);
}

function refuse(h){return staysSilent(h,()=>h.reject(new Error(errorText)));}

test('запоздавший отказ после смены строки не объявляется и не открывает деталь',async()=>{
 const h=harness();
 // Смена значения без события проверяет сравнение orgEvent.
 h.$('orgEvent').value=otherMeeting;
 await refuse(h);

 const back=harness(),select=back.$('orgEvent');
 // После возврата на исходную строку устаревание видно только по поколению.
 select.value=otherMeeting;select.onchange();
 select.value=meeting;select.onchange();
 await refuse(back);
});

test('запоздавший отказ после сброса или смены ящика не объявляется',async()=>{
 const reset=harness();
 reset.reset();
 await refuse(reset);

 const mailbox=harness();
 mailbox.$('owner').value='box-2';
 await refuse(mailbox);
});

test('отказ для текущей встречи попадает в общий статус ровно один раз',async()=>{
 const h=harness();
 h.reject(new Error(errorText));
 await h.opened;
 h.check(['',errorText],errorText);
});

test('запоздавшая успешная карточка серии не открывается и не меняет статус',async()=>{
 const h=harness();
 h.$('orgEvent').value=otherMeeting;
 h.$('orgEvent').onchange();
 await staysSilent(h,()=>h.resolve({kind:'seriesReadOnly',subject:'Серия',owner,
  startLocal:'2030-07-01 09:00',endLocal:'2030-07-01 10:00',startTz:'UTC',location:'',
  recurrence:{type:'Daily',interval:1,range:{kind:'none',start:'2030-07-01'}},
  exceptions:{modified:0,deleted:0},roster:{addresses:[],resources:[]}}));
});
