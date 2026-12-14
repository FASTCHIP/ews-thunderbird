'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const scripts=['roster-ui','planner-ui','organizer-ui'].map(name=>{
 const filename=`xpi/${name}.js`;
 return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
const [first,second,required,optional,room,gal,contact,otherContact]=
 ['first','second','required','optional','room','gal','contact','other-contact'].map(x=>`${x}@example.invalid`);
const query='Анна',id='meeting',stamp='version',subject='Встреча',location='Зал';
const roles={required:'Required',optional:'Optional',resources:'Resource'};
const initial={required:[required],optional:[optional],resources:[room]};
const start=new Date('2030-07-15T09:00').toISOString(),end=new Date('2030-07-15T10:00').toISOString();
const formatLocal=d=>{
 const pad=n=>String(n).padStart(2,'0');
 return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const hits=(...emails)=>({items:emails.map(email=>({email,name:query})),complete:true});
const walk=node=>[node,...node.children.flatMap(walk)];

function harness(search){
 function el(tag,id=''){
  const listeners=new Map(),attrs=new Map();let text='';
  return {tag,id,children:[],dataset:{},value:'',checked:false,hidden:false,disabled:false,parentElement:null,
   append(...nodes){for(const node of nodes){
    if(node.parentElement)node.parentElement.children=node.parentElement.children.filter(n=>n!==node);
    node.parentElement=this;this.children.push(node);
   }},
   replaceChildren(...nodes){for(const n of this.children)n.parentElement=null;this.children=[];text='';this.append(...nodes);},
   get textContent(){return text+this.children.map(n=>n.textContent).join('');},
   set textContent(value){this.replaceChildren();text=String(value);},
   get selectedOptions(){return this.children.filter(n=>n.tag==='option'&&n.value===this.value).slice(0,1);},
   setAttribute(name,value){attrs.set(name,String(value));},removeAttribute(name){attrs.delete(name);},
   getAttribute(name){return attrs.get(name)??null;},
   addEventListener(name,fn){listeners.set(name,fn);},
   fire(name){return (listeners.get(name)??this['on'+name])?.();},
   click(){
    for(let n=this;n;n=n.parentElement)assert.ok(!n.hidden&&!n.disabled,`Недоступный элемент: ${this.id||this.textContent}`);
    assert.ok(listeners.has('click')||this.onclick,`Нет обработчика: ${this.id||this.textContent}`);
    return this.fire('click');
   },
   querySelectorAll(selector){
    assert.ok(['[data-slot]','button[data-index]'].includes(selector));
    return walk(this).slice(1).filter(n=>selector==='[data-slot]'?'slot' in n.dataset:n.tag==='button'&&'index' in n.dataset);
   },
   classList:{toggle(){}},scrollIntoView(){}};
 }
 const root=el('main'),$=id=>walk(root).find(n=>n.id===id)??null;
 function put(parent,ids){for(const id of ids.split(' '))parent.append(el('div',id));}
 put(root,'owner status controls review addressPickersHome plannerHome');
 put($('controls'),'writeWarning orgEvent orgLoad orgDetail required optional resources start end location');
 put($('review'),'reviewText send');
 put($('orgDetail'),'orgAbout orgWarning orgEdit');
 put($('orgEdit'),'orgSubject orgLocation orgStart orgEnd rosterPanel orgPlannerHost orgChange');
 put($('rosterPanel'),'rosterMembers rosterStatus rosterEmail rosterRole rosterTimeGate rosterUseRoom rosterNotifyAll rosterAudienceOption rosterAdd rosterReset rosterManualTime orgAddressHost');
 put($('addressPickersHome'),'addressPickers');
 put($('addressPickers'),'directoryPanel roomsPanel');
 put($('directoryPanel'),'directoryQuery directorySource');
 put($('directorySource'),'directorySourceGal directorySourceContacts');
 put($('directoryPanel'),'directoryFind directoryHits directoryMessage');
 put($('roomsPanel'),'roomGroup roomHits roomMessage roomLoad roomFind');
 put($('plannerHome'),'plannerPanel');
 put($('plannerPanel'),'planDate planFrom planUntil planDuration includeOptional planCheck planMessage timeline planLegend planChoices planSelection planTimeGate planManualTime');
 $('review').hidden=true;$('directorySourceGal').checked=true;$('includeOptional').checked=true;
 $('planFrom').value='09:00';$('planUntil').value='10:00';
 for(const key of [first,second]){
  const option=el('option');option.value=key;option.textContent=key;$('owner').append(option);
 }
 const inspections=[],directory=[],availability=[],previews=[],writes=[];
 const api={
  async meetConfirm(...args){writes.push(args);},
  async orgInspect(owner,selected){inspections.push([owner,selected]);return {owner,id:selected,stamp,subject,location,start,end,canChange:true,complete:true,
   att:Object.entries(initial).flatMap(([field,emails])=>emails.map(email=>({email,role:roles[field]})))};},
  async directorySearch(...args){directory.push(args);return search(...args);},
  async availability(key,spec){
   availability.push([key,structuredClone(spec)]);
   const rows=[{role:'Organizer',email:key,slots:'0000'},...Object.entries(roles).flatMap(([field,role])=>
    spec[field].map(email=>({role,email,slots:'0000'})))];
   return {start,count:4,rows,choices:[{index:0,start,end,optionalConflicts:[]}]};
  },
  async orgPreview(key,item,version,kind,values,guard){
   previews.push([key,item,version,kind,structuredClone(values),structuredClone(guard)]);
   return {kind,owner:key,old:{subject,location,start,end},recipients:[key],...values,resources:values.members?.resources??[room]};
  }
 };
 const tell=text=>{$('status').textContent=text;};
 const ctx=vm.createContext({$,api,document:{createElement:el},tell,formatLocal,timedInvitationRange:()=>'',
  zoneName:()=> 'UTC',localInstant:d=>d.toISOString(),externalNote:()=> '\nВнешние адреса: статус неизвестен.',
  localIso:input=>new Date(input.value).toISOString(),reviewGeneration:0,pending:null,busy:false,
  review(view){ctx.pending=view;ctx.OrganizerUI.review(view);},
  async work(fn){tell('');try{await fn();}catch(e){tell(e.message);}}});
 for(const script of scripts)script.runInContext(ctx);
 for(const ui of [ctx.RosterUI,ctx.PlannerUI,ctx.OrganizerUI])ui.bind();
 const lookup=(host,email)=>$(host).children.find(n=>n.dataset.email===email);
 return {$,inspections,directory,availability,previews,writes,
  async open(key){
   $('owner').value=key;$('orgEvent').value=id;await $('orgLoad').click();
   assert.equal($('status').textContent,'');
   assert.equal($('orgEdit').hidden,false);
   assert.equal($('addressPickers').parentElement,$('orgAddressHost'));
   assert.equal($('directoryPanel').open,true);
   $('directoryQuery').value=query;$('directoryQuery').fire('input');
  },
  source(source){
   $('directorySourceGal').checked=source==='directory';$('directorySourceContacts').checked=source==='contacts';
   $(source==='contacts'?'directorySourceContacts':'directorySourceGal').fire('change');
  },
  find:()=>$('directoryFind').click(),hitEmails:()=>$('directoryHits').children.map(n=>n.dataset.email),
  message:()=>$('directoryMessage').textContent,status:()=>$('status').textContent,
  roster:()=>Object.fromEntries(Object.entries(roles).map(([field,role])=>[field,
   $('rosterMembers').children.filter(n=>n.dataset.role===role).map(n=>n.dataset.email)])),
  add:(email,field)=>lookup('directoryHits',email).children.find(n=>n.dataset.add===field).click(),
  remove:email=>lookup('rosterMembers',email).children.find(n=>n.dataset.remove==='yes').click(),
  async pick(){
   await $('planCheck').click();
   assert.equal($('status').textContent,'');
   const [choice]=$('planChoices').children;await choice.click();
   assert.equal(choice.getAttribute('aria-pressed'),'true');
   assert.equal($('planSelection').hidden,false);
   assert.equal($('rosterTimeGate').hidden,true);
  },
  preview:()=>$('orgChange').click(),
  back(){ ctx.reviewGeneration++;ctx.pending=null;$('review').hidden=true;$('controls').hidden=false; }
 };
}

const search=(key,_query,source)=>hits(source==='directory'?gal:key===first?contact:otherContact);
const withGal={...initial,required:[required,gal]};
const withBoth={...withGal,optional:[optional,contact]};
const spec=members=>({start,end,duration:60,...members,rooms:[],includeOptional:true});
const previewCall=members=>[first,id,stamp,'change',{subject,location,start,end,members},
 {spec:spec(members),optionalConflicts:[]}];
const stale='Ранее выбранное время больше не проверено. Проверьте занятость для текущего состава или явно оставьте время без проверки.';

test('Редактор ищет в выбранном ящике, а переключение GAL/Contacts сразу очищает выдачу',async()=>{
 const h=harness(search);await h.open(first);
 await h.find();assert.deepEqual(h.hitEmails(),[gal]);
 h.source('contacts');assert.deepEqual(h.hitEmails(),[]);assert.equal(h.message(),'');
 assert.deepEqual(h.directory,[[first,query,'directory']]);
 await h.find();assert.deepEqual(h.hitEmails(),[contact]);
 await h.open(second);await h.find();assert.deepEqual(h.hitEmails(),[otherContact]);
 h.source('directory');assert.deepEqual(h.hitEmails(),[]);assert.equal(h.message(),'');
 assert.deepEqual(h.directory,[[first,query,'directory'],[first,query,'contacts'],[second,query,'contacts']]);
 assert.deepEqual(h.roster(),initial);
});

test('GAL и контакты добавляют адрес по роли один раз; изменение состава требует новой проверки',async()=>{
 const h=harness(search);await h.open(first);await h.pick();
 await h.find();await h.add(gal,'required');assert.deepEqual(h.roster(),withGal);
 assert.equal(h.$('planSelection').hidden,true);assert.equal(h.$('rosterTimeGate').hidden,false);
 await h.pick();
 h.source('contacts');await h.find();await h.add(contact,'optional');assert.deepEqual(h.roster(),withBoth);
 assert.equal(h.$('planSelection').hidden,true);assert.equal(h.$('rosterTimeGate').hidden,false);
 await h.preview();assert.equal(h.status(),stale);assert.deepEqual(h.previews,[]);
 await h.pick();
 for(const field of ['optional','required']){
  await h.add(contact,field);
  assert.equal(h.status(),'Этот адрес уже указан либо принадлежит организатору.');
  assert.deepEqual(h.roster(),withBoth);assert.equal(h.$('planSelection').hidden,false);
 }
 await h.preview();assert.equal(h.status(),'');assert.deepEqual(h.previews,[previewCall(withBoth)]);
 assert.equal(h.$('review').hidden,false);h.back();
 await h.remove(contact);assert.deepEqual(h.roster(),withGal);
 assert.equal(h.$('planSelection').hidden,true);assert.equal(h.$('rosterTimeGate').hidden,false);
 await h.preview();assert.equal(h.status(),stale);assert.deepEqual(h.previews,[previewCall(withBoth)]);
 await h.pick();await h.preview();assert.equal(h.status(),'');assert.deepEqual(h.previews,[previewCall(withBoth),previewCall(withGal)]);
 assert.deepEqual(h.availability,[initial,withGal,withBoth,withGal].map(members=>[first,spec(members)]));
 assert.deepEqual(h.directory,[[first,query,'directory'],[first,query,'contacts']]);
});

test('Ошибка поиска показывает текст, очищает выдачу и сохраняет состав и выбранное время',async()=>{
 const failure='Нет доступа к адресной книге';let fail=false;
 const h=harness((...args)=>{if(fail)throw Error(failure);return search(...args);});
 await h.open(first);await h.find();await h.add(gal,'required');await h.pick();
 assert.deepEqual(h.hitEmails(),[gal]);assert.deepEqual(h.roster(),withGal);
 fail=true;await h.find();
 assert.equal(h.message(),'Не удалось прочитать адресную книгу.');assert.equal(h.status(),failure);
 assert.deepEqual(h.hitEmails(),[]);assert.deepEqual(h.roster(),withGal);
 assert.equal(h.$('planSelection').hidden,false);assert.equal(h.$('rosterTimeGate').hidden,true);
 await h.preview();assert.equal(h.status(),'');assert.deepEqual(h.previews,[previewCall(withGal)]);
 assert.deepEqual(h.directory,[[first,query,'directory'],[first,query,'directory']]);
});

for(const [source,email,other] of [['directory',gal,'contacts'],['contacts',contact,'directory']])
 for(const field of ['required','optional'])
  for(const scenario of ['возврат к источнику','возврат к запросу','повторный поиск']){
   test(`${source}, ${field}, ${scenario}: обработчик отсоединённой кнопки не действует, новая кнопка добавляет адрес`,async()=>{
    const h=harness(search),{$}=h;await h.open(first);await h.pick();
    if(source==='contacts')h.source(source);
    await h.find();assert.deepEqual(h.hitEmails(),[email]);
    const button=()=>$('directoryHits').children[0].children.find(n=>n.dataset.add===field);
    const old=button();assert.ok(old);
    if(scenario==='возврат к источнику'){
     h.source(other);assert.deepEqual(h.hitEmails(),[]);h.source(source);
    }else if(scenario==='возврат к запросу'){
     const input=$('directoryQuery');input.value=query+' Б';input.fire('input');
     assert.deepEqual(h.hitEmails(),[]);input.value=query;input.fire('input');
    }
    await h.find();assert.deepEqual(h.hitEmails(),[email]);
    const fresh=button();assert.ok(fresh);assert.ok(!walk($('directoryHits')).includes(old));
    // Обычное добавление дубликата оставляет видимое сообщение об ошибке.
    $('rosterEmail').value=required;await $('rosterAdd').click();
    assert.equal(h.status(),'Этот адрес уже указан либо принадлежит организатору.');
    assert.deepEqual(h.roster(),initial);assert.ok(h.message());
    assert.equal($('planSelection').hidden,false);assert.equal($('rosterTimeGate').hidden,true);
    const state=()=>({status:h.status(),roster:h.roster(),notice:$('rosterStatus').textContent,
     hits:h.hitEmails(),message:h.message(),query:$('directoryQuery').value,contacts:$('directorySourceContacts').checked,
     selection:$('planSelection').textContent,hidden:$('planSelection').hidden,gate:$('rosterTimeGate').hidden,
     start:$('orgStart').value,end:$('orgEnd').value});
    const before=state();
    // Прямой вызов обработчика отсоединённой кнопки, не пользовательский щелчок.
    await old.fire('click');
    const after=state();assert.equal(button(),fresh);
    // Обычный щелчок по кнопке текущей выдачи.
    await fresh.click();
    assert.deepEqual(h.inspections,[[first,id]]);
    assert.deepEqual(h.directory,[[first,query,source],[first,query,source]]);
    assert.deepEqual(h.availability,[[first,spec(initial)]]);
    assert.deepEqual(h.previews,[]);assert.deepEqual(h.writes,[]);
    assert.deepEqual(after,before);
    assert.equal(h.status(),'');assert.deepEqual(h.roster(),{...initial,[field]:[...initial[field],email]});
    assert.equal($('planSelection').hidden,true);assert.equal($('rosterTimeGate').hidden,false);
   });
  }
