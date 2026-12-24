'use strict';

var SharedPanelUI=(()=>{
 function own(object,key){
  return Object.getOwnPropertyDescriptor(object,key)?.value;
 }

 // Каталог задаёт варианты выбора, но не подтверждает права на чтение.
 function snapshot(catalog){
  if(!Array.isArray(catalog)||Reflect.ownKeys(catalog).length!==catalog.length+1)return null;
  const rows=[],keys=new Set();
  for(let i=0;i<catalog.length;i++){
   const row=own(catalog,i);
   if(!row||typeof row!=='object'||Array.isArray(row)||Reflect.ownKeys(row).length!==2)return null;
   const proto=Object.getPrototypeOf(row);
   if(proto!==null&&Object.getPrototypeOf(proto)!==null)return null;
   const key=own(row,'key'),label=own(row,'label');
   if(typeof key!=='string'||!key||/[\s\p{Cc}\p{Cf}]/u.test(key)||keys.has(key)||
      typeof label!=='string'||!label||label.trim()!==label||/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(label))return null;
   keys.add(key);
   rows.push({key,label});
  }
  return rows;
 }

 function canonical(value){
  if(typeof value!=='string'||value.length!==24)return false;
  const time=Date.parse(value);
  return Number.isFinite(time)&&new Date(time).toISOString()===value;
 }

 function dense(value){
  return Array.isArray(value)&&Reflect.ownKeys(value).length===value.length+1;
 }

 function confirmed(result,key,start,end){
  if(!result||typeof result!=='object'||Array.isArray(result)||Reflect.ownKeys(result).length!==5||
     own(result,'key')!==key||own(result,'start')!==start||own(result,'end')!==end||
     own(result,'complete')!==true)return null;
  const proto=Object.getPrototypeOf(result);
  if(proto!==null&&Object.getPrototypeOf(proto)!==null)return null;
  const intervals=own(result,'intervals'),lines=[];
  if(!dense(intervals))return null;
  let previous=null;
  for(let i=0;i<intervals.length;i++){
   const pair=own(intervals,i);
   if(!dense(pair)||pair.length!==2)return null;
   const from=own(pair,0),to=own(pair,1);
   // В каноническом UTC порядок строк совпадает с порядком времени.
   if(!canonical(from)||!canonical(to)||from<start||from>=to||to>end||
      (previous!==null&&from<=previous))return null;
   lines.push(`${from} — ${to}`);
   previous=to;
  }
  return lines;
 }

 function mount(root,onChoose){return createPanel(root,onChoose,false);}
 function mountPeriod(root,onLoad,onCancel){return createPanel(root,onLoad,true,onCancel);}

 let panelId=0;
 function createPanel(root,onChoose,period,onCancel){
  if(!root?.ownerDocument||root.firstChild||root.textContent||typeof onChoose!=='function'){
   throw new TypeError('Нужны пустой контейнер и обработчик выбора');
  }
  const doc=root.ownerDocument;
  const prefix=`shared-panel-${++panelId}-`;
  const status=doc.createElement('p');
  status.setAttribute('role','status');
  status.setAttribute('tabindex','-1');
  const hint=period?doc.createElement('p'):null;
  if(hint){
   hint.setAttribute('id',prefix+'hint');
   hint.textContent='Даты и время указаны по UTC. Выберите период от 1 до 31 дня, обе даты включительно. Конец интервала не включён.';
  }
  function labeled(control,index){
   const label=doc.createElement('label');
   control.setAttribute('id',prefix+index);
   label.setAttribute('for',prefix+index);
   label.textContent=control.getAttribute('aria-label');
   if(control.style)control.style.maxWidth='100%';
   if(label.style)label.style.overflowWrap='anywhere';
   return [label,control];
  }
  function wrapping(tag){
   const node=doc.createElement(tag);
   if(node.style){
    node.style.whiteSpace='normal';
    node.style.overflowWrap='anywhere';
   }
   return node;
  }
  let dispose=null,destroyed=false,recheck=null,generation=0;
  function isLoadCurrent(){return recheck?.()??false;}

  function setCatalog(catalog){render(catalog);}
  function render(catalog,message){
   if(destroyed)return;
   const restoreFocus=doc.activeElement&&root.contains?.(doc.activeElement);
   // При отключении кнопки blur может запустить новый render прямо из dispose.
   const id=++generation,previous=dispose;
   dispose=null;
   previous?.();
   if(destroyed||id!==generation)return;
   let rows=null;
   try{rows=snapshot(catalog);}catch{ /* Недоступный каталог равнозначен отзыву. */ }
   if(destroyed||id!==generation)return;
   const select=doc.createElement('select');
   select.name='shared-calendar';
   select.setAttribute('aria-label','Общий календарь');
   const selectedName=wrapping('p');
   const button=doc.createElement('button');
   button.name='shared-load';
   button.type='button';
   button.textContent='Загрузить';
   for(const {label} of rows||[]){
    const option=doc.createElement('option');
    option.textContent=label;
    select.appendChild(option);
   }
   select.selectedIndex=-1;
   select.disabled=!rows?.length;
   button.disabled=true;

   function selected(){
    const i=select.selectedIndex;
    return rows&&Number.isInteger(i)&&i>=0&&i<rows.length?rows[i]:null;
   }
   const dates=period?['Начальная дата','Конечная дата'].map(label=>{
    const input=doc.createElement('input');
    input.type='date';
    input.setAttribute('aria-label',label+' (включительно, UTC)');
    input.setAttribute('aria-describedby',prefix+'hint');
    input.disabled=select.disabled;
    return input;
   }):[];
   const output=period?doc.createElement('ul'):null;
   const announcement=period?wrapping('div'):null;
   announcement?.setAttribute('aria-live','polite');
   const initial=!rows?'Доступ не настроен':rows.length?'Выберите календарь':'Список календарей пуст';
   let revision=0,pending=null,current=null;
   function bounds(){return SharedRange.periodBounds(dates[0].value,dates[1].value);}
   const navigation=period?[-1,1].map(direction=>{
    const control=wrapping('button');
    control.type='button';
    control.textContent=direction<0?'Предыдущий период':'Следующий период';
    control.disabled=true;
    function adjacent(){return SharedRange.adjacentPeriod(dates[0].value,dates[1].value,direction);}
    function move(){
     if(control.disabled||select.disabled||!selected())return;
     const range=adjacent();
     if(!range)return;
     const focused=doc.activeElement===control,id=revision;
     [dates[0].value,dates[1].value]=range;
     update();
     if(revision!==id+1||!rows)return;
     announcement.textContent=`Период (UTC): ${range[0]} — ${range[1]} включительно.`;
     const active=doc.activeElement,back=navigation[direction<0?1:0].control;
     if(focused&&control.disabled&&!back.disabled&&(!active||active===control||active===doc.body))back.focus();
    }
    control.addEventListener('click',move);
    return {control,adjacent,move};
   }):[];
   function clear(){
    const interrupted=pending!==null;
    pending=null;
    recheck=null;
    revision++;
    output?.replaceChildren();
    if(announcement)announcement.textContent='';
    return interrupted;
   }
   function notifyCancel(){
    try{onCancel?.();}catch{ /* Ошибка обработчика не отменяет сброс панели. */ }
   }
   function update(){
    if(period&&!rows)return;
    if(period){
     const interrupted=clear(),id=revision;
     if(interrupted)notifyCancel();
     if(id!==revision)return; // Обработчик мог синхронно отозвать доступ.
    }
    const row=selected();
    selectedName.textContent=row?.label??'';
    if(!period){button.disabled=!row;return;}
    const id=revision,valid=!!row&&!!bounds();
    remember(row);
    button.disabled=!valid;
    if(id!==revision)return;
    for(const {control,adjacent} of navigation){
     control.disabled=!valid||!adjacent();
     if(id!==revision)return; // blur мог синхронно сменить каталог.
    }
    status.textContent=!row?initial:!valid?'Укажите период от 1 до 31 дня включительно (UTC)':'Нажмите «Загрузить»';
    return valid;
   }
   function remember(row){
    const request=revision,first=dates[0].value,last=dates[1].value;
    current=()=>{
     if(request!==revision)return false;
     if(selected()===row&&dates[0].value===first&&dates[1].value===last)return true;
     update();
     return false;
    };
    recheck=()=>current()&&pending===request;
   }
   async function load(row,start,end,current){
    const request=revision;
    status.textContent='Проверка…';
    if(doc.activeElement===button)status.focus();
    if(!current())return;
    let lines,result;
    pending=request;
    try{
     try{result=await onChoose(row.key,start,end);}
     finally{if(pending===request)pending=null;}
     if(!current())return;
     lines=confirmed(result,row.key,start,end);
    }catch{
     if(current())status.textContent='Ошибка загрузки';
     return;
    }
    if(!current())return;
    if(!lines){status.textContent='Данные не подтверждены';return;}
    status.textContent=lines.length?'Подтверждённые интервалы (UTC)':'Подтверждено: в выбранном периоде нет интервалов';
    for(const line of lines){
     const item=wrapping('li');
     item.textContent=line;
     output.appendChild(item);
    }
   }
   function choose(){
    if(button.disabled||select.disabled||!rows)return;
    if(period&&!update())return;
    const row=selected();
    if(!row)return;
    if(period)load(row,...bounds(),current);
    else onChoose(row.key);
   }
   for(const control of [select,...dates]){
    control.addEventListener('change',update);
    control.addEventListener('input',update);
   }
   button.addEventListener('click',choose);
   dispose=()=>{
    rows=null;
    const interrupted=clear();
    selectedName.textContent='';
    status.textContent='';
    if(interrupted)notifyCancel(); // До blur, который может начать новую загрузку.
    for(const control of [select,...dates]){
     control.removeEventListener('change',update);
     control.removeEventListener('input',update);
    }
    button.removeEventListener('click',choose);
    for(const {control,move} of navigation){
     control.removeEventListener('click',move);
     control.disabled=true;
    }
    select.replaceChildren();
    select.disabled=button.disabled=true;
   };
   const fields=[...labeled(select,0),selectedName,...dates.flatMap((date,i)=>labeled(date,i+1))];
   if(hint)fields.push(hint);
   if(period&&rows?.length)remember(null);
   root.replaceChildren(...fields,button,...navigation.map(n=>n.control),status);
   if(output){root.appendChild(announcement);root.appendChild(output);}
   status.textContent=message??initial;
   if(restoreFocus)(select.disabled?status:select).focus();
  }
  function reset(){setCatalog(null);}
  function destroy(){
   if(destroyed)return;
   destroyed=true;
   dispose?.();
   dispose=null;
   root.replaceChildren();
  }
  reset();
  if(period)return {setCatalog,reset,destroy,isLoadCurrent,
   revoke(){render(null,'Доступ отозван');},
   stale(){render(null,'Данные устарели');}
  };
  return {setCatalog,reset,destroy};
 }
 return {mount,mountPeriod};
})();
