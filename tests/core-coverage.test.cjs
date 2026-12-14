/* Покрытие по датам в Ews.snapshot (P2/5): какие интервалы прочитаны целиком.
   Сеть, диск и Thunderbird не используются: XML-модель ответа собирается здесь,
   транспортом служит поддельный call, разбор — реальный xpi/core.js. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const SRC=fs.readFileSync(path.join(__dirname,'../xpi/core.js'),'utf8');
const DAY=86400000;
const EDGE=Math.floor(Date.parse('2026-12-12T12:00:00.000Z')/DAY)*DAY;
const START=EDGE-30*DAY,END=EDGE+366*DAY;

function load(source=SRC){
  const ctx=vm.createContext({Intl,URL,console,EwsZones:{}});
  vm.runInContext(source,ctx,{filename:'core.js'});
  return ctx.Ews;
}
const Ews=load();
const {soap,m,t}=Ews;
const node=(ns,local,attrs={},children=[],text='')=>({namespaceURI:ns,localName:local,children,textContent:text,
  getAttribute:k=>Object.prototype.hasOwnProperty.call(attrs,k)?attrs[k]:null,
  getElementsByTagNameNS:(n,l)=>collect({children},n,l)});
function collect(root,ns,local){const out=[];const walk=p=>{for(const c of p.children||[]){if(c.namespaceURI===ns&&c.localName===local)out.push(c);walk(c);}};walk(root);return out;}
const msg=(op,children)=>node(m,op+'ResponseMessage',{ResponseClass:'Success'},[node(m,'ResponseCode',{},[],'NoError'),...children]);
const env=(op,children)=>node(soap,'Envelope',{},[node(soap,'Body',{},[node(m,op+'Response',{},[node(m,'ResponseMessages',{},children)])])]);
const itemId=(id,ck)=>node(t,'ItemId',{Id:id,ChangeKey:ck});
function findMsg(rows,{last='true',total=rows.length}={}){
  const items=rows.map(r=>node(t,'CalendarItem',{},[itemId(r.id,r.ck)]));
  return msg('FindItem',[node(m,'RootFolder',{TotalItemsInView:String(total),IncludesLastItemInRange:last},[node(t,'Items',{},items)])]);
}
function itemMsg(rows){
  const items=rows.map(r=>node(t,'CalendarItem',{},[
    itemId(r.id,r.ck),node(t,'Start',{},[],r.start),node(t,'End',{},[],r.end),
    node(t,'IsAllDayEvent',{},[],'false'),node(t,'Subject',{},[],r.title||'Событие'),
    node(t,'CalendarItemType',{},[],'Single'),node(t,'Body',{},[],''),node(t,'Location',{},[],''),
    node(t,'Sensitivity',{},[],'Normal'),node(t,'LegacyFreeBusyStatus',{},[],'Busy'),node(t,'IsCancelled',{},[],'false')]));
  return msg('GetItem',[node(m,'Items',{},items)]);
}
/* Поддельный сервер: решает по запрошенному интервалу, сколько строк и полон ли вид. */
function server(cfg){
  const reqs=[];const byId=new Map();
  const call=async(op,body)=>{reqs.push(op);return JSON.stringify({op,body});};
  const parser={parseFromString:text=>{
    const {op,body}=JSON.parse(text);
    if(op==='GetFolder')return {documentElement:env('GetFolder',[msg('GetFolder',[node(m,'Folders',{},[node(t,'CalendarFolder',{},[node(t,'FolderId',{Id:'cal'})])])])])};
    if(op==='FindItem'){const from=Date.parse(/StartDate="([^"]+)"/.exec(body)[1]),to=Date.parse(/EndDate="([^"]+)"/.exec(body)[1]);
      return {documentElement:env('FindItem',[findMsg(cfg.find(from,to),cfg.meta?cfg.meta(from,to):{})])};}
    if(op==='GetItem'){const ids=[...body.matchAll(/t:ItemId Id="([^"]+)"/g)].map(x=>x[1]);
      const rows=ids.map(id=>byId.get(id)).filter(Boolean);
      return {documentElement:env('GetItem',[itemMsg(rows)])};}
    throw Error('unexpected op '+op);
  }};
  return {call,parser,reqs,byId};
}
const row=(id,ck,start)=>({id,ck,start,end:new Date(Date.parse(start)+3600000).toISOString(),title:'Встреча '+id});

test('полный вид: покрытие совпадает с окном и отмечено как полное',async()=>{
  const s=server({find:()=>[row('e1','k1','2026-12-14T09:00:00.000Z')]});
  s.byId.set('e1',row('e1','k1','2026-12-14T09:00:00.000Z'));
  const snap=await Ews.snapshot({call:s.call,parser:s.parser,email:'a@dept.invalid',now:Date.parse('2026-12-12T12:00:00.000Z')});
  a.equal(snap.coverage.complete,true);
  a.deepEqual(JSON.parse(JSON.stringify(snap.coverage.covered)),[{from:START,to:END}]);
  a.equal(snap.coverage.calls,1);
  a.equal(snap.rows.length,1);
  a.deepEqual(s.reqs,['GetFolder','FindItem','GetItem']);
});

test('неполный вид: сервер режет диапазон, соседние половины сливаются в одно покрытие',async()=>{
  const s=server({find:(from)=>{
    if(from<START+DAY)return [row('a1','ka','2026-11-20T09:00:00.000Z')];
    return [row('a2','kb','2027-06-01T09:00:00.000Z')];},
    meta:(from,to)=>(from===START&&to===END?{last:'false',total:400}:{last:'true'})});
  s.byId.set('a1',row('a1','ka','2026-11-20T09:00:00.000Z'));
  s.byId.set('a2',row('a2','kb','2027-06-01T09:00:00.000Z'));
  const snap=await Ews.snapshot({call:s.call,parser:s.parser,email:'a@dept.invalid',now:Date.parse('2026-12-12T12:00:00.000Z')});
  a.equal(snap.coverage.complete,true,'две половины вместе покрывают окно');
  a.equal(snap.coverage.covered.length,1,'смежные интервалы показаны как один');
  a.deepEqual(JSON.parse(JSON.stringify(snap.coverage.covered)),[{from:START,to:END}]);
  a.equal(snap.coverage.calls,3);
  a.deepEqual(JSON.parse(JSON.stringify(snap.rows.map(r=>r.id))).sort(),['a1','a2']);
});

test('пустой полный вид — это «событий нет», а не «не загружено»',async()=>{
  const s=server({find:()=>[],meta:()=>({last:'true',total:0})});
  const snap=await Ews.snapshot({call:s.call,parser:s.parser,email:'a@dept.invalid',now:Date.parse('2026-12-12T12:00:00.000Z')});
  a.deepEqual(JSON.parse(JSON.stringify(snap.rows)),[]);
  a.equal(snap.coverage.complete,true);
  a.deepEqual(JSON.parse(JSON.stringify(snap.coverage.covered)),[{from:START,to:END}]);
});

test('вид без признака полноты и без TotalItemsInView не считается пустым',async()=>{
  const s=server({find:()=>[],meta:()=>({last:null,total:null})});
  await a.rejects(Ews.snapshot({call:s.call,parser:s.parser,email:'a@dept.invalid',now:Date.parse('2026-12-12T12:00:00.000Z')}),e=>e.code==='ViewLimit','пустой неполный вид не выдаётся за пустой календарь');
});

test('сервер не может отдать диапазон целиком: отказ по пределу запросов, а не пустой календарь',async()=>{
  const s=server({find:()=>[],meta:()=>({last:'false',total:500})});
  await a.rejects(Ews.snapshot({call:s.call,parser:s.parser,email:'a@dept.invalid',now:Date.parse('2026-12-12T12:00:00.000Z')}),e=>e.code==='ViewLimit');
  a.ok(s.reqs.filter(x=>x==='FindItem').length>=2,'раздробление действительно выполнялось');
});

test('дробление окна сохраняет и покрытие, и строки всех частей',async()=>{
  const s=server({find:()=>[row('b1','k1','2026-12-14T09:00:00.000Z')],
    meta:(from,to)=>(from===START&&to===END?{last:'false'}:{last:'true'})});
  s.byId.set('b1',row('b1','k1','2026-12-14T09:00:00.000Z'));
  const snap=await Ews.snapshot({call:s.call,parser:s.parser,email:'a@dept.invalid',now:Date.parse('2026-12-12T12:00:00.000Z')});
  a.equal(snap.coverage.covered.length,1,'соседние интервалы не оставляют разрыва');
  a.equal(snap.coverage.covered[0].from,START);a.equal(snap.coverage.covered[0].to,END);
  a.equal(snap.coverage.complete,true);
  a.equal(snap.coverage.calls,3);
});

const optionsSource=fs.readFileSync('xpi/options.js','utf8');
const detail=vm.runInNewContext(optionsSource+'\n;detail',{
  document:{getElementById:()=>null},browser:{ewsReader:{inspect:async()=>({})}},setInterval:()=>{},
},{filename:'xpi/options.js'});

async function assertGap(source){
  const ews=load(source);
  const left={from:EDGE,to:EDGE+DAY};
  const gap={from:left.to,to:EDGE+2*DAY};
  const right={from:gap.to,to:EDGE+3*DAY};
  const read=(s,range,previousCoverage)=>ews.snapshot({call:s.call,parser:s.parser,
    email:'a@dept.invalid',...range,maxCalls:1,previousCoverage});
  const findAt=range=>(from,to)=>{a.deepEqual({from,to},range);return [];};
  const leftServer=server({find:findAt(left)});
  const first=await read(leftServer,left);
  const rightServer=server({find:findAt(right)});
  const second=await read(rightServer,right,first.coverage);
  for(const s of [leftServer,rightServer])a.deepEqual(s.reqs,['GetFolder','FindItem']);
  a.deepEqual(structuredClone(first.coverage.covered),[left]);
  a.deepEqual(structuredClone(second.coverage.covered),[left,right],'Непрочитанный промежуток не склеивается');
  a.equal(ews.coveredRange(second.coverage,left.from,left.to),true);
  a.equal(ews.coveredRange(second.coverage,right.from,right.to),true);

  // complete в снимке относится к его текущему подокну. Для всего периода
  // вычисляем полноту из реально накопленных интервалов и проверяем рендерер.
  const render=(snapshot,expected)=>{
    const coverage={...snapshot.coverage,from:left.from,to:right.to,
      complete:ews.coveredRange(snapshot.coverage,left.from,right.to)};
    a.equal(coverage.complete,expected,'coveredRange: полнота всего окна до рендера');
    const status='Синхронизировано';
    return detail({coverage,count:snapshot.rows.length,status,last:Date.now()-60000},null,status,false);
  };
  const limited=server({find:findAt(gap),meta:()=>({last:'false'})});
  await a.rejects(read(limited,gap,second.coverage),{code:'ViewLimit'});
  a.deepEqual(limited.reqs,['GetFolder','FindItem']);
  a.deepEqual(structuredClone(second.coverage.covered),[left,right]);
  const before=render(second,false);
  a.match(before,/Период не загружен полностью/);
  a.doesNotMatch(before,/Нет событий|загружено полностью/);
  a.equal(ews.coveredRange(second.coverage,gap.from,gap.to),false);

  const filled=server({find:findAt(gap)});
  const third=await read(filled,gap,second.coverage);
  a.deepEqual(filled.reqs,['GetFolder','FindItem']);
  a.deepEqual(structuredClone(third.coverage.covered),[{from:left.from,to:right.to}]);
  a.equal(ews.coveredRange(third.coverage,gap.from,gap.to),true);
  const after=render(third,true);
  a.match(after,/загружено полностью/);
  a.match(after,/Нет событий/);
}

test('пробел между прочитанными интервалами исключает «Нет событий» до дочитывания',()=>assertGap(SRC));

test('негативный контроль: склейка через пробел выдаёт неверное покрытие',async()=>{
  const check='if(last&&s.from<=last.to)';
  a.equal(SRC.split(check).length,2);
  const mutant=SRC.replace(check,'if(last)');
  await a.rejects(assertGap(mutant),{
    code:'ERR_ASSERTION',message:/^Непрочитанный промежуток не склеивается/,
    actual:[{from:EDGE,to:EDGE+3*DAY}],
    expected:[{from:EDGE,to:EDGE+DAY},{from:EDGE+2*DAY,to:EDGE+3*DAY}],
  });
});

test('негативный контроль: по внешним границам coveredRange ошибочно подтверждает полноту до рендера',async()=>{
  const check='return coverage.covered.some(c=>c&&Number.isFinite(c.from)&&Number.isFinite(c.to)&&c.from<=a&&b<=c.to);';
  a.equal(SRC.split(check).length,2);
  const mutant=SRC.replace(check,
    'return coverage.covered.some(c=>c.from<=a)&&coverage.covered.some(c=>b<=c.to);');
  await a.rejects(assertGap(mutant),{
    code:'ERR_ASSERTION',operator:'strictEqual',actual:true,expected:false,
    message:/^coveredRange: полнота всего окна до рендера/,
  });
});