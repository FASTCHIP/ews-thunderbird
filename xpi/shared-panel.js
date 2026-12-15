'use strict';
const {createSharedPeriod,createRequestSnapshotPeriod}=require('./shared-period.js');

function bindSharedPanel(source,controls){
 return bindPeriod(createSharedPeriod(source),controls);
}
function bindRequestSnapshotPanel(driver,controls){
 return bindPeriod(createRequestSnapshotPeriod(driver),controls);
}
function bindPeriod(period,controls){
 const {key,first,last,show,clear,status,list}=controls;
 let active=null,writing=false,lines,message;
 function render(){
  if(active&&(active.key!==key.value||active.first!==first.value||active.last!==last.value))return reset();
  const row=period.row();
  const busy=row.state==='busy'&&row.intervals.length>0;
  lines=busy?row.intervals.map(({start,end})=>`${start} — ${end}`).join('\n'):'';
  message=busy?'Занято (UTC). Остальное неизвестно.':
   row.state==='empty'?'За период событий не получено. Доступность неизвестна.':'Нет данных';
  // Любой сеттер может синхронно отозвать данные до завершения записи.
  if(writing)return;
  writing=true;
  try{
   let written,announced;
   do{
    written=lines;
    list.textContent=written;
    if(written!==lines)continue;
    announced=message;
    status.textContent=announced;
   }while(written!==lines||announced!==message);
  }finally{writing=false;}
 }
 function reset(){
  active=null;
  period.clear();
  render();
 }
 async function select(){
  const request={key:key.value,first:first.value,last:last.value};
  active=request;
  period.clear();
  render();
  if(active!==request)return;
  try{
   await period.select(request.key,request.first,request.last);
  }catch{
   if(active===request)reset();
   return;
  }
  if(active===request)render();
 }
 for(const field of [key,first,last]){
  field.addEventListener('input',reset);
  field.addEventListener('change',reset);
 }
 clear.addEventListener('click',reset);
 show.addEventListener('click',select);
 render();
 return {reset,render};
}
module.exports={bindSharedPanel,bindRequestSnapshotPanel};
