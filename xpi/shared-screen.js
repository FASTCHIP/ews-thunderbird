'use strict';
const {createSharedWorkspace,createRequestSnapshotWorkspace}=require('./shared-workspace.js');

const {periodBounds,adjacentPeriod}=require('./shared-period.js');

// Только проверенный список из снимка, не текст из DOM.
function busyByDay(list,first,last){
 const bounds=periodBounds(first,last);
 if(!bounds)return '';
 const [from,to]=bounds.map(Date.parse),day=86400000,lines=[];
 for(const line of list.split('\n')){
  const [start,end]=line.split(' — ').map(Date.parse);
  const limit=Math.min(end,to);
  let time=Math.max(start,from);
  while(time<limit){
   const midnight=(Math.floor(time/day)+1)*day;
   const stamp=new Date(time).toISOString();
   const until=limit>=midnight?'24:00:00.000':new Date(limit).toISOString().slice(11,23);
   lines.push(`${stamp.slice(0,10)} ${stamp.slice(11,23)} — ${until}`);
   time=midnight;
  }
 }
 return lines.sort().join('\n');
}

function createSharedScreen(root,mailboxes){
 return createScreen(root,mailboxes,createSharedWorkspace);
}
function createRequestSnapshotScreen(root,mailboxes){
 return createScreen(root,mailboxes,createRequestSnapshotWorkspace);
}
function createScreen(root,mailboxes,createWorkspace){
 let current,generation=0;
 function rebind(next){
  const turn=++generation,period=current?.retire();
  if(turn!==generation)return;
  const fresh=mount(root,next,period,undefined,createWorkspace);
  if(turn!==generation)return fresh.retire();
  current=fresh;
  root.replaceChildren(...fresh.nodes);
 }
 rebind(mailboxes);
 return {render:()=>current.render(),revoke:()=>rebind([]),rebind};
}

// Each binding owns its controls and workspace, even if all keys repeat.
function mount(root,mailboxes,period,fixed,createWorkspace=createSharedWorkspace){
 const workspace=createWorkspace(),boxes=new Map();
 function element(tag,text=''){
  const node=root.ownerDocument.createElement(tag);
  node.textContent=text;
  return node;
 }
 function button(label,click){
  const node=element('button',label);
  node.type='button';node.addEventListener('click',click);
  return node;
 }
 function date(label){
  const node=element('input');
  node.type='date';node.setAttribute('aria-label',label);
  return node;
 }
 const first=date('С даты'),last=date('По дату');
 if(period)[first.value,last.value]=period;
 let mail,prompt;
 if(!fixed){
  mail=element('select');mail.setAttribute('aria-label','Ящик');
  prompt=element('option','Выберите ящик');prompt.value='';
  mail.replaceChildren(prompt,...mailboxes.map(({label,source,readerSmtp,gen,driver,sessionCurrent},i)=>{
   const option=element('option',label);
   option.value=String(i);
   boxes.set(option.value,{source,readerSmtp,gen,driver,sessionCurrent});
   return option;
  }));
  mail.value='';
 }
 function selectedBox(){return mail?boxes.get(mail.value):fixed;}
 const load=button('Загрузить каталог',()=>{
  if(retired)return;
  const before=revision;render(true);
  if(before!==revision||load.disabled)return;
  const {source,readerSmtp,gen,driver,sessionCurrent}=box;
  return run(()=>workspace.open(source,readerSmtp,gen,driver,sessionCurrent));
 });
 const calendars=element('div'),status=element('div'),list=element('pre'),actions=element('div');
 const selection=element('div'),daily=element('pre');
 const filter=element('input');
 filter.type='search';filter.value='';filter.setAttribute('aria-label','Фильтр календарей');
 let query='',buttons=new Map();
 function matches(choice){return choice.label.toLowerCase().includes(query);}
 daily.setAttribute('aria-label','Интервалы по дням (UTC)');
 selection.setAttribute('role','status');
 let chosen,refresh,published,checking=false;
 status.setAttribute('role','status');
 let box,from,to,revision=0,tickets=[],retired=false,paint=0;
 function clearDisplay(){
  selection.textContent='';list.textContent='';daily.textContent='';status.textContent='Нет данных';
 }
 function retire(){
  if(retired)return [first.value,last.value];
  retired=true;++revision;
  box=undefined;boxes.clear();tickets=[];published=undefined;
  buttons.clear();filter.value=query='';
  clearDisplay();
  workspace.reset();
  if(mail){mail.replaceChildren(prompt);mail.value='';}
  else{
   fixed=undefined;first.value=last.value='';
   first.disabled=last.disabled=filter.disabled=true;
  }
  load.disabled=true;
  calendars.replaceChildren();
  chosen=refresh=undefined;actions.replaceChildren();

  return [first.value,last.value];
 }
 async function run(start,choice){
  const request=++revision;
  const pending=start();
  render();
  try{
   await pending;
   if(revision===request)published=choice;
  }
  finally{if(revision===request)render();}
 }
 function select(choice,control,period){
  const direct=control===buttons.get(choice);
  function current(){
   return direct?buttons.get(choice)===control:buttons.has(choice)&&refresh===control&&chosen===choice;
  }
  if(!current())return;
  if(period&&inputsChanged())return render();
  const before=revision;render(true);
  if(before!==revision||!current())return;
  if(period){
   if(inputsChanged())return render();
   [first.value,last.value]=period;
   render();
   // Только новый билет того же календаря после одной смены периода.
   if(revision!==before+1||!tickets.includes(chosen)||chosen.key!==choice.key)return;
   choice=chosen;
  }
  if(direct){chosen=choice;refresh=undefined;}
  return run(()=>workspace.select(choice),choice);
 }
 function calendar(choice){
  const node=button(choice.label,()=>select(choice,node));
  return node;
 }
 function inputsChanged(){
  return selectedBox()!==box||first.value!==from||last.value!==to;
 }
 function render(rechecking=false){
  if(retired)return;
  const selected=selectedBox();
  const changed=inputsChanged();
  if(selected!==box)filter.value='';
  const nextQuery=filter.value.trim().toLowerCase();
  // Вложенный render без нового действия не должен опередить проверку билета.
  if(checking&&!changed&&nextQuery===query&&rechecking!==true)return clearDisplay();
  const frame=++paint;
  if(query!==nextQuery){
   query=nextQuery;
   // Вложенная проверка может снять фильтр ещё до перерисовки кнопок.
   for(const choice of buttons.keys())if(!matches(choice))buttons.delete(choice);
  }
  // Отзываем чтение до первой проверки привязки, не теряя каталог.
  if(chosen&&!matches(chosen)){
   ++revision;chosen=refresh=published=undefined;
   workspace.deselect();clearDisplay();actions.replaceChildren();
   if(retired||frame!==paint)return;
  }
  if(changed||rechecking===true){
   published=undefined;clearDisplay();
   if(retired||frame!==paint)return;
  }
  const outer=checking;checking=true;
  let snapshot;
  try{
   if(changed){
    ++revision;
    if(selected!==box)workspace.reset();
    box=selected;from=first.value;to=last.value;
    const next=workspace.setPeriod(from,to,chosen);
    if(retired||frame!==paint)return;
    chosen=next;refresh=undefined;
   }
   load.disabled=!box||!periodBounds(from,to);
   snapshot=workspace.snapshot();
  }finally{checking=outer;}
  if(retired||frame!==paint)return;
  const choices=load.disabled?[]:snapshot.choices.filter(matches);
  if(choices.length!==tickets.length||choices.some(choice=>!buttons.has(choice))){
   tickets=choices;
   // Кнопка действительна только пока календарь непрерывно виден.
   buttons=new Map(choices.map(choice=>[choice,buttons.get(choice)||calendar(choice)]));
   calendars.replaceChildren(...buttons.values());
  }
  if(retired||frame!==paint)return;
  if(!snapshot.choices.includes(chosen))chosen=undefined;
  if(!tickets.includes(chosen)){
   refresh=undefined;actions.replaceChildren();
  }else if(!refresh){
   const choice=chosen,node=button('Обновить период',()=>select(choice,node));
   function step(label,direction){
    const period=adjacentPeriod(from,to,direction);
    const action=button(label,()=>period&&select(choice,node,period));
    action.disabled=!period;
    return action;
   }
   refresh=node;actions.replaceChildren(node,step('Предыдущий период',-1),step('Следующий период',1));
  }
  if(retired||frame!==paint||rechecking===true)return;
  const active=tickets.includes(chosen);
  const shown=active&&published===chosen;
  const busy=shown&&snapshot.list;
  status.textContent=shown?snapshot.status:'Нет данных';
  if(retired||frame!==paint)return;
  list.textContent=busy||'';
  if(retired||frame!==paint)return;
  daily.textContent=busy?busyByDay(busy,from,to):'';
  if(retired||frame!==paint)return;
  const detail=busy?' Показана занятость.':!shown||snapshot.status==='Нет данных'?' Нет данных.':'';
  selection.textContent=active?`Выбран календарь «${chosen.label}». Период (UTC): ${from} — ${to} включительно.${detail}`:'';
 }
 const fields=mail?[mail,first,last]:[first,last];
 for(const field of fields){
  field.addEventListener('input',render);
  field.addEventListener('change',render);
 }
 filter.addEventListener('input',render);
 render();
 return {render,retire,nodes:[...fields,load,calendars,status,list,actions,selection,daily,filter]};
}
function mountSharedBox(root,box,createWorkspace){
 const {render,retire,nodes}=mount(root,[],undefined,box,createWorkspace);
 return {render,revoke:retire,nodes};
}
module.exports={createSharedScreen,createRequestSnapshotScreen,mountSharedBox,busyByDay};
