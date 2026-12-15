'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {createHash}=require('node:crypto');
const ctx=vm.createContext({URL,Intl,
  ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},ExtensionUtils:{ExtensionError:class extends Error{}}})},
  Services:{appinfo:{version:'164.0'},vc:{compare:()=>1},console:{logStringMessage(){}}}});
for(const file of ['zones','recurrence','core','meeting-wire','meeting-controller','api'])
  vm.runInContext(fs.readFileSync(`xpi/${file}.js`,'utf8'),ctx,{filename:file});
const name='personalTimePreview',owner='me@example.invalid',zone='Eastern Standard Time',iana='America/New_York';
const reads=['auth',['GetFolder',ctx.MeetingWire.folderRequest('calendar','')],['GetFolder',ctx.MeetingWire.folderRequest('calendar',owner)],
  ['GetItem',ctx.MeetingWire.personalReadRequest('i',true,true)]];
async function setup(t,changes={}){
  const item={id:'i',ck:'v',folder:'cal',organizer:'',subject:'Планы',start:'2025-01-15T14:00:00+00:00',end:'2025-01-15T15:00:00.0000000Z',startTz:zone,endTz:zone,...changes};
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],a:item.start,b:item.end,dateOnly:!!item.allDay,startTz:item.startTz};
  const b={key:'k',email:owner,rows:[row],gen:1,ready:true,c:{getProperty:()=>false}},calls=[],effects=[];
  const ctl=new ctx.MeetingController({binding:k=>k==='k'?b:null,offline:()=>false,ownerStillMatches:()=>true,
    hash:v=>createHash('sha256').update(v).digest('hex'),parser:()=>null,credentials:async()=>calls.push('auth'),
    async call(binding,auth,op,body){a.equal(binding,b);calls.push([op,body]);if(!['GetFolder','GetItem'].includes(op))effects.push(op);return op==='GetFolder'?'cal':item;},
    ...Object.fromEntries(['uuid','readJournal','saveJournal','refresh'].map(k=>[k,()=>effects.push(k)]))});
  ctl.W={...ctx.MeetingWire,parseFolder:(p,x)=>x,personalRead:(p,x)=>x};
  t.after(()=>{a.deepEqual(effects,[]);a.equal(ctl.previews.size,0);a.equal(ctl.personalEdits.size,0);});
  const reader=Object.assign(new ctx.ewsReader(),{meet:ctl,ensure:async()=>{}}),api=reader.getAPI({}).ewsReader;
  const v=await api.personalInspect('k','i');a.deepEqual(calls.splice(0),reads);
  const args=['k','i',v.start,v.end,item.startTz,'2025-07-15T09:15','2025-07-15T10:30',v.revision];
  return {item,row,b,ctl,reader,api,args,calls};
}
test('После места — пять методов времени, у сверки, восемь обязательных строк',()=>{
  const {functions}=JSON.parse(fs.readFileSync('xpi/schema.json','utf8')).find(f=>f.namespace==='ewsReader');
  const api=new ctx.ewsReader().getAPI({}).ewsReader;
  for(const names of [functions.map(f=>f.name),Object.keys(api)]){
    a.deepEqual(names.filter(n=>n.startsWith('personalTime')),[name,'personalTimeStage','personalTimeConfirm','personalTimeDiscard','personalTimeReconcile']);a.equal(names.indexOf(name),names.indexOf('personalLocationReconcile')+1);
  }
  a.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,
    parameters:['key','id','expectedStart','expectedEnd','zoneId','newStart','newEnd','revision'].map(name=>({name,type:'string'}))});
  a.equal(api[name].length,8);a.equal(ctx.MeetingController.prototype[name].length,8);
});
test('TB164: Windows и IANA, точные чтения, зимнее и летнее смещения',async t=>{
  const convert=t.mock.method(ctx.Recurrence,'localToUtc');
  for(const zoneId of [zone,iana]){
    const {api,reader,ctl,args,calls,item,row}=await setup(t,{startTz:zoneId,endTz:zoneId});
    const route=t.mock.method(reader,'meetCall'),inspect=t.mock.method(ctl,'personalInspect'),original=structuredClone([item,row]);
    for(const target of [api,ctl]){
      a.deepEqual(structuredClone(await target[name](...args)),{owner,zoneId,before:{start:'2025-01-15T14:00:00.000Z',end:'2025-01-15T15:00:00.000Z'},
        after:{start:'2025-07-15T13:15:00.000Z',end:'2025-07-15T14:30:00.000Z'}});
      a.deepEqual(calls.splice(0),reads);a.deepEqual([item,row],original);
    }
    a.deepEqual([...route.mock.calls[0].arguments],[name,...args]);a.equal(inspect.mock.callCount(),2);
    a.equal((await api.personalInspect('k','i')).revision,args[7]);
  }
  a.ok(convert.mock.callCount()>=16);
  for(const {arguments:[,,id,zones]} of convert.mock.calls)a.equal(zones[id],iana);
});
test('Арность, типы и ревизия: отказ до чтения',async t=>{
  const {api,ctl,args,calls}=await setup(t);
  for(const target of [api,ctl])for(const input of [args.slice(0,7),[...args,undefined],args.with(7,'x'),...args.map((v,i)=>args.with(i,[v]))])
    await a.rejects(target[name](...input));
  a.deepEqual(calls,[]);
});
test('Даже при тех же моментах сверяются строки, обе зоны и версия',async t=>{
  for(const change of [s=>s.args[2]='2025-01-15T14:00:00Z',s=>s.args[3]='2025-01-15T15:00:00Z',s=>s.args[4]=iana,
    s=>s.item.endTz=iana,s=>s.item.startTz=iana,s=>s.item.startTz=s.item.endTz=iana,s=>s.row.ck=s.item.ck='w',s=>s.b.gen++]){
    const s=await setup(t);change(s);
    for(const target of [s.ctl,s.api]){await a.rejects(target[name](...s.args),{code:'Stale'});a.deepEqual(s.calls.splice(0),reads);}
  }
});
test('Повторная проверка после ожидания',async t=>{
  for(const change of [(s,v)=>v.owner='other@example.invalid',s=>s.b.rows=[{...s.row}],(s,v)=>v.endZone.timeZone='UTC']){
    const s=await setup(t),inspect=s.ctl.personalInspect.bind(s.ctl);
    s.ctl.personalInspect=async(...args)=>{const v=await inspect(...args);change(s,v);return v;};
    await a.rejects(s.ctl[name](...s.args),e=>['Stale','IdentityChanged','InvalidDraft'].includes(e.code));a.deepEqual(s.calls,reads);
  }
});
test('Пропуск, повтор, формат, календарь, порядок, отсутствие изменения',async t=>{
  const {api,ctl,args}=await setup(t);
  for(const [from,to] of [['2025-03-09T02:30','2025-03-09T04:00'],['2025-11-02T00:30','2025-11-02T01:30'],
    ['2025-01-15T09:00','2025-01-15T10:00'],[args[6],args[5]],[args[5],args[5]],
    ...['2025-02-29T09:00','2025-04-01T24:00','0999-01-01T00:00',args[5]+'Z',args[5]+':00',args[5]+'\n'].map(v=>[v,args[6]]),
    ['9999-12-31T18:00','9999-12-31T23:59']])
    for(const target of [ctl,api])await a.rejects(target[name](...args.with(5,from).with(6,to)));
});
test('Запрет для всего дня, неизвестной зоны, исходных долей минуты и обеих частей повторного часа',async t=>{
  for(const changes of [{allDay:true,start:'2025-01-15',end:'2025-01-16'},{startTz:'Unknown/Zone',endTz:'Unknown/Zone'},
    {end:'2025-01-15T15:00:00.0000001Z'},{start:'2025-01-15T14:00:01Z'},
    ...['05','06'].map(h=>({start:`2025-11-02T${h}:30:00Z`,end:'2025-11-02T08:00:00Z'}))]){
    const {ctl,api,args}=await setup(t,changes);
    for(const target of [ctl,api])await a.rejects(target[name](...args));
  }
});
