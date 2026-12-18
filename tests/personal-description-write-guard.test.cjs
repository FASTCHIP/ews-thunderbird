'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const {setup,source}=require('./personal-description-stage.test.cjs');

test('Ошибочное подтверждение описания расходует токен до журнала и авторизации',async t=>{
  const takeMethod="async personalDescriptionTake(token){return this.#takeLockedPersonalEdit(token,'description',false);}";
  a.equal(source.split(takeMethod).length,2);
  const code=source.replace(takeMethod,takeMethod.replace('false','true'));
  const s=await setup(t,false,code),{c,args,stage,take,trace}=s;
  s.text=args[2]='План';args[3]='Итоги';
  const {token,before,after}=await stage();
  a.equal(before,args[2]);a.equal(after,args[3]);
  a.equal(c.personalEdits.get(token).field,'description');
  const reserve=t.mock.method(c,'personalSubjectReserve');
  const attempt=take(token);
  a.equal(c.personalEdits.has(token),false);
  await a.rejects(attempt,e=>{
    a.equal(reserve.mock.callCount(),0,'достигнут резерв');
    a.equal(e.code,'PreviewExpired');return true;
  });
  trace([]);
  await a.rejects(take(token),{code:'PreviewExpired'});trace([]);
});
