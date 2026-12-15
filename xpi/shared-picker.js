'use strict';
const {createSharedView,createRequestSnapshotView}=require('./shared-view.js');

function unknown(){return {state:'unknown',intervals:[]};}
function valid(key){return typeof key==='string'&&key.length>0&&!/[\s\p{Cc}]/u.test(key);}
function createSharedPicker(source){
 return pickerForView(createSharedView(source));
}
function createRequestSnapshotPicker(driver){
 return pickerForView(createRequestSnapshotView(driver));
}
function pickerForView(view){
 let selected=null;
 function row(){return selected?view.row(selected.key):unknown();}
 function clear(){
  if(selected)view.reset(selected.key);
  selected=null;
  return unknown();
 }
 function reset(key){
  if(!valid(key))return unknown();
  if(selected&&selected.key===key)selected=null;
  return view.reset(key);
 }
 async function select(key,from,to){
  if(!valid(key))return clear();
  if(selected&&selected.key!==key)clear();
  // Each period owns a distinct selection, even when returning to the same key.
  const request={key};
  selected=request;
  await view.refresh(key,from,to);
  return selected===request?row():unknown();
 }
 return {select,row,reset,clear};
}
module.exports={createSharedPicker,createRequestSnapshotPicker};
