'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {createRequestSnapshotSharedView}=require(require('node:path').resolve('xpi/shared-comparison-screen.js'));
function element(){
 const events=new Map();
 return {children:[],value:'',ownerDocument:{createElement:element},setAttribute(){},
  replaceChildren(...nodes){this.children=nodes;},addEventListener(k,f){events.set(k,f);},
  click(){return events.get('click')();},change(value){this.value=value;events.get('change')();}};
}
function fixture(){
 const root=element(),calls=[],scope={readerSmtp:'r@local.invalid',gen:1};
 const row={key:'a',label:'Группа',ownerSmtp:'a@local.invalid',FolderId:'A'},handle={...scope,ownerSmtp:row.ownerSmtp,FolderId:row.FolderId};
 const catalogDriver={binding(){calls.push('binding');return scope;},page(h,offset){
  calls.push('page');return {...scope,offset,complete:true,rows:[{...row}]};
 }};
 const readDriver={binding(){calls.push('read.binding');return handle;},identity(){calls.push('identity');return null;},
  folder(){calls.push('folder');},calendarView(){calls.push('calendarView');}};
 const entries=[{label:'Ящик',binding:{...scope},catalogDriver,readDriver}];
 const view=createRequestSnapshotSharedView(root,entries);
 function select(){
  const [mail,mode,host]=root.children;mail.change('0');
  return {mode,host};
 }
 return {calls,catalogDriver,entries,view,select};
}
async function single(host){
 const [first,last,load,folders]=host.children;
 first.change('2024-02-29');last.change('2024-02-29');await load.click();
 return folders.children;
}
for(const key of ['binding','page'])for(const between of [false,true]){
 test(`Подмена ${key} ${between?'между режимами':'до первой загрузки'}: отзыв до rebind`,async()=>{
  const {calls,catalogDriver,entries,view,select}=fixture(),{mode,host}=select();
  const original=catalogDriver[key];
  if(between){a.equal((await single(host)).length,1);a.ok(calls.includes('page'));calls.length=0;}
  catalogDriver[key]=function(...args){calls.push('подмена');return original.apply(this,args);};
  if(between){mode.change('compare');await host.children[0].click();}
  else await single(host);
  a.deepEqual(calls,[]);
  catalogDriver[key]=original;view.render();
  mode.change('compare');await host.children[0].click();
  mode.change('single');a.deepEqual(await single(host),[]);a.deepEqual(calls,[]);
  view.rebind(entries);
  const [button]=await single(select().host);await button.click();
  a.ok(calls.includes('page'));a.ok(calls.includes('identity'));
 });
}
for(const key of ['binding','page'])test(`Геттер ${key} не вызывается при проверке и rebind`,async()=>{
 const {calls,catalogDriver,entries,view,select}=fixture(),{host}=select();
 const original=catalogDriver[key];
 Object.defineProperty(catalogDriver,key,{get(){calls.push('геттер');return original;}});
 await single(host);view.rebind(entries);await single(select().host);
 a.deepEqual(calls,[]);
});
