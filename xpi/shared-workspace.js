'use strict';
const {bindSharedCatalogLoad,bindRequestSnapshotCatalogLoad}=require('./shared-catalog-load.js');
const {createSharedCatalogPages}=require('./shared-catalog-pages.js');

// Private controls keep the catalog, chooser and period on their normal event path.
function field(){
 const events=new Map();
 return {value:'',addEventListener(type,fn){events.set(type,fn);},fire(type){return events.get(type)();}};
}
function createSharedWorkspace(){
 return createWorkspace(bindSharedCatalogLoad);
}
function createRequestSnapshotWorkspace(){
 return createWorkspace(bindRequestSnapshotCatalogLoad);
}
function createWorkspace(bindLoad){
 let choices=[];
 const key={...field(),tagName:'select',ownerDocument:{createElement:()=>({})},
  replaceChildren(){choices=[];},
  appendChild(option){choices.push(Object.freeze({key:option.value,label:option.textContent}));}
 };
 const first=field(),last=field(),show=field(),clear=field(),status={},list={};
 const loader=bindLoad({key,first,last,show,clear,status,list});
 function open(driver,readerSmtp,gen,catalogDriver,sessionCurrent=undefined){
  return loader.load(driver,readerSmtp,gen,createSharedCatalogPages(catalogDriver,sessionCurrent));
 }
 let selection;
 function deselect(){
  selection=undefined;
  key.value='';key.selectedIndex=-1;
  key.fire('input');
 }
 function setPeriod(from,to,selected=undefined){
  first.value=from;last.value=to;
  // With no published options there may still be a page in flight.
  if(!choices.length)return loader.reset();
  deselect();
  // An option is a ticket for one publication and one period, not just a key.
  let successor;
  choices=choices.map(choice=>{
   const next=Object.freeze({...choice});
   if(choice===selected)successor=next;
   return next;
  });
  loader.render();
  if(choices.includes(successor))return successor;
 }
 function select(choice){
  if(!choices.includes(choice))return;
  // A binding callback can select again, even with the same ticket.
  const request=selection={};
  loader.render();
  if(selection!==request||!choices.includes(choice))return;
  key.value=choice.key;
  key.fire('change');
  return show.fire('click');
 }
 function snapshot(){
  loader.render();
  return {choices:choices.slice(),status:status.textContent,list:list.textContent};
 }
 return {open,setPeriod,select,deselect,snapshot,reset:loader.reset};
}
module.exports={createSharedWorkspace,createRequestSnapshotWorkspace};
