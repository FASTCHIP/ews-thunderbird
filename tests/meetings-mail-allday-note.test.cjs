'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {setImmediate:settle}=require('node:timers/promises');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const filename='xpi/meetings.js',code=readFileSync(filename,'utf8');
const script=new vm.Script(code,{filename});
const dependencies=['core','meeting-wire','meeting-controller'].map(name=>{
 const filename=`xpi/${name}.js`;
 return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
const note='Из письма: если встреча на весь день, без связанной записи календаря это не определить — сверьте дату в календаре.';
const key='a',owner='a@example.invalid',organizer='organizer@example.invalid',subject='Совещание';
const start='2030-07-31T00:00:00Z',end='2030-08-03T00:00:00Z';
const mailSource={kind:'request',internetId:'<invite@example.invalid>'};
const calendarSource={kind:'calendar',id:'event-1'};
const mailCalls=[['inspect'],['sendMessage',{type:'exchange-mail-context',key:'test'}],['meetMail',key,mailSource.internetId]];
const calendarCalls=[['inspect'],['meetContext','test'],['meetInspect',key,calendarSource]];

function el(tag,hidden=false){
 return {tag,hidden,value:'',textContent:'',disabled:false,checked:false,dataset:{},children:[],
  append(node){this.children.push(node);},replaceChildren(){this.children=[];this.value='';},
  querySelectorAll(tag){return this.children.filter(node=>node.tag===tag);}};
}
async function open({mail=true,allDay=false,program=script,processed=false,instants={start,end},
 allDayDates={start:'2030-07-31',end:'2030-08-03'},letterDates}={}){
 const nodes=new Map(),calls=[],writes=[],faults=[],results={};
 for(const [,tag,attrs,id] of html.matchAll(/<([\w-]+)([^>]*\bid="([^"]+)"[^>]*)>/g)){
  nodes.set(id,el(tag,/(?:^|\s)hidden(?:\s|$)/.test(attrs)));
 }
 const $=id=>nodes.get(id)??null;
 const document={getElementById:$,createElement:el,querySelectorAll(selector){
  const elements=[...nodes.values(),...$('verbs').children];
  return elements.filter(e=>selector==='button'?e.tag==='button':['input','select','textarea'].includes(e.tag)&&e!==$('owner'));
 }};
 const event={...calendarSource,ck:'ck-event',folder:'calendar',uid:'uid-1',subject,...instants,org:organizer,
  guests:[owner],isMeeting:true,itemType:'Single',mine:'NeedsAction',actions:['accept'],proposable:true};
 const request={...event,...mailSource,id:'request-1',ck:'ck-request',folder:'inbox',
  processed,attachments:{unparsed:true}};
 if(letterDates)request.allDayDates=letterDates;
 function linkAllDay(){request.link=event.id;event.allDay=true;event.allDayDates=allDayDates;}
 if(allDay)linkAllDay();
 const box={key,email:owner,ready:true,rows:[event],c:{getProperty:()=>false}};
 const methods={inspect:()=>({calendars:[{key,mail:owner}]}),
  meetContext:()=>({kind:'reply',key,id:event.id}),
  meetMail:(...args)=>ctl.mailSource(...args),meetInspect:(...args)=>ctl.inspectInvitation(...args),
  meetReply:(...args)=>ctl.previewReply(...args),meetConfirm:token=>ctl.confirm(token)};
 const api=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push([name,...structuredClone(args)]);
  assert.ok(Object.hasOwn(target,name),`Неожиданный запрос API: ${String(name)}`);
  try{return results[name]=await target[name](...args);}catch(e){faults.push(e.code);throw e;}
 };}});
 const ctx=vm.createContext({document,location:{hash:mail?'#mail-test':'#ctx-test'},browser:{ewsReader:api,
  runtime:{async sendMessage(message){calls.push(['sendMessage',structuredClone(message)]);return {account:key,header:mailSource.internetId};}}},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){},wallState(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
 for(const dependency of dependencies)dependency.runInContext(ctx);
 const ctl=new ctx.MeetingController({binding:k=>k===key?box:null,forAccount:a=>a===key?box:null,
  offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>null,
  hash:v=>v,uuid:()=> 'preview',readJournal:async()=>({}),saveJournal:async()=>{writes.push('saveJournal');},
  async call(_box,_auth,op,id){
   if(op==='GetFolder')return id;
   if(op==='FindItem')return {id:request.id};
   if(op==='GetItem'&&id===request.id)return request;
   if(op==='GetItem'&&id===event.id)return event;
   writes.push(op);assert.fail(`Неожиданный запрос EWS: ${op}`);
  }});
 ctl.W={...ctl.W,folderRequest:folder=>folder,parseFolder:(_p,result)=>result,find:()=>null,
  found:(_p,result)=>result,detailsRequest:id=>id,details:(_p,result)=>result};
 program.runInContext(ctx);
 await settle();
 const check=(...expected)=>{
  assert.deepEqual(calls.splice(0),expected);
  assert.deepEqual(writes,[]);
 };
 check(...(mail?mailCalls:calendarCalls));
 assert.equal($('status').textContent,'');
 assert.equal($('replyPanel').hidden,false);
 return {$,check,faults,linkAllDay,results,previews:ctl.previews,accept:$('verbs').children.find(b=>b.dataset.action==='accept')};
}

const offsets=new Intl.DateTimeFormat('en-US',{timeZoneName:'longOffset'});
function localTime(value){
 const date=new Date(value);
 const offset=offsets.formatToParts(date).find(part=>part.type==='timeZoneName').value;
 return `${date.toLocaleString()} ${offset==='GMT'?'UTC+00:00':offset.replace(/^GMT/,'UTC')}`;
}
const timedLine=`${localTime(start)} — ${localTime(end)} (часовой пояс компьютера: ${Intl.DateTimeFormat().resolvedOptions().timeZone})`;
function expectCard(h,lines,message){
 assert.deepEqual(h.$('details').textContent.split('\n'),lines,message);
}
const baseLines=line=>[subject,`Организатор: ${organizer}`,line,`Отвечает: ${owner}`];
const attachmentLine='Вложения: есть, сведения о них не получены.';
const unknownMailCard=h=>expectCard(h,[...baseLines(timedLine),attachmentLine,note],'(б) карточка из письма без allDay');
const calendarCard=h=>expectCard(h,baseLines(timedLine),'(в) карточка из календаря без allDay');

test('(а) В письме с allDay:true видны только даты, без предупреждения',async()=>{
 const h=await open({allDay:true});
 expectCard(h,[...baseLines('2030-07-31 — 2030-08-02 (весь день)'),attachmentLine]);
 assert.equal(h.$('proposeBox').hidden,true);
 assert.equal(h.$('proposeAllDayNote').hidden,false);
});
for(const processed of [false,true]){
 for(const missing of [false,true]){
  test(`Даты связанной встречи в карточке и ответе: processed=${processed}, ${missing?'нет дат':'даты календаря'}`,async()=>{
   const instants={start:'2030-07-30T21:00:00Z',end:'2030-08-02T21:00:00Z'};
   const h=await open({allDay:true,processed,instants,letterDates:{start:'2030-08-01',end:'2030-08-04'},
    ...(missing?{allDayDates:null}:{})});
   const {$,accept,results}=h;
   const card=$('details').textContent.split('\n');
   assert.equal($('proposeBox').hidden,true);
   assert.equal($('proposeAllDayNote').hidden,false);
   assert.ok(accept);
   await accept.onclick();h.check(['meetReply',key,mailSource,'accept',undefined,undefined]);
   assert.deepEqual(h.faults,[]);
   assert.equal($('review').hidden,false,$('status').textContent);
   for(const {start,end} of [results.meetMail.info,results.meetReply])assert.deepEqual({start,end},instants);
   const intent=h.previews.get(results.meetReply.token);
   assert.equal(intent.proposal,undefined);
   assert.equal(results.meetReply.proposal,undefined);
   assert.deepEqual(JSON.parse(intent.stamp).slice(7,9),[instants.start,instants.end]);
   assert.equal(JSON.parse(intent.alias)[3],instants.start);
   const line=missing?'— (весь день)':'2030-07-31 — 2030-08-02 (весь день)';
   assert.deepEqual({card,preview:$('reviewText').textContent.split('\n')[3]},
    {card:[...baseLines(line),attachmentLine],preview:line});
  });
 }
}
test('(б) В письме без allDay предупреждение добавляется после прежних строк',async()=>{
 unknownMailCard(await open());
});
test('(в) В календаре без allDay предупреждения нет',async()=>{
 calendarCard(await open({mail:false}));
});
test('(г) Неизвестный allDay не блокирует предпросмотр предложения и не разрешает запись',async()=>{
 const h=await open(),{$,accept,check}=h;
 assert.ok(accept);
 assert.equal($('proposeBox').hidden,false);
 $('proposeOn').checked=true;$('proposeOn').onchange();
 const localStart='2030-08-01T10:00',localEnd='2030-08-01T11:00';
 $('proposeStart').value=localStart;$('proposeEnd').value=localEnd;
 $('proposeComment').value='Удобнее утром';
 const proposal={start:new Date(localStart).toISOString(),end:new Date(localEnd).toISOString(),comment:'Удобнее утром'};
 const previewCall=['meetReply',key,mailSource,'accept',proposal,undefined];
 await accept.onclick();check(previewCall);
 assert.deepEqual(h.faults,[]);
 assert.equal($('review').hidden,false,$('status').textContent);
 assert.match($('reviewText').textContent,/^Предложу другое время: /m);
 const reviewLine=$('reviewText').textContent.split('\n')[3];
 $('cancel').onclick();await $('send').onclick();check();

 // Если при повторном чтении уже есть связанная встреча на весь день, действует прежний барьер.
 h.linkAllDay();
 await accept.onclick();check(previewCall);
 assert.deepEqual(h.faults,['ProposeAllDay']);
 assert.equal($('review').hidden,true);
 await $('send').onclick();check();
 assert.equal(reviewLine,timedLine);
});
test('(д) Сброс очищает карточку и отключает её старое действие',async()=>{
 const h=await open();
 unknownMailCard(h);
 h.$('event').onchange();
 assert.equal(h.$('details').textContent,'');
 assert.deepEqual(h.$('verbs').children,[]);
 await h.accept.onclick();await h.$('send').onclick();h.check();
});

test('Негативный контроль: проверки (б) и (в) отклоняют ошибочную отрисовку',async()=>{
 const addition="+(s.kind==='request'&&info.allDay!==true?'\\n"+note+"':'')";
 assert.ok(code.includes(addition),'Не найдена строка предупреждения в карточке');
 const withoutNote=new vm.Script(code.replace(addition,''),{filename});
 const calendarToo=new vm.Script(code.replace(addition,addition.replace("s.kind==='request'&&",'')),{filename});
 const mail=await open({program:withoutNote}),calendar=await open({mail:false,program:calendarToo});
 assert.throws(()=>unknownMailCard(mail),{name:'AssertionError',message:/\(б\)/});
 assert.throws(()=>calendarCard(calendar),{name:'AssertionError',message:/\(в\)/});
});
