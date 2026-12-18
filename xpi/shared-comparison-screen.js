'use strict';
const {createSharedComparison,sharedChoices,requestSharedChoices}=require('./shared-comparison.js');
const {mountSharedBox,busyByDay}=require('./shared-screen.js');
const {periodBounds,adjacentPeriod}=require('./shared-period.js');
const commonLabel='Одновременная занятость (UTC)';

// Списки уже объединены и отсортированы; канонические ISO UTC сравнимы как строки.
function intervals(list){return list?list.split('\n').map(line=>line.split(' — ')):[];}
function utcMinute(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))return null;
 const stamp=value+':00.000Z',time=Date.parse(stamp);
 return Number.isFinite(time)&&new Date(time).toISOString()===stamp?stamp:null;
}
function intervalStatus(start,end,[from,to],left,right){
 if(start===''&&end==='')return '';
 const x=utcMinute(start),y=utcMinute(end);
 if(!x||!y||x<from||x>=y||y>to)return 'Укажите интервал внутри периода (UTC).';
 const result=list=>list.some(([s,e])=>s<y&&x<e)?'конфликт':'совпадений нет';
 return `Левый: ${result(left)}. Правый: ${result(right)}. Доступность неизвестна.`;
}
function commonBusy(a,b){
 const lines=[];
 let i=0,j=0;
 while(i<a.length&&j<b.length){
  const [xStart,xEnd]=a[i],[yStart,yEnd]=b[j];
  const start=xStart>yStart?xStart:yStart,end=xEnd<yEnd?xEnd:yEnd;
  if(start<end)lines.push(`${start} — ${end}`);
  if(xEnd<=yEnd)i++;
  if(yEnd<=xEnd)j++;
 }
 return lines.join('\n');
}

function createSharedComparisonScreen(root,entry){
 let current,generation=0;
 function rebind(nextEntry){
  const turn=++generation;
  current?.revoke();
  if(turn!==generation)return;
  current=mount(root,createSharedComparison(nextEntry));
  root.replaceChildren(...current.nodes);
 }
 rebind(entry);
 return {render:()=>current.render(),rebind,revoke:()=>{++generation;current.revoke();}};
}

function createSharedComparisonSession(root,entries){
 return session(root,entries,false);
}
function createSharedView(root,entries){
 return session(root,entries,true);
}
function createRequestSnapshotSharedView(root,entries){
 return session(root,entries,true,requestSharedChoices);
}
function session(root,entries,withMode,bindChoices=sharedChoices){
 let active,generation=0;
 function revoke(){
  ++generation;
  const old=active;
  active=undefined;
  old?.retire();
 }
 function rebind(nextEntries){
  const turn=++generation,old=active;
  active=undefined;
  old?.retire();
  if(turn!==generation)return;
  const mail=root.ownerDocument.createElement('select'),host=root.ownerDocument.createElement('div');
  mail.setAttribute('aria-label','Почтовый ящик');
  const choices=new Map();
  function option(label,value){
   const node=root.ownerDocument.createElement('option');
   node.textContent=label;node.value=value;return node;
  }
  const prompt=option('Выберите ящик','');
  mail.replaceChildren(prompt,...bindChoices(nextEntries).map((choice,i)=>{
   choices.set(String(i),choice);return option(choice.box.label,String(i));
  }));
  mail.value='';mail.disabled=!choices.size;
  const mode=withMode?root.ownerDocument.createElement('select'):null;
  if(mode){
   mode.setAttribute('aria-label','Режим');
   mode.replaceChildren(option('Один календарь','single'),option('Сравнение','compare'));
   mode.value='single';mode.addEventListener('change',change);
  }
  let screen,revision=0;
  function change(){
   if(turn!==generation)return;
   const frame=++revision,previous=screen,choice=choices.get(mail.value);
   screen=undefined;
   previous?.revoke();
   if(turn!==generation||frame!==revision)return;
   if(!choice){mail.value='';host.replaceChildren();return;}
   const kind=mode?mode.value:'compare';
   if(kind!=='single'&&kind!=='compare'){host.replaceChildren();return;}
   const fresh=kind==='single'?mountSharedBox(host,choice.box,choice.createWorkspace):mount(host,choice.create());
   if(turn!==generation||frame!==revision)return fresh.revoke();
   screen=fresh;host.replaceChildren(...screen.nodes);
  }
  function retire(){
   choices.clear();screen?.revoke();screen=undefined;
   host.replaceChildren();mail.replaceChildren(prompt);mail.value='';mail.disabled=true;
   if(mode){mode.disabled=true;mode.value='single';}
  }
  mail.addEventListener('change',change);
  if(turn!==generation)return;
  active={render:()=>screen?.render(),retire};
  if(mode)root.replaceChildren(mail,mode,host);
  else root.replaceChildren(mail,host);
 }
 rebind(entries);
 return {render:()=>active?.render(),rebind,revoke};
}

function mount(root,model){
 function element(tag,text=''){
  const node=root.ownerDocument.createElement(tag);
  node.textContent=text;
  return node;
 }
 function field(tag,label,type='date'){
  const node=element(tag);
  if(tag==='input')node.type=type;
  node.setAttribute('aria-label',label);
  node.addEventListener('change',render);
  node.addEventListener('input',render);
  return node;
 }
 const load=element('button','Загрузить каталог'),compare=element('button','Сравнить');
 const previous=element('button','Предыдущий период'),next=element('button','Следующий период');
 load.type=compare.type=previous.type=next.type='button';
 const left=field('select','Левый календарь'),right=field('select','Правый календарь');
 const first=field('input','С даты (UTC)'),last=field('input','По дату включительно (UTC)');
 const filters=[field('input','Фильтр левого календаря','search'),field('input','Фильтр правого календаря','search')];
 const queries=[];
 const status=element('div'),a=element('pre'),b=element('pre'),common=element('pre'),daily=element('pre');
 daily.setAttribute('aria-label','Совпадения по дням (UTC)');
 const intervalFields=['Начало интервала (UTC)','Конец интервала (UTC)'].map(label=>{
  const input=field('input',label,'datetime-local');input.step='60';return input;
 });
 const result=element('div');result.setAttribute('role','status');
 common.setAttribute('aria-label',commonLabel);
 status.setAttribute('role','status');
 const fields=[left,right,first,last],tickets=new Map();
 let values,paint=0,revision=0,stopped=false,checking=false,published=false;
 function clear(){
  result.textContent='';
  a.textContent=b.textContent=common.textContent=daily.textContent='';status.textContent='Нет данных';
 }
 function filterOptions(reset=false,validateOnly=false){
  const drawing=paint;
  filters.forEach((filter,i)=>{
   if(drawing!==paint)return;
   const node=fields[i];
   if(reset)filter.value='';
   const query=filter.value.trim().toLowerCase();
   const matches=choice=>choice?.label.toLowerCase().includes(query);
   // Проверяем индекс и при неизменном фильтре: значение могло прийти не из списка.
   if(reset||!matches(tickets.get(node.value)))node.value='';
   if(validateOnly||!reset&&queries[i]===query)return;
   queries[i]=query;
   const selected=node.value,options=[];
   const prompt=element('option','Выберите календарь');prompt.value='';
   for(const [index,choice] of tickets){
    if(!matches(choice))continue;
    const option=element('option',choice.label);option.value=index;options.push(option);
   }
   node.replaceChildren(prompt,...options);if(drawing===paint)node.value=selected;
  });
 }
 function catalog(choices){
  tickets.clear();
  choices.forEach((choice,i)=>tickets.set(String(i),choice));
  filterOptions(true);
  values=fields.map(node=>node.value);
  compare.disabled=previous.disabled=next.disabled=true;
 }
 function revoke(){
  if(stopped)return;
  stopped=true;++revision;++paint;published=false;
  clear();catalog([]);load.disabled=true;
  for(const node of [...fields,...filters,...intervalFields]){node.value='';node.disabled=true;}
  model.revoke();
 }
 function changed(){return fields.some((node,i)=>node.value!==values[i]);}
 function render(){
  if(stopped)return;
  const frame=++paint;
  clear();
  if(stopped||frame!==paint)return;
  // До сверки каталога только отменяем скрытый выбор, не возвращаем старые метки.
  filterOptions(false,true);
  if(stopped||frame!==paint)return;
  if(changed()){
   ++revision;published=false;compare.disabled=previous.disabled=next.disabled=true;
   values=fields.map(node=>node.value);
   model.cancel();
  }
  // Вложенный вызов может стереть пару, но не показать непроверенный снимок.
  if(checking||stopped)return;
  const turn=revision;
  checking=true;
  let snapshot;
  try{snapshot=model.snapshot();}finally{checking=false;}
  if(stopped||turn!==revision)return;
  if(changed())return render();
  const {choices,rows}=snapshot,drawing=paint;
  if(choices.length!==tickets.size||choices.some((c,i)=>tickets.get(String(i))!==c)){
   published=false;catalog(choices);
  }else filterOptions();
  if(stopped||turn!==revision||drawing!==paint)return;
  const x=tickets.get(left.value),y=tickets.get(right.value);
  const bounds=periodBounds(first.value,last.value);
  compare.disabled=!x||!y||x===y||!bounds;
  previous.disabled=compare.disabled||!adjacentPeriod(first.value,last.value,-1);
  next.disabled=compare.disabled||!adjacentPeriod(first.value,last.value,1);
  if(!published||compare.disabled||rows.length!==2)return;
  const text=({label,status,list})=>[label,status,list].filter(Boolean).join('\n');
  status.textContent='Период (UTC): '+first.value+' — '+last.value+' включительно.';
  if(stopped||turn!==revision||frame!==paint)return;
  a.textContent=text(rows[0]);
  if(stopped||turn!==revision||frame!==paint)return;
  b.textContent=text(rows[1]);
  if(stopped||turn!==revision||frame!==paint)return;
  const leftBusy=intervals(rows[0].list),rightBusy=intervals(rows[1].list);
  const shared=commonBusy(leftBusy,rightBusy);
  common.textContent=shared?`${commonLabel}. Остальное неизвестно.\n${shared}`:
   'Совпадений не найдено. Доступность неизвестна.';
  if(stopped||turn!==revision||frame!==paint)return;
  daily.textContent=shared?busyByDay(shared,first.value,last.value):'';
  if(stopped||turn!==revision||frame!==paint)return;
  const [start,end]=intervalFields;
  result.textContent=intervalStatus(start.value,end.value,bounds,leftBusy,rightBusy);
 }
 async function run(open){
  if(stopped||checking)return;
  published=false;clear();
  if(open)catalog([]);
  else{
   render();
   if(stopped||compare.disabled)return;
  }
  const turn=++revision;
  try{
   if(open)await model.open();
   else await model.compare(tickets.get(left.value),tickets.get(right.value),first.value,last.value);
   if(turn===revision)published=!open;
  }finally{if(turn===revision)render();}
 }
 async function step(direction){
  if(stopped||checking)return;
  if(changed())render();
  if(stopped||compare.disabled)return;
  const dates=adjacentPeriod(first.value,last.value,direction);
  if(!dates)return;
  published=false;
  [first.value,last.value]=dates;
  return run(false);
 }
 load.addEventListener('click',()=>run(true));
 compare.addEventListener('click',()=>run(false));
 previous.addEventListener('click',()=>step(-1));
 next.addEventListener('click',()=>step(1));
 catalog([]);clear();load.disabled=false;
 const nodes=[load,...fields,compare,status,a,b,common,previous,next,...filters,daily,...intervalFields,result];
 return {nodes,render,revoke};
}
module.exports={createSharedComparisonScreen,createSharedComparisonSession,createSharedView,createRequestSnapshotSharedView};
