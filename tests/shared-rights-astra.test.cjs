'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const file='xpi/shared-rights.js';
const {canReadSharedCalendar:check}=require(require('node:path').resolve(file));
const owner='alice@dept.invalid',id='AbC+/==';
const folder=Object.freeze({ownerSmtp:owner,FolderId:id,FolderClass:'IPF.Appointment',EffectiveRights:Object.freeze({Read:true})});
const read=patch=>check(owner,id,{...folder,...patch});

test('only a read predicate, in CommonJS and as a wire script',()=>{
 const ctx={};
 require('node:vm').runInNewContext(require('node:fs').readFileSync(file,'utf8'),ctx);
 for(const fn of [check,ctx.SharedRights.canReadSharedCalendar]){
  a.equal(fn(owner.toUpperCase(),id,folder),true);
  a.equal(fn(owner,id,{...folder,EffectiveRights:{Read:true,Modify:true,Delete:true,CreateContents:true}}),true);
  a.equal(fn(owner,id,{...folder,EffectiveRights:{Read:false}}),false);
 }
});
test('matching display or claimed identity cannot repair a swapped binding',()=>{
 a.equal(read({ownerSmtp:'bob@dept.invalid'}),false);
 a.equal(read({ownerSmtp:'bob@dept.invalid',DisplayName:owner,verified:true}),false);
 a.equal(read({FolderId:id.toLowerCase()}),false);
 a.equal(check(owner,'different',folder),false);
 a.equal(read({FolderClass:'IPF.Note'}),false);
 for(const value of ['',null,undefined,'bad','a..b@dept.invalid','K@dept.invalid',owner+';bob@dept.invalid'])
  a.equal(check(value,id,{...folder,ownerSmtp:value}),false);
 for(const value of ['',null,undefined,' ',id+'\n',42,[id]])
  a.equal(check(owner,value,{...folder,FolderId:value}),false);
});
test('unknown rights, coercion and conflicting evidence fail closed',()=>{
 for(const Read of [undefined,null,false,'true','false',1,[true],new Boolean(true)])
  a.equal(read({EffectiveRights:{Read}}),false);
 for(const EffectiveRights of [null,{},'unknown',{Modify:true,ViewPrivateItems:true},{Read:true,read:false},[{Read:true}]])
  a.equal(read({EffectiveRights}),false);
 for(const f of [null,undefined,[folder],[folder,folder],{...folder,folderId:'other'}])a.equal(check(owner,id,f),false);
});
test('each field must be an own data property; never invoke getters',()=>{
 for(const key of Object.keys(folder)){
  const copy={...folder};delete copy[key];
  a.equal(check(owner,id,copy),false);
  a.equal(check(owner,id,Object.assign(Object.create({[key]:folder[key]}),copy)),false);
  a.equal(check(owner,id,Object.defineProperty(copy,key,{get(){a.fail(key);}})),false);
 }
 a.equal(read({EffectiveRights:Object.create({Read:true})}),false);
 a.equal(read({EffectiveRights:{get Read(){a.fail('getter');}}}),false);
});
