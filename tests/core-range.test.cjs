/* P2/5: загрузка выбранного периода и покрытие по датам в Ews.snapshot.
   Сеть, диск и Thunderbird не используются: XML-модель ответа собирается здесь,
   транспортом служит поддельный call, разбор — реальный xpi/core.js. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const SRC=fs.readFileSync(path.join(__dirname,'../xpi/core.js'),'utf8');
const ctx=vm.createContext({Intl,URL,console,EwsZones:{}});
vm.runInContext(SRC,ctx,{filename:'core.js'});
const Ews=ctx.Ews;
const {soap,m,t}=Ews;
const DAY=86400000;

const node=(ns,local,attrs={},children=[],text='')=>({namespaceURI:ns,localName:local,children,textContent:text,
  getAttribute:k=>Object.prototype.hasOwnProperty.call(attrs,k)?attrs[k]:null});
const msg=(op,children)=>node(m,op+'ResponseMessage',{ResponseClass:'Success'},[node(m,'ResponseCode',{},[],'NoError'),...children]);
const env=(op,children)=>node(soap,'Envelope',{},[node(soap,'Body',{},[node(m,op+'Response',{},[node(m,'ResponseMessages',{},children)])])]);

/* Поддельный сервер: opts.find(from,to) решает, сколько строк и полон ли вид.
   opts.find возвращает {rows:[{id,ck,start}], last:'true'|'false', total}. */
function server(opts){
  const ops=[],bodies=[],byId=new Map();
  const call=async(op,body)=>{ops.push(op);bodies.push(body);return JSON.stringify({op,body});};
  const parser={parseFromString:text=>{
    const {op,body}=JSON.parse(text);
    if(op==='GetFolder')return {documentElement:env('GetFolder',[msg('GetFolder',[node(m,'Folders',{},[node(t,'CalendarFolder',{},[node(t,'FolderId',{Id:'cal'})])])])])};
    if(op==='FindItem'){
      const from=Date.parse(/StartDate="([^"]+)"/.exec(body)[1]),to=Date.parse(/EndDate="([^"]+)"/.exec(body)[1]);
      const r=opts.find(from,to);
      const items=r.rows.map(x=>{byId.set(x.id,x);return node(t,'CalendarItem',{},[node(t,'ItemId',{Id:x.id,ChangeKey:x.ck})]);});
      return {documentElement:env('FindItem',[msg('FindItem',[node(m,'RootFolder',{TotalItemsInView:String(r.total===undefined?r.rows.length:r.total),IncludesLastItemInRange:r.last},[node(t,'Items',{},items)])])])};
    }
    if(op==='GetItem'){
      const ids=[...body.matchAll(/ItemId Id="([^"]+)"/g)].map(x=>x[1]);
      const items=ids.map(id=>{const r=byId.get(id);
        return node(t,'CalendarItem',{},[node(t,'ItemId',{Id:r.id,ChangeKey:r.ck}),node(t,'Start',{},[],r.start),node(t,'End',{},[],r.end),
          node(t,'IsAllDayEvent',{},[],'false'),node(t,'Subject',{},[],'Встреча '+r.id),node(t,'CalendarItemType',{},[],'Single'),
          node(t,'Body',{},[],''),node(t,'Location',{},[],''),node(t,'Sensitivity',{},[],'Normal'),node(t,'LegacyFreeBusyStatus',{},[],'Busy'),node(t,'IsCancelled',{},[],'false')]);});
      return {documentElement:env('GetItem',[msg('GetItem',[node(m,'Items',{},items)])])};
    }
    throw Error('unexpected op '+op);
  }};
  return {call,parser,ops,bodies,count:n=>ops.filter(x=>x===n).length};
}
const rows=(prefix,n,startMs)=>Array.from({length:n},(_,i)=>({id:prefix+i,ck:'ck'+i,
  start:new Date(startMs+i*3600000).toISOString(),end:new Date(startMs+i*3600000+1800000).toISOString()}));

test('явный период идёт ровно по заданным границам',async()=>{
  const from=Date.parse('2026-03-01T10:00:00Z'),to=Date.parse('2026-03-05T07:30:00Z');
  const s=server({find:()=>({rows:rows('e',2,from),last:'true'})});
  const r=await Ews.snapshot({call:s.call,parser:s.parser,email:'a@example.invalid',from,to,localZone:'UTC'});
  assert.equal(s.count('FindItem'),1);
  const fiBody=s.bodies[s.ops.indexOf('FindItem')];
  assert.equal(/StartDate="([^"]+)"/.exec(fiBody)[1],new Date(from).toISOString());
  assert.equal(/EndDate="([^"]+)"/.exec(fiBody)[1],new Date(to).toISOString());
  assert.equal(r.start,from);assert.equal(r.end,to);
  assert.equal(r.coverage.from,from);assert.equal(r.coverage.to,to);
  assert.equal(r.coverage.covered.length,1);
  assert.equal(r.coverage.covered[0].from,from);assert.equal(r.coverage.covered[0].to,to);
  assert.equal(r.coverage.complete,true);
  assert.equal(r.coverage.calls,1);
  assert.equal(r.rows.length,2);
  assert.equal(r.rows[0].a,new Date(from).toISOString());
  assert.equal(r.rows[1].b,new Date(from+3600000+1800000).toISOString());
});

test('период по умолчанию не изменился: минус 30 суток и плюс 366 от суточной границы',async()=>{
  const now=Date.parse('2026-12-12T12:00:00Z'),edge=Math.floor(now/DAY)*DAY;
  const s=server({find:()=>({rows:rows('d',1,edge),last:'true'})});
  const r=await Ews.snapshot({call:s.call,parser:s.parser,email:'a@example.invalid',now,localZone:'UTC'});
  assert.equal(r.start,edge-30*DAY);assert.equal(r.end,edge+366*DAY);
  assert.equal(r.coverage.from,edge-30*DAY);assert.equal(r.coverage.to,edge+366*DAY);
  assert.equal(r.coverage.complete,true);assert.equal(r.coverage.calls,1);
});

test('дробление упирается в maxCalls, а не в пустой вид',async()=>{
  const from=Date.parse('2026-01-01T00:00:00Z'),to=from+100*DAY;
  const s=server({find:(a,b)=>({rows:rows('v',1,b),last:'false',total:99})});
  await assert.rejects(Ews.snapshot({call:s.call,parser:s.parser,email:'a@example.invalid',from,to,maxCalls:3,localZone:'UTC'}),e=>e.code==='ViewLimit');
  assert.equal(s.count('FindItem')<=3,true);
  assert.equal(s.count('FindItem')>=1,true);
});

test('недопустимый период и лимит запросов отвергаются до FindItem',async()=>{
  const from=Date.parse('2026-02-01T00:00:00Z');
  const cases=[{from,to:from},{from:NaN,to:from+DAY},{from,to:from+401*DAY},{from,to:undefined},{from:undefined,to:from+DAY},{from,to:from+DAY,maxCalls:0},{from,to:from+DAY,maxCalls:513},{from,to:from+DAY,maxCalls:1.5}];
  for(const c of cases){
    const s=server({find:()=>({rows:[],last:'true'})});
    await assert.rejects(Ews.snapshot({call:s.call,parser:s.parser,email:'a@example.invalid',localZone:'UTC',...c}),e=>e.code==='InvalidRange');
    assert.equal(s.count('FindItem'),0,JSON.stringify(c));
  }
});

test('граница maxCalls=512 допустима, а to=NaN отвергается',async()=>{
  const from=Date.parse('2026-05-01T00:00:00Z'),to=from+DAY;
  const s=server({find:()=>({rows:rows('m',1,from),last:'true'})});
  const r=await Ews.snapshot({call:s.call,parser:s.parser,email:'a@example.invalid',from,to,maxCalls:512,localZone:'UTC'});
  assert.equal(r.coverage.calls,1);assert.equal(r.coverage.complete,true);
  const bad=server({find:()=>({rows:[],last:'true'})});
  await assert.rejects(Ews.snapshot({call:bad.call,parser:bad.parser,email:'a@example.invalid',from,to:NaN,localZone:'UTC'}),e=>e.code==='InvalidRange');
  assert.equal(bad.count('FindItem'),0);
});

test('previousCoverage дополняет покрытие, а не подменяет его',async()=>{
  const A=Date.parse('2026-04-01T00:00:00Z'),M=A+2*DAY,B=M+2*DAY;
  const s=server({find:()=>({rows:rows('p',1,A),last:'true'})});
  const cov1=await Ews.snapshot({call:s.call,parser:s.parser,email:'a@example.invalid',from:A,to:M,localZone:'UTC'});
  assert.equal(cov1.coverage.covered.length,1);
  assert.equal(cov1.coverage.covered[0].from,A);assert.equal(cov1.coverage.covered[0].to,M);
  const cov2=await Ews.snapshot({call:s.call,parser:s.parser,email:'a@example.invalid',from:M,to:B,previousCoverage:cov1.coverage,localZone:'UTC'});
  assert.equal(cov2.coverage.covered.length,1);
  assert.equal(cov2.coverage.covered[0].from,A);assert.equal(cov2.coverage.covered[0].to,B);
  assert.equal(cov2.coverage.complete,true);
  const s3=server({find:()=>({rows:rows('q',1,M),last:'true'})});
  const cov3=await Ews.snapshot({call:s3.call,parser:s3.parser,email:'a@example.invalid',from:M,to:B,localZone:'UTC'});
  assert.equal(cov3.coverage.covered.length,1);
  assert.equal(cov3.coverage.covered[0].from,M);
  /* previousCoverage шире запрошенного периода: интервалы сохраняются как есть, а complete
     считается по вхождению периода в объединение, а не по точному равенству границ. */
  const wide={covered:[{from:A-DAY,to:B+DAY}]};
  const s4=server({find:()=>({rows:rows('w',1,M),last:'true'})});
  const cov4=await Ews.snapshot({call:s4.call,parser:s4.parser,email:'a@example.invalid',from:M,to:B,previousCoverage:wide,localZone:'UTC'});
  assert.equal(cov4.coverage.covered.length,1);
  assert.equal(cov4.coverage.covered[0].from,A-DAY);assert.equal(cov4.coverage.covered[0].to,B+DAY);
  assert.equal(cov4.coverage.complete,true);
  assert.equal(Ews.coveredRange(cov4.coverage,M,B),true);
});

test('недопустимый previousCoverage игнорируется целиком',async()=>{
  const A=Date.parse('2026-04-01T00:00:00Z'),M=A+DAY,B=A+2*DAY;
  const bad=[{covered:'нет'},{covered:[{from:A,to:M},{from:1,to:NaN}]},{covered:[{from:'x',to:M}]},'x',null,{covered:[{from:M,to:A}]}];
  for(const prev of bad){
    const s=server({find:()=>({rows:rows('r',1,A),last:'true'})});
    const r=await Ews.snapshot({call:s.call,parser:s.parser,email:'a@example.invalid',from:A,to:B,previousCoverage:prev,localZone:'UTC'});
    assert.equal(r.coverage.covered.length,1,JSON.stringify(prev));
    assert.equal(r.coverage.covered[0].from,A);
    assert.equal(r.coverage.covered[0].to,B);
    assert.equal(r.coverage.complete,true);
    for(const iv of r.coverage.covered){assert.equal(Number.isFinite(iv.from),true);assert.equal(Number.isFinite(iv.to),true);}
  }
});

test('coveredRange: границы, разрыв, мусор',()=>{
  const coverage={from:0,to:1000,covered:[{from:100,to:300},{from:500,to:900}],complete:false,calls:2};
  assert.equal(Ews.coveredRange(coverage,100,300),true);
  assert.equal(Ews.coveredRange(coverage,150,200),true);
  assert.equal(Ews.coveredRange(coverage,100,150),true);
  assert.equal(Ews.coveredRange(coverage,300,300),true);
  assert.equal(Ews.coveredRange(coverage,299,301),false);
  assert.equal(Ews.coveredRange(coverage,400,450),false);
  assert.equal(Ews.coveredRange(coverage,90,110),false);
  assert.equal(Ews.coveredRange(coverage,300,500),false);
  assert.equal(Ews.coveredRange(coverage,900,901),false);
  assert.equal(Ews.coveredRange(coverage,500,100),false);
  assert.equal(Ews.coveredRange(coverage,NaN,200),false);
  for(const bad of [null,{}, {covered:'x'}, {covered:[{from:NaN,to:300}]}, undefined]){
    assert.doesNotThrow(()=>assert.equal(Ews.coveredRange(bad,100,200),false));
  }
});