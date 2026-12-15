'use strict';
const {createSharedPicker,createRequestSnapshotPicker}=require('./shared-picker.js');
const day=86400000;

function midnight(date){
 if(typeof date!=='string'||!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date))return NaN;
 const stamp=date+'T00:00:00.000Z';
 const time=Date.parse(stamp);
 // Reject impossible dates that the parser normalizes into the next month.
 return Number.isFinite(time)&&new Date(time).toISOString()===stamp?time:NaN;
}
function periodBounds(first,last){
 const from=midnight(first),to=midnight(last)+day;
 if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from||to-from>31*day||last==='9999-12-31')return null;
 return [new Date(from).toISOString(),new Date(to).toISOString()];
}
function adjacentPeriod(first,last,direction){
 const bounds=periodBounds(first,last);
 if(!bounds||(direction!==1&&direction!==-1))return null;
 const [from,to]=bounds.map(Date.parse),offset=direction*(to-from);
 const dates=[from,to-day].map(time=>new Date(time+offset).toISOString().split('T')[0]);
 return periodBounds(...dates)?dates:null;
}
function createSharedPeriod(source){
 return periodForPicker(createSharedPicker(source));
}
function createRequestSnapshotPeriod(driver){
 return periodForPicker(createRequestSnapshotPicker(driver));
}
function periodForPicker(picker){
 async function select(key,first,last){
  const bounds=periodBounds(first,last);
  return bounds?picker.select(key,...bounds):picker.clear();
 }
 return {select,row:picker.row,reset:picker.reset,clear:picker.clear};
}
module.exports={createSharedPeriod,createRequestSnapshotPeriod,periodBounds,adjacentPeriod};
