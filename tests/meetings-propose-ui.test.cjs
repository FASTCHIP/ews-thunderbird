// tests/meetings-propose-ui.test.cjs — «предложить другое время» в панели приглашений (xpi/meetings.js), DOM-проба.
const {test}=require('node:test');const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
const tick=()=>new Promise(r=>setTimeout(r,0));
const zone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
function inZone(tz,run){
  return async()=>{
    const previous=process.env.TZ,originalZone=zone();
    try{
      process.env.TZ=tz;
      if(tz==='Asia/Kathmandu')assert.match(zone(),/^Asia\/Kath?mandu$/);
      else assert.equal(zone(),tz);
      await run();
    }finally{
      process.env.TZ=previous??originalZone;
      if(previous===undefined)delete process.env.TZ;
      assert.equal(zone(),originalZone);
    }
  };
}
const localTest=(name,run)=>test(name,inZone(zone(),run));
test('предложение при переводе часов показывает оба смещения; отмена не отправляет ответ',inZone('America/New_York',async()=>{
  const h=harness();await h.open();
  h.$('proposeOn').checked=true;h.$('proposeStart').value='2026-11-01T00:30';h.$('proposeEnd').value='2026-11-01T02:30';
  await h.verb();
  assert.equal(h.calls.meetReply,1);
  const {start,end}=h.seen[0].p;
  assert.deepEqual([start,end],['2026-11-01T04:30:00.000Z','2026-11-01T07:30:00.000Z']);
  assert.equal(h.$('review').hidden,false);
  const line=h.$('reviewText').textContent.split('\n').find(l=>l.startsWith('Предложу другое время:'));
  h.$('cancel').onclick();await tick();
  assert.equal(h.$('review').hidden,true);
  assert.equal(h.calls.meetConfirm,0);
  assert.equal(line,`Предложу другое время: ${new Date(start).toLocaleString()} UTC-04:00 — ${new Date(end).toLocaleString()} UTC-05:00 (часовой пояс компьютера: America/New_York) (решает организатор; этот ответ тоже уйдёт)`);
}));
test('повторяющееся время предложения отклоняется до meetReply',inZone('America/New_York',async()=>{
  const h=harness();await h.open();
  h.$('proposeOn').checked=true;h.$('proposeStart').value='2026-11-01T01:30';h.$('proposeEnd').value='2026-11-01T02:30';
  await h.verb();
  assert.equal(h.calls.meetReply,0);
  assert.match(h.$('status').textContent,/встречается дважды/);
}));
function harness(opts={}){
  const els=new Map();
  const focusLog=[];
  function el(id){return{value:'',textContent:'',hidden:id==='review',disabled:false,checked:false,dataset:{},children:[],append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},setAttribute(){},addEventListener(n,f){this['on'+n]=f},querySelectorAll(selector){return id==='verbs'&&selector==='button'?this.children:[]},classList:{toggle(){}},
    focus(){
      focusLog.push({target:this,disabled:this.disabled,locked:$('send').disabled||$('cancel').disabled,
        controlsHidden:$('controls').hidden,reviewHidden:$('review').hidden,text:$('reviewText').textContent});
      if(!this.disabled)document.activeElement=this;
    }}}
  function $(id){if(!els.has(id))els.set(id,el(id));return els.get(id)}
  const document={body:el(),createElement:()=>el(),getElementById:$,
    querySelectorAll:selector=>selector==='button'?[$('send'),$('cancel'),...$('verbs').children]:[]};
  document.activeElement=document.body;
  let controlsHidden=false;
  Object.defineProperty($('controls'),'hidden',{get:()=>controlsHidden,set(value){
    controlsHidden=value;
    if(value&&($('verbs').children.includes(document.activeElement)||$('controls').children.includes(document.activeElement)))document.activeElement=document.body;
  }});
  const calls={meetInspect:0,meetReply:0,meetConfirm:0,meetList:0};const seen=[];
  const info=(o={})=>({owner:'a@dept.invalid',subject:'Совещание',organizer:'boss@dept.invalid',start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',actions:['accept','decline'],status:'NeedsAction',attachments:null,proposable:true,...o});
  const api={inspect:async()=>({cfg:{endpoint:'https://mail.dept.invalid/EWS/Exchange.asmx',domains:['dept.invalid'],auth:'system'},calendars:[{key:'a@dept.invalid',mail:'a@dept.invalid'}]}),
    meetList:async()=>{calls.meetList++;return[]},
    meetInspect:async(k,s)=>{calls.meetInspect++;return opts.info?opts.info():info()},
    meetReply:async(k,s,a,p)=>{calls.meetReply++;seen.push({k,s,a,p});if(opts.replyGate)await opts.replyGate;return{kind:'reply',owner:k,action:a,subject:'Совещание',start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',recipients:['boss@dept.invalid'],...(p?{proposal:p}:{}),token:'tok-r'}},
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
  return{$,calls,seen,open,verb,els,document,focusLog,unlock:()=>vm.runInContext('lock(false)',ctx)};
}
const alternative=['2030-02-04T14:15','2030-02-04T15:45','  после обеда  '];
const proposalFields=['proposeStart','proposeEnd','proposeComment'];
async function startDecline(replyGate){
  const h=harness({replyGate});await h.open();
  const {$,focusLog}=h,button=$('verbs').children[1];
  assert.equal(button.dataset.action,'decline');assert.equal(button.disabled,false);
  $('proposeOn').checked=true;$('proposeOn').onchange();
  proposalFields.forEach((id,i)=>{$(id).value=alternative[i]});
  button.focus();focusLog.length=0;
  const done=button.onclick();
  assert.equal(button.disabled,true);assert.equal($('send').disabled,true);
  await tick();
  assert.equal(h.calls.meetReply,1);
  const {a,p}=h.seen[0];assert.equal(a,'decline');
  assert.deepEqual([p.start,p.end,p.comment],[new Date(alternative[0]).toISOString(),new Date(alternative[1]).toISOString(),alternative[2].trim()]);
  return {...h,button,done};
}
localTest('другое время: после разблокировки заголовок получает фокус один раз с готовой сводкой',async()=>{
  const h=await startDecline();await h.done;
  const {$,focusLog,document}=h;
  assert.equal(focusLog.length,1);
  const f=focusLog[0];assert.equal(f.target,$('reviewHeading'));assert.equal(document.activeElement,f.target);
  assert.equal(f.locked,false);assert.equal(f.controlsHidden,true);assert.equal(f.reviewHidden,false);
  const line=f.text.split('\n').find(l=>l.startsWith('Предложу другое время:'));
  for(const time of alternative.slice(0,2))assert.ok(line?.includes(new Date(time).toLocaleString()),f.text);
  h.unlock();await tick();assert.equal(focusLog.length,1);assert.equal(h.calls.meetConfirm,0);
});
localTest('другое время: Назад возвращает фокус на вторую кнопку и сохраняет поля без отправки',async()=>{
  const h=await startDecline();await h.done;
  const {$,button,focusLog,document}=h;
  assert.equal($('review').hidden,false);assert.equal($('cancel').disabled,false);
  $('cancel').focus();focusLog.length=0;$('cancel').onclick();await tick();
  assert.equal($('review').hidden,true);assert.equal($('controls').hidden,false);
  assert.equal($('proposeOn').checked,true);assert.deepEqual(proposalFields.map(id=>$(id).value),alternative);
  assert.equal(h.calls.meetConfirm,0);assert.equal(h.calls.meetReply,1);
  assert.equal(focusLog.length,1);assert.equal(focusLog[0].target,button);
  assert.equal(focusLog[0].disabled,false);assert.equal(focusLog[0].controlsHidden,false);
  assert.equal(document.activeElement,button);assert.equal($('verbs').children[1],button);assert.equal(button.disabled,false);
  h.unlock();await tick();assert.equal(focusLog.length,1);
});
for(const inside of [false,true])localTest(`ожидание meetReply: не перехватывать фокус ${inside?'при скрытии ссылки внутри controls':'вне controls'}`,async()=>{
  let release;
  const h=await startDecline(new Promise(resolve=>{release=resolve}));
  const {$,document,focusLog}=h,other=document.createElement('a');other.href='#status';
  (inside?$('controls'):document.body).append(other);
  assert.equal($('review').hidden,true);assert.equal(h.button.disabled,true);assert.equal(focusLog.length,0);
  other.focus();assert.equal(document.activeElement,other);
  release();await h.done;await tick();
  assert.equal($('controls').hidden,true);assert.equal($('review').hidden,false);assert.equal($('send').disabled,false);
  assert.match($('reviewText').textContent,/Предложу другое время:/);
  assert.equal(focusLog.length,1);assert.equal(document.activeElement,inside?document.body:other);
  h.unlock();await tick();assert.equal(focusLog.length,1);assert.equal(h.calls.meetConfirm,0);
});
localTest('без ProposeNewTime блок предложения скрыт и в предпросмотр уходит только действие',async()=>{
  const h=harness({info:()=>({owner:'a@dept.invalid',subject:'Совещание',organizer:'boss@dept.invalid',start:'2030-02-01T09:00:00.000Z',end:'2030-02-01T10:00:00.000Z',actions:['accept'],status:'NeedsAction',proposable:false})});
  await h.open();assert.equal(h.$('proposeBox').hidden,true,'блок скрыт');
  await h.verb(0);assert.equal(h.calls.meetReply,1);
  assert.equal(h.seen[0].p,undefined,'предложение не передаётся');
});
localTest('с ProposeNewTime блок виден, время приглашения подставлено в местном виде',async()=>{
  const h=harness();await h.open();
  assert.equal(h.$('proposeBox').hidden,false);assert.equal(h.$('proposeOn').checked,false);
  const s=new Date('2030-02-01T09:00:00.000Z');
  const p=x=>String(x).padStart(2,'0');
  const want=`${s.getFullYear()}-${p(s.getMonth()+1)}-${p(s.getDate())}T${p(s.getHours())}:${p(s.getMinutes())}`;
  assert.equal(h.$('proposeStart').value,want);assert.equal(h.$('proposeEnd').value!=='',true);
});
async function checkProposal(){
  const h=harness();await h.open();
  await h.verb(0);assert.equal(h.seen[0].p,undefined,'по умолчанию без предложения');
  h.$('proposeOn').checked=true;h.$('proposeStart').value='2030-02-01T14:00';h.$('proposeEnd').value='2030-02-01T15:00';h.$('proposeComment').value='  после обеда  ';
  await h.verb(0);
  const p=h.seen[1].p;assert.ok(p,'предложение передано');
  assert.equal(p.start,new Date(2030,1,1,14,0).toISOString());
  assert.equal(p.end,new Date(2030,1,1,15,0).toISOString());
  assert.equal(p.comment,'после обеда','комментарий обрезан');
  assert.equal(h.calls.meetConfirm,0,'предпросмотр ничего не отправляет');
}
localTest('снятый чекбокс — предложения нет; отмеченный — уходит вместе с ответом, без отправки',checkProposal);
for(const tz of ['Asia/Kathmandu','Pacific/Kiritimati']){
  test(`обе границы предложения 14:00–15:00 в ${tz}`,inZone(tz,checkProposal));
}
localTest('сводка показывает строку «Предложу другое время» и кнопку ответа',async()=>{
  const h=harness();await h.open();
  h.$('proposeOn').checked=true;h.$('proposeStart').value='2030-02-01T14:00';h.$('proposeEnd').value='2030-02-01T15:00';
  await h.verb(0);
  const t=h.$('reviewText').textContent,lines=t.split('\n');
  assert.ok(lines.some(l=>l.startsWith('Предложу другое время:')),t);
  assert.ok(t.includes('решает организатор'),t);
  assert.equal(h.$('send').textContent,'Отправить ответ');assert.equal(h.$('review').hidden,false);
});
localTest('неверные границы предложения не доходят до предпросмотра',async()=>{
  const h=harness();await h.open();
  h.$('proposeOn').checked=true;h.$('proposeStart').value='2030-02-01T15:00';h.$('proposeEnd').value='2030-02-01T14:00';
  await h.verb(0);
  assert.equal(h.calls.meetReply,0,'предпросмотр не вызывался');
  assert.match(h.$('status').textContent,/позже начала/);
});
localTest('смена приглашения и уход со вкладки убирают блок и сбрасывают чекбокс',async()=>{
  const h=harness();await h.open();
  h.$('proposeOn').checked=true;
  h.$('event').onchange();assert.equal(h.$('proposeBox').hidden,true);assert.equal(h.$('proposeOn').checked,false);
  await h.open();assert.equal(h.$('proposeBox').hidden,false,'повторное открытие снова показывает блок');assert.equal(h.$('proposeOn').checked,false);
});