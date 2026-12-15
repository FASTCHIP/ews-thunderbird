'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {sharedBusyInterval:project}=require(require('node:path').resolve('xpi/shared-rights.js'));
const owner='alice@dept.invalid',id='AbC+/==';
const folder=Object.freeze({ownerSmtp:owner,FolderId:id,FolderClass:'IPF.Appointment',EffectiveRights:Object.freeze({Read:true})});
const start='2024-02-29T10:00:00.001Z',end='2024-02-29T10:00:00.002Z';
const item=Object.freeze({folderId:id,start,end,cancelled:false,busy:'Busy'});
const read=value=>project(owner,id,folder,value);

test('only the interval survives, even with private access and arbitrary content',()=>{
 for(const busy of ['Busy','Tentative','OOF']){
  const value=Object.freeze({...item,busy,id:'private-id',email:owner,subject:'secret',body:'notes',
   isPrivate:true,custom:{details:'hidden'},[Symbol('extra')]:owner,get content(){a.fail('content');},get toJSON(){a.fail('serialization');}});
  for(const ViewPrivateItems of [false,true]){
   const result=project(owner.toUpperCase(),id,{...folder,EffectiveRights:{Read:true,ViewPrivateItems}},value);
   a.deepEqual(result,{start,end});
   a.deepEqual(Reflect.ownKeys(result).sort(),['end','start']);
   for(const key of ['start','end'])a.equal(Object.getOwnPropertyDescriptor(result,key).value,value[key]);
  }
 }
});
test('recheck binding and rights on every call',()=>{
 const effective={Read:true,ViewPrivateItems:true},f={...folder,EffectiveRights:effective};
 a.deepEqual(project(owner,id,f,item),{start,end});
 effective.Read=false;
 a.equal(project(owner,id,f,item),null);
 delete effective.Read;
 a.equal(project(owner,id,f,item),null);
 a.equal(project('bob@dept.invalid',id,folder,item),null);
 a.equal(project(owner,'other',folder,{...item,folderId:'other'}),null);
 a.equal(project(owner,id,{...folder,EffectiveRights:{get Read(){a.fail('Read');}}},item),null);
});
test('reject ambiguous records, mismatches and non-busy states',()=>{
 for(const value of [null,undefined,[item],Object.assign([],item),{...item,FolderId:'other'},{...item,Busy:'Free'}])a.equal(read(value),null);
 for(const folderId of [id.toLowerCase(),[id],new String(id)])a.equal(read({...item,folderId}),null);
 for(const busy of ['Free','NoData','busy','WorkingElsewhere',null,['Busy']])a.equal(read({...item,busy}),null);
 for(const cancelled of [true,0,'false',null])a.equal(read({...item,cancelled}),null);
});
test('require own data fields without invoking accessors',()=>{
 for(const key of Object.keys(item)){
  const copy={...item};delete copy[key];
  a.equal(read(copy),null);
  a.equal(read(Object.assign(Object.create({[key]:item[key]}),copy)),null);
  a.equal(read(Object.defineProperty(copy,key,{get(){a.fail(key);}})),null);
 }
});
test('strict UTC milliseconds, real dates and positive duration',()=>{
 for(const bad of ['2024-02-29T10:00:00Z','2024-02-29T10:00:00.00Z','2024-02-29T10:00:00.000+00:00',
  '0000-01-01T10:00:00.000Z','2024-02-30T10:00:00.000Z','2024-02-28T24:00:00.000Z','invalid',start+'\n',0,new Date(start),[start]]){
  a.equal(read({...item,start:bad}),null);
  a.equal(read({...item,end:bad}),null);
 }
 a.equal(read({...item,end:start}),null);
 a.equal(read({...item,start:end,end:start}),null);
});
