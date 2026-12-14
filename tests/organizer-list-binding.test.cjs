'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
class Fault extends Error {constructor(code){super(code);this.code=code;}}
const ctx=vm.createContext({Ews:{Fault},MeetingWire:{}});
for (const n of ['meeting','organizer']) {
  const file='xpi/'+n+'-controller.js';
  vm.runInContext(fs.readFileSync(file,'utf8'),ctx,{filename:file});
}
function binding(name){
  const email=name+'@example.invalid';
  return {key:'key',hash:'h-'+name,email,gen:1,rows:[{id:name,title:name,
    organizer:{address:email},guests:[{address:'guest@example.invalid'}],a:'2030-07-14T07:00:00Z'}]};
}
for(const change of ['same','replace','remove','new address','clear','detach']) {
  test('Organizer list: journal and rows belong to one binding: '+change,async()=>{
    const a=binding('alpha'),b=binding('beta'),start=Promise.withResolvers(),finish=Promise.withResolvers();
    let bound=a;
    const reads=[];
    const c=new ctx.OrganizerController({binding:k=>k==='key'?bound:null,
      readJournal:async box=>{reads.push(box);start.resolve();await finish.promise;
        return {p:{state:'pending',orgOp:'change',item:box.hash,at:1}};},
      saveJournal:()=>assert.fail('read only')});
    const pending=c.orgList('key');await start.promise;
    if(change==='replace')bound=b;
    if(change==='remove')bound=null;
    if(change==='new address')a.email=b.email;
    if(change==='clear')a.gen++;
    if(change==='detach')a.dead=true;
    finish.resolve();
    if(change==='same') {
      const result=await pending;
      assert.deepEqual(Array.from(result.items,x=>x.id),['alpha']);
      assert.deepEqual(Array.from(result.pending,x=>x.id),['h-alpha']);
    } else await assert.rejects(pending,{code:'IdentityChanged'});
    assert.deepEqual(reads,[a]);
    bound=b;
    const fresh=await c.orgList('key');
    assert.deepEqual(Array.from(fresh.items,x=>x.id),['beta']);
    assert.deepEqual(Array.from(fresh.pending,x=>x.id),['h-beta']);
  });
}
