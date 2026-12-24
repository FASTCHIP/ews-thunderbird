'use strict';

var SharedCalendarIntersection=(()=>{
 function own(object,key){
  return Object.getOwnPropertyDescriptor(object,key)?.value;
 }
 function dense(value){
  return Array.isArray(value)&&Reflect.ownKeys(value).length===value.length+1;
 }
 function canonical(value){
  if(typeof value!=='string'||value.length!==24)return false;
  const time=Date.parse(value);
  return Number.isFinite(time)&&new Date(time).toISOString()===value;
 }
 function confirmed(row,start,end){
  if(!row||typeof row!=='object'||Array.isArray(row)||Reflect.ownKeys(row).length!==5||
     own(row,'start')!==start||own(row,'end')!==end||own(row,'complete')!==true)return null;
  const proto=Object.getPrototypeOf(row);
  if(proto!==null&&Object.getPrototypeOf(proto)!==null)return null;
  const key=own(row,'key'),intervals=own(row,'intervals');
  if(typeof key!=='string'||!key||/[\s\p{Cc}\p{Cf}]/u.test(key)||!dense(intervals))return null;
  const pairs=[];
  let previous=null;
  for(let i=0;i<intervals.length;i++){
   const pair=own(intervals,i);
   if(!dense(pair)||pair.length!==2)return null;
   const from=own(pair,0),to=own(pair,1);
   if(!canonical(from)||!canonical(to)||from<start||from>=to||to>end||
      (previous!==null&&from<=previous))return null;
   pairs.push([from,to]);
   previous=to;
  }
  return {key,pairs};
 }
 function compare(first,last,left,right){
  if(arguments.length!==4)return null;
  try{
   const bounds=SharedRange.periodBounds(first,last);
   if(!bounds)return null;
   // Проверяем оба союза целиком, даже если один из них пуст.
   const a=confirmed(left,...bounds),b=confirmed(right,...bounds);
   if(!a||!b||a.key===b.key)return null;
   const result=[];
   let i=0,j=0;
   while(i<a.pairs.length&&j<b.pairs.length){
    const [x,y]=a.pairs[i],[u,v]=b.pairs[j];
    const from=x>u?x:u,to=y<v?y:v;
    if(from<to)result.push([from,to]);
    if(y<=v)i++;
    if(v<=y)j++;
   }
   // Пустой результат не подтверждает доступность.
   return result;
  }catch{return null;}
 }
 // Один пример на день. Только из двух полных снимков; это не бронь.
 function suggest(first,last,left,right,minutes){
  if(arguments.length!==5||![15,30,60].includes(minutes))return null;
  try{
   const bounds=SharedRange.periodBounds(first,last);
   if(!bounds)return null;
   const a=confirmed(left,...bounds),b=confirmed(right,...bounds);
   if(!a||!b||a.key===b.key)return null;
   const busy=a.pairs.concat(b.pairs).map(([s,e])=>[Date.parse(s),Date.parse(e)]).sort((a,b)=>a[0]-b[0]);
   const step=15*60000,length=minutes*60000,windows=[];
   for(let day=Date.parse(bounds[0]);day<Date.parse(bounds[1]);day+=86400000){
    let candidate=day+9*3600000;
    const closing=day+18*3600000;
    for(const [start,end] of busy){
     if(candidate+length<=start||candidate+length>closing)break;
     if(end>candidate)candidate=Math.ceil(end/step)*step;
    }
    if(candidate+length<=closing)
     windows.push([new Date(candidate).toISOString(),new Date(candidate+length).toISOString()]);
   }
   return windows;
  }catch{return null;}
 }
 return Object.freeze({compare,suggest});
})();
