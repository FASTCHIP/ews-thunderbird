'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
process.env.TZ='UTC';
const email='owner@example.invalid',pacific='Pacific Standard Time';
const soap='http://schemas.xmlsoap.org/soap/envelope/',ews='http://schemas.microsoft.com/exchange/services/2006/';
const branch=namespaceURI=>(localName,...children)=>({namespaceURI,localName,children,textContent:'',getAttribute:()=>null});
const s=branch(soap),m=branch(ews+'messages'),t=branch(ews+'types');
const field=(name,value)=>({...t(name),textContent:String(value)});
const named=id=>({...t('TimeZone'),getAttribute:key=>key==='Id'?id:null});
const rule=(name,bias,order,month)=>t(name,field('Bias',bias),field('Time','02:00:00'),field('DayOrder',order),field('Month',month),field('DayOfWeek','Sunday'));
const rules=t('TimeZone',field('Bias',480),rule('StandardTime',0,1,11),rule('DaylightTime',-60,2,3));
function parser(count,{zone,day,start,end}){
 const period=t('WorkingPeriod',field('DayOfWeek',day),field('StartTimeInMinutes',start),field('EndTimeInMinutes',end));
 const hours=t('WorkingHours',zone,t('WorkingPeriodArray',period));
 const message={...m('ResponseMessage',{...m('ResponseCode'),textContent:'NoError'}),getAttribute:k=>k==='ResponseClass'?'Success':null};
 const view=m('FreeBusyView',field('FreeBusyViewType','FreeBusyMerged'),field('MergedFreeBusy','0'.repeat(count)),hours);
 const array=m('FreeBusyResponseArray',m('FreeBusyResponse',message,view));
 const documentElement=s('Envelope',s('Body',m('GetUserAvailabilityResponse',array)));
 return {parseFromString:()=>({documentElement})};
}
async function select(planDate='2030-07-15',planFrom='06:30',planUntil='07:00'){
 const elements=new Map(),calls=[];
 const element=()=>({value:'',checked:false,children:[],dataset:{},setAttribute(){},querySelectorAll(){return [];},
  append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},addEventListener(type,fn){this['on'+type]=fn;}});
 const $=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
 for(const [id,value] of Object.entries({owner:'key',planDate,planFrom,planUntil,planDuration:'30'}))$(id).value=value;
 $('owner').selectedOptions=[{textContent:email}];
 const fixture={zone:named(pacific),day:'Sunday',start:1410,end:1440};
 const api=new Proxy({availability(key,input,hours){
  const wire=ctx.PlannerWire,p=wire.spec(email,input);
  const rows=wire.availability(parser(p.wireCount,fixture),'',p,hours);
  return {start:p.start,count:p.count,rows,choices:hours?[]:wire.suggestions(p,rows,0)};
 }},{get(target,key){calls.push(key);return target[key];}});
 const ctx=vm.createContext({$,api,document:{createElement:element},addresses:()=>[],formatLocal:d=>d.toISOString().slice(0,16),work:fn=>fn(),tell(){}});
 for(const file of ['zones','core','meeting-wire','planner-wire','planner-ui'])vm.runInContext(readFileSync(`xpi/${file}.js`,'utf8'),ctx);
 const ui=ctx.PlannerUI;ui.bind();await $('planCheck').onclick();await $('planChoices').children[0].onclick();
 const guard=structuredClone(ui.guard());assert.ok(guard);
 assert.deepEqual(calls.splice(0),['availability']);
 return async changes=>{
  Object.assign(fixture,changes);await $('planHours').onclick();
  assert.deepEqual(structuredClone(ui.guard()),guard);
  assert.deepEqual(calls.splice(0),['availability']);
  return $('planHoursRows').children[0].textContent;
 };
}
const unknown=/ — не удалось сопоставить выбранное время с графиком$/;
test('Понедельник UTC — воскресенье в Калифорнии, до полуночи включается весь слот',async()=>{
 const hours=await select();
 assert.match(await hours({}),/Вс 23:30–24:00 .* — в рабочих часах$/);
 assert.match(await hours({end:1439}),/Вс 23:30–23:59 .* — вне рабочих часов$/);
 assert.match(await hours({zone:named('America/Los_Angeles'),end:1440}),/ — в рабочих часах$/);
 assert.match(await hours({zone:named('UTC')}),/ — вне рабочих часов$/);
});
test('Неизвестный пояс и правила Exchange не заменяются смещением или местным поясом',async()=>{
 const hours=await select();
 for(const zone of [named('Unknown Standard Time'),named('constructor'),rules])assert.match(await hours({zone}),unknown);
});
test('Переход часов в Windows-поясе не даёт подтверждения',async()=>{
 const hours=await select('2030-03-10','09:45','10:15');
 assert.match(await hours({start:0}),unknown);
});
