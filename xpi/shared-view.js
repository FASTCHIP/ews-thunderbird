'use strict';
const {createReader}=require('./shared-reader.js');
const {createPageSource}=require('./shared-page.js');
const {createRequestSnapshotReader}=require('./shared-snapshot-source.js');

function unknown(){return {state:'unknown',intervals:[]};}
function project(busy){
 if(!busy)return unknown();
 if(!busy.length)return {state:'empty',intervals:[]};
 // The reader supplies frozen intervals with fixed-width UTC timestamps.
 const ordered=busy.slice().sort((a,b)=>a.start<b.start?-1:a.start>b.start?1:0);
 const intervals=[];
 for(const {start,end} of ordered){
  const last=intervals[intervals.length-1];
  if(!last||start>last.end)intervals.push({start,end});
  else if(end>last.end)last.end=end;
 }
 return {state:'busy',intervals};
}
function createSharedView(source){
 return viewForReader(createReader(createPageSource(source,true)));
}
function createRequestSnapshotView(driver){
 return viewForReader(createRequestSnapshotReader(driver));
}
function viewForReader(reader){
 function row(key){return project(reader.peek(key));}
 async function refresh(key,from,to){
  const published=await reader.refresh(key,from,to);
  if(!published)return unknown();
  // Only this request's own snapshot may be returned, never its successor.
  const current=reader.peek(key);
  return current===published?project(current):unknown();
 }
 function reset(key){
  reader.reset(key);
  return unknown();
 }
 return {refresh,reset,row};
}
module.exports={createSharedView,createRequestSnapshotView};
