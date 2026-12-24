'use strict';

var SharedCalendarUnion=(()=>{
 function parse(parser,xml,id,first,last){
  if(arguments.length!==5)return null;
  try{
   const bounds=SharedRange.periodBounds(first,last);
   if(!bounds)return null;
   const rows=SharedCalendarResponse.parse(parser,xml,id,first,last);
   if(!Array.isArray(rows))return null;
   const [from,to]=bounds,union=[];
   // B4b returns canonical UTC intervals intersecting the window.
   rows.sort((a,b)=>a.start<b.start?-1:a.start>b.start?1:0);
   for(const {start,end} of rows){
    const left=start<from?from:start,right=end>to?to:end;
    const previous=union[union.length-1];
    if(!previous||left>previous[1])union.push([left,right]);
    else if(right>previous[1])previous[1]=right;
   }
   return union;
  }catch{return null;}
 }
 return Object.freeze({parse});
})();
