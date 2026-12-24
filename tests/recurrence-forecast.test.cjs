'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const owner='owner@example.invalid';
const base={subject:'План',body:'',location:'',start:'2026-12-15T23:45:00.000Z',end:'2026-12-16T00:15:00.000Z'};
const meeting={...base,required:['a@example.invalid'],optional:[],resources:[]};
const weekly={type:'Weekly',interval:2,days:['Monday','Sunday'],range:{kind:'none'}};
const dates=['2026-12-20','2026-12-28','2027-01-03'];

function boot(){
  const ctx=vm.createContext({});
  for(const name of ['core','recurrence','meeting-wire','planner-wire','meeting-controller']){
    const filename=`xpi/${name}.js`;
    vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
  }
  const ctl=new ctx.MeetingController({uuid:()=>'preview-1'});
  return {ctl,W:ctx.MeetingWire,R:ctx.Recurrence};
}

for(const personal of [false,true]){
  const method=personal?'personalView':'createView';
  const normalize=(W,input)=>personal?W.personalDraft({...base,...input}):W.draft({...meeting,...input},owner);
  for(const [recurrence,expected] of [
    [weekly,dates],
    [{type:'AbsoluteMonthly',interval:1,dayOfMonth:31,range:{kind:'count',count:3}},['2026-12-31','2027-01-31','2027-03-31']],
    [{type:'Daily',interval:2,range:{kind:'count',count:2}},['2026-12-15','2026-12-17']],
    [{type:'Daily',interval:2,range:{kind:'date',end:'2026-12-17'}},['2026-12-15','2026-12-17']]
  ]){
    test(`${method}: ${recurrence.type}, ${recurrence.range.kind} — прогноз не меняет черновик и XML`,()=>{
      const {ctl,W}=boot(),draft=normalize(W,{recurrence});
      const xml=()=>(personal?W.personal:W.create)('cal',draft,'a'.repeat(64));
      const before=JSON.stringify(draft),request=xml();
      const view=ctl[method](draft,owner);
      assert.equal(JSON.stringify(draft),before);
      assert.equal(xml(),request);
      assert.deepEqual(structuredClone(view.recurrenceDates),expected);
    });
  }
  test(`${method}: без повтора или надёжного расчёта нет поля дат`,()=>{
    const {ctl,W,R}=boot();
    assert.ok(!Object.hasOwn(ctl[method](normalize(W,{}),owner),'recurrenceDates'));
    const draft=normalize(W,{recurrence:weekly});
    for(const calc of [undefined,()=>{throw new Error('Нет расчёта');},()=>[],()=>['не дата']]){
      R.nextDates=calc;
      const view=ctl[method](draft,owner);
      assert.equal(view.recurrenceSummary,'Повтор: раз в 2 недели, дни: понедельник, воскресенье; без окончания');
      assert.ok(!Object.hasOwn(view,'recurrenceDates'));
    }
  });
}

test('previewPlanned: прогноз только в просмотре, в токене исходный черновик',async()=>{
  const {ctl,W}=boot(),input={...meeting,recurrence:weekly};
  const {start,end,required,optional,resources}=meeting;
  ctl.previewIO=async()=>({b:{email:owner,gen:1},bindingGen:1});
  ctl.owned=async()=>'cal';
  ctl.checkPlanned=async()=>{};
  const view=await ctl.previewPlanned(owner,input,{optionalConflicts:[],
    spec:{start,end,required,optional,resources,duration:30,includeOptional:false}});
  assert.equal(view.token,'preview-1');
  assert.deepEqual(ctl.previews.get(view.token).draft,W.draft(input,owner));
  assert.deepEqual(structuredClone(view.recurrenceDates),dates);
});
