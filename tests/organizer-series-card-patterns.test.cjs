'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const key='binding-key',id='series-master',owner='owner@dept.invalid';
const guest='guest@dept.invalid',room='room@dept.invalid';
const day='2030-07-01',last='2030-12-31';
const date={kind:'date',start:day,end:last},count={kind:'count',start:day,count:7},none={kind:'none',start:day};
const zero={modified:0,deleted:0},two={modified:1,deleted:1};

function fixture(recurrence,exceptions){
 const nodes=new Map(),apiCalls=[],soap=[];
 const el=()=>({value:'',textContent:'',hidden:false,open:false,dataset:{},children:[],append(n){this.children.push(n);},replaceChildren(){this.children=[];},addEventListener(){},setAttribute(name,value){(this.attrs??=new Map()).set(String(name),String(value));},getAttribute(name){return this.attrs?.get(String(name))??null;},removeAttribute(name){this.attrs?.delete(String(name));}});
 function $(name){if(!nodes.has(name)){const n=el();if(name==='orgRoster')n.tBodies=[el()];nodes.set(name,n);}return nodes.get(name);}
 $('orgDetail').hidden=true;
 $('owner').value=key;
 $('orgEvent').value=id;
 const env=vm.createContext({Intl,URL,$,document:{createElement:el},work:fn=>fn(),
  RosterUI:{clear(){}},PlannerUI:{setEdit(){}},review:()=>assert.fail('Карточка открыла подтверждение')});
 for(const name of ['zones','core','recurrence','meeting-wire','organizer-wire','meeting-controller','organizer-controller','occurrence-controller','organizer-ui']){
  const source=fs.readFileSync(`xpi/${name}.js`,'utf8');
  vm.runInContext(source,env,{filename:`${name}.js`});
 }
 const binding={key,email:owner,ready:true,c:{getProperty:()=>false}};
 const ctl=new env.OccurrenceController({binding:k=>k===key?binding:null,offline:()=>false,ownerStillMatches:()=>true,
  credentials:async()=>null,parser:()=>null,
  async call(_binding,_auth,op){soap.push(op);assert.fail(`Неожиданный SOAP: ${op}`);}});
 // Готовая карточка проверяет отрисовку, не разбор SOAP и не чтение мастера.
 const card={kind:'seriesReadOnly',id,key,owner,subject:'Мастер серии',location:'Переговорная',
  start:'2030-07-01T13:00:00Z',end:'2030-07-01T14:00:00Z',startTz:'Eastern Standard Time',
  startLocal:`${day} 09:00:00`,endLocal:`${day} 10:00:00`,recurrence,exceptions,
  roster:{addresses:[guest],resources:[room],complete:false}};
 env.api=new Proxy({orgInspect:async()=>card},{get(stubs,name){return async(...args)=>{
  apiCalls.push([name,...args]);
  if(Object.hasOwn(stubs,name))return stubs[name](...args);
  if(typeof ctl[name]==='function')return ctl[name](...args);
  assert.fail(`Неожиданный API: ${String(name)}`);
 };}});
 env.OrganizerUI.bind();
 return {$,apiCalls,soap,open:()=>env.OrganizerUI.open()};
}

for(const [recurrence,pattern,bounds,exceptions] of [
 [{type:'Daily',interval:3,range:count},'интервал 3 дн.',`с ${day}; повторов: 7`,zero],
 [{type:'AbsoluteMonthly',interval:2,dayOfMonth:15,range:date},'интервал 2 мес.; число месяца: 15',`с ${day} по ${last}`,two],
 [{type:'RelativeMonthly',interval:1,index:'Last',days:['Friday'],range:none},'интервал 1 мес.; последний день: Пятница',`с ${day}; без даты окончания`,zero],
 [{type:'AbsoluteYearly',interval:1,dayOfMonth:9,month:'October',range:none},'интервал 1 г.; число месяца: 9; месяц: октябрь',`с ${day}; без даты окончания`,two],
 [{type:'RelativeYearly',interval:1,month:'November',index:'First',days:['Tuesday'],range:count},'интервал 1 г.; 1-й день: Вторник; месяц: ноябрь',`с ${day}; повторов: 7`,zero],
 [{type:'Weekly',interval:2,range:none},'интервал 2 нед.',`с ${day}; без даты окончания`,two],
])test(`карточка мастера: ${recurrence.type} (${recurrence.range.kind})`,async()=>{
 const h=fixture(recurrence,exceptions);
 await h.open();
 const about=h.$('orgAbout').textContent,lines=about.split('\n');
 assert.doesNotMatch(about,/undefined|NaN|null/);
 if(recurrence.type==='Weekly')assert.doesNotMatch(about,/\(\s*\)/,'нет пустых скобок при отсутствии дней');
 assert.ok(lines.includes('Мастер серии — только чтение'));
 assert.ok(lines.includes(`Известные адреса: ${guest}`));
 assert.ok(lines.includes(`Ресурсы: ${room}`));
 assert.ok(lines.includes(exceptions===zero?'Исключений нет':'Исключения: изменённых: 1, удалённых: 1'),about);
 assert.equal(h.$('orgDetail').hidden,false);
 assert.equal(h.$('orgWarning').hidden,false);
 assert.match(h.$('orgWarning').textContent,/состав серии может быть неполным/i);
 assert.equal(h.$('orgEdit').hidden,true);
 assert.equal(h.$('orgCancelBox').hidden,true);
 assert.deepEqual(h.apiCalls,[['orgInspect',key,id]],'только inspect');
 assert.deepEqual(h.soap,[],'нет SOAP-вызовов, включая записи');
 assert.equal(lines.find(line=>line.startsWith('Границы: ')),`Границы: ${bounds}`,'границы серии');
 assert.equal(lines.find(line=>line.startsWith('Повтор: ')),`Повтор: ${pattern}`,'подпись шаблона');
});
