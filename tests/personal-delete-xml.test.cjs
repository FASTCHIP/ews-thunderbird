'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const filename of ['xpi/core.js','xpi/meeting-wire.js']){
  vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const {personalDeleteRequest:request}=ctx.MeetingWire;

test('Только DeleteItem для одной личной записи без рассылки, оба атрибута экранированы',()=>{
  const special=`&<>"'`;
  assert.equal(request(`Id${special}📌`,`Key${special}+/=`),
    '<m:DeleteItem DeleteType="MoveToDeletedItems" SendMeetingCancellations="SendToNone">'+
    '<m:ItemIds><t:ItemId Id="Id&amp;&lt;&gt;&quot;&apos;📌" ChangeKey="Key&amp;&lt;&gt;&quot;&apos;+/="/>'+
    '</m:ItemIds></m:DeleteItem>');
});

test('Нужны ровно два аргумента, режим передать нельзя',()=>{
  for(const args of [[],['i'],['i','k',undefined],['i','k','HardDelete'],['i','k',{mode:'SendToAll'}]]){
    assert.throws(()=>request(...args),{code:'InvalidDraft'});
  }
});

test('Id и ChangeKey: до 4096 символов без обрезки и приведения типов',()=>{
  const id='a'.repeat(4096),ck='b'.repeat(4096);
  assert.ok(request(id,ck).includes(`<t:ItemId Id="${id}" ChangeKey="${ck}"/>`));
  for(const v of [undefined,null,1,true,['x'],new String('x'),Symbol('x'),{},'',id+'x',' x','x ','a b',
    'a\u00a0b','x\t','x\n','x\0','x\x1f','x\x7f','x\x9f','x\ufffe','x\uffff','x\ud800','\udfff']){
    assert.throws(()=>request(v,'k'),{code:'InvalidId'});
    assert.throws(()=>request('i',v),{code:'InvalidId'});
  }
});

test('Единственный вызов сериализатора — закрытое подтверждение с резервом, не проверка и не API',()=>{
  const controller=readFileSync('xpi/meeting-controller.js','utf8');
  const internal=controller.split('  async #deletePersonalItem(guard,owner){')[1].split('  async #updatePersonalEdit(')[0];
  assert.equal(controller.match(/\bpersonalDeleteRequest\b/g)?.length,1);
  assert.match(internal,/Ews\.wrap\(W\.personalDeleteRequest\(id,ck\)\);[\s\S]*await this\.personalSubjectReserve\(ctx\.b,id,ck,'MoveToDeletedItems',guard\);[\s\S]*guard\(\);\s*try\{\s*const answer=await ctx\.call\('DeleteItem',body\);/);
  assert.equal(controller.match(/this\.#deletePersonalItem\(/g)?.length,1);
  assert.ok(controller.includes("if(confirm&&field==='delete')return await this.#deletePersonalItem(guard,view.owner);"));
  for(const name of ['api.js','schema.json','meetings.js']){
    const code=readFileSync('xpi/'+name,'utf8');
    assert.match(code,/\bpersonalDeleteStage\b/);assert.match(code,/\bpersonalDeleteDiscard\b/);
    assert.match(code,/\bpersonalDeletePending\b/);assert.match(code,/\bpersonalDeleteReconcile\b/);
    assert.match(code,/\bpersonalDeleteConfirm\b/);
    assert.doesNotMatch(code,/\bpersonalDelete(?:Request|Take|Reserve)\b/);
  }
});
