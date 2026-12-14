// tests/meetings-comment-ui.test.cjs — комментарий при RSVP в панели приглашений (xpi/meetings.js), DOM-проба.
// Проверяется фактический вызов api.meetReply (5-й аргумент) и отсутствие отправки на этапе предпросмотра.
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
const tick=()=>new Promise(r=>setTimeout(r,0));
function harness(opts={}){
  const els=new Map();
  function el(id){return{value:'',textContent:'',hidden:false,disabled:false,checked:false,dataset:{},children:[],append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},setAttribute(){},addEventListener(n,f){this['on'+n]=f},querySelectorAll(){return[]},classList:{toggle(){}},focus(){}}}
  function $(id){if(!els.has(id))els.set(id,el(id));return els.get(id)}
  const document={createElement:()=>el(),querySelectorAll:()=>[],getElementById:$};
  const calls={meetInspect:0,meetReply:0,meetConfirm:0};const seen=[];
  const info=(o={})=>({owner:'a@dept.invalid',subject:'Совещание',organizer:'boss@dept.invalid',start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',actions:['accept','decline'],status:'NeedsAction',attachments:null,proposable:true,...o});
  const api={inspect:async()=>({cfg:{endpoint:'https://mail.dept.invalid/EWS/Exchange.asmx',domains:['dept.invalid'],auth:'system'},calendars:[{key:'a@dept.invalid',mail:'a@dept.invalid'}]}),
    meetList:async()=>[],
    meetInspect:async(k,s)=>{calls.meetInspect++;return opts.info?opts.info():info()},
    meetReply:async(k,s,a,p,c)=>{calls.meetReply++;seen.push({k,s,a,p,c});return{kind:'reply',owner:k,action:a,subject:'Совещание',start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',recipients:['boss@dept.invalid'],...(p?{proposal:p}:{}),...(c?{note:c}:{}),token:'tok-r'}},
    meetConfirm:async()=>{calls.meetConfirm++;return{accepted:true,verified:true,duplicate:false}},
    meetCreate:async()=>({token:'t'}),plannedCreate:async()=>({token:'t'}),personalCreate:async()=>({token:'t'}),
    availability:async()=>({rows:[],choices:[]}),refresh:async()=>{},meetMail:async()=>({}),meetContext:async()=>null,
    orgList:async()=>({items:[],pending:[]}),directorySearch:async()=>({items:[]}),roomLists:async()=>({items:[]}),roomSearch:async()=>({items:[]})};
  const RosterUI={bind(){},reset(){},clear(){},list(){return[]},rooms(){return[]},add(){},picked(){},stalePick(){},start(){},changed(){return false},draft(){return null}};
  const OrganizerUI={reset(){},bind(){},list:async()=>[],isAction:()=>false,review(){},finish:async()=>{},open:async()=>{}};
  const ctx=vm.createContext({$,document,location:{hash:''},URL,Intl,browser:{ewsReader:api,runtime:{sendMessage:async()=>({})}},api,RosterUI,OrganizerUI,setTimeout,clearTimeout});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/planner-ui.js'),'utf8'),ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/meetings.js'),'utf8'),ctx);
  const open=async(owner='a@dept.invalid')=>{$('owner').value=owner;$('refresh').onclick();await tick();$('event').value='inv-1';$('loadEvent').onclick();await tick();};
  const verb=async(i=0)=>{const b=$('verbs').children[i];assert.ok(b,'кнопка ответа '+i);b.onclick();await tick();};
  return{$,calls,seen,open,verb};
}
test('без ввода комментарий не передаётся (пятый аргумент пуст)',async()=>{
  const h=harness();await h.open();await h.verb(0);
  assert.equal(h.calls.meetReply,1);
  assert.equal(h.seen[0].p,undefined);assert.equal(h.seen[0].c,undefined);
});
test('введённый комментарий уходит пятым аргументом, обрезанный; отправки нет',async()=>{
  const h=harness();await h.open();
  h.$('replyComment').value='  согласен, но опоздаю  ';
  await h.verb(0);
  assert.equal(h.seen[0].c,'согласен, но опоздаю');
  assert.equal(h.seen[0].p,undefined);
  assert.equal(h.calls.meetConfirm,0,'предпросмотр ничего не отправляет');
});
test('пробельный комментарий равен отсутствию комментария',async()=>{
  const h=harness();await h.open();h.$('replyComment').value='   \n  ';
  await h.verb(0);assert.equal(h.seen[0].c,undefined);
});
test('комментарий длиннее 1024 не доходит до предпросмотра',async()=>{
  const h=harness();await h.open();h.$('replyComment').value='x'.repeat(1025);
  await h.verb(0);
  assert.equal(h.calls.meetReply,0,'предпросмотр не вызывался');
  assert.match(h.$('status').textContent,/1024/);
});
test('включённое предложение скрывает поле комментария и текст идёт только в предложении',async()=>{
  const h=harness();await h.open();
  assert.equal(h.$('replyCommentRow').hidden,false,'по умолчанию поле видно');
  h.$('proposeOn').checked=true;h.$('proposeOn').onchange();
  assert.equal(h.$('replyCommentRow').hidden,true,'при предложении поле скрыто');
  h.$('proposeStart').value='2030-02-01T14:00';h.$('proposeEnd').value='2030-02-01T15:00';h.$('proposeComment').value='в блоке';
  h.$('replyComment').value='посторонний текст';
  await h.verb(0);
  assert.ok(h.seen[0].p,'предложение передано');
  assert.equal(h.seen[0].p.comment,'в блоке','текст берётся из блока предложения');
  assert.equal(h.seen[0].c,undefined,'второй источник Body не передаётся');
  h.$('proposeOn').checked=false;h.$('proposeOn').onchange();
  assert.equal(h.$('replyCommentRow').hidden,false,'снятие галочки возвращает поле');
});
test('граница 1024 символа проходит, текст уходит целиком',async()=>{
  const h=harness();await h.open();const big='я'.repeat(1024);h.$('replyComment').value=big;
  await h.verb(0);
  assert.equal(h.calls.meetReply,1);assert.equal(h.seen[0].c,big);
});
test('переключение предложения туда и обратно не теряет набранный текст',async()=>{
  const h=harness();await h.open();h.$('replyComment').value='сохранить меня';
  h.$('proposeOn').checked=true;h.$('proposeOn').onchange();
  assert.equal(h.$('replyComment').value,'сохранить меня','текст не стирается при скрытии');
  h.$('proposeOn').checked=false;h.$('proposeOn').onchange();
  await h.verb(0);
  assert.equal(h.seen[0].c,'сохранить меня','после возврата текст снова уходит в ответ');
  assert.equal(h.seen[0].p,undefined);
});
test('сводка показывает строку комментария и «Отправить ответ»',async()=>{
  const h=harness();await h.open();h.$('replyComment').value='не смогу';
  await h.verb(0);
  const t=h.$('reviewText').textContent;
  assert.ok(t.split('\n').some(l=>l==='Комментарий к ответу: не смогу'),t);
  assert.equal(h.$('send').textContent,'Отправить ответ');
});
test('смена приглашения очищает комментарий; поле комментария только у загруженного приглашения',async()=>{
  const h=harness();await h.open();
  h.$('replyComment').value='черновик';h.$('proposeOn').checked=true;h.$('proposeOn').onchange();
  h.$('event').onchange();
  assert.equal(h.$('replyComment').value,'');
  assert.equal(h.$('replyCommentRow').hidden,true,'пока приглашение не загружено, комментировать нечего');
  await h.open();assert.equal(h.$('replyComment').value,'');assert.equal(h.$('replyCommentRow').hidden,false);
});