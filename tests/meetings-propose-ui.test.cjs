// tests/meetings-propose-ui.test.cjs — «предложить другое время» в панели приглашений (xpi/meetings.js), DOM-проба.
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
const tick=()=>new Promise(r=>setTimeout(r,0));
function harness(opts={}){
  const els=new Map();
  function el(id){return{value:'',textContent:'',hidden:false,disabled:false,checked:false,dataset:{},children:[],append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},setAttribute(){},addEventListener(n,f){this['on'+n]=f},querySelectorAll(){return[]},classList:{toggle(){}},focus(){}}}
  function $(id){if(!els.has(id))els.set(id,el(id));return els.get(id)}
  const document={createElement:()=>el(),querySelectorAll:()=>[],getElementById:$};
  const calls={meetInspect:0,meetReply:0,meetConfirm:0,meetList:0};const seen=[];
  const info=(o={})=>({owner:'a@dept.invalid',subject:'Совещание',organizer:'boss@dept.invalid',start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',actions:['accept','decline'],status:'NeedsAction',attachments:null,proposable:true,...o});
  const api={inspect:async()=>({cfg:{endpoint:'https://mail.dept.invalid/EWS/Exchange.asmx',domains:['dept.invalid'],auth:'system'},calendars:[{key:'a@dept.invalid',mail:'a@dept.invalid'}]}),
    meetList:async()=>{calls.meetList++;return[]},
    meetInspect:async(k,s)=>{calls.meetInspect++;return opts.info?opts.info():info()},
    meetReply:async(k,s,a,p)=>{calls.meetReply++;seen.push({k,s,a,p});return{kind:'reply',owner:k,action:a,subject:'Совещание',start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',recipients:['boss@dept.invalid'],...(p?{proposal:p}:{}),token:'tok-r'}},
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
  return{$,calls,seen,open,verb,els};
}
test('без ProposeNewTime блок предложения скрыт и в предпросмотр уходит только действие',async()=>{
  const h=harness({info:()=>({owner:'a@dept.invalid',subject:'Совещание',organizer:'boss@dept.invalid',start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',actions:['accept'],status:'NeedsAction',proposable:false})});
  await h.open();assert.equal(h.$('proposeBox').hidden,true,'блок скрыт');
  await h.verb(0);assert.equal(h.calls.meetReply,1);
  assert.equal(h.seen[0].p,undefined,'предложение не передаётся');
});
test('с ProposeNewTime блок виден, время приглашения подставлено в местном виде',async()=>{
  const h=harness();await h.open();
  assert.equal(h.$('proposeBox').hidden,false);assert.equal(h.$('proposeOn').checked,false);
  const s=new Date('2030-02-01T09:00:00.000Z');
  const p=x=>String(x).padStart(2,'0');
  const want=`${s.getFullYear()}-${p(s.getMonth()+1)}-${p(s.getDate())}T${p(s.getHours())}:${p(s.getMinutes())}`;
  assert.equal(h.$('proposeStart').value,want);assert.equal(h.$('proposeEnd').value!=='',true);
});
test('снятый чекбокс — предложения нет; отмеченный — уходит вместе с ответом, без отправки',async()=>{
  const h=harness();await h.open();
  await h.verb(0);assert.equal(h.seen[0].p,undefined,'по умолчанию без предложения');
  h.$('proposeOn').checked=true;h.$('proposeStart').value='2030-02-01T14:00';h.$('proposeEnd').value='2030-02-01T15:00';h.$('proposeComment').value='  после обеда  ';
  await h.verb(0);
  const p=h.seen[1].p;assert.ok(p,'предложение передано');
  assert.match(p.start,/^2030-02-01T\d\d:00:00\.000Z$/);assert.ok(Date.parse(p.end)>Date.parse(p.start));
  assert.equal(p.comment,'после обеда','комментарий обрезан');
  assert.equal(h.calls.meetConfirm,0,'предпросмотр ничего не отправляет');
});
test('сводка показывает строку «Предложу другое время» и кнопку ответа',async()=>{
  const h=harness();await h.open();
  h.$('proposeOn').checked=true;h.$('proposeStart').value='2030-02-01T14:00';h.$('proposeEnd').value='2030-02-01T15:00';
  await h.verb(0);
  const t=h.$('reviewText').textContent,lines=t.split('\n');
  assert.ok(lines.some(l=>l.startsWith('Предложу другое время:')),t);
  assert.ok(t.includes('решает организатор'),t);
  assert.equal(h.$('send').textContent,'Отправить ответ');assert.equal(h.$('review').hidden,false);
});
test('неверные границы предложения не доходят до предпросмотра',async()=>{
  const h=harness();await h.open();
  h.$('proposeOn').checked=true;h.$('proposeStart').value='2030-02-01T15:00';h.$('proposeEnd').value='2030-02-01T14:00';
  await h.verb(0);
  assert.equal(h.calls.meetReply,0,'предпросмотр не вызывался');
  assert.match(h.$('status').textContent,/позже начала/);
});
test('смена приглашения и уход со вкладки убирают блок и сбрасывают чекбокс',async()=>{
  const h=harness();await h.open();
  h.$('proposeOn').checked=true;
  h.$('event').onchange();assert.equal(h.$('proposeBox').hidden,true);assert.equal(h.$('proposeOn').checked,false);
  await h.open();assert.equal(h.$('proposeBox').hidden,false,'повторное открытие снова показывает блок');assert.equal(h.$('proposeOn').checked,false);
});