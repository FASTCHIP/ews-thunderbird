'use strict';
var SharedRange=(()=>{
 const day=86400000;
 function midnight(date){
  if(typeof date!=='string'||!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date))return NaN;
  const stamp=date+'T00:00:00.000Z';
  const time=Date.parse(stamp);
  // Reject impossible dates that the parser normalizes into the next month.
  return Number.isFinite(time)&&new Date(time).toISOString()===stamp?time:NaN;
 }
 const min=midnight('0001-01-01'),max=midnight('9999-12-31');
 function range(first,last){
  const from=midnight(first),to=midnight(last)+day;
  return from<to&&to-from<=31*day&&to<=max?[from,to]:null;
 }
 function periodBounds(first,last){
  const bounds=range(first,last);
  return bounds&&bounds.map(time=>new Date(time).toISOString());
 }
 function adjacentPeriod(first,last,direction){
  if(direction!==1&&direction!==-1)return null;
  const bounds=range(first,last);
  if(!bounds)return null;
  const [from,to]=bounds,offset=direction*(to-from);
  if(from+offset<min||to+offset>max)return null;
  return [from,to-day].map(time=>new Date(time+offset).toISOString().slice(0,10));
 }
 return {periodBounds,adjacentPeriod};
})();
