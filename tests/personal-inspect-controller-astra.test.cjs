'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx=vm.createContext({URL,Intl,
  ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},ExtensionUtils:{ExtensionError:class extends Error{}}})},
  Services:{appinfo:{version:'163.0'},vc:{compare:()=>0},console:{logStringMessage(){}}}});
for(const name of ['zones','core','meeting-wire','meeting-controller','api'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),ctx,{filename:name});
const owner='me@example.invalid',start='2030-07-15T09:00:00.000Z',end='2030-07-15T10:00:00.000Z';
const view={owner,subject:'Планы',start,end,location:'Дом',busy:'Busy',sensitivity:'Private'};
const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
function folder(Id){
  const {soap,m,t}=ctx.Ews;
  const folders=node(m,'Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],{Id})])]);
  const msg=node(m,'GetFolderResponseMessage',[node(m,'ResponseCode',[],{},'NoError'),folders],{ResponseClass:'Success'});
  const response=node(m,'GetFolderResponse',[node(m,'ResponseMessages',[msg])]);
  return {documentElement:node(soap,'Envelope',[node(soap,'Body',[response])])};
}
function setup(t){
  const row={id:'i',ck:'v',title:'Копия',a:start,b:end,itemType:'Single',dateOnly:false,cancelled:false,guests:[],organizer:null};
  const b={key:'k',email:owner,rows:[row],gen:1,ready:true,c:{getProperty:()=>false}};
  const s={b,row,current:b,active:true,selected:'cal',calls:[],effects:[],item:{...view,id:'i',ck:'v',folder:'cal',organizer:'',body:'скрыто'}};
  const parser={parseFromString:folder};
  const ctl=s.ctl=new ctx.MeetingController({binding:k=>k==='k'?s.current:null,offline:()=>false,ownerStillMatches:()=>s.active,
    parser:()=>parser,credentials:async()=>{s.calls.push('auth');s.change?.('auth');},
    async call(binding,auth,op,body){
      s.calls.push(op);
      if(op==='GetFolder'){
        const selected=body.includes(owner);s.change?.(selected?'selected':'primary');return selected?s.selected:'cal';
      }
      if(op!=='GetItem')s.effects.push(op);
      a.equal(body,'personal:i');s.change?.('item');return s.item;
    },...Object.fromEntries(['uuid','readJournal','saveJournal','refresh'].map(k=>[k,()=>s.effects.push(k)]))});
  ctl.W={...ctx.MeetingWire,personalReadRequest:id=>'personal:'+id,personalRead:(p,xml)=>{a.equal(p,parser);return xml;}};
  s.api=Object.assign(Object.create(ctx.ewsReader.prototype),{meet:ctl,ensure:async()=>{}}).getAPI({}).ewsReader;
  t.after(()=>{a.deepEqual(s.effects,[]);a.equal(ctl.previews.size,0);});
  return s;
}
const day={dateOnly:true,a:'2030-07-15',b:'2030-07-17',startTz:'Asia/Tokyo'};
const dates={start:day.a,end:day.b,allDay:true};
function snapshotDoc(op){
  if(op==='GetFolder')return folder('cal');
  const {soap,m,t}=ctx.Ews;
  const items=['j','i'].map(Id=>{
    const id=node(t,'ItemId',[],{Id,ChangeKey:'v'}),full=Id==='i';
    if(op==='FindItem')return node(t,'CalendarItem',[id]);
    const fields={Subject:full?'Отпуск':'Планы',CalendarItemType:'Single',IsCancelled:'false',IsAllDayEvent:String(full),
      Start:full?'2030-07-14T15:00:00Z':start,End:full?'2030-07-16T15:00:00Z':end};
    return node(t,'CalendarItem',[id,node(t,'StartTimeZone',[],{Id:'Asia/Tokyo'}),
      ...Object.entries(fields).map(([k,v])=>node(t,k,[],{},v))]);
  });
  const parts=op==='FindItem'?[node(m,'RootFolder',[node(t,'Items',items)],{IncludesLastItemInRange:'true',TotalItemsInView:'2'})]:items.map(i=>node(m,'Items',[i]));
  const msgs=parts.map(p=>node(m,op+'ResponseMessage',[node(m,'ResponseCode',[],{},'NoError'),p],{ResponseClass:'Success'}));
  const response=node(m,op+'Response',[node(m,'ResponseMessages',msgs)]);
  return {documentElement:node(soap,'Envelope',[node(soap,'Body',[response])])};
}
function zoneTest(name,zone,run){
  test(name,async t=>{
    const current=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
    const original=process.env.TZ,initial=current();
    try{
      process.env.TZ=zone;
      a.equal(current(),Intl.DateTimeFormat('en',{timeZone:zone}).resolvedOptions().timeZone);
      await run(t);
    }finally{
      // На Windows удаление TZ само по себе не восстанавливает пояс Intl.
      process.env.TZ=original??initial;
      if(original===undefined)delete process.env.TZ;
      a.equal(process.env.TZ,original);
      a.equal(current(),initial);
    }
  });
}
const full=id=>({id,title:'Отпуск',start:'2026-12-20',end:'2026-12-21',allDay:true});
const timed=(id,start)=>({id,title:'Планы',start,end:new Date(Date.parse(start)+3600000).toISOString()});
async function checkOrder(t,input,rows){
  const s=setup(t);
  s.b.rows=input.map(({id,title,start,end,allDay})=>({...s.row,id,title,a:start,b:end,dateOnly:!!allDay,startTz:'Asia/Tokyo'}));
  const before=structuredClone(s.b.rows);
  const copy={from:null,to:null,last:null,state:'unknown',stale:false};
  a.deepEqual(structuredClone(await s.api.personalList('k')),rows);
  a.deepEqual(structuredClone(await s.api.personalList('k',true)),{key:'k',rows,copy});
  a.deepEqual(s.b.rows,before);
  a.deepEqual(s.calls,[]);
}
zoneTest('Лос-Анджелес: вечер 19-го, весь день 20-го и ровно полночь','America/Los_Angeles',async t=>{
  const evening=timed('e','2026-12-20T03:00:00Z'),midnight=timed('m','2026-12-20T08:00:00Z');
  const z=full('z'),first=full('a');
  await checkOrder(t,[midnight,z,evening,first],[evening,z,first,midnight]);
});
zoneTest('Катманду: весь день до полуночи и 01:45, одинаковые моменты сохраняют порядок','Asia/Kathmandu',async t=>{
  const midnight=timed('m','2026-12-19T18:15:00Z'),whole=full('d');
  const z=timed('z','2026-12-20T01:45:00+05:45'),same=timed('a','2026-12-19T20:00:00Z');
  await checkOrder(t,[z,midnight,same,whole],[whole,midnight,z,same]);
});
zoneTest('Лос-Анджелес: при повторе часа 01:50 PDT раньше 01:10 PST','America/Los_Angeles',async t=>{
  const early=timed('e','2026-11-01T01:50:00-07:00'),late=timed('l','2026-11-01T01:10:00-08:00');
  await checkOrder(t,[late,early],[early,late]);
});
zoneTest('Снимок EWS: местные даты с исключающей границей и запись со временем','UTC',async t=>{
  const s=setup(t);
  const snap=await ctx.Ews.snapshot({email:owner,now:Date.parse(start),call:async op=>op,parser:{parseFromString:snapshotDoc}});
  s.b.rows=snap.rows;
  a.deepEqual(structuredClone(await s.api.personalList('k')),[{id:'i',title:'Отпуск',...dates},{id:'j',title:'Планы',start,end}]);
  a.deepEqual(s.calls,[]);
  Object.assign(s.item,dates);
  a.deepEqual(structuredClone(await s.api.personalInspect('k','i')),{...view,...dates});
  a.deepEqual(s.calls,['auth','GetFolder','GetFolder','GetItem']);
});
zoneTest('TB163: только true добавляет независимую сводку той же копии','UTC',async t=>{
  const s=setup(t),last=Date.now(),from=Date.parse(day.a),to=Date.parse(day.b);
  Object.assign(s.b,{last,status:'Синхронизировано',coverage:{from,to,complete:true,covered:[{from,to}],calls:3}});
  s.b.rows.push({...s.row,...day,id:'j',body:'скрыто'},{...s.row,id:'x',cancelled:true});
  const rows=[{id:'j',title:'Копия',...dates},{id:'i',title:'Копия',start,end}];
  for(const args of [[],[undefined],[null],[false],[1],['true'],[{}]])
    a.deepEqual(structuredClone(await s.api.personalList('k',...args)),rows);
  const expected={key:'k',rows,copy:{from,to,last,state:'complete',stale:false}};
  const result=await s.api.personalList('k',true);
  a.deepEqual(structuredClone(result),expected);
  result.copy.from=1;result.rows[0].title='другое';result.rows.pop();
  let reads=0;s.ctl.h.binding=()=>++reads===1?s.b:null;
  a.deepEqual(structuredClone(s.ctl.personalList('k',true)),expected);a.equal(reads,1);
  a.equal(s.b.rows[0].id,'i');a.deepEqual(s.calls,[]);
});
test('Пустой список: полноту доказывает только проверенный диапазон',t=>{
  const s=setup(t),from=0,to=100,last=Date.now(),range={from,to};
  const coverage={...range,complete:true,covered:[range]},base={coverage,last,status:'Синхронизировано'};
  function check(change,copy={}){
    s.current={...s.b,rows:[],...base,...change};
    a.deepEqual(structuredClone(s.ctl.personalList('k',true)),{key:'k',rows:[],copy:{from,to,last,state:'unknown',stale:false,...copy}});
  }
  check({},{state:'complete'});
  for(const patch of [{partialReason:'UnknownTimeZone'},{status:'Копия неполная: '+owner},{coverage:{...coverage,complete:false}}])
    check(patch,{state:'partial'});
  for(const patch of [{needsFullSync:true},{skipped:{count:1}},{coverage:{...coverage,skipped:1}},{status:'Ошибка: '+owner},
    {skippedCount:1},{coverage:{...coverage,skippedCount:1}},{status:'Синхронизировано '},{coverage:{...coverage,complete:1}}])check(patch);
  const overflow=Array(4097).fill(range);Object.defineProperty(overflow,4096,{get(){throw Error('за пределами лимита');}});
  for(const covered of [null,{},[],[null],[range,null],[,range],[{from:-0.5,to}],[{from,to:9e15}],[{from,to:40},{from:41,to}],overflow])
    check({coverage:{...coverage,covered}});
  for(const bad of [null,undefined,...[{from:to},{from:101},{from:'0'},{to:1.5},{to:9e15},{from:NaN}].map(p=>({...coverage,...p}))])
    check({coverage:bad},{from:null,to:null});
  for(const bad of [undefined,null,0,-1,'1',1.5,Infinity,Date.now()+86400000])check({last:bad,lastCheckedAt:last},{last:null});
  a.deepEqual(s.calls,[]);
});
test('Возраст восстановленной копии отсчитывается от публикации, а не проверки',t=>{
  const s=setup(t),now=Date.parse(start),from=0,to=100;
  t.mock.method(vm.runInContext('Date',ctx),'now',()=>now);
  Object.assign(s.b,{lastCheckedAt:now,status:'Последняя копия',coverage:{from,to,complete:true,covered:[{from,to}]}});
  for(const stale of [false,true]){
    const last=s.b.last=now-30*86400000-Number(stale);
    a.deepEqual(structuredClone(s.ctl.personalList('k',true).copy),{from,to,last,state:'unknown',stale});
  }
  a.deepEqual(s.calls,[]);
});
test('meetList: параметр сводки необязателен',()=>{
  const schema=JSON.parse(fs.readFileSync('xpi/schema.json','utf8'))[0].functions;
  a.deepEqual(schema.find(f=>f.name==='meetList').parameters,[{name:'key',type:'string'},
    {name:'withCoverage',type:'boolean',optional:true,default:false}]);
});
test('Входящие: прежний отбор и порядок, одна привязка для строк и сводки',async t=>{
  const s=setup(t),organizer='other@example.invalid';
  const invite={...s.row,organizer:{address:organizer},guests:[{address:owner}],body:'скрыто'};
  s.b.rows=[{...invite,id:'j',a:end},s.row,{...invite,cancelled:true},{...invite,guests:[]},
    {...invite,organizer:{address:owner}},invite];
  const rows=[{id:'i',title:'Копия',start,organizer},{id:'j',title:'Копия',start:end,organizer}];
  for(const args of [[],[undefined],[null],[false],[1],['true'],[{}]]){
    a.deepEqual(structuredClone(await s.api.meetList('k',...args)),rows);
    a.deepEqual(structuredClone(s.ctl.list('k',...args)),rows);
  }
  const copy={from:null,to:null,last:null,state:'unknown',stale:false};
  const binding=t.mock.method(s.ctl.h,'binding');
  const result=await s.api.meetList('k',true);
  a.equal(binding.mock.callCount(),1);
  a.deepEqual(structuredClone(result),{key:'k',rows,copy});
  result.rows[0].title='другое';result.copy.last=1;
  a.deepEqual(structuredClone(s.ctl.list('k',true)),{key:'k',rows,copy});
  a.equal(binding.mock.callCount(),2);a.deepEqual(s.calls,[]);
});
test('Входящие: сводка пустой выборки совпадает с личной, без связи и при задержке читается копия',async t=>{
  const s=setup(t),now=Date.parse(start),from=0,to=100,coverage={from,to,complete:true,covered:[{from,to}]};
  t.mock.method(vm.runInContext('Date',ctx),'now',()=>now);
  const base={...s.b,coverage,last:now,status:'Синхронизировано'};
  for(const [patch,state] of [[{rows:[]},'complete'],[{partialReason:'UnknownTimeZone'},'partial'],
    [{coverage:{...coverage,complete:false}},'partial'],[{skippedCount:1},'unknown'],
    [{coverage:{...coverage,skipped:1}},'unknown'],[{status:'Последняя копия'},'unknown']]){
    s.current={...base,...patch};
    const copy={from,to,last:now,state,stale:false};
    a.deepEqual(structuredClone(s.ctl.personalList('k',true).copy),copy);
    a.deepEqual(structuredClone(s.ctl.list('k',true)),{key:'k',rows:[],copy});
    a.deepEqual(structuredClone(await s.api.meetList('k',true)),{key:'k',rows:[],copy});
  }
  const last=now-31*86400000;
  for(const offline of [true,false]){
    s.ctl.h.offline=()=>offline;
    s.current={...base,last,lastCheckedAt:now,backoff:offline?0:Infinity};
    a.throws(()=>s.ctl.personalList('k',true),{code:offline?'Unavailable':'ServerBusy'});
    a.deepEqual(structuredClone(await s.api.meetList('k',true)),{key:'k',rows:[],copy:{from,to,last,state:'complete',stale:true}});
  }
  a.deepEqual(s.calls,[]);
});
test('Входящие: отказ до чтения чужой или недоступной копии',async t=>{
  const s=setup(t);
  for(const patch of [null,{dead:true},{ready:false},{c:{getProperty:k=>k==='disabled'}},{clearing:true},
    {key:'other'},{email:''},{email:'bad'},{email:owner.toUpperCase()},{}]){
    s.active=!!patch&&Object.keys(patch).length>0;
    s.current=patch&&{...s.b,...patch,get rows(){a.fail('чтение строк');},get coverage(){a.fail('чтение покрытия');}};
    a.throws(()=>s.ctl.list('k',true),e=>['Unavailable','IdentityChanged','PreviewExpired'].includes(e.code));
    await a.rejects(s.api.meetList('k',true));
  }
  a.deepEqual(structuredClone(await s.api.meetList('missing')),[]);a.deepEqual(s.calls,[]);
});
test('Сводка недоступна при смене владельца',async t=>{
  const s=setup(t);s.active=false;
  a.throws(()=>s.ctl.personalList('k',true),{code:'IdentityChanged'});
  await a.rejects(s.api.personalList('k',true));a.deepEqual(s.calls,[]);
});
test('Неверные границы времени в кэше отклоняются до авторизации',async t=>{
  const s=setup(t);
  for(const patch of [
    {a:'2030-02-29T09:00:00Z'},{b:'2032-02-30T10:00:00Z'},{a:'0000-01-01T00:00:00Z'},
    {a:'2030-07-14T24:00:00Z'},{b:'2030-07-15T10:00:00'},{a:'2030-07-15T09:00:00+14:01'},
    {b:'2030-07-15T10:00:00-15:00'},{a:'2030-07-15T09:00:00+01:60'},
    {b:'2030-07-15T11:00:00+03:00'},{b:'2030-07-15T11:00:00.0009+02:00'}
  ]){
    s.b.rows=[{...s.row,...patch}];
    a.deepEqual(Array.from(s.ctl.personalList('k')),[]);
    await a.rejects(s.ctl.personalInspect('k','i'),{code:'RequestMissing'});
  }
  a.deepEqual(s.calls,[]);
});
for(const field of ['start','end'])test(`Сдвиг ${field} на миллисекунду при том же ChangeKey`,async t=>{
  const s=setup(t);
  s.item[field]=view[field].replace('.000Z','.001Z');
  await a.rejects(s.ctl.personalInspect('k','i'),{code:'Stale'});
  a.deepEqual(s.calls,['auth','GetFolder','GetFolder','GetItem']);
});
test('Список сохраняет смещения, осмотр сверяет моменты до миллисекунд через полночь',async t=>{
  const s=setup(t);
  s.row.a='2032-02-29T23:30:00.123-01:30';
  s.row.b='2032-03-01T16:00:00.456+14:00';
  const times={start:'2032-03-01T01:00:00.1239999+00:00',end:'2032-03-01T02:00:00.456Z'};
  Object.assign(s.item,times);
  a.deepEqual(structuredClone(await s.api.personalList('k')),[{id:'i',title:'Копия',start:s.row.a,end:s.row.b}]);
  a.deepEqual(structuredClone(await s.api.personalInspect('k','i')),{...view,...times});
  a.deepEqual(s.calls,['auth','GetFolder','GetFolder','GetItem']);
});
test('На весь день: только реальные даты по порядку, с зоной и без участников',async t=>{
  const s=setup(t);
  for(const patch of [{a:'2030-02-29'},{b:'2030-09-31'},{a:'2030-7-15'},{b:end},{a:day.b},{b:'2030-07-14'},
    {startTz:''},{startTz:' '},{startTz:undefined},{startTz:1},{guests:[{}]},{cancelled:true},{itemType:'Occurrence'}]){
    s.b.rows=[{...s.row,...day,...patch}];
    a.deepEqual(Array.from(s.ctl.personalList('k')),[]);
    await a.rejects(s.ctl.personalInspect('k','i'),{code:'RequestMissing'});
  }
  a.deepEqual(s.calls,[]);
});
test('Тип и обе даты ответа должны совпадать со снимком',async t=>{
  const s=setup(t);
  Object.assign(s.item,dates);
  await a.rejects(s.ctl.personalInspect('k','i'),{code:'Stale'});
  Object.assign(s.row,day);
  for(const patch of [{allDay:undefined},{allDay:false},{allDay:'true'},{start:'2030-07-14'},{end:'2030-07-18'},{end:'2030-09-31'},{start,end}]){
    Object.assign(s.item,dates,patch);
    await a.rejects(s.ctl.personalInspect('k','i'),{code:'Stale'});
  }
});
test('Изменение дат, типа или зоны на месте прерывает чтение',async t=>{
  for(const [stage,count] of [['auth',1],['primary',2],['selected',3],['item',4]]){
    for(const patch of [{a:'2030-07-14'},{b:'2030-07-18'},{startTz:'UTC'},{dateOnly:false,a:start,b:end}]){
      const s=setup(t);Object.assign(s.row,day);Object.assign(s.item,dates);
      s.change=at=>{if(at===stage)Object.assign(s.row,patch);};
      await a.rejects(s.ctl.personalInspect('k','i'),{code:'Stale'});
      a.equal(s.calls.length,count);
    }
  }
});
test('TB163: только чтение, наружу выходят только поля представления',async t=>{
  const s=setup(t),schema=JSON.parse(fs.readFileSync('xpi/schema.json','utf8'))[0].functions;
  a.deepEqual(schema.find(f=>f.name==='personalList').parameters,[{name:'key',type:'string'},
    {name:'withCoverage',type:'boolean',optional:true,default:false}]);
  for(const [name,args] of [['personalList',['key','withCoverage']],['personalInspect',['key','id']]]){
    const fn=schema.find(f=>f.name===name);a.equal(fn?.async,true);a.deepEqual(fn.parameters.map(p=>p.name),args);
  }
  a.deepEqual(structuredClone(await s.api.personalList('k')),[{id:'i',title:'Копия',start,end}]);a.deepEqual(s.calls,[]);
  a.deepEqual(structuredClone(await s.api.personalInspect('k','i')),view);
  a.deepEqual(s.calls,['auth','GetFolder','GetFolder','GetItem']);
  s.row.organizer={address:owner};s.item.organizer=owner;
  a.deepEqual(structuredClone(await s.ctl.personalInspect('k','i')),view);
  await a.rejects(s.api.personalCreate('k',{}),/163/);
});
for(const full of [false,true])for(const reader of ['ctl','api'])
  test(`${reader}: категории и напоминание — ${full?'на весь день':'со временем'}`,async t=>{
    const s=setup(t),base={...s.item,uid:'лишнее',attachments:[{id:'a'}],recurrence:{},...(full?dates:{})};
    if(full)Object.assign(s.row,day);
    const enabled={reminderSet:true},disabled={reminderSet:false};
    const fields={categories:['Б','А'],...enabled,reminderMinutes:0};
    for(const [input,expected] of [
      [{},{}],[fields,fields],[{categories:[]},{categories:[]}],
      [{reminderMinutes:15},{}],[{...disabled,reminderMinutes:15},disabled],[enabled,enabled],
      [{...enabled,reminderMinutes:15},{...enabled,reminderMinutes:15}],
      [{categories:['А',1],reminderSet:'true',reminderMinutes:5},{}],
      ...[-1,1.5,Number.MAX_SAFE_INTEGER+1,'0',null].map(reminderMinutes=>[{...enabled,reminderMinutes},enabled])
    ]){
      s.item={...base,...input};
      const result=await s[reader].personalInspect('k','i');
      a.deepEqual(structuredClone(result),{...view,...(full?dates:{}),...expected});
      if(expected.categories)a.notEqual(result.categories,input.categories);
      a.deepEqual(s.calls.splice(0),['auth','GetFolder','GetFolder','GetItem']);
    }
  });
for(const full of [false,true])for(const reader of ['ctl','api'])
  test(`${reader}: описание только при осмотре — ${full?'на весь день':'со временем'}`,async t=>{
    const s=setup(t),wire=s.ctl.W,flags=[];
    s.ctl.W={...wire,
      personalReadRequest(id,opt){flags.push(opt);return wire.personalReadRequest(id);},
      personalRead(parser,xml,opt){flags.push(opt);return wire.personalRead(parser,xml);}};
    if(full){Object.assign(s.row,day);Object.assign(s.item,dates);}
    Object.assign(s.row,{description:'из кэша',body:'копия'});
    Object.assign(s.item,{cache:{},draft:{body:'черновик'},uid:'лишнее'});
    const before=structuredClone(s.b.rows),base={...view,...(full?dates:{})};
    for(const [extra,expected] of [
      [{},{}],...['  Текст\n\t ', '', 'я'.repeat(16000)].map(description=>[{description},{description}]),
      ...[null,42,{},['текст'],'я'.repeat(16001)].map(description=>[{description},{}])
    ]){
      Object.assign(s.item,extra);
      const result=await s[reader].personalInspect('k','i');
      a.deepEqual(flags.splice(0),[true,true]);
      a.deepEqual(structuredClone(result),{...base,...expected});
      a.deepEqual(structuredClone(await s[reader].personalList('k')),[{id:'i',title:'Копия',...(full?dates:{start,end})}]);
      a.deepEqual(s.b.rows,before);
      a.deepEqual(s.calls.splice(0),['auth','GetFolder','GetFolder','GetItem']);
    }
  });
test('Осмотр: только проверенные имена и размеры вложений, без изменения кэша и черновика',async t=>{
  const s=setup(t),wire=s.ctl.W,flags=[],file={name:'план',size:0};
  s.ctl.W={...wire,
    personalReadRequest(id,...opts){flags.push(opts);return wire.personalReadRequest(id);},
    personalRead(p,xml,...opts){flags.push(opts);return wire.personalRead(p,xml);}};
  s.row.attachmentInfo={partial:false,files:[file]};
  Object.assign(s.item,{attachments:[file],draft:{attachments:[file]},description:'Текст'});
  const rows=structuredClone(s.b.rows),info=files=>({partial:true,files});
  async function inspect(expected={}){
    const before=structuredClone(s.item),result=await s.api.personalInspect('k','i');
    a.deepEqual(flags.splice(0),[[true,true],[true,true,true]]);
    a.deepEqual(structuredClone(result),{...view,description:'Текст',...expected});
    a.deepEqual(structuredClone(await s.api.personalList('k')),[{id:'i',title:'Копия',start,end}]);
    a.deepEqual(s.calls.splice(0),['auth','GetFolder','GetFolder','GetItem']);
    a.deepEqual(s.b.rows,rows);a.deepEqual(s.item,before);
    return result.attachmentInfo;
  }
  await inspect();
  for(const partial of [false,true]){
    s.item.attachmentInfo={partial,files:[]};await inspect({attachmentInfo:{partial,files:[]}});
  }
  const files=[{name:'я'.repeat(253)+'📄',size:52428800},...Array(19).fill(file)];
  const src=s.item.attachmentInfo={partial:true,id:'a',files:files.map(f=>({...f,content:'текст',handle:'h',id:'b'}))};
  const copy=await inspect({attachmentInfo:info(files)});
  a.notEqual(copy,src);a.notEqual(copy.files,src.files);a.notEqual(copy.files[0],src.files[0]);
  copy.files[0].name='другое';copy.files.pop();copy.partial=false;
  await inspect({attachmentInfo:info(files)});
  for(const bad of [null,{}, {files:[]},{partial:1,files:[]},info({}),info(Array(21).fill(file)),info(Array(1)),info([null]),
    ...[1,'',' ',' x','x ','я'.repeat(254)+'📄','x\0','x\x1f','x\x7f','x\u061c','x\u200f','x\u202e','x\u2066','x\ud800','\udfff'].map(name=>info([file,{name,size:0}])),
    ...[-1,52428801,0.5,'0',null,NaN].map(size=>info([file,{name:'x',size}]))]){
    s.item.attachmentInfo=bad;await inspect();
  }
});
test('Осмотр: независимые зоны начала и конца только из свежего ответа со временем',async t=>{
  const s=setup(t),base=s.item,utc={id:'UTC',timeZone:'Etc/UTC'},max='X'.repeat(128);
  Object.assign(s.row,{startTz:'Europe/Paris',endTz:'Asia/Tokyo'});
  async function inspect(input,expected){
    const rows=structuredClone(s.b.rows);
    s.item={...base,...input};
    a.deepEqual(structuredClone(await s.api.personalInspect('k','i')),{...view,...expected});
    a.deepEqual(structuredClone(await s.api.personalList('k')),[{id:'i',title:'Копия',...(s.row.dateOnly?dates:{start,end})}]);
    a.deepEqual(s.calls.splice(0),['auth','GetFolder','GetFolder','GetItem']);
    a.deepEqual(s.b.rows,rows);
  }
  await inspect({startTz:'Pacific Standard Time',endTz:'Asia/Seoul'},
    {startZone:{id:'Pacific Standard Time',timeZone:'America/Los_Angeles'},endZone:{id:'Asia/Seoul',timeZone:'Asia/Seoul'}});
  await inspect({startTz:'UTC'},{startZone:utc});
  await inspect({endTz:'UTC'},{endZone:utc});
  await inspect({},{});
  for(const id of ['X',max,'Custom Z.2_+()/-','constructor'])
    await inspect({startTz:id,endTz:'UTC'},{startZone:{id},endZone:utc});
  for(const bad of [null,1,{},['UTC'],'',' UTC','UTC ','UTC\n','X\tY','1X','+01:00','X:Y','Я',max+'X']){
    await inspect({startTz:bad,endTz:'UTC'},{endZone:utc});
    await inspect({startTz:'UTC',endTz:bad},{startZone:utc});
  }
  Object.assign(s.row,day);
  await inspect({...dates,startTz:'Asia/Tokyo',endTz:'UTC'},dates);
});
test('matchesPersonal: категории одиночной записи обязательны, порядок не важен',t=>{
  const {ctl}=setup(t),d={...view,isMeeting:false,itemType:'Single'},v={...view,categories:Object.freeze(['Б','А'])};
  a.equal(ctl.matchesPersonal(d,v),false);
  a.equal(ctl.matchesPersonal({...d,categories:Object.freeze(['А','Б'])},v),true);
  for(const categories of [[],['А'],['А','А'],['А','Б','В'],'АБ',null,{},[null]])
    a.equal(ctl.matchesPersonal({...d,categories},v),false);
  a.equal(ctl.matchesPersonal(d,{...view,categories:[]}),true);
  a.equal(ctl.matchesPersonal({...d,categories:['А']},{...view,categories:[]}),false);
});
test('matchesPersonal: включённое напоминание требует флага и точных минут',t=>{
  const {ctl}=setup(t),d={...view,isMeeting:false,itemType:'Single'};
  for(const minutes of [0,15]){
    const v={...view,reminder:{set:true,minutes}};
    a.equal(ctl.matchesPersonal({...d,reminderSet:true,reminderMinutes:minutes},v),true);
    for(const fields of [{},{reminderMinutes:minutes},{reminderSet:false},{reminderSet:true},
      {reminderSet:1,reminderMinutes:minutes},{reminderSet:true,reminderMinutes:String(minutes)},
      {reminderSet:true,reminderMinutes:minutes+1}])a.equal(ctl.matchesPersonal({...d,...fields},v),false);
  }
  const off={...view,reminder:{set:false}};
  a.equal(ctl.matchesPersonal(d,off),true);
  a.equal(ctl.matchesPersonal({...d,reminderSet:true},off),false);
  a.equal(ctl.matchesPersonal({...d,reminderSet:false,categories:[]},view),true);
});
test('matchesPersonal: некорректные данные не вызывают исключений',t=>{
  const {ctl}=setup(t),d={...view,isMeeting:false,itemType:'Single'};
  for(const [actual,draft] of [[null,view],[d,null],[d,{...view,reminder:null}],[d,{...view,categories:null}],
    [{...d,categories:null},view],[{...d,reminderSet:null},view],[{...d,reminderSet:true},{...view,reminder:{set:true}}]])
    a.equal(ctl.matchesPersonal(actual,draft),false);
});
test('matchesPersonal: точное место одиночной записи, пропуск только для пустого места',t=>{
  const {ctl}=setup(t),d={subject:view.subject,start,end,isMeeting:false,itemType:'Single'};
  for(const [location,readback,expected] of [
    ['Дом',{location:'Дом'},true],['Дом',{location:'дом'},false],['Дом',{location:'Дом '},false],
    ['Дом',{},false],['Дом',{location:''},false],['',{location:'Дом'},false],
    ['',{},true],['',{location:''},true],['',{location:null},false]
  ])a.equal(ctl.matchesPersonal({...d,...readback},{...view,location}),expected);
  const {location,...withoutLocation}=view;
  a.equal(ctl.matchesPersonal(d,withoutLocation),true);
  a.equal(ctl.matchesPersonal({...d,location:''},withoutLocation),true);
  a.equal(ctl.matchesPersonal({...d,location},withoutLocation),false);
  a.equal(ctl.matchesPersonal({...d,location:null},{...view,location:null}),false);
});
test('Неоднозначные и неподходящие строки не допускаются даже до авторизации',async t=>{
  const s=setup(t);
  for(const patch of [{dateOnly:true},{dateOnly:undefined},{cancelled:true},{itemType:'Occurrence'},{guests:[{}]},{guests:null},
    {organizer:{}},{organizer:{address:'other@example.invalid'}},{ck:''},{ck:'x\n'},{id:' '},{id:'x'.repeat(4097)},{b:start},{a:'bad'},null]){
    s.b.rows=patch?[{...s.row,...patch}]:[s.row,{...s.row,cancelled:true}];
    a.deepEqual(Array.from(s.ctl.personalList('k')),[]);
    await a.rejects(s.ctl.personalInspect('k',s.b.rows[0].id),{code:'RequestMissing'});
  }
  a.deepEqual(s.calls,[]);
});
test('Чужой ящик, папка, организатор, иной Id или ChangeKey',async t=>{
  const s=setup(t);s.selected='other';
  await a.rejects(s.ctl.personalInspect('k','i'),{code:'WrongPrincipal'});
  a.deepEqual(s.calls,['auth','GetFolder','GetFolder']);s.selected='cal';
  for(const [field,value,code] of [['folder','other','WrongFolder'],['id','j','InvalidResponse'],['ck','w','Stale'],['organizer','other@example.invalid','WrongPrincipal']]){
    const old=s.item[field];s.item[field]=value;
    await a.rejects(s.ctl.personalInspect('k','i'),{code});s.item[field]=old;
  }
});
test('Смена привязки и состояния кэша на каждой границе чтения',async t=>{
  for(const [stage,count] of [['auth',1],['primary',2],['selected',3],['item',4]]){
    for(const change of [s=>s.current={...s.b},s=>s.b.gen++,s=>s.row.ck='new',s=>s.b.rows=[],s=>s.b.rows.push({...s.row})]){
      const s=setup(t);s.change=at=>{if(at===stage)change(s);};
      await a.rejects(s.ctl.personalInspect('k','i'),e=>['PreviewExpired','IdentityChanged','Stale','RequestMissing'].includes(e.code));
      a.equal(s.calls.length,count);
    }
  }
});
test('Очистка, задержка сервера и смена владельца блокируют оба метода',async t=>{
  for(const change of [s=>s.b.clearing=true,s=>s.b.backoff=Infinity,s=>s.active=false,s=>s.b.key='other']){
    const s=setup(t);change(s);a.throws(()=>s.ctl.personalList('k'));await a.rejects(s.ctl.personalInspect('k','i'));a.deepEqual(s.calls,[]);
  }
});
