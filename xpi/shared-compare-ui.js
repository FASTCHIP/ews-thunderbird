'use strict';

var SharedCompareUI=(()=>{
 let serial=0;
 function own(row,key){return Object.getOwnPropertyDescriptor(row,key)?.value;}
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
 function mount(root,onLoad,onCancel){
  if(!root?.ownerDocument||root.firstChild||root.textContent||typeof onLoad!=='function')
   throw new TypeError('Нужны пустой контейнер и обработчик загрузки');
  const doc=root.ownerDocument,prefix=`shared-compare-${++serial}-`;
  const box='box-sizing:border-box;min-width:0;max-width:100%;margin-inline:0';
  const wrap=box+';white-space:normal;overflow-wrap:anywhere';
  const styles={
   label:wrap+';display:block',select:box+';display:block;width:100%',input:box+';display:block',
   button:wrap+';display:block',p:box+';white-space:pre-wrap;overflow-wrap:anywhere',
   ul:wrap+';padding-inline-start:0;list-style-position:inside',li:wrap,div:wrap
  };
  function node(tag,text=''){
   const el=doc.createElement(tag);
   if(styles[tag])el.setAttribute('style',styles[tag]);
   el.textContent=text;
   return el;
  }
  function boundary(iso){
   return [iso.slice(0,10),iso.slice(10)].map(text=>{
    const part=node('span',text);
    part.setAttribute('style',wrap+';display:inline-block;width:max-content');
    return part;
   });
  }
  const descriptions=[node('p'),node('p')];
  const fields=['Первый календарь','Второй календарь','Начальная дата','Конечная дата'].map((name,i)=>{
   const label=node('label',name),field=node(i<2?'select':'input');
   label.setAttribute('for',prefix+i);
   field.setAttribute('id',prefix+i);
   field.setAttribute('aria-label',name);
   if(i>=2){field.type='date';field.setAttribute('aria-describedby',prefix+'hint');}
   root.appendChild(label);
   root.appendChild(field);
   if(i<2){
    const id=prefix+'selection-'+i;
    field.setAttribute('aria-describedby',id);
    descriptions[i].setAttribute('id',id);
    root.appendChild(descriptions[i]);
   }
   return field;
  });
  const [left,right,first,last]=fields;
  const hint=node('p','Период от 1 до 31 дня включительно (UTC). Конец интервала не включён.');
  hint.setAttribute('id',prefix+'hint');
  const button=node('button','Загрузить'),status=node('p'),output=node('ul');
  button.type='button';
  status.setAttribute('role','status');
  status.setAttribute('tabindex','-1');
  const group=node('div'),announcement=node('div');
  group.setAttribute('role','group');
  group.setAttribute('aria-label','Переход между периодами');
  announcement.setAttribute('aria-live','polite');
  const navigation=[-1,1].map(direction=>{
   const control=node('button',direction<0?'Предыдущий период':'Следующий период');
   control.type='button';
   function adjacent(){return SharedRange.adjacentPeriod(first.value,last.value,direction);}
   function move(){
    if(control.disabled||!rows||destroyed)return;
    const a=selected(left),b=selected(right),range=adjacent();
    if(!a||!b||a===b||!range)return;
    const focused=doc.activeElement===control,id=revision;
    [first.value,last.value]=range;
    update();
    if(revision!==id+1||!rows)return;
    announcement.textContent=`Период (UTC): ${range[0]} — ${range[1]} включительно.`;
    const active=doc.activeElement,back=navigation[direction<0?1:0].control;
    if(focused&&control.disabled&&!back.disabled&&(!active||active===control||active===doc.body))back.focus();
   }
   control.addEventListener('click',move);
   group.appendChild(control);
   return {control,adjacent,move};
  });
  for(const el of [hint,button,group,status,announcement,output])root.appendChild(el);
  let rows=null,revision=0,destroyed=false,pending=null,recheck=null;
  // Только после явной загрузки. У кнопок остаются предложения, не исходные календари.
  const choices=node('div');root.appendChild(choices);
  function offer(current,slots){
   if(!current()||!slots||slots.some(row=>!row))return;
   const title=node('p','Подобрать время без отмеченной занятости обоих календарей. 09:00–18:00 UTC, все дни. Это не бронирование.');
   const actions=node('div'),result=node('p');
   actions.setAttribute('role','group');actions.setAttribute('aria-label','Длительность встречи');
   actions.setAttribute('style',wrap+';display:flex;flex-wrap:wrap;gap:0.5em');
   result.setAttribute('role','status');
   for(const [i,minutes] of [15,30,60].entries()){
    const choice=node('button',minutes+' мин');choice.type='button';
    choice.addEventListener('click',()=>{
     if(!current())return;
     const lines=slots[i].map(([a,b])=>`${a.slice(0,10)} · ${a.slice(11,16)}–${b.slice(11,16)} UTC`);
     if(current())result.textContent=lines.length?'Первый подходящий интервал по дням:\n'+lines.join('\n'):
      'В этих границах подходящих интервалов нет.';
    });
    actions.appendChild(choice);
   }
   if(current())choices.replaceChildren(title,actions,result);
  }
  function isLoadCurrent(){
   return !!recheck?.()&&pending!==null;
  }
  function selected(field){
   const i=field.selectedIndex;
   return Number.isInteger(i)&&i>=0&&i<rows.length?rows[i].key:null;
  }
  function clear(){
   const interrupted=pending!==null,id=++revision;
   pending=null;
   recheck=null;
   announcement.textContent='';
   choices.replaceChildren();
   output.replaceChildren();
   if(interrupted){
    try{onCancel?.();}catch{ /* Ошибка обработчика не отменяет сброс панели. */ }
   }
   return id;
  }
  function update(){
   if(!rows||rows.length<2)return;
   const id=clear();
   if(id!==revision)return; // Обработчик мог синхронно отозвать доступ.
   const a=selected(left),b=selected(right);
   remember(a,b);
   descriptions[0].textContent=a?rows[left.selectedIndex].label:'';
   descriptions[1].textContent=b?rows[right.selectedIndex].label:'';
   const distinct=a&&b&&a!==b;
   const valid=!!distinct&&!!SharedRange.periodBounds(first.value,last.value);
   button.disabled=!valid;
   if(id!==revision)return;
   for(const {control,adjacent} of navigation){
    control.disabled=!valid||!adjacent();
    if(id!==revision)return; // blur мог синхронно сменить каталог.
   }
   status.textContent=!distinct?'Выберите два разных календаря':!valid?'Укажите период от 1 до 31 дня':'Нажмите «Загрузить»';
   return valid;
  }
  function render(catalog,message,disposing=false){
   if(destroyed&&!disposing)return;
   rows=null;
   const id=clear();
   if(id!==revision)return;
   const focused=!disposing&&[...fields,button,status,...navigation.map(n=>n.control)].includes(doc.activeElement);
   for(const description of descriptions)description.textContent='';
   // До возможного blur не открываем новый выбор и не публикуем его метки.
   for(const control of [button,...navigation.map(n=>n.control)]){
    control.disabled=true;
    if(id!==revision)return;
   }
   let next=null;
   try{next=snapshot(catalog);}catch{ /* Недоступный каталог закрывает выбор. */ }
   if(id!==revision)return;
   rows=next;
   for(const select of [left,right]){
    select.replaceChildren();
    for(const {label} of rows||[])select.appendChild(node('option',label));
    select.selectedIndex=-1;
   }
   first.value=last.value='';
   if(rows?.length>=2)remember(null,null);
   for(const field of fields){
    field.disabled=!rows||rows.length<2;
    if(id!==revision)return;
   }
   status.textContent=message??(!rows?'Доступ не настроен':rows.length<2?'Недостаточно календарей':'Выберите два разных календаря');
   if(focused)(left.disabled?status:left).focus();
  }
  function setCatalog(catalog){render(catalog);}
  function remember(a,b){
   const id=revision,from=first.value,to=last.value;
   recheck=()=>{
    if(id!==revision)return false;
    if(a===selected(left)&&b===selected(right)&&from===first.value&&to===last.value)return true;
    update();
    return false;
   };
  }
  async function load(){
   if(button.disabled||!rows)return;
   if(!update())return;
   const current=recheck,a=selected(left),b=selected(right),from=first.value,to=last.value;
   const focused=doc.activeElement===button;
   button.disabled=true;
   if(!current())return;
   status.textContent='Загрузка…';
   const active=doc.activeElement;
   if(focused&&(!active||active===button||active===doc.body))status.focus();
   if(!current())return;
   let intervals=null,pair,slots=null;
   pending=current;
   try{
    try{pair=await onLoad(a,b,...SharedRange.periodBounds(from,to));}
    finally{if(pending===current)pending=null;}
    if(!current())return;
    if(Array.isArray(pair)&&pair.length===2&&Reflect.ownKeys(pair).length===3){
     const x=own(pair,0),y=own(pair,1);
     if(x&&y&&own(x,'key')===a&&own(y,'key')===b){
      intervals=SharedCalendarIntersection.compare(from,to,x,y);
      if(intervals)slots=[15,30,60].map(minutes=>SharedCalendarIntersection.suggest(from,to,x,y,minutes));
     }
    }
   }catch{
    if(current()){button.disabled=false;status.textContent='Ошибка загрузки';}
    return;
   }
   if(!current())return;
   button.disabled=false;
   if(!intervals){status.textContent='Данные не подтверждены';return;}
   status.textContent=intervals.length?'Пересечения (UTC)':'В выбранном периоде нет пересечений';
   for(const [start,end] of intervals){
    // Сохраняем полную строку и для DOM без вычисляемого textContent.
    const item=node('li',`${start} — ${end}`);
    item.replaceChildren(...boundary(start),node('span',' — '),...boundary(end));
    if(!current())return;
    output.appendChild(item);
   }
   offer(current,slots);
  }
  for(const field of fields){
   field.addEventListener('change',update);
   field.addEventListener('input',update);
  }
  button.addEventListener('click',load);
  function reset(){setCatalog(null);}
  function revoke(){render(null,'Доступ отозван');}
  function destroy(){
   if(destroyed)return;
   destroyed=true;
   render(null,null,true);
   for(const field of fields){
    field.removeEventListener('change',update);
    field.removeEventListener('input',update);
   }
   button.removeEventListener('click',load);
   for(const {control,move} of navigation)control.removeEventListener('click',move);
   root.replaceChildren();
  }
  reset();
  return {setCatalog,reset,revoke,destroy,isLoadCurrent};
 }
 return {mount};
})();
