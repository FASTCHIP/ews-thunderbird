'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

process.env.TZ='UTC';
const day='2030-01-15',owner='owner@example.invalid',guest='guest@example.invalid';
const free='0'.repeat(96),unknown='4'.repeat(96);
const scripts=['zones','core','meeting-wire','planner-wire','meeting-controller','planner-ui']
 .map(name=>[`xpi/${name}.js`,readFileSync(`xpi/${name}.js`,'utf8')]);
const form=readFileSync('xpi/meetings.html','utf8').match(/<details id="plannerPanel"[^>]*>.*?<\/details>/s)[0];
const time=minutes=>new Date(`${day}T09:00:00Z`).getTime()+minutes*60000;
const clock=minutes=>new Date(time(minutes)).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});

const soapNode=namespaceURI=>(localName,content=[],attrs={})=>({namespaceURI,localName,
 children:Array.isArray(content)?content:[],textContent:typeof content==='string'?content:'',
 getAttribute:name=>attrs[name]??null});
const S=soapNode('http://schemas.xmlsoap.org/soap/envelope/');
const M=soapNode('http://schemas.microsoft.com/exchange/services/2006/messages');
const T=soapNode('http://schemas.microsoft.com/exchange/services/2006/types');
const success={ResponseClass:'Success'};
const code=()=>M('ResponseCode','NoError');
const response=(op,child)=>({documentElement:S('Envelope',[S('Body',[M(op+'Response',[child])])])});
const busy=slots=>M('FreeBusyResponse',[M('ResponseMessage',[code()],success),
 M('FreeBusyView',[T('FreeBusyViewType','MergedOnly'),...(slots===null?[]:[T('MergedFreeBusy',slots)])])]);
const folderReply=response('GetFolder',M('ResponseMessages',[M('GetFolderResponseMessage',[
 code(),M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:'calendar'})])])],success)]));

function setup(role,slots,includeOptional){
 class Element{
  constructor(tag){Object.assign(this,{tag,children:[],dataset:{},attrs:{},hidden:false,value:'',textContent:'',classList:{toggle(){}}});}
  append(...nodes){for(const node of nodes){
   if(node.parent){const siblings=node.parent.children;siblings.splice(siblings.indexOf(node),1);}
   node.parent=this;this.children.push(node);
  }}
  replaceChildren(...nodes){for(const node of this.children)node.parent=null;this.children=[];this.append(...nodes);}
  addEventListener(name,fn){this['on'+name]=fn;}
  setAttribute(name,value){this.attrs[name]=String(value);}
  scrollIntoView(){}
  querySelectorAll(selector){
   const match={button:n=>n.tag==='button','button[data-index]':n=>n.tag==='button'&&'index' in n.dataset,
    '[data-slot]':n=>'slot' in n.dataset}[selector];
   assert.ok(match,selector);
   return this.children.flatMap(n=>[...(match(n)?[n]:[]),...n.querySelectorAll(selector)]);
  }
 }
 const body=new Element('body'),elements=new Map();
 function $(id){if(!elements.has(id))elements.set(id,new Element(id==='plannerPanel'?'details':id==='planCheck'?'button':'div'));return elements.get(id);}
 const ids=['planHint','planCheck','planMessage','planLegend','timeline','planChoices','planSelection'];
 body.append($('plannerPanel'),$('orgPlannerHost'));$('plannerPanel').append(...ids.map($));
 $('plannerPanel').open=/^<details\b[^>]*\bopen\b/.test(form);
 for(const id of ids){
  const [,attrs]=form.match(new RegExp(`<[a-z]+ id="${id}"([^>]*)>`));
  $(id).hidden=/\bhidden\b/.test(attrs);
 }
 $('planHint').textContent=form.match(/<p id="planHint">([^<]*)<\/p>/)[1];
 const legend=form.match(/<div id="planLegend"[^>]*>(.*?)<\/div>/)[1];
 for(const [,value,label] of legend.matchAll(/<span data-code="([0-4])">([^<]*)<\/span>/g)){
  const item=new Element('span');item.dataset.code=value;item.textContent=label;$('planLegend').append(item);
 }
 const trace={api:[],requests:[],writePosts:0,tokens:0},binding={email:owner,ready:true,c:{getProperty:()=>false}};
 const ctx=createContext({$,document:{createElement:tag=>new Element(tag)},work:fn=>fn(),tell(){},
  formatLocal:d=>d.toISOString().slice(0,16),addresses:s=>s?[s]:[],
  RosterUI:{list:r=>r===role||(r==='Resource'&&role==='Room')?[guest]:[],rooms:()=>role==='Room'?[guest]:[]},
  Date:class extends Date{static now(){return time(-60);}}});
 for(const [filename,source] of scripts)runInContext(source,ctx,{filename});
 const controller=new ctx.MeetingController({
  binding:key=>key===owner?binding:null,offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>null,
  parser:()=>({parseFromString:source=>{
   if(source==='GetFolder')return folderReply;
   assert.equal(source,'GetUserAvailability');
   return response(source,M('FreeBusyResponseArray',[busy(free),busy(slots)]));
  }}),
  call(_binding,_auth,op,xml){
   trace.requests.push(op);
   // SOAP reads also use HTTP POST in production. Count only mutating operations here.
   if(!['GetFolder','GetUserAvailability'].includes(op)){trace.writePosts++;assert.fail(`Неожиданный запрос: ${op}`);}
   if(op==='GetUserAvailability')assert.match(xml,new RegExp(`<t:AttendeeType>${role}</t:AttendeeType>`));
   return op;
  },
  uuid(){trace.tokens++;assert.fail('Выпущен токен предпросмотра');}
 });
 let result;
 ctx.api=new Proxy({}, {get(_target,method){return async(...args)=>{
  trace.api.push(method);assert.equal(method,'availability');
  return result=await controller.availability(...args);
 };}});
 const ui=ctx.PlannerUI;
 ui.bind();
 if(role==='Room')ui.setEdit({}); // В форме правки состав и признак переговорной поступают из RosterUI.
 for(const [id,value] of Object.entries({owner,planDate:day,planFrom:'09:00',planUntil:'10:00',planDuration:'30',
  required:role==='Required'?guest:'',optional:role==='Optional'?guest:''}))$(id).value=value;
 $('includeOptional').checked=includeOptional;
 const timeFields=role==='Room'?['orgStart','orgEnd']:['start','end'];
 for(const [i,id] of timeFields.entries())$(id).value=`${day}T08:${i?'30':'00'}`;
 return {$,body,trace,controller,ui,timeFields,result:()=>result};
}

const prefix='Проверено адресов: 2 из 30. ',none='Нет подтверждённого общего свободного времени. ';
const missing=`Есть интервалы без данных: ${guest}. `,suffix='Это проверка, а не бронирование.';
const available='Доступных вариантов: 3. ';
const hours='Время местное. Настройте интересующий день и часы. Exchange не передаёт рабочие часы участников при этой проверке, поэтому они не учитываются.';
for(const [label,role,slots,includeOptional,reason,choices,summary] of [
 ['обязательный участник без данных','Required',unknown,false,'',[],prefix+none+missing+suffix],
 ['переговорная без данных','Room',null,false,'Incomplete',[],prefix+none+missing+suffix],
 ['необязательный без данных; учитывать','Optional',unknown,true,'',[],prefix+none+missing+suffix],
 ['необязательный без данных; не учитывать','Optional',unknown,false,'',[0,1,2],prefix+available+none+missing+suffix],
 ['полностью известный свободный день','Required',free,true,'',[0,1,2],prefix+available+suffix],
 ['MergedFreeBusy короче окна: весь интервал неизвестен','Required','000',false,'Incomplete',[],prefix+none+missing+suffix]
]){
 test(label,async()=>{
  const h=setup(role,slots,includeOptional),{$}=h;
  const times=()=>h.timeFields.map(id=>$(id).value),before=times();
  const visible=node=>!node.hidden&&(node===h.body||!!node.parent&&
   (node.parent.tag!=='details'||node.parent.open)&&visible(node.parent));
  const checkHours=()=>{
   assert.equal(visible($('planHint')),true);
   assert.equal($('planHint').textContent,hours);
  };
  checkHours();
  await $('planCheck').onclick();
  checkHours();
  assert.equal(visible($('planMessage')),true);
  assert.equal($('planMessage').textContent,summary);
  assert.equal(visible($('planLegend')),true);
  const item=$('planLegend').children.find(n=>n.dataset.code==='4');
  assert.equal(item.textContent,'… Нет данных');assert.equal(visible(item),true);
  const row=h.result().rows[1],allFree=slots===free;
  assert.equal(row.role,role);assert.equal(row.reason,reason);assert.equal(row.slots,allFree?'0000':'4444');
  const cells=$('timeline').querySelectorAll('[data-slot]').slice(4);
  assert.deepEqual(cells.map(n=>n.dataset.code),Array(4).fill(allFree?'0':'4'));
  assert.deepEqual(cells.map(n=>n.title),[0,15,30,45].map(i=>`${clock(i)} · ${allFree?'Свободно':'Нет данных'}`));
  const grid=$('timeline').querySelectorAll('button[data-index]'),quick=$('planChoices').querySelectorAll('button[data-index]');
  for(const buttons of [grid,quick])assert.deepEqual(buttons.map(b=>Number(b.dataset.index)),choices);
  assert.deepEqual(Array.from(h.result().choices,c=>c.index),choices);
  const nearest=$('plannerPanel').querySelectorAll('button').filter(b=>b.textContent==='Ближайшее подходящее время');
  assert.equal(nearest.length,allFree?1:0);
  assert.equal(h.ui.guard(),null);assert.deepEqual(times(),before);
  for(const i of choices){
   const range=`${clock(i*15)}–${clock(i*15+30)}`;
   assert.equal(quick[i].textContent,`${range} · ${allFree?'Всем подходит':`нет данных: ${guest}`}`);
   assert.equal(grid[i].attrs['aria-label'],`Выбрать ${range}${allFree?'':` (нет данных: ${guest})`}`);
  }
  if(choices.length){
   await (nearest[0]??quick[0]).onclick();
   assert.deepEqual(times(),[`${day}T09:00`,`${day}T09:30`]);
   assert.deepEqual(Array.from(h.ui.guard().optionalConflicts),allFree?[]:[guest]);
  }
  assert.deepEqual(h.trace,{api:['availability'],requests:['GetFolder','GetFolder','GetUserAvailability'],writePosts:0,tokens:0});
  assert.equal(h.controller.previews.size,0);
 });
}
