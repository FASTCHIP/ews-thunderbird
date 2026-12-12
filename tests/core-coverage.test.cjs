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

function load(){
  const ctx=vm.createContext({Intl,URL,console,EwsZones:{}});
  vm.runInContext(SRC,ctx,{filename:'core.js'});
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